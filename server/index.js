import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Office } from '../src/core/office.js';
import { pretendCatalogue } from '../src/core/models.js';
import { SimDriver } from '../src/core/sim-driver.js';
import { createApp } from './app.js';
import { Store } from './store.js';

const fail = (message) => { console.error(`\n${message}\n`); process.exit(1); };

const { values: args } = parseArgs({
  options: { project: { type: 'string' }, sim: { type: 'boolean', default: false }, antigravity: { type: 'boolean', default: false }, port: { type: 'string', default: '4600' }, open: { type: 'boolean', default: false } },
});
if (!args.sim && !args.project) {
  fail('Tell the office which project to work on:\n  npm start -- --project /path/to/your/project\n\nOr try it with simulated agents:\n  npm run demo');
}

const home = join(homedir(), '.agent-office');
let driver;
let models; // who can be hired
let settings;
let store;
const openStore = (dataDir) => {
  store = new Store(dataDir);
  try { store.lock(); } catch (error) { fail(error.message); }
  process.on('exit', () => store.unlock());
};
if (args.sim) {
  openStore(join(home, 'demo'));
  driver = new SimDriver();
  models = pretendCatalogue();
} else {
  const path = resolve(args.project);
  if (!existsSync(path)) fail(`${path} doesn't exist.`);
  const project = realpathSync(path);
  const dataDir = join(home, `${basename(project)}-${createHash('sha256').update(project).digest('hex').slice(0, 8)}`);
  openStore(dataDir);
  const [{ ClaudeDriver }, { AgyDriver }, { Worktrees }, { ModelDriver }, { Providers }, { Drivers }] = await Promise.all(
    ['claude-driver', 'agy-driver', 'git', 'model-driver', 'providers', 'drivers'].map((name) => import(`./${name}.js`)),
  );
  const worktrees = new Worktrees({ project, dataDir });
  const warning = await worktrees.init().catch((error) => fail(error.message));
  if (warning) console.warn(`\nNote: ${warning}`);
  // Your own CLAUDE.md, read from your checkout rather than from an agent's copy.
  const notes = join(worktrees.project, 'CLAUDE.md');
  const projectNotes = existsSync(notes) ? `Project instructions from CLAUDE.md:\n\n${readFileSync(notes, 'utf8')}` : '';
  settings = models = new Providers({ file: join(home, 'keys.json') });
  await Promise.all([models.findLocal(), models.checkAntigravity()]);
  if (args.antigravity && !models.agyReady) fail('Antigravity CLI (agy) was not found. Install it and sign in first.');
  models.refreshPlan();
  models.refreshAntigravity();
  const claude = new ClaudeDriver({ worktrees, projectNotes, setupFor: (id) => models.throughClaude(id) });
  const folderFor = (agent) => claude.folderFor(agent);
  const agy = new AgyDriver({ folderFor, models, projectNotes });
  driver = new Drivers({ claude, models: new ModelDriver({ providers: models, folderFor, dataDir, projectNotes }), agy });
}

const key = randomBytes(18).toString('base64url');
let office;
const app = createApp({
  office: () => office,
  settings,
  key,
  dist: fileURLToPath(new URL('../dist', import.meta.url)),
  info: { mode: args.sim ? 'sim' : 'real', project: args.sim ? null : basename(resolve(args.project)) },
});
if (settings) settings.onChange = (text) => { app.stateChanged(); if (text) app.toast(text); };
let saved;
try { saved = store.load(); } catch (error) { fail(error.message); }
office = new Office({
  driver,
  models,
  config: args.antigravity ? { managerModel: 'antigravity/gemini-helium', deskModel: 'antigravity/gemini-4-hydrogen' } : {},
  saved,
  onChange: () => { app.stateChanged(); store.saveSoon(() => office.serialize()); },
  onToast: app.toast,
});
const ticker = setInterval(() => office.tick(), 1000);

const port = await app.listen(Number(args.port)).catch((error) => fail(
  error.code === 'EADDRINUSE' ? `Port ${args.port} is busy. Try --port 4601.` : error.message,
));
console.log(`\nThe office is open: http://localhost:${port}/#${key}`);
console.log('Use this exact link: it holds the key to your office.');
if (args.sim) console.log('Agents are simulated. Nothing is spent.');
else {
  console.log(`Project: ${args.project}`);
  console.log(process.env.ANTHROPIC_API_KEY
    ? 'Claude agents: ANTHROPIC_API_KEY is set, so usage is charged to that key.'
    : 'Claude agents: your Claude Code login. Usage counts against your plan\'s limits.');
  console.log(`Also connected: ${models.snapshot().makers.filter((m) => m.ready && m.id !== 'claude').map((m) => m.name).join(', ') || 'nothing yet. Add ChatGPT, Kimi or local models when you hire someone'}.`);
}

if (args.open && process.platform === 'darwin') {
  spawn('open', [`http://localhost:${port}/#${key}`], { stdio: 'ignore' }).on('error', () => {});
}

let closing = false;
const shutdown = async () => {
  if (closing) process.exit(1);
  closing = true;
  console.log('\nSaving everyone and closing...');
  clearInterval(ticker);
  office.close();
  const state = office.serialize(); // taken first, so people mid-task are remembered as such
  const text = structuredClone(state);
  await (driver.closeAll?.() ?? driver.close());
  text.spentToday = office.spentToday; // stopping reports the last costs
  for (const agent of text.agents) {
    const live = office.agents.get(agent.id);
    if (live) Object.assign(agent, { spentToday: live.spentToday, spentTotal: live.spentTotal, inbox: live.inbox, sessionId: live.sessionId, sessionCost: live.sessionCost, worktree: live.worktree });
  }
  clearTimeout(store.timer);
  store.save(text);
  app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
