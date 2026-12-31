import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isBrief } from '../src/core/sim-driver.js';
import { MANAGER_NAMES } from '../src/core/config.js';
import { Office } from '../src/core/office.js';

const settle = () => new Promise((r) => setTimeout(r, 5));

function setup(options = {}) {
  const calls = [];
  const record = (name, value) => (agent, ...args) => { calls.push([name, agent.id, ...args]); return Promise.resolve(value); };
  const driver = {
    attach() {}, send: record('send'), interrupt: record('interrupt'), kill: record('kill'), configure: record('configure'),
    answerApproval: record('answerApproval'), merge: record('merge', 'Merged.'), review: record('review', 'diff'), dismiss: record('dismiss'),
  };
  const clock = { now: new Date(2026, 0, 5, 12).getTime() };
  const toasts = [];
  const office = new Office({ driver, now: () => clock.now, onToast: (t) => toasts.push(t), ...options });
  const [boss, boss2] = office.snapshot().agents;
  const names = (name) => calls.filter((c) => c[0] === name);
  return { office, calls, names, clock, toasts, boss, boss2, driver };
}

test('opens with four managers and no desk agents', () => {
  const { office } = setup();
  const { agents } = office.snapshot();
  assert.deepEqual(agents.map((a) => [a.kind, a.model, a.status]), Array(4).fill(['manager', 'opus', 'idle']));
});

test('hiring starts work and stops at the desk cap, for managers too', async () => {
  const { office, boss, names } = setup();
  for (let i = 0; i < 6; i++) office.hire({ job: `job ${i}`, bossId: 'you' });
  await settle();
  assert.equal(names('send').length, 6);
  assert.throws(() => office.hire({ job: 'one more', bossId: 'you' }), /desks are taken/);
  await assert.rejects(office.managerRequest(boss.id, 'hire', { job: 'sneaky' }), /desks are taken/);
});

test('two whacks boost thinking, the third knocks out', async () => {
  const { office, boss, names } = setup();
  office.attack('bat', [boss.id]);
  assert.equal(office.agent(boss.id).effort, 'high');
  office.attack('bat', [boss.id]);
  assert.equal(office.agent(boss.id).effort, 'xhigh');
  assert.equal(office.agent(boss.id).model, 'opus');
  office.attack('bat', [boss.id]);
  assert.equal(office.agent(boss.id).status, 'down');
  await settle();
  assert.equal(names('kill').length, 1);
});

test('only Haiku moves up a model, and the boost wears off with the damage', () => {
  const { office, clock } = setup();
  const a = office.hire({ job: 'x', bossId: 'you', model: 'haiku' });
  const b = office.hire({ job: 'y', bossId: 'you' });
  office.attack('bat', [a.id]);
  office.attack('bat', [b.id]);
  assert.deepEqual([a.model, b.model], ['sonnet', 'sonnet']);
  clock.now += 5 * 60 * 1000;
  office.tick();
  assert.deepEqual([a.model, a.effort, a.hits], ['haiku', 'medium', 0]);
});

test('the hammer hits several, the bat and gun only one', () => {
  const { office } = setup();
  const ids = office.snapshot().agents.map((a) => a.id);
  office.attack('gun', ids);
  assert.equal(office.snapshot().agents.filter((a) => a.status === 'down').length, 1);
  office.attack('hammer', ids.slice(0, 3));
  assert.equal(office.snapshot().agents.filter((a) => a.status === 'down').length, 3);
  assert.throws(() => office.attack('constructor', ids), /Unknown weapon/);
});

test('a team waits when its manager goes down and resumes on revival', async () => {
  const { office, boss, names } = setup();
  await office.managerRequest(boss.id, 'hire', { job: 'build it' });
  const [member] = office.team(boss.id);
  office.handleEvent(member.id, { type: 'session', sessionId: 's' });
  office.attack('gun', [boss.id]);
  assert.equal(member.status, 'waiting');
  await settle();
  assert.equal(names('interrupt').length, 1);
  office.revive(boss.id);
  assert.equal(member.status, 'working');
  await settle();
  assert.match(names('send').at(-1)[2], /Continue where you left off/);
});

test('a waiting agent resumes under a new manager, or when you brief them', () => {
  const { office, boss, boss2 } = setup();
  const a = office.hire({ job: 'a', bossId: boss.id });
  const b = office.hire({ job: 'b', bossId: boss.id });
  office.attack('gun', [boss.id]);
  assert.throws(() => office.assign(a.id, boss.id), /knocked out/);
  office.assign(a.id, boss2.id);
  office.talk(b.id, 'Work for me now please');
  assert.deepEqual([a.status, a.bossId, b.status, b.bossId], ['working', boss2.id, 'working', 'you']);
});

