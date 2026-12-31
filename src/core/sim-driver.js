// Pretend agents. They follow the office rules exactly but only act out work,
// so the 3D office can be tried without a Claude account or any spending.

const SPEED = { low: 0.8, medium: 1, high: 1.5, xhigh: 2.2 };
const DESK_STEPS = [
  'Reading the project files', 'Searching for related code', 'Planning the change',
  'Editing files', 'Writing a test', 'Fixing a small bug', 'Tidying up',
];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export class SimDriver {
  constructor({ stepMs = 2600, approvals = true } = {}) {
    this.stepMs = stepMs;
    this.approvals = approvals;
    this.runs = new Map();
    this.nextApproval = 1;
  }

  attach(office) { this.office = office; }

  #emit(agent, event) { this.office.handleEvent(agent.id, event); }

  send(agent, text, meta = {}) {
    if (!agent.sessionId) this.#emit(agent, { type: 'session', sessionId: `sim-${agent.id}` });
    const current = this.runs.get(agent.id);
    if (current) { current.queue.push([text, meta]); return; }
    const run = { queue: [[text, meta]], cancelled: false, timer: null, gate: null };
    this.runs.set(agent.id, run);
    this.#work(agent, run);
  }

  async #work(agent, run) {
    while (run.queue.length && !run.cancelled) {
      const [text, meta] = run.queue.shift();
      const report = agent.kind === 'manager'
        ? await this.#manage(agent, run, text, meta)
        : await this.#desk(agent, run, text, meta);
      if (run.cancelled) return;
      if (run.queue.length) continue;
      this.runs.delete(agent.id);
      this.#emit(agent, { type: 'turnEnd', report });
    }
  }

  async #step(agent, run, activity) {
    if (run.cancelled) return;
    this.#emit(agent, { type: 'activity', text: activity });
    await new Promise((resolve) => {
      run.wake = resolve;
      run.timer = setTimeout(resolve, (this.stepMs * (0.7 + Math.random() * 0.6)) / SPEED[agent.effort]);
    });
    if (!run.cancelled) this.#emit(agent, { type: 'cost', usd: 0.01 + Math.random() * 0.03 });
  }

  async #desk(agent, run, text, meta) {
    if (!meta.first && !meta.resumed && (text.length < 30 || text.endsWith('?'))) {
      await this.#step(agent, run, 'Thinking');
      if (run.cancelled) return '';
      const reply = `(Simulated) I'm on "${agent.job.slice(0, 80)}". Going well so far.`;
      this.#emit(agent, { type: 'say', text: reply });
      return reply;
    }
    const count = 4 + Math.floor(Math.random() * 3);
    const ask = this.approvals && Math.random() < 0.4 ? 2 : -1;
    for (let i = 0; i < count && !run.cancelled; i++) {
      await this.#step(agent, run, DESK_STEPS[Math.min(i, DESK_STEPS.length - 1)]);
      if (i === ask && !run.cancelled) await this.#askApproval(agent, run, 'Run the command: npm test');
    }
    if (run.cancelled) return '';
    const report = '(Simulated) Finished. I made the change and added a test for it.';
    this.#emit(agent, { type: 'say', text: report });
    return report;
  }

  async #askApproval(agent, run, detail) {
    const approvalId = `sim-${this.nextApproval++}`;
    const allowed = await new Promise((resolve) => {
      run.gate = { approvalId, resolve };
      this.#emit(agent, { type: 'approval', approvalId, detail });
    });
    run.gate = null;
    if (!run.cancelled) await this.#step(agent, run, allowed ? 'Running the tests' : 'Finding another way');
  }

  async #manage(agent, run, text, meta) {
    const say = (words) => { if (!run.cancelled) this.#emit(agent, { type: 'say', text: words }); };
    const request = (action, args) => (run.cancelled ? Promise.reject(new Error('stopped')) : this.office.managerRequest(agent.id, action, args));
    if (meta.deskId) {
      await this.#step(agent, run, 'Reviewing the work');
      try {
        await request('merge', { id: meta.deskId });
        const name = this.office.agents.get(meta.deskId)?.name ?? 'They';
        say(`(Simulated) ${name}'s work looks good. Merged.`);
      } catch (error) { say(`(Simulated) I couldn't merge that: ${error.message}`); }
      return '';
    }
    await this.#step(agent, run, 'Thinking about the brief');
    if (run.cancelled) return '';
    if (!isBrief(text)) {
      say(`(Simulated) ${pick(['My team is on it.', 'All under control.', 'Give me a brief and I\'ll staff it.'])}`);
      return '';
    }
    await this.#step(agent, run, 'Splitting up the work');
    const hired = [];
    for (const part of ['Build it', 'Test it']) {
      try {
        await this.#clearMergedDesk(agent, request);
        const answer = await request('hire', { job: `${part}: ${text.slice(0, 200)}` });
        hired.push(answer.match(/Hired (\S+)/)[1]);
      } catch (error) { say(`(Simulated) I couldn't hire anyone else: ${error.message}`); break; }
    }
    if (hired.length) say(`(Simulated) I've put ${hired.join(' and ')} on it.`);
    return '';
  }

  // Managers free a finished desk only when they need the room.
  async #clearMergedDesk(agent, request) {
    const desks = [...this.office.agents.values()].filter((a) => a.kind === 'desk');
    if (desks.length < this.office.config.desks) return;
    const spare = this.office.team(agent.id).find((a) => a.merged && a.status === 'done');
    if (spare) await request('dismiss', { id: spare.id });
  }

  interrupt(agent) {
    const run = this.runs.get(agent.id);
    this.#emit(agent, { type: 'released' });
    if (!run) return;
    run.cancelled = true;
    this.runs.delete(agent.id);
    clearTimeout(run.timer);
    run.wake?.();
    run.gate?.resolve(false);
    if (run.queue.length) this.#emit(agent, { type: 'undelivered', late: true, texts: run.queue.map(([text]) => text) });
  }

  kill(agent) { this.interrupt(agent); }
  configure() {}
  answerApproval(agent, approvalId, allow) {
    const gate = this.runs.get(agent.id)?.gate;
    if (gate?.approvalId === approvalId) gate.resolve(allow);
  }
  async merge(agent) { return `(Simulated) ${agent.name}'s work is merged.`; }
  async review(agent) { return `(Simulated) ${agent.name} changed 2 files.`; }
  async dismiss(agent) { this.interrupt(agent); }
  close() { for (const run of this.runs.values()) { run.cancelled = true; clearTimeout(run.timer); } this.runs.clear(); }
}

/** Three words or more, and not a question or small talk. */
export function isBrief(text) {
  const words = text.trim().split(/\s+/);
  return words.length >= 3 && !text.trim().endsWith('?') && !/^(hi|hello|hey|thanks|thank|good|how|what|who|why|when|where|are|is|did)\b/i.test(text.trim());
}
