import {
  DEFAULTS, DESK_NAMES, EFFORT_STEPS, MANAGER_NAMES, WEAPONS,
} from './config.js';
import { Catalogue, makerOf } from './models.js';

const LOG_LIMIT = 80;
const TEXT_LIMIT = 8000;
const RUNNING = new Set(['working', 'approval']);
const CONTINUE = 'You were interrupted. Continue where you left off.';
const MIN_GRANT = 0.05; // less than this can't pay for a useful step

export class OfficeError extends Error {}

const refuse = (message) => { throw new OfficeError(message); };
const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};
const usd = (n) => `$${n.toFixed(2)}`;
// Agents can only carry on a conversation with models of the same family.
const familyOf = (model) => String(model).split('/').slice(0, makerOf(model) === 'local' ? 2 : 1).join('/').replace(/^(opus|sonnet|haiku)$/, 'claude');
const isFree = (agent) => makerOf(agent.model) === 'local';
const atLeastACent = (n) => (n < 0.01 ? 0 : n);

/**
 * The office rules. Runs unchanged on the server (real agents) and in the
 * browser (simulated agents); only the driver differs.
 *
 * A driver implements:
 *   send(agent, text, meta)       start or continue the agent's session
 *   interrupt(agent)              stop the current work, keep the session
 *   kill(agent)                   end the session's process
 *   configure(agent)              apply agent.model and agent.effort
 *   answerApproval(agent, id, ok)
 *   merge(agent) -> message       merge the desk agent's work
 *   review(agent) -> text         describe the desk agent's work
 *   dismiss(agent)                clean up after a desk agent leaves
 * and reports back through office.handleEvent(agentId, event). After interrupt
 * or kill it reports `released` once the last cost is known.
 *
 * Money: before an agent works, part of the budget is set aside for it
 * (agent.reserved). Agents working at the same time can then never promise
 * themselves more than the office has left.
 */
export class Office {
  constructor({ driver, models = new Catalogue(), config = {}, saved = null, now = Date.now, onChange = () => {}, onToast = () => {} }) {
    this.driver = driver;
    this.models = models;
    this.config = { ...DEFAULTS, ...config };
    this.now = now;
    this.onChange = onChange;
    this.onToast = onToast;
    this.nextId = 1;
    this.day = dayOf(now());
    this.spentToday = 0;
    this.paused = false;
    this.agents = new Map();
    if (saved) this.#restore(saved);
    else MANAGER_NAMES.forEach((name, seat) => this.#add({ kind: 'manager', seat, name, model: this.config.managerModel }));
    driver.attach(this);
  }

  // ---- state -------------------------------------------------------------

  snapshot() {
    const { desks, agentBudgetUsd, dailyCapUsd, deskModel, hitsToKnockout, boostMs } = this.config;
    return {
      now: this.now(),
      caps: { desks, agentBudgetUsd, dailyCapUsd, deskModel },
      models: this.models.snapshot(),
      hitsToKnockout,
      boostMs,
      spentToday: this.spentToday,
      paused: this.paused,
      agents: [...this.agents.values()].map((a) => ({ ...a, inbox: a.inbox.length })),
    };
  }

  serialize() {
    const { desks, agentBudgetUsd, dailyCapUsd, deskModel } = this.config;
    return {
      version: 1,
      nextId: this.nextId,
      day: this.day,
      spentToday: this.spentToday,
      caps: { desks, agentBudgetUsd, dailyCapUsd, deskModel },
      agents: [...this.agents.values()],
    };
  }

  #restore(saved) {
    Object.assign(this.config, saved.caps);
    this.nextId = saved.nextId;
    this.day = saved.day;
    this.spentToday = saved.spentToday;
    for (const old of saved.agents) {
      const agent = structuredClone(old);
      if (agent.kind === 'manager') agent.name = MANAGER_NAMES[agent.seat] ?? agent.name; // saved before a rename
      // Nothing is running yet, so anyone who was mid-task is back at their
      // desk with a "continue" option. Nobody spends money until you say so.
      if (RUNNING.has(agent.status)) {
        agent.status = 'idle';
        agent.interrupted = true;
        agent.activity = 'Back at the desk';
      }
      if (agent.status === 'paused' || agent.status === 'broke') agent.status = 'idle'; // "Continue" re-checks the money
      Object.assign(agent, { approvals: [], reserved: 0, held: 0, merging: false });
      this.agents.set(agent.id, agent);
    }
    this.#rollDay();
    this.paused = this.#officeLeft() <= 0;
  }

