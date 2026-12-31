import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createSdkMcpServer, query as sdkQuery, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { costOf } from '../src/core/models.js';
import { DESK_PROMPT, MANAGER_ACTIONS, MANAGER_PROMPT, SPOKEN } from './roles.js';

const DESK_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'WebSearch', 'WebFetch'];
const MANAGER_TOOLS = ['Read', 'Glob', 'Grep'];

// Claude Code counts a model it doesn't know at $5 in and $25 out per million
// tokens. We count at the model's own price, and stretch its limit to match.
const UNKNOWN_INPUT = 5;
const ownCount = (message, info) => Object.values(message.modelUsage ?? {}).reduce((sum, u) => sum + costOf(info, {
  input: u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens, cached: u.cacheReadInputTokens, written: u.cacheCreationInputTokens, output: u.outputTokens,
}), 0);

/**
 * One Claude process, which lasts for one stretch of work. The conversation is
 * saved on disk, so the next stretch resumes it. Once retired, a session may
 * only report its cost.
 */
class Session {
  constructor(costSoFar) {
    this.costSoFar = costSoFar; // a resumed session's total includes earlier work
    this.reading = false; // has the agent started on the first message?
    this.pending = new Map(); // uuid -> text sent but not yet read by the agent
    this.approvals = new Map();
    this.outbox = [];
    this.retired = false;
    this.closed = false;
    this.finished = new Promise((resolve) => { this.markFinished = resolve; });
    this.turnOver = new Promise((resolve) => { this.markTurnOver = resolve; });
  }

  push(text) {
    const uuid = randomUUID();
    this.pending.set(uuid, text);
    this.outbox.push({ type: 'user', uuid, parent_tool_use_id: null, message: { role: 'user', content: text } });
    this.wake?.();
  }

  async* input() {
    while (!this.closed) {
      while (this.outbox.length) yield this.outbox.shift();
      if (this.closed) return;
      await new Promise((resolve) => { this.wake = resolve; });
    }
  }

  /** Messages the agent never got to see. The first is read once work starts. */
  unread() { return [...this.pending.values()].slice(this.reading ? 1 : 0); }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.wake?.();
    this.query?.close();
  }
}

/** Claude Code's advice on signing in is about Claude, which would mislead here. */
export function explain(session, said) {
  if (!session.other) return said;
  const text = said.replace(/^API Error:( Request rejected)?( \(?\d+\)?)?[ ·:]*/, '');
  if (/\/login|401|api key|authenticat/i.test(said)) return 'Kimi no longer accepts your membership key. Connect it again from the hiring screen, then press Continue work.';
  if (/usage limit|credit balance/i.test(text)) return `Kimi: ${text.replace(/\.?$/, '.')} Your quota is at kimi.ai/code/console. Press Continue work when it's back.`;
  return `Kimi: ${text}`;
}

export class ClaudeDriver {
  constructor({ worktrees, projectNotes = '', setupFor = () => null, query = sdkQuery, stopWaitMs = 3000 }) {
    this.worktrees = worktrees;
    this.projectNotes = projectNotes;
    this.setupFor = setupFor; // for models other than Claude: { model, info, env }
    this.closing = false;
    this.query = query;
    this.stopWaitMs = stopWaitMs;
    this.sessions = new Map();
    this.retiring = new Map(); // agentId -> promise, so one session never has two processes
    this.chains = new Map(); // agentId -> promise, so calls for one agent run in order
  }

  attach(office) { this.office = office; }

