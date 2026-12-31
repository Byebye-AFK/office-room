import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClaudeDriver } from '../server/claude-driver.js';
import { Office } from '../src/core/office.js';

const settle = (ms = 15) => new Promise((r) => setTimeout(r, ms));

// Stands in for the SDK: records options and lets a test play Claude's side.
function fakeSdk() {
  const sessions = [];
  const query = ({ prompt, options }) => {
    const s = { options, received: [], calls: [], out: [], closed: false, total: 0 };
    sessions.push(s);
    const wake = () => s.wake?.();
    s.emit = (m) => { s.out.push(m); wake(); };
    s.result = (extra = {}) => { s.total += extra.cost ?? 0.1; s.emit({ type: 'result', subtype: 'success', is_error: false, result: 'report', total_cost_usd: s.total, user_message_uuids: s.received.map((m) => m.uuid), ...extra }); };
    (async () => { for await (const m of prompt) s.received.push(m); })();
    const q = (async function* () {
      yield { type: 'system', subtype: 'init', session_id: options.resume ?? `session-${sessions.length}` };
      while (!s.closed) {
        while (s.out.length) yield s.out.shift();
        if (!s.closed) await new Promise((r) => { s.wake = r; });
      }
    })();
    q.interrupt = async () => { s.calls.push('interrupt'); s.result({ subtype: 'error_during_execution', is_error: true, errors: ['interrupted'] }); };
    q.close = () => { s.calls.push('close'); s.closed = true; wake(); };
    q.setModel = async (m) => { s.calls.push(['model', m]); };
    q.applyFlagSettings = async (f) => { s.calls.push(['flags', f]); };
    return q;
  };
  return { query, sessions };
}

function setup() {
  const sdk = fakeSdk();
  let copies = 0;
  const worktrees = {
    mergedDir: '/tmp', root: '/tmp',
    create: async () => { copies++; return { path: '/tmp', branch: `office/${copies}` }; },
    merge: async () => 'Merged.', review: async () => 'diff', remove: async () => {},
  };
  const driver = new ClaudeDriver({ worktrees, query: sdk.query, stopWaitMs: 200 });
  const office = new Office({ driver });
  return { office, driver, worktrees, sessions: sdk.sessions, boss: office.snapshot().agents[0], copies: () => copies };
}

test('a hire gets its own copy, budget and no sub-agent tool', async () => {
  const { office, sessions, copies } = setup();
  const a = office.hire({ job: 'do it', bossId: 'you' });
  await settle();
  const { options, received } = sessions[0];
  assert.equal(copies(), 1);
  assert.equal(received[0].message.content, 'do it');
  assert.deepEqual([options.model, options.effort, options.maxBudgetUsd], ['sonnet', 'medium', 0.5]);
  assert.ok(!options.tools.includes('Agent') && !options.tools.includes('Task'));
  assert.equal(a.sessionId, 'session-1');
  sessions[0].result();
  await settle();
  assert.deepEqual([a.status, a.spentToday], ['done', 0.1]);
});

test('words said out loud come with a note to answer briefly', async () => {
  const { query, sessions } = fakeSdk();
  const driver = new ClaudeDriver({ query, worktrees: { mergedDir: '/tmp', root: '/tmp' } });
  const office = new Office({ driver });
  const [boss] = office.snapshot().agents;
  await office.command({ type: 'talk', id: boss.id, text: 'how is it going', spoken: true });
  await settle();
  await office.command({ type: 'talk', id: boss.id, text: 'typed this one' });
  await settle();
  const [spoken, typed] = sessions[0].received.map((m) => m.message.content);
  assert.match(spoken, /^how is it going\n\n\(The player said this out loud/);
  assert.equal(typed, 'typed this one');
  sessions[0].result();
});

test('managers cannot edit files, only use office tools', async () => {
  const { office, sessions, boss } = setup();
  office.talk(boss.id, 'Build a login page');
  await settle();
  const { options } = sessions[0];
  assert.deepEqual(options.tools, ['Read', 'Glob', 'Grep']);
  assert.ok(options.allowedTools.includes('mcp__office__hire_desk_agent'));
});

test('a knockout stops the process, counts its cost, and revival resumes the same session', async () => {
  const { office, sessions } = setup();
  const a = office.hire({ job: 'do it', bossId: 'you' });
  await settle();
  office.attack('gun', [a.id]);
  await settle();
  assert.deepEqual(sessions[0].calls, ['interrupt', 'close']);
  assert.equal(a.status, 'down');
  assert.equal(office.spentToday, 0.1);
  office.revive(a.id);
  await settle();
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1].options.resume, 'session-1');
  assert.match(sessions[1].received[0].message.content, /Continue where you left off/);
  assert.equal(a.status, 'working');
});

test('reviving immediately never runs two processes on one session', async () => {
  const { office, sessions } = setup();
  const a = office.hire({ job: 'do it', bossId: 'you' });
  await settle();
  office.attack('gun', [a.id]);
  office.revive(a.id);
  await settle(40);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].closed, true);
  assert.equal(a.status, 'working');
});

