import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { costOf } from '../src/core/models.js';
import { DESK_PROMPT, MANAGER_ACTIONS, MANAGER_PROMPT, SPOKEN } from './roles.js';
import { checkInput, describe, READ_TOOLS, useTool, WRITE_TOOLS } from './tools.js';
import { ModelError, post } from './wire.js';

const STOPPED = 'Stopped by the office.';
const HOW_TO_WORK = `Look at the real files with your tools before you change anything, and keep going until the job is done instead of describing what you would do. Paths are relative to the project folder, and you can't reach anything outside it. The player has to allow every command you run; if they say no, find another way or explain why it is needed. This computer runs ${{ darwin: 'macOS', win32: 'Windows' }[process.platform] ?? 'Linux'}.`;

const managerTools = MANAGER_ACTIONS.map(({ name, description, params }) => ({
  name, description,
  parameters: { type: 'object', properties: Object.fromEntries(Object.entries(params).map(([key, about]) => [key, { type: 'string', description: about }])), required: Object.keys(params), additionalProperties: false },
}));

const size = (value) => Math.ceil(JSON.stringify(value).length / 4); // roughly, in tokens

/**
 * Runs agents on models other than Claude: asks the model, does what it asks
 * for with the office's own tools, and repeats until it has nothing more to do.
 * Conversations are kept in files, so agents remember them after a restart.
 */
export class ModelDriver {
  constructor({ providers, folderFor, dataDir, projectNotes = '', maxSteps = 200, waits = [2000, 8000, 20_000] }) {
    Object.assign(this, { providers, folderFor, projectNotes, maxSteps, waits });
    this.chats = join(dataDir, 'chats');
    this.runs = new Map();
    this.stopping = new Map(); // agentId -> promise, so one agent never works twice at once
    this.closing = false;
  }

  attach(office) { this.office = office; }

  // ---- driver interface ------------------------------------------------------

