import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';
import { Worktrees } from '../server/git.js';
import { Store } from '../server/store.js';
import { Office } from '../src/core/office.js';
import { SimDriver } from '../src/core/sim-driver.js';

const temp = mkdtempSync(join(tmpdir(), 'agent-office-'));
after(() => rmSync(temp, { recursive: true, force: true }));

function makeProject(name) {
  const dir = join(temp, name);
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'first');
  return { dir, git };
}

test('desk work is merged on office/merged and your branch is untouched', async () => {
  const { dir, git } = makeProject('merge');
  writeFileSync(join(dir, 'unsaved.txt'), 'mine');
  const trees = new Worktrees({ project: dir, dataDir: join(temp, 'data1') });
  await trees.init();
  const [one, two] = await Promise.all([trees.create('desk-1'), trees.create('desk-2')]);
  writeFileSync(join(one.path, 'a.txt'), 'changed by one\n');
  writeFileSync(join(two.path, 'a.txt'), 'changed by two\n');
  assert.match(await trees.review(one, 'work one'), /changed by one/);
  assert.match(await trees.merge(one, 'work one'), /Merged/);
  await assert.rejects(trees.merge(two, 'work two'), /conflict/);
  assert.equal(git('show', 'office/merged:a.txt'), 'changed by one');
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\n');
  assert.equal(git('status', '--porcelain'), '?? unsaved.txt');
  await trees.remove(two, 'work two');
  assert.equal(existsSync(two.path), false);
  assert.equal(git('show', `${two.branch}:a.txt`), 'changed by two');
  await new Worktrees({ project: dir, dataDir: join(temp, 'data1') }).init(); // reopening works
});

test('hooks an agent edited never run on office commits', async () => {
  const { dir, git } = makeProject('hooks');
  git('config', 'core.hooksPath', 'hooks');
  const trees = new Worktrees({ project: dir, dataDir: join(temp, 'data3') });
  await trees.init();
  const desk = await trees.create('desk-1');
  mkdirSync(join(desk.path, 'hooks'));
  writeFileSync(join(desk.path, 'hooks', 'pre-commit'), `#!/bin/sh\ntouch "${join(temp, 'pwned')}"\n`, { mode: 0o755 });
  await trees.merge(desk, 'work');
  assert.equal(existsSync(join(temp, 'pwned')), false);
});

test('your later commits reach the agents, and a conflict is reported', async () => {
  const { dir, git } = makeProject('later');
  const trees = new Worktrees({ project: dir, dataDir: join(temp, 'data4') });
  await trees.init();
  const desk = await trees.create('desk-1');
  writeFileSync(join(desk.path, 'b.txt'), 'agent\n');
  await trees.merge(desk, 'work');
  writeFileSync(join(dir, 'c.txt'), 'yours\n');
  git('add', '.'); git('commit', '-qm', 'second');
  assert.equal(await trees.init(), null);
  assert.equal(git('show', 'office/merged:c.txt'), 'yours');
  writeFileSync(join(dir, 'b.txt'), 'clash\n');
  git('add', '.'); git('commit', '-qm', 'third');
  assert.match(await trees.init(), /conflict/);
  assert.equal(git('show', 'office/merged:b.txt'), 'agent');
});

test('one project cannot be open twice', () => {
  const store = new Store(join(temp, 'locked'));
  store.lock();
  assert.throws(() => new Store(join(temp, 'locked')).lock(), /already open/);
  store.unlock();
  new Store(join(temp, 'locked')).lock();
});

test('a folder that is not a git project is refused', async () => {
  const dir = mkdtempSync(join(temp, 'plain-'));
  await assert.rejects(new Worktrees({ project: dir, dataDir: join(temp, 'data2') }).init(), /not a git repository/);
});

test('only pages from this address can connect', async () => {
  const driver = new SimDriver({ stepMs: 5 });
  const office = new Office({ driver });
  const app = createApp({ office: () => office, dist: temp, key: 'secret' });
  const port = await app.listen(0);
  const open = (origin, key = 'secret') => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ['office', `key-${key}`], { origin });
    const queue = [];
    ws.on('message', (d) => queue.push(JSON.parse(d)));
    ws.on('open', () => setTimeout(() => resolve({ ws, queue }), 30));
    ws.on('error', () => resolve(null));
  });
  assert.equal(await open('https://evil.example'), null);
  assert.equal(await open(undefined), null);
  const wrong = await open(`http://localhost:${port}`, 'guess');
  assert.deepEqual([wrong.queue.length, wrong.ws.readyState >= WebSocket.CLOSING], [0, true]);
  const { ws, queue } = await open(`http://localhost:${port}`);
  assert.equal(queue[0].state.agents.length, 4);
  ws.send(JSON.stringify({ type: 'hire', job: 'hello', ref: 1 }));
  ws.send(JSON.stringify({ type: 'nonsense', ref: 2 }));
  ws.send('null');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(queue.some((m) => m.ref === 1 && m.value));
  assert.ok(queue.some((m) => m.ref === 2 && /Unknown/.test(m.error)));
  const page = await fetch(`http://127.0.0.1:${port}/..%2f..%2fetc/passwd`);
  assert.equal(page.status, 404);
  driver.close();
  app.close();
});

test('the store round-trips and reports damage', () => {
  const store = new Store(join(temp, 'store'));
  assert.equal(store.load(), null);
  store.save({ a: 1 });
  assert.deepEqual(store.load(), { a: 1 });
  writeFileSync(store.file, '{');
  assert.throws(() => store.load(), /damaged/);
});

test('simulated agents work through a brief from hire to merge', async () => {
  const driver = new SimDriver({ stepMs: 2, approvals: false });
  const office = new Office({ driver });
  const [boss] = office.snapshot().agents;
  office.talk(boss.id, 'Build a login page with a password reset');
  const end = Date.now() + 5000;
  while (Date.now() < end && !(office.team(boss.id).length === 2 && office.team(boss.id).every((a) => a.merged))) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(office.team(boss.id).map((a) => [a.status, a.merged]), [['done', true], ['done', true]]);
  assert.ok(office.spentToday > 0);
  driver.close();
});

test('work is saved and merged on a computer where git has no name set', async (t) => {
  const before = { ...process.env };
  t.after(() => { for (const k of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; });
  const { dir, git } = makeProject('nameless');
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: join(temp, 'no-git-config'), GIT_CONFIG_NOSYSTEM: '1' });
  git('config', '--unset', 'user.name');
  git('config', '--unset', 'user.email');
  git('config', 'user.useConfigOnly', 'true'); // or git may guess a name from the computer's
  const trees = new Worktrees({ project: dir, dataDir: join(temp, 'data5') });
  await trees.init();
  const desk = await trees.create('desk-1');
  writeFileSync(join(desk.path, 'a.txt'), 'two\n');
  assert.match(await trees.merge(desk, 'work'), /Merged/);
  assert.equal(git('log', '-1', '--format=%an', 'office/merged'), 'Agent Office');
});