test('an agent revived while its manager is down still waits', () => {
  const { office, boss } = setup();
  const a = office.hire({ job: 'a', bossId: boss.id });
  office.attack('gun', [a.id]);
  office.attack('gun', [boss.id]);
  office.revive(a.id);
  assert.equal(a.status, 'waiting');
});

test('a manager can only act on their own team', async () => {
  const { office, boss, boss2 } = setup();
  const a = office.hire({ job: 'a', bossId: boss.id });
  await assert.rejects(office.managerRequest(boss2.id, 'stop', { id: a.id }), /not on your team/);
  await assert.rejects(office.managerRequest(a.id, 'hire', { job: 'x' }), /Not a manager/);
  await assert.rejects(office.managerRequest(boss.id, 'dismiss', { id: a.id }), /isn't merged/);
});

test('finished work goes to the manager, who merges it', async () => {
  const { office, boss, names } = setup();
  const a = office.hire({ job: 'a', bossId: boss.id });
  await assert.rejects(office.managerRequest(boss.id, 'merge', { id: a.id }), /still working/);
  office.handleEvent(a.id, { type: 'turnEnd', report: 'All done' });
  assert.equal(a.status, 'done');
  await settle();
  assert.equal(names('send').at(-1)[1], boss.id);
  assert.match(names('send').at(-1)[2], /All done/);
  await office.managerRequest(boss.id, 'merge', { id: a.id });
  assert.equal(a.merged, true);
});

test('an agent over budget stops and resumes when the budget is raised', async () => {
  const { office, names } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  office.handleEvent(a.id, { type: 'cost', usd: 2 });
  assert.equal(a.status, 'broke');
  assert.throws(() => office.talk(a.id, 'keep going'), /budget/);
  await settle();
  assert.equal(names('interrupt').length, 1);
  office.setCaps({ agentBudgetUsd: 3 });
  assert.equal(a.status, 'working');
});

test('the office cap pauses everyone, and a new day starts fresh', () => {
  const { office, clock, boss } = setup({ config: { agentBudgetUsd: 100 } });
  const a = office.hire({ job: 'a', bossId: 'you' });
  office.handleEvent(a.id, { type: 'cost', usd: 10 });
  assert.equal(office.paused, true);
  assert.equal(a.status, 'paused');
  assert.throws(() => office.talk(boss.id, 'hello there'), /Raise the cap/);
  assert.throws(() => office.hire({ job: 'b', bossId: 'you' }), /Raise the cap/);
  clock.now += 24 * 3600 * 1000;
  office.tick();
  assert.deepEqual([office.paused, office.spentToday, a.status], [false, 0, 'working']);
});

test('costs that arrive after a knockout still count', () => {
  const { office, boss } = setup();
  office.attack('gun', [boss.id]);
  office.handleEvent(boss.id, { type: 'cost', usd: 0.5 });
  office.handleEvent(boss.id, { type: 'say', text: 'ghost' });
  assert.equal(office.spentToday, 0.5);
  assert.ok(!office.agent(boss.id).log.some((l) => l.text === 'ghost'));
});

test('approvals hold the agent until answered, once', async () => {
  const { office, names } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  office.handleEvent(a.id, { type: 'approval', approvalId: 'p1', detail: 'Run: npm test' });
  assert.equal(a.status, 'approval');
  office.answerApproval(a.id, 'p1', true);
  assert.equal(a.status, 'working');
  assert.throws(() => office.answerApproval(a.id, 'p1', true), /no longer open/);
  await settle();
  assert.deepEqual(names('answerApproval'), [['answerApproval', a.id, 'p1', true]]);
});

test('closing and reopening puts everyone back at their desk without spending', async () => {
  const first = setup();
  const a = first.office.hire({ job: 'a', bossId: first.boss.id });
  first.office.handleEvent(a.id, { type: 'session', sessionId: 's1' });
  first.office.handleEvent(a.id, { type: 'cost', usd: 1 });
  const saved = JSON.parse(JSON.stringify(first.office.serialize()));
  const second = setup({ saved });
  const again = second.office.agent(a.id);
  assert.deepEqual([again.status, again.interrupted, again.sessionId, second.office.spentToday], ['idle', true, 's1', 1]);
  await settle();
  assert.equal(second.calls.length, 0);
  second.office.continue(a.id);
  assert.equal(again.status, 'working');
});

test('a failed start is shown on the agent', async () => {
  const { office, driver } = setup();
  driver.send = () => Promise.reject(new Error('Not logged in'));
  const a = office.hire({ job: 'a', bossId: 'you' });
  await settle();
  assert.equal(a.status, 'idle');
  assert.match(a.log.at(-1).text, /Not logged in/);
});

test('money is set aside before work starts, so the office cap holds', () => {
  const { office } = setup({ config: { dailyCapUsd: 1.2 } });
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((job) => office.hire({ job, bossId: 'you' }));
  const granted = [a, b, c, d].map((x) => Math.round(x.reserved * 100) / 100);
  assert.deepEqual(granted, [0.5, 0.5, 0.2, 0]);
  assert.equal(d.status, 'paused');
  office.handleEvent(a.id, { type: 'turnEnd', usd: 0.1 });
  assert.equal(d.status, 'working');
});

test('the turn that crosses a cap still counts as finished', () => {
  const { office, boss } = setup();
  const a = office.hire({ job: 'a', bossId: boss.id });
  office.handleEvent(a.id, { type: 'turnEnd', usd: 2.5, report: 'Done' });
  assert.equal(a.status, 'done');
  assert.equal(office.agent(boss.id).status, 'working');
});

test('using up a slice carries on until the agent is out of budget', () => {
  const { office } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  office.handleEvent(a.id, { type: 'session', sessionId: 's' });
  for (let i = 0; i < 3; i++) {
    office.handleEvent(a.id, { type: 'turnEnd', usd: 0.5, reason: 'budget' });
    assert.equal(a.status, 'working');
  }
  office.handleEvent(a.id, { type: 'turnEnd', usd: 0.5, reason: 'budget' });
  assert.equal(a.status, 'broke');
});

test('reopening on a new day leaves nobody stuck', () => {
  const first = setup({ config: { agentBudgetUsd: 100 } });
  const a = first.office.hire({ job: 'a', bossId: 'you' });
  first.office.handleEvent(a.id, { type: 'cost', usd: 10 });
  assert.equal(a.status, 'paused');
  const later = first.clock.now + 24 * 3600 * 1000;
  const second = setup({ saved: JSON.parse(JSON.stringify(first.office.serialize())), now: () => later });
  const again = second.office.agent(a.id);
  assert.deepEqual([again.status, again.interrupted, second.office.paused], ['idle', true, false]);
  second.office.continue(a.id);
  assert.equal(again.status, 'working');
});

test('an agent whose session never started is told its job again', async () => {
  const { office, names } = setup();
  const a = office.hire({ job: 'the whole brief', bossId: 'you' });
  office.attack('gun', [a.id]);
  office.revive(a.id);
  await settle();
  assert.equal(names('send').at(-1)[2], 'the whole brief');
});

test('a late undelivered message is passed on, not stranded', async () => {
  const { office, names } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  office.handleEvent(a.id, { type: 'undelivered', late: true, texts: ['older note'] });
  await settle();
  assert.equal(names('send').at(-1)[2], 'older note');
  assert.equal(a.inbox.length, 0);
});

test('nobody can be given work while their merge is running', async () => {
  const { office, driver } = setup();
  const a = office.hire({ job: 'a', bossId: 'you' });
  await assert.rejects(office.merge(a.id), /still working/);
  office.handleEvent(a.id, { type: 'turnEnd', report: 'ok' });
  let finish;
  driver.merge = () => new Promise((r) => { finish = r; });
  const merging = office.merge(a.id);
  assert.throws(() => office.talk(a.id, 'more work'), /being merged/);
  finish('Merged.');
  await merging;
  office.talk(a.id, 'more work');
  assert.deepEqual([a.status, a.merged], ['working', false]);
});

test('finished work survives its manager going down and goes to the next boss', async () => {
  const { office, boss, boss2, names } = setup();
  const a = office.hire({ job: 'a', bossId: boss.id });
  office.handleEvent(a.id, { type: 'turnEnd', report: 'the report' });
  office.attack('gun', [boss.id]);
  assert.equal(a.status, 'done');
  office.assign(a.id, boss2.id);
  await settle();
  assert.equal(names('send').at(-1)[1], boss2.id);
  assert.match(names('send').at(-1)[2], /the report/);
});

test('pretend managers act on short briefs but not on small talk', () => {
  assert.deepEqual(['Build a login page', 'Fix the header', 'How is it going?', 'hello there team', 'ok'].map(isBrief), [true, true, false, false, false]);
});

test('an office saved under an old manager name opens with the current one', () => {
  const saved = JSON.parse(JSON.stringify(setup().office.serialize()));
  saved.agents.find((a) => a.kind === 'manager' && a.seat === 1).name = 'Old name';
  const names = [...setup({ saved }).office.agents.values()].filter((a) => a.kind === 'manager').map((a) => a.name);
  assert.deepEqual(names, MANAGER_NAMES);
});

test('something said out loud reaches the agent marked as spoken, and is logged as you said it', async () => {
  const { office, driver } = setup();
  const boss = [...office.agents.values()][0];
  const sent = [];
  driver.send = (agent, text, meta) => { sent.push([text, meta.spoken]); };
  await office.command({ type: 'talk', id: boss.id, text: 'how are we doing', spoken: true });
  await settle();
  assert.deepEqual(sent, [['how are we doing', true]]);
  assert.equal(boss.log.at(-1).text, 'how are we doing');
});