  async send(agent, text, meta) {
    if (meta?.spoken) text = `${text}\n\n${SPOKEN}`;
    const open = this.runs.get(agent.id);
    if (open) { open.queue.push(text); return; }
    if (this.closing || !this.office.isRunning(agent.id)) {
      this.office.handleEvent(agent.id, { type: 'undelivered', late: !this.closing, texts: [text] });
      return;
    }
    const run = { queue: [text], approvals: new Map(), abort: new AbortController(), steps: 0, lastInput: 0 };
    this.runs.set(agent.id, run);
    run.done = Promise.resolve(this.stopping.get(agent.id)).then(() => this.#work(agent, run)).catch((error) => this.#failed(agent, run, error));
  }

  async interrupt(agent) {
    const run = this.runs.get(agent.id);
    if (run) {
      this.runs.delete(agent.id);
      run.abort.abort();
      for (const settle of [...run.approvals.values()]) settle(false);
      if (run.queue.length) this.office.handleEvent(agent.id, { type: 'undelivered', late: !this.closing, texts: run.queue.splice(0) });
      const done = run.done.finally(() => { if (this.stopping.get(agent.id) === done) this.stopping.delete(agent.id); });
      this.stopping.set(agent.id, done);
    }
    Promise.resolve(this.stopping.get(agent.id)).then(() => this.office.handleEvent(agent.id, { type: 'released' }));
  }

  kill(agent) { return this.interrupt(agent); }

  configure() {} // model and thinking level are read before every step

  async answerApproval(agent, approvalId, allow) { this.runs.get(agent.id)?.approvals.get(approvalId)?.(allow); }

  /** They have left the office: stop them and drop their conversation. */
  async forget(agent) {
    await this.interrupt(agent);
    await this.stopping.get(agent.id);
    rmSync(this.#file(agent), { force: true });
  }

  async closeAll() {
    this.closing = true;
    for (const id of [...this.runs.keys()]) this.interrupt({ id });
    await Promise.all(this.stopping.values());
  }

  // ---- the work ----------------------------------------------------------------

  #emit(agent, run, event) {
    if (!run.abort.signal.aborted || event.type === 'cost') this.office.handleEvent(agent.id, event);
  }

  async #work(agent, run) {
    const { signal } = run.abort;
    const cwd = signal.aborted ? null : await this.folderFor(agent);
    if (signal.aborted) return;
    const { steps, lost } = this.#load(agent, run);
    const manager = agent.kind === 'manager';
    const tools = manager ? [...READ_TOOLS, ...managerTools] : [...READ_TOOLS, ...WRITE_TOOLS];
    if (lost && agent.lastText && agent.lastText !== run.queue[0]) run.queue.unshift(agent.lastText);

    for (;;) {
      const route = this.providers.route(agent.model);
      for (const text of run.queue.splice(0)) steps.push({ kind: 'user', items: [route.wire.user(text)] });
      this.#save(agent, steps);
      if (route.info.price && this.office.grant(agent.id) <= 0) { this.#finish(agent, run, { type: 'turnEnd', reason: 'budget' }); return; }
      if (++run.steps > this.maxSteps) throw new Error(`Stopped after ${this.maxSteps} steps without finishing. Press Continue work if it was getting somewhere.`);

      this.#emit(agent, run, { type: 'activity', text: 'Thinking' });
      const system = [(manager ? MANAGER_PROMPT : DESK_PROMPT)(agent), HOW_TO_WORK, this.projectNotes.slice(0, route.resultLimit)].filter(Boolean).join('\n\n');
      if (shorten(steps, route.room - size([system, tools]))) this.#save(agent, steps);
      const answer = await this.#ask(agent, run, route, { system, tools, items: steps.flatMap((s) => s.items) });
      if (signal.aborted) return;
      if (answer.text.trim()) this.#emit(agent, run, { type: 'say', text: answer.text });

      const step = { kind: 'model', items: answer.items };
      for (const call of answer.calls) {
        const output = signal.aborted ? STOPPED : await this.#use(agent, run, call, { cwd, tools }).catch((error) => (signal.aborted ? STOPPED : `That didn't work: ${error.message}`));
        step.items.push(route.wire.result(call, output.length > route.resultLimit ? `${output.slice(0, route.resultLimit)}\n[Cut here: too long]` : output));
      }
      steps.push(step);
      this.#save(agent, steps);
      if (signal.aborted) return;
      if (answer.calls.length || run.queue.length) continue;
      if (answer.cut) throw new Error(`${route.info.name} ran out of room before finishing its answer.`);
      this.#finish(agent, run, { type: 'turnEnd', report: answer.text });
      return;
    }
  }

  #finish(agent, run, event) {
    if (run.abort.signal.aborted) return;
    this.runs.delete(agent.id); // first, because the office may have something new for them
    const texts = run.queue.splice(0);
    this.office.handleEvent(agent.id, event);
    if (texts.length) this.office.handleEvent(agent.id, { type: 'undelivered', late: true, texts });
  }