test('knocking out one agent leaves the others running', async () => {
  const { office, sessions } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  const b = office.hire({ job: 'b', bossId: 'you' });
  await settle();
  office.attack('gun', [a.id]);
  await settle();
  assert.deepEqual([sessions[0].closed, sessions[1].closed, b.status], [true, false, 'working']);
});

test('a whack changes the running session', async () => {
  const { office, sessions } = setup();
  const a = office.hire({ job: 'a', bossId: 'you', model: 'haiku' });
  await settle();
  office.attack('bat', [a.id]);
  await settle();
  assert.deepEqual(sessions[0].calls, [['model', 'sonnet'], ['flags', { effortLevel: 'high' }]]);
});

test('a message sent mid-task keeps the agent working until it is read', async () => {
  const { office, sessions } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  await settle();
  office.talk(a.id, 'also do this');
  await settle();
  sessions[0].result({ user_message_uuids: [sessions[0].received[0].uuid] });
  await settle();
  assert.equal(a.status, 'working');
  sessions[0].result();
  await settle();
  assert.equal(a.status, 'done');
});

test('unread messages survive a knockout', async () => {
  const { office, sessions } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  await settle();
  office.talk(a.id, 'also do this');
  await settle();
  office.attack('gun', [a.id]);
  await settle();
  office.revive(a.id);
  await settle();
  assert.match(sessions[1].received[0].message.content, /also do this/);
});

test('a resumed session is only charged for new work', async () => {
  const { office, sessions } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  await settle();
  sessions[0].result({ cost: 0.3 });
  await settle();
  office.talk(a.id, 'one more thing');
  await settle();
  assert.equal(sessions[1].options.resume, 'session-1');
  sessions[1].total = 0.3; // the SDK carries the saved total forward
  sessions[1].result({ cost: 0.1 });
  await settle();
  assert.ok(Math.abs(a.spentToday - 0.4) < 1e-9);
});

test('clearing a desk while its copy is being made is safe', async () => {
  const { office, worktrees, sessions } = setup();
  const removed = [];
  worktrees.create = async () => { await settle(20); return { path: '/tmp', branch: 'office/late' }; };
  worktrees.remove = async (w) => { removed.push(w.branch); };
  const a = office.hire({ job: 'a', bossId: 'you' });
  await settle(5);
  await office.dismiss(a.id);
  await settle(30);
  assert.deepEqual([sessions.length, removed], [0, ['office/late']]);
});

test('a job survives a failed start', async () => {
  const { office, worktrees, sessions } = setup();
  const create = worktrees.create;
  worktrees.create = async () => { throw new Error('disk full'); };
  const a = office.hire({ job: 'the job', bossId: 'you' });
  await settle();
  assert.equal(a.status, 'idle');
  worktrees.create = create;
  office.continue(a.id);
  await settle();
  assert.equal(sessions[0].received[0].message.content, 'the job');
});

test('agents cannot load settings from folders they can write to', async () => {
  const { office, sessions } = setup();
  office.hire({ job: 'a', bossId: 'you' });
  await settle();
  assert.deepEqual([sessions[0].options.settingSources, sessions[0].options.strictMcpConfig], [[], true]);
});

test('closing waits for every process to stop', async () => {
  const { office, driver, sessions } = setup();
  office.hire({ job: 'a', bossId: 'you' });
  office.hire({ job: 'b', bossId: 'you' });
  await settle();
  await driver.closeAll();
  assert.deepEqual(sessions.map((s) => s.closed), [true, true]);
  // Nobody had started reading, so both jobs are kept for next time.
  assert.deepEqual(office.serialize().agents.filter((a) => a.kind === 'desk').map((a) => a.inbox), [['a'], ['b']]);
});

test('hitting the SDK budget marks the agent broke', async () => {
  const { office, sessions } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  await settle();
  sessions[0].result({ subtype: 'error_max_budget_usd', is_error: true, cost: 2.05 });
  await settle();
  assert.equal(a.status, 'broke');
  office.setCaps({ agentBudgetUsd: 4 });
  await settle();
  assert.equal(sessions[1].options.resume, 'session-1');
});

test('permission requests reach the player and a knockout refuses them', async () => {
  const { office, sessions } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  await settle();
  const { canUseTool } = sessions[0].options;
  const first = canUseTool('Bash', { command: 'npm test' }, {});
  await settle();
  assert.match(a.approvals[0].detail, /npm test/);
  await office.command({ type: 'approve', id: a.id, approvalId: a.approvals[0].id, allow: true });
  assert.equal((await first).behavior, 'allow');
  const second = canUseTool('Bash', { command: 'rm -rf x' }, {});
  await settle();
  office.attack('gun', [a.id]);
  assert.equal((await second).behavior, 'deny');
});
