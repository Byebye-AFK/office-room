import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { costOf } from '../src/core/models.js';
import { DESK_PROMPT, MANAGER_ACTIONS, MANAGER_PROMPT, SPOKEN } from './roles.js';

const BRIDGE_PATH = fileURLToPath(new URL('./agy-mcp-bridge.js', import.meta.url));
const MANAGER_TOOL_NAMES = new Set(MANAGER_ACTIONS.map((a) => a.name));

const modelSlug = (id) => String(id).replace(/^antigravity\//, '');

/** Extracts the logical tool name, unwrapping Antigravity's `call_mcp_tool` envelope for office tools. */
const resolvedToolName = (toolCall) => {
  const name = String(toolCall?.name ?? '').replace(/^mcp__office__/, '');
  if (name === 'call_mcp_tool') {
    const args = toolCall?.args ?? toolCall?.rawInput ?? {};
    if (args.ServerName === 'office' && args.ToolName) return String(args.ToolName);
  }
  return name;
};

class AcpSession {
  constructor(agent, costSoFar) {
    this.agent = agent;
    this.costSoFar = costSoFar;
    this.reading = false;
    this.pending = new Map();
    this.outbox = [];
    this.approvals = new Map();
    this.inflight = new Map();
    this.nextRpcId = 1;
    this.retired = false;
    this.closed = false;
    this.sessionId = null;
    this.textBuffer = '';
    this.lastSay = '';
    this.finished = new Promise((resolve) => { this.markFinished = resolve; });
    this.turnOver = new Promise((resolve) => { this.markTurnOver = resolve; });
  }

  push(text) {
    const uuid = randomUUID();
    this.pending.set(uuid, text);
    this.outbox.push({ uuid, text });
    this.wake?.();
  }

  unread() {
    return [...this.pending.values()].slice(this.reading ? 1 : 0);
  }

  nextPrompt() {
    return new Promise((resolve) => {
      if (this.outbox.length) { resolve(this.outbox.shift()); return; }
      if (this.closed || this.retired) { resolve(null); return; }
      this.wake = () => {
        this.wake = null;
        if (this.outbox.length) resolve(this.outbox.shift());
        else resolve(null);
      };
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.wake?.();
    for (const { reject } of this.inflight.values()) reject(new Error('Session closed.'));
    this.inflight.clear();
    if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) {
      try { this.proc.stdin.end(); } catch { /* ignore */ }
      this.proc.kill('SIGTERM');
    }
  }
}

/**
 * Runs agents through the local Antigravity CLI (`agy acp --stdio`) using the
 * Agent Client Protocol. Supports session resume, live model & effort updates,
 * manager MCP tools, and interactive tool permission prompts.
 */
export class AgyDriver {
  constructor({ folderFor, models, projectNotes = '', agyBin = 'agy', spawnProc = spawn, stopWaitMs = 3000 }) {
    this.folderFor = folderFor;
    this.models = models;
    this.projectNotes = projectNotes;
    this.agyBin = agyBin;
    this.spawnProc = spawnProc;
    this.stopWaitMs = stopWaitMs;
    this.closing = false;
    this.sessions = new Map();
    this.retiring = new Map();
    this.chains = new Map();
    this.bridge = null;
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
      if (open && !open.retired) { open.push(text); return; }
      const keep = () => this.office.handleEvent(agent.id, { type: 'undelivered', late: !this.closing, texts: [text] });
      try {
        await this.retiring.get(agent.id);
        if (this.closing || !this.office.isRunning(agent.id)) { keep(); return; }
        const cwd = await this.folderFor(agent);
        if (this.closing || !this.office.isRunning(agent.id)) { keep(); return; }
        const session = new AcpSession(agent, agent.sessionCost);
        session.push(text);
        this.sessions.set(agent.id, session);
        this.#run(agent, session, cwd);
      } catch (error) {
        this.office.handleEvent(agent.id, { type: 'undelivered', texts: [text] });
        throw error;
      }
    });
  }

  interrupt(agent) {
    return this.#inOrder(agent, () => {
      this.#retire(agent);
      Promise.resolve(this.retiring.get(agent.id)).then(() => this.office.handleEvent(agent.id, { type: 'released' }));
    });
  }

  kill(agent) { return this.interrupt(agent); }

  configure(agent) {
    return this.#inOrder(agent, async () => {
      const session = this.sessions.get(agent.id);
      if (!session || session.retired || !session.sessionId) return;
      if (session.model !== agent.model) {
        await this.#rpc(session, 'session/set_config_option', { sessionId: session.sessionId, configId: 'model', value: modelSlug(agent.model) }).catch(() => {});
        session.model = agent.model;
      }
      await this.#rpc(session, 'session/set_config_option', { sessionId: session.sessionId, configId: 'thought_level', value: agent.effort }).catch(() => {});
    });
  }

  async answerApproval(agent, approvalId, allow) {
    this.sessions.get(agent.id)?.approvals.get(approvalId)?.(allow);
  }

  async closeAll() {
    this.closing = true;
    await Promise.all(this.chains.values());
    for (const id of [...this.sessions.keys()]) this.#retire({ id });
    await Promise.all(this.retiring.values());
    if (this.bridge) {
      this.bridge.server.closeAllConnections?.();
      this.bridge.server.close();
      this.bridge = null;
    }
  }

  // ---- local MCP bridge for managers -----------------------------------------

  async #ensureBridge() {
    if (this.bridge) return this.bridge;
    const token = randomBytes(24).toString('hex');
    const server = createServer((req, res) => {
      const given = String(req.headers['x-office-token'] ?? '');
      const [a, b] = [Buffer.from(given), Buffer.from(token)];
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Forbidden' }));
        return;
      }
      const match = req.url?.match(/^\/tool\/([a-z_]+)$/);
      if (req.method !== 'POST' || !match) {
        res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Not found' }));
        return;
      }
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', async () => {
        try {
          const { managerId, args } = JSON.parse(raw || '{}');
          const result = await this.office.managerRequest(managerId, match[1], args);
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ result }));
        } catch (error) {
          res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: error.message }));
        }
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    this.bridge = { server, url: `http://127.0.0.1:${server.address().port}`, token };
    return this.bridge;
  }

  // ---- ACP session lifecycle -------------------------------------------------

  #emit(agent, session, event) {
    if (!session.retired || event.type === 'cost' || event.type === 'sessionCost') this.office.handleEvent(agent.id, event);
  }

  #rpc(session, method, params) {
    return new Promise((resolve, reject) => {
      if (session.closed) { reject(new Error('Session closed.')); return; }
      const id = session.nextRpcId++;
      session.inflight.set(id, { resolve, reject });
      try {
        session.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch (error) {
        session.inflight.delete(id);
        reject(error);
      }
    });
  }

  #replyRpc(session, id, result) {
    if (session.closed) return;
    try { session.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`); } catch { /* ignore */ }
  }

  async #run(agent, session, cwd) {
    const isManager = agent.kind === 'manager';
    const mcpServers = [];
    if (isManager) {
      const bridge = await this.#ensureBridge();
      mcpServers.push({
        name: 'office',
        command: process.execPath,
        args: [BRIDGE_PATH],
        env: [
          { name: 'OFFICE_MCP_URL', value: bridge.url },
          { name: 'OFFICE_MCP_TOKEN', value: bridge.token },
          { name: 'OFFICE_AGENT_ID', value: agent.id },
        ],
      });
    }
    const append = [
      (isManager ? MANAGER_PROMPT : DESK_PROMPT)(agent),
      isManager ? '' : 'Stay inside your own worktree folder; paths should be relative to it.',
      this.projectNotes,
    ].filter(Boolean).join('\n\n');

    let stderr = '';
    const proc = this.spawnProc(this.agyBin, ['acp', '--stdio'], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });
    session.proc = proc;

    let buffer = '';
    proc.stdout.setEncoding('utf8').on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        this.#onRpcMessage(agent, session, msg);
      }
    });
    proc.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    const exited = new Promise((resolve) => { proc.once('exit', (code, signal) => resolve({ code, signal })); });
    proc.once('error', (error) => {
      for (const { reject } of session.inflight.values()) reject(error);
      session.inflight.clear();
    });

    let failure = null;
    try {
      await this.#rpc(session, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = { antigravity: { systemPrompt: { append } } };
      let started;
      if (agent.sessionId) {
        try {
          started = await this.#rpc(session, 'session/resume', { sessionId: agent.sessionId, cwd, mcpServers, _meta: meta });
        } catch {
          this.#emit(agent, session, { type: 'session', sessionId: null });
          started = await this.#rpc(session, 'session/new', { cwd, mcpServers, _meta: meta });
        }
      } else {
        started = await this.#rpc(session, 'session/new', { cwd, mcpServers, _meta: meta });
      }
      session.sessionId = started.sessionId;
      session.model = agent.model;
      this.#emit(agent, session, { type: 'session', sessionId: session.sessionId });

      await this.#rpc(session, 'session/set_config_option', { sessionId: session.sessionId, configId: 'model', value: modelSlug(agent.model) });
      await this.#rpc(session, 'session/set_config_option', { sessionId: session.sessionId, configId: 'thought_level', value: agent.effort });
      await this.#rpc(session, 'session/set_config_option', { sessionId: session.sessionId, configId: 'mode', value: isManager ? 'default' : 'accept-edits' });

      while (!session.retired && !session.closed) {
        const next = await session.nextPrompt();
        if (!next || session.retired || session.closed) break;
        session.reading = true;
        session.textBuffer = '';
        session.lastSay = '';
        const res = await this.#rpc(session, 'session/prompt', {
          sessionId: session.sessionId,
          prompt: [{ type: 'text', text: next.text }],
        });
        this.#flushSay(agent, session);
        session.pending.delete(next.uuid);
        session.markTurnOver();

        const usd = this.#costFor(agent.model, res?.usage);
        if (usd > 0) {
          session.costSoFar += usd;
          this.#emit(agent, session, { type: 'sessionCost', total: session.costSoFar });
        }
        if (session.retired) {
          if (usd > 0) this.#emit(agent, session, { type: 'cost', usd });
          break;
        }
        if (session.outbox.length) {
          if (usd > 0) this.#emit(agent, session, { type: 'cost', usd });
          if (this.office.grant(agent.id) <= 0) {
            const texts = session.unread();
            this.#retireCleanly(agent, session);
            if (texts.length) this.office.handleEvent(agent.id, { type: 'undelivered', texts });
            this.office.handleEvent(agent.id, { type: 'turnEnd', usd: 0, reason: 'budget' });
            break;
          }
          continue;
        }
        this.#retireCleanly(agent, session);
        const report = session.lastSay || '';
        this.office.handleEvent(agent.id, { type: 'turnEnd', usd, report });
        break;
      }
    } catch (error) {
      failure = error;
    }

    if (this.sessions.get(agent.id) === session) {
      this.sessions.delete(agent.id);
      const raw = failure?.message || stderr.trim() || 'The Antigravity session ended unexpectedly.';
      const text = explainAgyError(raw);
      if (/not found|unknown session|conversation.*not found/i.test(text)) this.#emit(agent, session, { type: 'session', sessionId: null });
      this.#emit(agent, session, { type: 'error', text });
      const texts = session.unread();
      if (texts.length) this.#emit(agent, session, { type: 'undelivered', texts });
      session.retired = true;
    }
    session.close();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 500).unref?.())]);
    session.markTurnOver();
    session.markFinished();
  }

  #retireCleanly(agent, session) {
    if (this.sessions.get(agent.id) === session) this.sessions.delete(agent.id);
    session.retired = true;
    this.#track(agent, this.#finish(session));
  }

  #costFor(modelId, usage) {
    if (!usage) return 0;
    const info = this.models.find(modelId);
    const cached = usage.cachedReadTokens ?? 0;
    const written = usage.cachedWriteTokens ?? 0;
    const input = (usage.inputTokens ?? 0) + cached + written;
    const output = usage.outputTokens ?? 0;
    return costOf(info, { input, cached, written, output });
  }

  #flushSay(agent, session) {
    const text = session.textBuffer.trim();
    session.textBuffer = '';
    if (!text) return;
    session.lastSay = text;
    this.#emit(agent, session, { type: 'say', text });
  }

  #onRpcMessage(agent, session, msg) {
    if (msg.id != null && !msg.method) {
      const pending = session.inflight.get(msg.id);
      if (!pending) return;
      session.inflight.delete(msg.id);
      if (msg.error) pending.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
      else pending.resolve(msg.result);
      return;
    }

    if (msg.method === 'session/update') {
      const update = msg.params?.update;
      if (!update) return;
      switch (update.sessionUpdate) {
        case 'agent_thought_chunk':
          this.#emit(agent, session, { type: 'activity', text: 'Thinking' });
          break;
        case 'agent_message_chunk':
          if (update.content?.type === 'text' && update.content.text) session.textBuffer += update.content.text;
          break;
        case 'tool_call':
        case 'tool_call_update':
          this.#flushSay(agent, session);
          if (update.status === 'in_progress' || update.status === 'pending') {
            this.#emit(agent, session, { type: 'activity', text: describeAgyTool(update) });
          }
          break;
      }
      return;
    }

    if (msg.method === 'session/request_permission') {
      this.#handlePermission(agent, session, msg);
    }
  }

  #handlePermission(agent, session, msg) {
    const options = msg.params?.options ?? [];
    const allowOpt = options.find((o) => o.kind === 'allow_once') ?? options[0];
    const denyOpt = options.find((o) => o.kind === 'reject_once') ?? options.at(-1);
    const toolCall = msg.params?.toolCall ?? {};
    const name = resolvedToolName(toolCall);

    if (session.retired) {
      this.#replyRpc(session, msg.id, { outcome: { outcome: 'selected', optionId: denyOpt?.optionId ?? 'deny' } });
      return;
    }
    if (agent.kind === 'manager' && MANAGER_TOOL_NAMES.has(name)) {
      this.#replyRpc(session, msg.id, { outcome: { outcome: 'selected', optionId: allowOpt?.optionId ?? 'allow' } });
      return;
    }

    const args = toolCall.args ?? toolCall.rawInput ?? {};
    const detail = name === 'run_command'
      ? `Run a command:\n${args.CommandLine ?? args.command ?? toolCall.title ?? ''}`
      : `Use ${name || 'tool'}:\n${JSON.stringify(args, null, 1)}`;
    const approvalId = randomUUID();
    session.approvals.set(approvalId, (allow) => {
      session.approvals.delete(approvalId);
      const picked = allow ? allowOpt : denyOpt;
      this.#replyRpc(session, msg.id, { outcome: { outcome: 'selected', optionId: picked?.optionId ?? (allow ? 'allow' : 'deny') } });
    });
    this.#emit(agent, session, { type: 'approval', approvalId, detail });
  }

  #atMost(promise) {
    return Promise.race([promise, new Promise((resolve) => { setTimeout(resolve, this.stopWaitMs).unref?.(); })]);
  }

  async #finish(session) {
    session.close();
    await this.#atMost(session.finished);
  }

  #retire(agent) {
    const session = this.sessions.get(agent.id);
    if (!session) return;
    this.sessions.delete(agent.id);
    session.retired = true;
    const texts = session.unread();
    if (texts.length) this.office.handleEvent(agent.id, { type: 'undelivered', late: !this.closing, texts });
    for (const settle of [...session.approvals.values()]) settle(false);
    this.#track(agent, (async () => {
      if (session.sessionId) this.#rpc(session, 'session/cancel', { sessionId: session.sessionId }).catch(() => {});
      await this.#atMost(session.turnOver);
      await this.#finish(session);
    })());
  }

  #track(agent, promise) {
    const done = promise.finally(() => { if (this.retiring.get(agent.id) === done) this.retiring.delete(agent.id); });
    this.retiring.set(agent.id, done);
  }
}

export function explainAgyError(said) {
  const text = String(said ?? '');
  if (/ENOENT|spawn agy/i.test(text)) return 'Antigravity CLI (agy) was not found. Install it and sign in, then press Continue work.';
  if (/authentication required|not logged in|oauth|401|unauthenticated/i.test(text)) return 'Antigravity sign-in is missing or expired. Run "agy" in your terminal to sign in, then press Continue work.';
  if (/quota|rate.?limit|429|resource_exhausted/i.test(text)) return 'Antigravity quota or rate limit reached. Check "agy usage", then press Continue work.';
  return `Antigravity: ${text}`;
}

export function describeAgyTool(update) {
  const name = resolvedToolName(update);
  const args = update.args ?? update.rawInput ?? {};
  const file = String(args.AbsolutePath ?? args.TargetFile ?? args.path ?? args.file_path ?? '').split(/[\\/]/).pop();
  switch (name) {
    case 'view_file': case 'read_file': return file ? `Reading ${file}` : 'Reading a file';
    case 'write_to_file': case 'replace_file_content': case 'multi_replace_file_content': case 'edit_file': case 'write_file':
      return file ? `Editing ${file}` : 'Editing a file';
    case 'grep_search': case 'find_by_name': case 'list_dir': case 'search_files':
      return `Searching for ${String(args.Query ?? args.Pattern ?? args.pattern ?? '').slice(0, 40) || 'files'}`;
    case 'run_command':
      return `Running ${String(args.CommandLine ?? args.command ?? update.title ?? '').split('\n')[0].slice(0, 50)}`;
    case 'hire_desk_agent': return 'Hiring';
    case 'review_work': return 'Reviewing work';
    case 'merge_work': return 'Merging work';
    default: return MANAGER_TOOL_NAMES.has(name) ? 'Checking on the team' : name ? `Using ${name}` : 'Working';
  }
}