  #failed(agent, run, error) {
    this.#finish(agent, run, { type: 'error', text: error.message });
  }

  async #ask(agent, run, route, { system, tools, items }) {
    const { signal } = run.abort;
    let key = null;
    let turnedAway = null; // a sign-in that has just been refused, to be renewed once
    for (let attempt = 0; ; attempt++) {
      const reader = route.wire.reader();
      const body = route.wire.body({ model: route.model, system, tools, items, effort: route.info.efforts?.[agent.effort], context: route.context });
      try {
        key = await route.auth(turnedAway);
        await post(route.url + route.wire.path, { key, body, signal, onMessage: (m) => reader.add(m) });
        const answer = reader.end();
        if (!answer) throw new ModelError('The connection dropped part-way.', { code: 'dropped' });
        const usage = answer.usage ?? { input: size(body), output: Math.ceil(reader.seen / 4) };
        run.lastInput = usage.input ?? 0;
        this.#emit(agent, run, { type: 'cost', usd: costOf(route.info, usage) });
        return answer;
      } catch (error) {
        // An answer cut short is still billed, but nobody says how much, so
        // count a careful guess: otherwise stopping agents would look free.
        if (signal.aborted || reader.seen) {
          const input = size(body);
          this.#emit(agent, run, { type: 'cost', usd: costOf(route.info, { input, cached: Math.min(input, run.lastInput), output: Math.ceil(reader.seen / 4) }) });
        }
        if (signal.aborted) return null;
        if (error.status === 401 && route.renews && !turnedAway) { turnedAway = key; continue; }
        if (attempt >= this.waits.length || !worthRetrying(error)) throw new Error(this.providers.explain(error, agent.model));
        this.#emit(agent, run, { type: 'activity', text: 'Waiting to try again' });
        await pause(Math.max(this.waits[attempt], error.retryAfter * 1000 || 0), signal);
        if (signal.aborted) return null;
      }
    }
  }

  async #use(agent, run, call, { cwd, tools }) {
    const definition = tools.find((t) => t.name === call.name);
    if (!definition) return `There is no tool called ${call.name}.`;
    const wrong = checkInput(definition, call.input);
    if (wrong) return `${wrong} Try again.`;
    this.#emit(agent, run, { type: 'activity', text: describe(call.name, call.input) });
    const office = MANAGER_ACTIONS.find((a) => a.name === call.name);
    if (office) return String(await this.office.managerRequest(agent.id, office.action, call.input) ?? 'Done.');
    if (call.name === 'run_command' && !await this.#allowed(agent, run, `Run a command:\n${call.input.command}`)) {
      return run.abort.signal.aborted ? STOPPED : 'The player said no to this. Find another way, or explain why it is needed.';
    }
    return useTool(call.name, call.input, { cwd, signal: run.abort.signal });
  }

  #allowed(agent, run, detail) {
    if (run.abort.signal.aborted) return false;
    const approvalId = randomUUID();
    return new Promise((resolve) => {
      run.approvals.set(approvalId, (allow) => { run.approvals.delete(approvalId); resolve(allow); });
      this.#emit(agent, run, { type: 'approval', approvalId, detail });
    });
  }

  // ---- memory --------------------------------------------------------------------

  #file(agent) { return join(this.chats, `${agent.id}.json`); }

  #load(agent, run) {
    let saved = null;
    try { saved = JSON.parse(readFileSync(this.#file(agent), 'utf8')); } catch { /* new, or lost */ }
    if (agent.sessionId && saved?.session === agent.sessionId) return { steps: saved.steps };
    const lost = Boolean(agent.sessionId);
    this.#emit(agent, run, { type: 'session', sessionId: `chat-${randomUUID()}` });
    return { steps: [], lost };
  }

  #save(agent, steps) {
    mkdirSync(this.chats, { recursive: true, mode: 0o700 });
    const file = this.#file(agent);
    writeFileSync(`${file}.tmp`, JSON.stringify({ session: agent.sessionId, steps }), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }
}

function worthRetrying({ status, code, retryAfter }) {
  if (/quota|balance|billing|usage_limit/i.test(code) || retryAfter > 60) return false;
  return status === 408 || status === 429 || status >= 500
    || /^(ECONNRESET|ETIMEDOUT|EAI_AGAIN|EPIPE|dropped|server_error|rate_limit_exceeded|server_is_overloaded|engine_overloaded_error|subscription_sharing_(usage|user)_unavailable)$/.test(code);
}

function pause(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

/**
 * Makes a long conversation fit. Goes well below the limit when it has to cut,
 * so it happens rarely: each cut makes the model re-read everything at full price.
 * Old tool output goes first, then whole old steps. The first brief always stays.
 */
export function shorten(steps, limit) {
  const total = () => size(steps);
  if (total() <= limit) return false;
  const target = limit * 0.6;
  const model = () => steps.filter((s) => s.kind === 'model');
  for (const step of model().slice(0, -2)) {
    if (total() <= target) return true;
    for (const item of step.items) {
      const field = item.type === 'function_call_output' ? 'output' : item.role === 'tool' ? 'content' : null;
      if (field && item[field].length > 200) item[field] = '[Old output removed to save room. Use the tool again if you need it.]';
    }
  }
  for (const step of [...model().slice(0, -2), ...steps.filter((s) => s.kind === 'user').slice(1, -1)]) {
    if (total() <= target) break;
    steps.splice(steps.indexOf(step), 1);
  }
  return true;
}
