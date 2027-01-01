import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { AgyDriver, describeAgyTool, explainAgyError } from '../server/agy-driver.js';
import { Drivers } from '../server/drivers.js';
import { parseAgyModels } from '../server/providers.js';
import { Catalogue } from '../src/core/models.js';
import { Office } from '../src/core/office.js';

const settle = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const until = async (check, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await settle(10)) {
    const v = check();
    if (v) return v;
  }
  throw new Error(`Waited too long for ${check}`);
};

function fakeAcp(onMessage) {
  const procs = [];
  const spawnProc = (bin, args, opts) => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const proc = Object.assign(new EventEmitter(), {
      stdin, stdout, stderr, bin, args, opts, exitCode: null, signalCode: null,
      kill(sig = 'SIGTERM') {
        if (proc.exitCode !== null) return;
        proc.signalCode = sig;
        proc.exitCode = 0;
        stdout.end();
        stderr.end();
        proc.emit('exit', 0, sig);
      },
    });
    const send = (obj) => { if (!stdout.writableEnded) stdout.write(`${JSON.stringify(obj)}\n`); };
    let buf = '';
    stdin.setEncoding('utf8').on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        onMessage(JSON.parse(line), send, proc);
      }
    });
    procs.push({ proc, send });
    return proc;
  };
  return { spawnProc, procs };
}

test('parseAgyModels extracts unique base models without effort suffixes', () => {
  const out = [
    'gemini-helium-high        Gemini Helium (High)',
    'gemini-helium-low         Gemini Helium (Low)',
    'gemini-4-hydrogen-medium  Gemini Hydrogen (Medium)',
    'gemini-4-hydrogen-xhigh   Gemini Hydrogen (XHigh)',
  ].join('\n');
  assert.deepEqual(parseAgyModels(out), [
    { slug: 'gemini-helium', name: 'Gemini Helium' },
    { slug: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' },
  ]);
  const cat = new Catalogue({ connected: { antigravity: true }, agyModels: [{ slug: 'gemini-helium', name: 'Gemini Helium' }] });
  assert.equal(cat.problem('antigravity/gemini-helium'), null);
  assert.match(cat.problem('antigravity/gemini-4-neon'), /doesn't include/);
  const off = new Catalogue();
  assert.match(off.problem('antigravity/gemini-helium'), /Install and sign in to Antigravity/);
});

test('AgyDriver runs ACP lifecycle, approvals, boosts, and session resume', async (t) => {
  const models = new Catalogue({ connected: { antigravity: true } });
  const rpcLog = [];
  const configLog = [];
  let permCounter = 1;
  let resumeCalled = false;

  const { spawnProc } = fakeAcp((msg, send) => {
    rpcLog.push(msg);
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
    } else if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'agy-sess-1' } });
    } else if (msg.method === 'session/resume') {
      resumeCalled = true;
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId } });
    } else if (msg.method === 'session/set_config_option') {
      configLog.push(msg.params);
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    } else if (msg.method === 'session/prompt') {
      const promptText = msg.params.prompt[0].text;
      if (promptText.includes('Build it')) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '...' } } } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working on it.' } } } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'tool_call', name: 'run_command', args: { CommandLine: 'npm test' }, status: 'in_progress' } } });
        send({
          jsonrpc: '2.0', id: `perm-${permCounter++}`, method: 'session/request_permission',
          params: {
            sessionId: msg.params.sessionId,
            toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
            options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
          },
        });
        // Wait for permission response matched by id below
        msg._promptId = msg.id;
        send._pendingPrompt = msg;
      } else {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Resumed and done.' } } } });
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 1000, cachedReadTokens: 0, outputTokens: 100 } } });
      }
    } else if (msg.result?.outcome) {
      const promptMsg = send._pendingPrompt;
      if (promptMsg) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: promptMsg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Finished tests.' } } } });
        send({ jsonrpc: '2.0', id: promptMsg._promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 10_000, cachedReadTokens: 2000, outputTokens: 200 } } });
      }
    }
  });

  const agy = new AgyDriver({ folderFor: async () => '/tmp/wt', models, spawnProc });
  const office = new Office({ driver: agy, models });
  t.after(() => agy.closeAll());

  const id = await office.command({ type: 'hire', seat: 0, job: 'Build it', model: 'antigravity/gemini-4-hydrogen' });
  const ask = await until(() => office.snapshot().agents.find((a) => a.id === id).approvals[0]);
  assert.match(ask.detail, /npm test/);

  // Whacking with bat raises effort live via session/set_config_option
  await office.command({ type: 'attack', weapon: 'bat', ids: [id] });
  await until(() => configLog.some((c) => c.configId === 'thought_level' && c.value === 'high'));

  await office.command({ type: 'approve', id, approvalId: ask.id, allow: true });
  await until(() => office.snapshot().agents.find((a) => a.id === id).status === 'done');

  const agent = office.snapshot().agents.find((a) => a.id === id);
  assert.equal(agent.sessionId, 'agy-sess-1');
  assert.equal(agent.report, 'Finished tests.');
  assert.ok(agent.spentToday > 0);
  assert.equal(configLog.find((c) => c.configId === 'mode')?.value, 'accept-edits');

  // Talking again resumes the same ACP sessionId
  await office.command({ type: 'talk', id, text: 'Follow up' });
  await until(() => office.snapshot().agents.find((a) => a.id === id).status === 'done');
  assert.equal(resumeCalled, true);
});