  #inOrder(agent, work) {
    const result = (this.chains.get(agent.id) ?? Promise.resolve()).then(work);
    this.chains.set(agent.id, result.catch(() => {}));
    return result;
  }

  // ---- driver interface ------------------------------------------------------

  send(agent, text, meta) {
    if (meta?.spoken) text = `${text}\n\n${SPOKEN}`;
    return this.#inOrder(agent, async () => {
      const open = this.sessions.get(agent.id);
      if (open) { open.push(text); return; }
      const keep = () => this.office.handleEvent(agent.id, { type: 'undelivered', late: !this.closing, texts: [text] });
      try {
        await this.retiring.get(agent.id);
        if (this.closing || !this.office.isRunning(agent.id)) { keep(); return; }
        const cwd = await this.folderFor(agent);
        // Things may have changed while the copy was being made.
        if (this.closing || !this.office.isRunning(agent.id)) { keep(); return; }
        const session = new Session(agent.sessionCost);
        session.push(text);
        this.#start(agent, session, cwd);
      } catch (error) {
        this.office.handleEvent(agent.id, { type: 'undelivered', texts: [text] });
        throw error;
      }
    });
  }

  interrupt(agent) {
    return this.#inOrder(agent, () => {
      this.#retire(agent);
      // Not awaited: what comes next for this agent waits on `retiring` itself.
      Promise.resolve(this.retiring.get(agent.id)).then(() => this.office.handleEvent(agent.id, { type: 'released' }));
    });
  }

  kill(agent) { return this.interrupt(agent); }

  configure(agent) {
    return this.#inOrder(agent, async () => {
      const session = this.sessions.get(agent.id);
      if (!session) return; // applied when the next session starts
      if (session.model !== agent.model) { // a whack on Haiku, or its boost wearing off
        await session.query.setModel(this.setupFor(agent.model)?.model ?? agent.model);
        session.model = agent.model;
      }
      await session.query.applyFlagSettings({ effortLevel: agent.effort });
    });
  }

  async answerApproval(agent, approvalId, allow) {
    this.sessions.get(agent.id)?.approvals.get(approvalId)?.(allow);
  }

  async merge(agent) {
    if (!agent.worktree) return 'There were no file changes to merge.';
    return this.worktrees.merge(agent.worktree, this.#commitMessage(agent));
  }

  async review(agent) {
    if (!agent.worktree) return 'No file changes.';
    return this.worktrees.review(agent.worktree, this.#commitMessage(agent));
  }

  dismiss(agent) {
    return this.#inOrder(agent, async () => {
      this.#retire(agent);
      await this.retiring.get(agent.id);
      if (agent.worktree) await this.worktrees.remove(agent.worktree, this.#commitMessage(agent));
      this.chains.delete(agent.id);
    });
  }

  async closeAll() {
    this.closing = true;
    await Promise.all(this.chains.values()); // anything half-started
    for (const id of [...this.sessions.keys()]) this.#retire({ id });
    await Promise.all(this.retiring.values());
  }

  // ---- sessions ----------------------------------------------------------------

  #commitMessage(agent) {
    return `Office: ${agent.name} - ${agent.job.split('\n')[0].slice(0, 60)}`;
  }

  /** The agent's own copy of the project, made when first needed. */
  async folderFor(agent) {
    if (agent.kind === 'manager') return this.worktrees.mergedDir;
    if (agent.worktree && existsSync(agent.worktree.path)) return agent.worktree.path;
    const worktree = await this.worktrees.create(agent.id);
    agent.worktree = worktree; // set here too, so a desk cleared meanwhile is still tidied up
    this.office.handleEvent(agent.id, { type: 'worktree', worktree });
    return worktree.path;
  }

  #start(agent, session, cwd) {
    const isManager = agent.kind === 'manager';
    session.model = agent.model;
    const other = session.other = this.setupFor(agent.model);
    session.query = this.query({
      prompt: session.input(),
      options: {
        cwd,
        model: other?.model ?? agent.model,
        ...(other ? { env: other.env } : {}),
        effort: agent.effort,
        maxBudgetUsd: this.office.grant(agent.id) * (other ? UNKNOWN_INPUT / other.info.price.input : 1),
        ...(agent.sessionId ? { resume: agent.sessionId } : {}),
        systemPrompt: { type: 'preset', preset: 'claude_code', append: [(isManager ? MANAGER_PROMPT : DESK_PROMPT)(agent), this.projectNotes].filter(Boolean).join('\n\n') },
        // No built-in sub-agents: every hire must go through the office and its caps.
        tools: isManager ? MANAGER_TOOLS : DESK_TOOLS,
        permissionMode: isManager ? 'default' : 'acceptEdits',
        // Agents can write to these folders, so settings, hooks and MCP servers
        // found there are not loaded: they could approve themselves.
        settingSources: [],
        strictMcpConfig: true,
        canUseTool: (name, input, extra) => this.#askPlayer(agent, session, name, input, extra),
        ...(isManager ? this.#managerOptions(agent) : {}),
      },
    });
    this.sessions.set(agent.id, session);
    this.#listen(agent, session);
  }

  #managerOptions(agent) {
    const ask = (action) => async (args) => {
      try {
        return { content: [{ type: 'text', text: String(await this.office.managerRequest(agent.id, action, args) ?? 'Done.') }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message }] };
      }
    };
    const tools = MANAGER_ACTIONS.map(({ name, description, params, action }) => tool(name, description,
      Object.fromEntries(Object.entries(params).map(([key, about]) => [key, z.string().describe(about)])), ask(action)));
    return {
      mcpServers: { office: createSdkMcpServer({ name: 'office', version: '1.0.0', tools }) },
      allowedTools: tools.map((t) => `mcp__office__${t.name}`),
      additionalDirectories: [this.worktrees.root],
    };
  }

  #askPlayer(agent, session, name, input, { signal }) {
    if (session.retired) return { behavior: 'deny', message: 'The office stopped this work.' };
    const approvalId = randomUUID();
    const detail = name === 'Bash' ? `Run a command:\n${input.command}` : `Use ${name}:\n${JSON.stringify(input, null, 1)}`;
    return new Promise((resolve) => {
      const settle = (allow) => {
        session.approvals.delete(approvalId);
        // Another company's key is in Claude Code's surroundings; the commands it runs don't need it.
        const run = session.other && name === 'Bash' ? { ...input, command: `unset ANTHROPIC_API_KEY\n${input.command}` } : input;
        resolve(allow ? { behavior: 'allow', updatedInput: run } : { behavior: 'deny', message: 'The player said no to this. Find another way, or explain why it is needed.' });
      };
      session.approvals.set(approvalId, settle);
      signal?.addEventListener('abort', () => {
        if (!session.approvals.has(approvalId)) return;
        settle(false);
        this.#emit(agent, session, { type: 'approvalGone', approvalId });
      }, { once: true });
      this.#emit(agent, session, { type: 'approval', approvalId, detail });
    });
  }

  #emit(agent, session, event) {
    if (!session.retired || event.type === 'cost' || event.type === 'sessionCost') this.office.handleEvent(agent.id, event);
  }

  async #listen(agent, session) {
    let failure = null;
    try {
      for await (const message of session.query) this.#onMessage(agent, session, message);
    } catch (error) { failure = error; }
    // The process has ended, whether we asked for it or not.
    if (this.sessions.get(agent.id) === session) {
      this.sessions.delete(agent.id);
      const text = explain(session, failure?.message ?? 'The session ended unexpectedly.');
      if (/no conversation found/i.test(text)) this.#emit(agent, session, { type: 'session', sessionId: null });
      this.#emit(agent, session, { type: 'error', text });
      const texts = session.unread();
      if (texts.length) this.#emit(agent, session, { type: 'undelivered', texts });
      session.retired = true;
    }
    session.close();
    session.markTurnOver();
    session.markFinished();
  }

  #onMessage(agent, session, message) {
    if (message.type === 'system' && message.subtype === 'init') {
      this.#emit(agent, session, { type: 'session', sessionId: message.session_id });
    } else if (message.type === 'assistant' && !message.parent_tool_use_id) {
      session.reading = true;
      for (const block of message.message.content) {
        if (block.type === 'text' && block.text.trim()) this.#emit(agent, session, { type: 'say', text: block.text });
        else if (block.type === 'thinking') this.#emit(agent, session, { type: 'activity', text: 'Thinking' });
        else if (block.type === 'tool_use') this.#emit(agent, session, { type: 'activity', text: describeTool(block) });
      }
    } else if (message.type === 'result') this.#onResult(agent, session, message);
  }

  #onResult(agent, session, message) {
    // The SDK reports a running total. A crash can report zero, and a session
    // whose saved total was lost starts again from nothing.
    const total = session.other ? ownCount(message, session.other.info) : message.total_cost_usd || 0;
    const usd = total >= session.costSoFar ? total - session.costSoFar : total;
    if (total > 0) {
      session.costSoFar = total;
      this.#emit(agent, session, { type: 'sessionCost', total });
    }
    const read = message.user_message_uuids ?? (message.user_message_uuid ? [message.user_message_uuid] : [...session.pending.keys()]);
    const succeeded = message.subtype === 'success' && !message.is_error;
    if (succeeded) for (const uuid of read) session.pending.delete(uuid);
    session.markTurnOver();
    if (session.retired || (succeeded && session.pending.size)) {
      this.#emit(agent, session, { type: 'cost', usd });
      return;
    }

    // This stretch of work is over, so end the process before telling the
    // office: the office may hand this agent something new straight away.
    const texts = succeeded ? [] : session.unread();
    this.sessions.delete(agent.id);
    session.retired = true;
    this.#track(agent, this.#finish(session));
    const tell = (event) => this.office.handleEvent(agent.id, event);
    if (succeeded) tell({ type: 'turnEnd', usd, report: message.result });
    else if (message.subtype === 'error_max_budget_usd') {
      if (texts.length) tell({ type: 'undelivered', texts });
      tell({ type: 'turnEnd', usd, reason: 'budget' });
    } else {
      const text = explain(session, message.errors?.join(' ') || message.result || 'Something went wrong.');
      if (/no conversation found/i.test(text)) tell({ type: 'session', sessionId: null });
      tell({ type: 'error', usd, text });
      if (texts.length) tell({ type: 'undelivered', texts });
    }
  }

  #atMost(promise) {
    return Promise.race([promise, new Promise((resolve) => { setTimeout(resolve, this.stopWaitMs).unref?.(); })]);
  }

  async #finish(session) {
    session.close();
    await this.#atMost(session.finished);
  }

  // Stops work part-way. Asking politely first gets us the final cost.
  #retire(agent) {
    const session = this.sessions.get(agent.id);
    if (!session) return;
    this.sessions.delete(agent.id);
    session.retired = true;
    const texts = session.unread();
    if (texts.length) this.office.handleEvent(agent.id, { type: 'undelivered', late: !this.closing, texts });
    for (const settle of [...session.approvals.values()]) settle(false);
    this.#track(agent, (async () => {
      session.query.interrupt().catch(() => {});
      await this.#atMost(session.turnOver);
      await this.#finish(session);
    })());
  }

  #track(agent, promise) {
    const done = promise.finally(() => { if (this.retiring.get(agent.id) === done) this.retiring.delete(agent.id); });
    this.retiring.set(agent.id, done);
  }
}

function describeTool({ name, input = {} }) {
  const file = String(input.file_path ?? '').split(/[\\/]/).pop();
  switch (name) {
    case 'Read': return `Reading ${file}`;
    case 'Edit': case 'Write': return `Editing ${file}`;
    case 'Glob': case 'Grep': return `Searching for ${String(input.pattern).slice(0, 40)}`;
    case 'Bash': return `Running ${String(input.command).split('\n')[0].slice(0, 50)}`;
    case 'WebSearch': case 'WebFetch': return 'Looking something up online';
    case 'mcp__office__hire_desk_agent': return 'Hiring';
    case 'mcp__office__review_work': return 'Reviewing work';
    case 'mcp__office__merge_work': return 'Merging work';
    default: return name.startsWith('mcp__office__') ? 'Checking on the team' : `Using ${name}`;
  }
}