  #add({ kind, seat, name, model, effort = this.config.baseEffort, bossId = null, job = '' }) {
    const agent = {
      id: `${kind}-${this.nextId++}`,
      kind, seat, name, bossId, job,
      model, baseModel: model,
      effort, baseEffort: effort,
      status: 'idle',
      activity: kind === 'manager' ? 'Ready for a brief' : 'Settling in',
      hits: 0, boostUntil: 0,
      spentToday: 0, spentTotal: 0,
      sessionId: null, sessionCost: 0, lastText: '', report: '',
      reserved: 0, held: 0, merging: false,
      interrupted: false, inbox: [], approvals: [], log: [],
      merged: false, worktree: null,
    };
    this.agents.set(agent.id, agent);
    return agent;
  }

  agent(id) {
    return this.agents.get(id) ?? refuse('That agent is no longer in the office.');
  }

  team(managerId) {
    return [...this.agents.values()].filter((a) => a.bossId === managerId);
  }

  #log(agent, who, text) {
    agent.log.push({ who, text: String(text).slice(0, TEXT_LIMIT), at: this.now() });
    if (agent.log.length > LOG_LIMIT) agent.log.splice(0, agent.log.length - LOG_LIMIT);
  }

  // Driver calls are asynchronous; a failure is shown on the agent, not lost.
  #drive(agent, method, ...args) {
    Promise.resolve()
      .then(() => this.driver[method](agent, ...args))
      .catch((error) => this.handleEvent(agent.id, {
        // A failed boost or answer is worth showing, but the work itself goes on.
        type: method === 'send' ? 'error' : 'notice',
        text: error.message,
      }));
  }

  // ---- commands from the player -------------------------------------------

  /** No more commands; the office is being saved. */
  close() { this.closed = true; }

  /** Runs one player command. Returns a value or throws OfficeError. */
  async command(cmd) {
    if (this.closed) refuse('The office is closing.');
    try {
      switch (cmd?.type) {
        case 'talk': return this.talk(cmd.id, cmd.text, cmd.spoken === true);
        case 'hire': return this.hire({ job: cmd.job, name: cmd.name, seat: cmd.seat, bossId: cmd.bossId ?? 'you', model: cmd.model, effort: cmd.effort }).id;
        case 'model': return this.changeModel(cmd.id, cmd.model);
        case 'attack': return this.attack(cmd.weapon, cmd.ids);
        case 'revive': return this.revive(cmd.id);
        case 'assign': return this.assign(cmd.id, cmd.bossId);
        case 'continue': return this.continue(cmd.id);
        case 'stop': return this.stop(cmd.id);
        case 'approve': return this.answerApproval(cmd.id, cmd.approvalId, cmd.allow === true);
        case 'merge': return await this.merge(cmd.id);
        case 'dismiss': return await this.dismiss(cmd.id);
        case 'caps': return this.setCaps(cmd);
        default: return refuse('Unknown command.');
      }
    } finally {
      this.onChange();
    }
  }

  talk(id, text, spoken = false) {
    const agent = this.agent(id);
    text = this.#cleanText(text);
    if (agent.status === 'down') refuse(`${agent.name} is knocked out. Revive them first.`);
    this.#checkFree(agent);
    this.#checkMoney(agent);
    if (agent.status === 'waiting') agent.bossId = 'you'; // briefing them yourself takes over the team member
    this.#log(agent, 'you', text);
    this.#deliver(agent, text, { from: 'you', spoken });
  }

  hire({ job, name, seat, bossId, model = this.config.deskModel, effort = this.config.baseEffort }) {
    job = this.#cleanText(job);
    const problem = this.models.problem(model);
    if (problem) refuse(problem);
    if (!EFFORT_STEPS.includes(effort)) refuse('Unknown thinking level.');
    if (bossId !== 'you') {
      const boss = this.agent(bossId);
      if (boss.kind !== 'manager') refuse('Only managers can run a team.');
      if (boss.status === 'down') refuse(`${boss.name} is knocked out and can't take anyone on.`);
    }
    const taken = new Set([...this.agents.values()].filter((a) => a.kind === 'desk').map((a) => a.seat));
    const free = Array.from({ length: this.config.desks }, (_, i) => i).filter((i) => !taken.has(i));
    if (!free.length) refuse(`All ${this.config.desks} desks are taken. Clear one first.`);
    if (seat != null && !free.includes(seat)) refuse('That desk is taken.');
    if (this.paused && !isFree({ model })) refuse(this.#pausedText());
    const used = new Set([...this.agents.values()].map((a) => a.name));
    const pool = DESK_NAMES.filter((n) => !used.has(n));
    const agent = this.#add({
      kind: 'desk',
      seat: seat ?? free[0],
      name: String(name ?? '').trim().slice(0, 24) || pool[(this.nextId * 7) % pool.length],
      model, effort, bossId, job,
    });
    this.#log(agent, bossId === 'you' ? 'you' : this.agent(bossId).name, job);
    this.#deliver(agent, job, { from: bossId, first: true });
    return agent;
  }

  /** Puts someone at their desk on another model. Their work so far stays. */
  changeModel(id, model) {
    const agent = this.agent(id);
    const problem = this.models.problem(model);
    if (problem) refuse(problem);
    if (model === agent.baseModel) return;
    if (RUNNING.has(agent.status)) refuse(`${agent.name} is working. Stop them first, or wait until they're done.`);
    if (agent.held) refuse(`${agent.name} is still stopping. Try again in a moment.`);
    this.#checkFree(agent);
    if (familyOf(model) !== familyOf(agent.model)) {
      // The new model can't open the old conversation, so it gets the gist.
      if (agent.sessionId) agent.handover = agent.log.filter((l) => l.who !== 'office').slice(-20).map((l) => `${l.who}: ${l.text.slice(0, 1000)}`).join('\n');
      agent.sessionId = null;
      agent.sessionCost = 0;
    }
    agent.model = agent.baseModel = model;
    this.#log(agent, 'office', `Now runs on ${this.models.find(model).name}.`);
    this.#applyMoney();
  }

  attack(weaponName, ids) {
    const weapon = Object.hasOwn(WEAPONS, weaponName) ? WEAPONS[weaponName] : refuse('Unknown weapon.');
    if (!Array.isArray(ids)) refuse('No target.');
    const targets = [...new Set(ids)].map((id) => this.agents.get(id)).filter((a) => a && a.status !== 'down');
    for (const agent of targets.slice(0, weapon.maxTargets)) {
      agent.hits += weapon.damage;
      if (agent.hits >= this.config.hitsToKnockout) this.#knockOut(agent);
      else this.#boost(agent);
    }
  }

  #boost(agent) {
    const step = EFFORT_STEPS.indexOf(agent.effort);
    agent.effort = EFFORT_STEPS[Math.min(step + 1, EFFORT_STEPS.length - 1)];
    if (agent.model === 'haiku') agent.model = 'sonnet'; // everyone else keeps their model
    agent.boostUntil = this.now() + this.config.boostMs;
    this.#log(agent, 'office', `Whacked. Thinking level is now ${agent.effort}.`);
    this.#drive(agent, 'configure');
  }

  #endBoost(agent) {
    agent.hits = 0;
    agent.boostUntil = 0;
    agent.effort = agent.baseEffort;
    agent.model = agent.baseModel;
  }

  #knockOut(agent) {
    if (RUNNING.has(agent.status)) {
      agent.interrupted = true;
      this.#hold(agent);
    }
    this.#endBoost(agent);
    agent.hits = this.config.hitsToKnockout;
    agent.status = 'down';
    agent.activity = 'Knocked out';
    agent.approvals = [];
    this.#log(agent, 'office', 'Knocked out.');
    this.#drive(agent, 'kill');
    if (agent.kind === 'manager') for (const member of this.team(agent.id)) this.#waitForBoss(member);
    this.onToast(`${agent.name} is down.`);
  }

  #waitForBoss(agent) {
    if (agent.status === 'down' || agent.status === 'done') return; // finished work just waits for review
    this.#halt(agent);
    agent.status = 'waiting';
    agent.activity = 'Waiting for a boss';
  }

  #halt(agent) {
    if (!RUNNING.has(agent.status)) return;
    agent.interrupted = true;
    agent.approvals = [];
    this.#hold(agent);
    this.#drive(agent, 'interrupt');
  }

  revive(id) {
    const agent = this.agent(id);
    if (agent.status !== 'down') refuse(`${agent.name} is already up.`);
    agent.hits = 0;
    agent.status = 'idle';
    agent.activity = 'Back on their feet';
    this.#log(agent, 'office', 'Revived.');
    const boss = this.agents.get(agent.bossId);
    if (boss?.status === 'down') this.#waitForBoss(agent);
    else this.#resume(agent);
    if (agent.kind === 'manager') {
      for (const member of this.team(agent.id)) if (member.status === 'waiting') this.#resume(member);
    }
  }

  assign(id, bossId) {
    const agent = this.agent(id);
    if (agent.kind !== 'desk') refuse('Managers answer only to you.');
    if (bossId !== 'you') {
      const boss = this.agent(bossId);
      if (boss.kind !== 'manager') refuse('Only managers can run a team.');
      if (boss.status === 'down') refuse(`${boss.name} is knocked out.`);
    }
    agent.bossId = bossId;
    this.#log(agent, 'office', `New boss: ${this.#bossName(agent)}.`);
    if (agent.status === 'waiting') this.#resume(agent);
    else if (agent.status === 'done' && !agent.merged) this.#reportToBoss(agent);
  }

  continue(id) {
    const agent = this.agent(id);
    if (agent.status === 'down') refuse(`${agent.name} is knocked out. Revive them first.`);
    if (agent.status === 'waiting') refuse(`${agent.name} is waiting for a boss.`);
    if (RUNNING.has(agent.status)) return;
    this.#checkFree(agent);
    this.#checkMoney(agent);
    this.#resume(agent);
  }

  stop(id) {
    const agent = this.agent(id);
    if (!RUNNING.has(agent.status)) return;
    this.#halt(agent);
    agent.status = 'idle';
    agent.activity = 'Stopped';
  }

  answerApproval(id, approvalId, allow) {
    const agent = this.agent(id);
    const index = agent.approvals.findIndex((a) => a.id === approvalId);
    if (index < 0) refuse('That request is no longer open.');
    const [request] = agent.approvals.splice(index, 1);
    this.#log(agent, 'you', `${allow ? 'Allowed' : 'Refused'}: ${request.detail}`);
    if (!agent.approvals.length && agent.status === 'approval') agent.status = 'working';
    this.#drive(agent, 'answerApproval', approvalId, allow);
  }

  async merge(id) {
    const agent = this.agent(id);
    if (agent.kind !== 'desk') refuse('Only desk agents have work to merge.');
    this.#checkFree(agent);
    this.#checkFinished(agent);
    agent.merging = true;
    let message;
    try { message = await this.driver.merge(agent); } catch (e) { refuse(e.message); } finally { agent.merging = false; }
    agent.merged = true;
    this.#log(agent, 'office', message);
    this.onChange();
    return message;
  }

  async dismiss(id) {
    const agent = this.agent(id);
    if (agent.kind !== 'desk') refuse('Managers stay in the office.');
    this.#checkFree(agent);
    this.agents.delete(id); // frees the desk at once; late events are ignored
    await this.driver.dismiss(agent).catch((e) => this.onToast(`Clean-up after ${agent.name}: ${e.message}`));
  }

  setCaps({ desks, agentBudgetUsd, dailyCapUsd, deskModel }) {
    const number = (value, min, max, label) => {
      if (typeof value !== 'number' || !(value >= min && value <= max)) refuse(`${label} must be between ${min} and ${max}.`);
      return value;
    };
    const next = {};
    if (desks != null) next.desks = Math.floor(number(desks, 1, 6, 'Desks'));
    if (agentBudgetUsd != null) next.agentBudgetUsd = number(agentBudgetUsd, 0, 1000, 'Budget per agent');
    if (dailyCapUsd != null) next.dailyCapUsd = number(dailyCapUsd, 0, 10000, 'Office budget');
    if (deskModel != null) {
      const problem = this.models.problem(deskModel);
      if (problem && deskModel !== this.config.deskModel) refuse(problem);
      next.deskModel = deskModel;
    }
    Object.assign(this.config, next);
    this.#applyMoney();
  }

  // ---- requests from a manager's own tools ----------------------------------

  /** A manager may only act on their own team, and the same caps apply. */
  async managerRequest(managerId, action, args = {}) {
    if (this.closed) refuse('The office is closing.');
    const manager = this.agent(managerId);
    if (manager.kind !== 'manager' || manager.status === 'down') refuse('Not a manager on duty.');
    const member = () => {
      const agent = this.agent(args.id);
      if (agent.bossId !== managerId) refuse(`${agent.name} is not on your team.`);
      return agent;
    };
    try {
      switch (action) {
        case 'team': {
          const team = this.team(managerId).map((a) => `${a.id}: ${a.name}, ${a.status}${a.merged ? ', merged' : ''}. Job: ${a.job}`);
          const free = this.config.desks - [...this.agents.values()].filter((a) => a.kind === 'desk').length;
          return `${team.join('\n') || 'Your team is empty.'}\nFree desks: ${Math.max(0, free)}`;
        }
        case 'hire': {
          const agent = this.hire({ job: args.job, bossId: managerId });
          return `Hired ${agent.name} (${agent.id}). They report back to you when finished; you don't need to wait or poll.`;
        }
        case 'message': {
          const agent = member();
          if (agent.status === 'down') refuse(`${agent.name} is knocked out. Only the player can revive them.`);
          this.#checkFree(agent);
          this.#checkMoney(agent);
          const text = this.#cleanText(args.text);
          this.#log(agent, manager.name, text);
          this.#deliver(agent, text, { from: managerId });
          return `Sent to ${agent.name}.`;
        }
        case 'stop': this.stop(member().id); return 'Stopped.';
        case 'review': {
          const agent = member();
          this.#checkFinished(agent);
          return await this.driver.review(agent);
        }
        case 'merge': return await this.merge(member().id);
        case 'dismiss': {
          const agent = member();
          if (!agent.merged) refuse(`${agent.name}'s work isn't merged yet. Merge it first, or ask the player to clear the desk.`);
          await this.dismiss(agent.id);
          return `${agent.name}'s desk is free.`;
        }
        default: return refuse('Unknown request.');
      }
    } finally {
      this.onChange();
    }
  }

  // ---- events from the driver -----------------------------------------------

  handleEvent(id, event) {
    const agent = this.agents.get(id);
    if (event.usd) this.#spend(agent, event.usd); // counts even if the agent was just knocked out or dismissed
    if (agent && event.type === 'released') agent.held = 0;
    if (event.type === 'cost' || event.type === 'released') {
      this.#applyMoney();
      return this.onChange();
    }
    if (!agent) return;
    if (event.type === 'session') agent.sessionId = event.sessionId;
    else if (event.type === 'sessionCost') agent.sessionCost = event.total;
    else if (event.type === 'worktree') agent.worktree = event.worktree;
    else if (event.type === 'undelivered') {
      // Cut off before the agent read them. If the agent has since been given
      // something new, pass these on now; otherwise keep them for later.
      if (event.late && RUNNING.has(agent.status)) this.#drive(agent, 'send', event.texts.join('\n\n'), {});
      else agent.inbox.unshift(...event.texts);
    }
    else if (event.type === 'notice') this.#log(agent, 'office', event.text);
    else if (event.type === 'error') {
      this.#log(agent, 'office', event.text);
      if (RUNNING.has(agent.status)) {
        agent.status = 'idle';
        agent.interrupted = true;
        agent.approvals = [];
        agent.reserved = 0;
        agent.activity = 'Hit a problem';
      }
      this.onToast(`${agent.name}: ${event.text}`);
    } else if (RUNNING.has(agent.status)) this.#handleWork(agent, event);
    if (event.type === 'turnEnd' || event.type === 'error') this.#applyMoney();
    this.onChange();
  }

  #handleWork(agent, event) {
    switch (event.type) {
      case 'activity': agent.activity = event.text; break;
      case 'say': this.#log(agent, agent.name, event.text); break;
      case 'approval':
        agent.approvals.push({ id: event.approvalId, detail: event.detail });
        agent.status = 'approval';
        this.onToast(`${agent.name} needs your OK.`);
        break;
      case 'approvalGone':
        agent.approvals = agent.approvals.filter((a) => a.id !== event.approvalId);
        if (!agent.approvals.length) agent.status = 'working';
        break;
      case 'turnEnd': this.#endTurn(agent, event); break;
    }
  }

  #endTurn(agent, { reason = 'done', report = '' }) {
    agent.approvals = [];
    agent.reserved = 0;
    if (reason === 'budget') {
      // It used up what was set aside for it. Carry on if there is more.
      agent.interrupted = true;
      this.#resume(agent);
      return;
    }
    agent.interrupted = false;
    if (agent.kind === 'manager') {
      agent.status = 'idle';
      agent.activity = 'Ready for a brief';
      return;
    }
    agent.status = 'done';
    agent.activity = 'Finished, waiting for review';
    agent.report = String(report).slice(0, TEXT_LIMIT);
    this.#reportToBoss(agent);
  }

  #reportToBoss(agent) {
    const boss = this.agents.get(agent.bossId);
    if (!boss) { this.onToast(`${agent.name} finished. Review and merge at their desk.`); return; }
    const text = `[Office] ${agent.name} (${agent.id}) finished: ${agent.job}\n\nTheir report:\n${agent.report || '(no report)'}\n\nReview the work, then merge it or send it back.`;
    this.#log(boss, 'office', `${agent.name} finished and is waiting for review.`);
    this.#deliver(boss, text, { from: 'office', deskId: agent.id });
  }

  // ---- delivery and money ---------------------------------------------------

  /** Gives the agent `text`, plus anything they still have to catch up on. */
  #deliver(agent, text, meta) {
    const blocked = agent.status === 'down' ? 'down' : this.#blocked(agent);
    if (blocked) {
      if (text && !meta.resumed) agent.inbox.push(text);
      if (blocked !== 'down') this.#block(agent, blocked);
      return;
    }
    const parts = [];
    if (agent.handover) parts.push(`(You are taking over from another model. The end of the conversation so far:\n${agent.handover}\n)`);
    agent.handover = '';
    // A session that never started remembers nothing, so repeat what it was told.
    if (agent.interrupted && !agent.sessionId && agent.lastText) parts.push(agent.lastText);
    if (meta.resumed && text) parts.push(text);
    parts.push(...agent.inbox.filter((t) => !parts.includes(t)));
    if (!meta.resumed) parts.push(text);
    const whole = parts.join('\n\n');
    agent.inbox = [];
    agent.interrupted = false;
    if (whole !== CONTINUE) agent.lastText = whole;
    if (!RUNNING.has(agent.status)) {
      agent.reserved = isFree(agent) ? 0 : Math.min(this.#agentLeft(agent), this.#officeFree(agent), this.config.sliceUsd);
      agent.status = 'working';
      agent.activity = 'Thinking';
    }
    if (agent.kind === 'desk') agent.merged = false;
    this.#drive(agent, 'send', whole, meta);
  }

  #resume(agent) {
    agent.status = 'idle';
    if (!agent.interrupted && !agent.inbox.length) {
      agent.activity = 'Ready';
      return;
    }
    this.#deliver(agent, agent.interrupted && agent.sessionId ? CONTINUE : '', { from: 'office', resumed: true });
  }

  /** What was set aside for this agent's current work. */
  grant(id) { return this.agent(id).reserved; }

  isRunning(id) { return RUNNING.has(this.agents.get(id)?.status); }

  #agentLeft(agent) { return atLeastACent(this.config.agentBudgetUsd - agent.spentToday); }

  #officeLeft() { return atLeastACent(this.config.dailyCapUsd - this.spentToday); }

  /** Office money not yet set aside for someone else. */
  #officeFree(agent) {
    let free = this.#officeLeft();
    for (const a of this.agents.values()) free -= a.held + (a === agent ? 0 : a.reserved);
    return free;
  }

  #hold(agent) { // stopped, but its last cost is still to come
    agent.held += agent.reserved;
    agent.reserved = 0;
  }

  #spend(agent, usd) {
    this.#rollDay();
    this.spentToday += usd;
    if (!agent) return;
    agent.spentToday += usd;
    agent.spentTotal += usd;
    agent.reserved = Math.max(0, agent.reserved - usd);
  }

  /** Why this agent can't work now: 'broke', 'paused' or null. */
  #blocked(agent) {
    if (isFree(agent)) return null;
    if (this.#officeLeft() <= 0) return 'paused';
    if (this.#agentLeft(agent) < MIN_GRANT) return 'broke';
    if (!RUNNING.has(agent.status) && this.#officeFree(agent) < MIN_GRANT) return 'paused';
    return null;
  }

  #block(agent, status) {
    this.#halt(agent);
    agent.status = status;
    agent.activity = status === 'broke' ? 'Out of budget for today' : this.#officeLeft() <= 0 ? 'Office budget used up' : 'Waiting for free budget';
  }

  #checkFree(agent) {
    if (agent.merging) refuse(`${agent.name}'s work is being merged. Try again in a moment.`);
  }

  #checkFinished(agent) {
    if (RUNNING.has(agent.status)) refuse(`${agent.name} is still working.`);
    if (agent.status !== 'done') refuse(`${agent.name} hasn't finished yet.`);
  }

  #checkMoney(agent) {
    this.#rollDay();
    if (isFree(agent)) return;
    if (this.paused) refuse(this.#pausedText());
    if (this.#agentLeft(agent) < MIN_GRANT) refuse(`${agent.name} has used today's ${usd(this.config.agentBudgetUsd)} budget. Raise it on the monitor.`);
  }

  #pausedText() {
    return `The office has used today's ${usd(this.config.dailyCapUsd)}. Raise the cap on the monitor to carry on.`;
  }

  #applyMoney() {
    const wasPaused = this.paused;
    this.paused = this.#officeLeft() <= 0;
    if (this.paused && !wasPaused) this.onToast(this.#pausedText());
    for (const agent of this.agents.values()) {
      const stopped = agent.status === 'paused' || agent.status === 'broke';
      if (!stopped && !RUNNING.has(agent.status)) continue;
      const blocked = this.#blocked(agent);
      if (blocked) this.#block(agent, blocked);
      else if (stopped) this.#resume(agent);
    }
  }

  #rollDay() {
    const today = dayOf(this.now());
    if (today === this.day) return false;
    this.day = today;
    this.spentToday = 0;
    for (const agent of this.agents.values()) agent.spentToday = 0;
    return true;
  }

  /** Call about once a second: wears off boosts and starts a new day's budget. */
  tick() {
    let changed = this.#rollDay();
    if (changed) this.#applyMoney();
    for (const agent of this.agents.values()) {
      if (agent.boostUntil && agent.boostUntil <= this.now()) {
        this.#endBoost(agent);
        this.#log(agent, 'office', `The boost wore off. Thinking level is back to ${agent.effort}.`);
        this.#drive(agent, 'configure');
        changed = true;
      }
    }
    if (changed) this.onChange();
  }

  #bossName(agent) {
    return agent.bossId === 'you' ? 'you' : this.agents.get(agent.bossId)?.name ?? 'nobody';
  }

  #cleanText(text) {
    text = String(text ?? '').trim().slice(0, TEXT_LIMIT);
    return text || refuse('Say something first.');
  }
}