test('AgyDriver exposes manager MCP bridge and auto-approves office tools', async (t) => {
  const models = new Catalogue({ connected: { antigravity: true } });
  let seenMcpEnv = null;
  let autoApproved = null;

  const { spawnProc } = fakeAcp((msg, send) => {
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
    else if (msg.method === 'session/new') {
      seenMcpEnv = Object.fromEntries((msg.params.mcpServers[0]?.env ?? []).map((e) => [e.name, e.value]));
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'mgr-sess-1' } });
    } else if (msg.method === 'session/set_config_option') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    } else if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0', id: 'perm-mgr', method: 'session/request_permission',
        params: {
          sessionId: msg.params.sessionId,
          toolCall: { name: 'call_mcp_tool', args: { ServerName: 'office', ToolName: 'list_team' } },
          options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
        },
      });
      send._promptId = msg.id;
    } else if (msg.id === 'perm-mgr') {
      autoApproved = msg.result?.outcome?.optionId;
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'mgr-sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Team checked.' } } } });
      send({ jsonrpc: '2.0', id: send._promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 500, outputTokens: 20 } } });
    }
  });

  const agy = new AgyDriver({ folderFor: async () => '/tmp/merged', models, spawnProc });
  const office = new Office({ driver: agy, models, config: { managerModel: 'antigravity/gemini-helium' } });
  t.after(() => agy.closeAll());

  const [boss] = office.snapshot().agents;
  await office.command({ type: 'talk', id: boss.id, text: 'Check team' });
  await until(() => office.snapshot().agents[0].status === 'idle' && seenMcpEnv !== null);
  assert.equal(autoApproved, 'allow');

  // Verify local HTTP bridge rejects unauthorized calls and executes authorized managerRequest
  const bad = await fetch(`${seenMcpEnv.OFFICE_MCP_URL}/tool/team`, { method: 'POST', headers: { 'x-office-token': 'wrong' }, body: '{}' });
  assert.equal(bad.status, 403);
  const ok = await fetch(`${seenMcpEnv.OFFICE_MCP_URL}/tool/team`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-office-token': seenMcpEnv.OFFICE_MCP_TOKEN },
    body: JSON.stringify({ managerId: seenMcpEnv.OFFICE_AGENT_ID, args: {} }),
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.match(body.result, /Free desks: 6/);
});

test('Drivers routes antigravity models to AgyDriver and helpers format cleanly', () => {
  const calls = [];
  const stub = (name) => ({ attach() {}, send: (a) => calls.push([name, a.id]), closeAll: async () => {} });
  const drivers = new Drivers({ claude: stub('claude'), models: stub('models'), agy: stub('agy') });
  drivers.send({ id: '1', model: 'sonnet' });
  drivers.send({ id: '2', model: 'openai/gpt-6.2-sol' });
  drivers.send({ id: '3', model: 'antigravity/gemini-helium' });
  assert.deepEqual(calls, [['claude', '1'], ['models', '2'], ['agy', '3']]);
  assert.match(explainAgyError('spawn agy ENOENT'), /not found/);
  assert.match(explainAgyError('429 RESOURCE_EXHAUSTED'), /quota or rate limit/);
  assert.equal(describeAgyTool({ name: 'view_file', args: { AbsolutePath: '/a/b/app.js' } }), 'Reading app.js');
  assert.equal(describeAgyTool({ name: 'mcp__office__hire_desk_agent' }), 'Hiring');
  assert.equal(describeAgyTool({ name: 'call_mcp_tool', args: { ServerName: 'office', ToolName: 'merge_work' } }), 'Merging work');
});
