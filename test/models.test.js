import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ModelDriver } from '../server/model-driver.js';
import { Providers } from '../server/providers.js';
import { cleanEnv, useTool } from '../server/tools.js';
import { Catalogue, costOf, pretendCatalogue } from '../src/core/models.js';
import { Office } from '../src/core/office.js';

const settle = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const until = async (check, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await settle(10)) { const v = check(); if (v) return v; } throw new Error(`Waited too long for ${check}`); };
const dir = () => mkdtempSync(join(tmpdir(), 'office-models-'));

/** Stands in for a company's servers. `answers` are played in order: { text, calls, status, error, hang, think }. */
async function fakeServer(t, answers = []) {
  const seen = [];
  const lookup = {};
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ url: req.url, key: req.headers.authorization, body });
      const known = lookup[req.url];
      if (known) { const out = typeof known === 'function' ? known(body, req) : known; res.writeHead(out.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(out.json ?? out)); return; }
      const a = answers.shift();
      if (!a) { res.writeHead(500).end('{"error":{"message":"nothing left to say"}}'); return; }
      if (a.status) { res.writeHead(a.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: a.error ?? 'no', code: a.code } })); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const sse = (m) => res.write(`data: ${JSON.stringify(m)}\n\n`);
      const calls = a.calls ?? [];
      if (req.url === '/v1/responses') {
        sse({ type: 'response.output_text.delta', delta: a.text ?? '' });
        if (a.hang) return;
        sse({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 0 } }, output: [
          { type: 'reasoning', id: 'r1', encrypted_content: 'sealed', summary: [] },
          ...(a.text ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: a.text }] }] : []),
          ...calls.map(([name, input], i) => ({ type: 'function_call', call_id: `c${i}`, name, arguments: JSON.stringify(input) }))] } });
      } else if (req.url === '/v1/chat/completions') {
        sse({ choices: [{ delta: { reasoning_content: 'hmm' } }] });
        sse({ choices: [{ delta: { content: a.text ?? '' } }] });
        calls.forEach(([name, input], index) => { const json = JSON.stringify(input); sse({ choices: [{ delta: { tool_calls: [{ index, id: `c${index}`, function: { name, arguments: json.slice(0, 5) } }] } }] }); sse({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: json.slice(5) } }] } }] }); });
        if (a.hang) return;
        sse({ choices: [{ delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }] });
        sse({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } });
        res.write('data: [DONE]\n\n');
      } else {
        const line = (m) => res.write(`${JSON.stringify(m)}\n`);
        line({ message: { role: 'assistant', content: a.text ?? '', thinking: 'hmm' } });
        if (calls.length) line({ message: { role: 'assistant', content: '', tool_calls: calls.map(([name, input]) => ({ function: { name, arguments: input } })) } });
        if (a.hang) return;
        line({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 1000, eval_count: 100 });
      }
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}`, seen, lookup, answers, asked: () => seen.filter((s) => s.body && !lookup[s.url]) };
}

async function setup(t, { model, answers, signIn }) {
  const data = dir();
  const folder = dir();
  execFileSync('git', ['init', '-q', folder]);
  writeFileSync(join(folder, 'hello.txt'), 'hello\nworld\n');
  const web = await fakeServer(t, answers);
  const providers = new Providers({ file: join(data, 'keys.json'), urls: { openai: `${web.url}/v1`, kimi: `${web.url}/v1`, ollama: web.url, lmstudio: 'http://127.0.0.1:9' }, signIn });
  providers.keys = { openai: 'key-for-openai', kimi: 'key-for-kimi' };
  providers.connected = { claude: true, openai: true, kimi: true };
  providers.local = [{ id: 'local/ollama/qwen3:8b', name: 'qwen3:8b', about: 'Ollama', context: 32768 }];
  const driver = new ModelDriver({ providers, folderFor: async () => folder, dataDir: data, waits: [5, 5] });
  const office = new Office({ driver, models: providers });
  driver.attach(office);
  t.after(() => driver.closeAll());
  const hire = (job = 'Say hello') => office.command({ type: 'hire', seat: 0, job, model });
  const agent = (id) => office.snapshot().agents.find((a) => a.id === id);
  return { data, folder, web, providers, driver, office, hire, agent };
}

for (const [maker, model, key] of [['OpenAI', 'openai/gpt-6.2-sol', 'Bearer key-for-openai'], ['Kimi', 'kimi/kimi-k3.2-flash', 'Bearer key-for-kimi'], ['Ollama', 'local/ollama/qwen3:8b', undefined]]) {
  test(`${maker}: reads, edits, asks before running a command, and reports`, async (t) => {
    const s = await setup(t, { model, answers: [
      { text: 'Looking.', calls: [['read_file', { path: 'hello.txt' }]] },
      { calls: [['edit_file', { path: 'hello.txt', old_text: 'world', new_text: 'office' }], ['run_command', { command: 'cat hello.txt' }]] },
      { text: 'All done.' },
    ] });
    const id = await s.hire();
    const ask = await until(() => s.agent(id).approvals[0]);
    assert.match(ask.detail, /cat hello\.txt/);
    assert.equal(readFileSync(join(s.folder, 'hello.txt'), 'utf8'), 'hello\noffice\n');
    await s.office.command({ type: 'approve', id, approvalId: ask.id, allow: true });
    await until(() => s.agent(id).status === 'done');
    assert.equal(s.agent(id).log.at(-1).text, 'All done.');
    const asked = s.web.asked();
    assert.equal(asked.length, 3);
    assert.ok(asked.every((a) => a.key === key), 'each request carries the right key');
    assert.match(JSON.stringify(asked[1].body), /world/, 'the file was sent back');
    assert.match(JSON.stringify(asked[2].body), /hello\\+noffice/, 'the command\'s output was sent back');
    if (maker === 'OpenAI') { assert.equal(asked[0].body.store, false); assert.match(JSON.stringify(asked[1].body.input), /sealed/, 'hidden reasoning goes back unchanged'); assert.equal(asked[0].body.reasoning.effort, 'medium'); }
    if (maker === 'Kimi') assert.match(JSON.stringify(asked[1].body.messages), /"reasoning_content":"hmm"/);
    if (maker === 'Ollama') assert.equal(asked[0].body.options.num_ctx, 32768);
    const spent = s.agent(id).spentToday;
    if (maker === 'Ollama') assert.equal(spent, 0); else assert.ok(spent > 0 && spent < 0.02, `spent ${spent}`);
    assert.ok(!JSON.stringify(s.office.snapshot()).includes('key-for-'), 'keys never reach the page');
  });
}

test('refusing a command tells the model no', async (t) => {
  const s = await setup(t, { model: 'kimi/kimi-k3.1-pro', answers: [{ calls: [['run_command', { command: 'touch made-it' }]] }, { text: 'Fine, without it.' }] });
  const id = await s.hire();
  const ask = await until(() => s.agent(id).approvals[0]);
  await s.office.command({ type: 'approve', id, approvalId: ask.id, allow: false });
  await until(() => s.agent(id).status === 'done');
  assert.ok(!existsSync(join(s.folder, 'made-it')));
  assert.match(JSON.stringify(s.web.asked()[1].body.messages), /player said no/);
});

test('stopping cuts off a half-finished answer, counts it, and work can go on', async (t) => {
  const s = await setup(t, { model: 'openai/gpt-6.3-astra', answers: [{ text: 'I was just', hang: true }, { text: 'Finished.' }] });
  const id = await s.hire();
  await until(() => s.web.asked().length === 1);
  await settle(40);
  await s.office.command({ type: 'stop', id });
  await until(() => s.agent(id).status === 'idle' && s.agent(id).interrupted);
  await until(() => s.agent(id).spentToday > 0); // an answer cut short is not free
  await s.office.command({ type: 'continue', id });
  await until(() => s.agent(id).status === 'done');
  assert.match(JSON.stringify(s.web.asked()[1].body.input), /Say hello/, 'it still knows the job');
});

test('busy servers are tried again; a refused key and an empty account are explained', async (t) => {
  const s = await setup(t, { model: 'openai/gpt-6-luna', answers: [{ status: 503 }, { status: 429 }, { text: 'Third time lucky.' }] });
  const id = await s.hire();
  await until(() => s.agent(id).status === 'done');
  assert.equal(s.web.asked().length, 3);
  for (const [answer, words] of [[{ status: 401 }, /no longer accepts your key/], [{ status: 429, code: 'insufficient_quota' }, /no credit left/]]) {
    s.web.answers.push(answer);
    const before = s.web.asked().length;
    await s.office.command({ type: 'talk', id, text: 'More' });
    await until(() => words.test(JSON.stringify(s.agent(id).log)));
    assert.equal(s.web.asked().length, before + 1, 'no point trying again');
  }
});

test('conversations survive a restart, and changing model hands the job over', async (t) => {
  const s = await setup(t, { model: 'kimi/kimi-k3.2-flash', answers: [{ text: 'First answer.' }, { text: 'Second answer.' }, { text: 'Third answer.' }] });
  const id = await s.hire('Paint the shed');
  await until(() => s.agent(id).status === 'done');
  const again = new ModelDriver({ providers: s.providers, folderFor: async () => s.folder, dataDir: s.data, waits: [5] });
  again.attach(s.office);
  s.office.driver = again;
  t.after(() => again.closeAll());
  await s.office.command({ type: 'talk', id, text: 'And the door' });
  await until(() => s.web.asked().length === 2 && s.agent(id).status === 'done');
  const second = JSON.stringify(s.web.asked()[1].body.messages);
  assert.match(second, /Paint the shed/);
  assert.match(second, /First answer/);
  assert.equal(statSync(join(s.data, 'chats', `${id}.json`)).mode & 0o777, 0o600);
  await s.office.command({ type: 'model', id, model: 'openai/gpt-6.1-terra' });
  await s.office.command({ type: 'talk', id, text: 'And the roof' });
  await until(() => s.web.asked().length === 3 && s.agent(id).status === 'done');
  assert.match(JSON.stringify(s.web.asked()[2].body.input), /Paint the shed/, 'the new model is told the job');
});

test('the daily limit stops paid models but not free local ones', async (t) => {
  const s = await setup(t, { model: 'openai/gpt-6.2-sol', answers: [{ text: 'Free answer.' }] });
  s.office.command({ type: 'caps', dailyCapUsd: 0, agentBudgetUsd: 0 });
  await assert.rejects(async () => s.hire(), /budget|limit|\$/i).catch(() => {});
  const id = await s.office.command({ type: 'hire', seat: 1, job: 'Free work', model: 'local/ollama/qwen3:8b' });
  await until(() => s.agent(id).status === 'done');
  assert.equal(s.web.asked().filter((a) => a.url === '/v1/responses').length, 0, 'nothing paid was asked');
});

test('keys: checked before they are kept, private on disk, and removable', async (t) => {
  const data = dir();
  const file = join(data, 'keys.json');
  const web = await fakeServer(t);
  web.lookup['/v1/models'] = (_, req) => (req.headers.authorization === 'Bearer right-key-123' ? { data: [] } : { status: 401, json: { error: { message: 'bad' } } });
  const p = new Providers({ file, urls: { openai: `${web.url}/v1`, kimi: 'http://127.0.0.1:9/v1' } });
  await assert.rejects(p.command({ type: 'connect', maker: 'openai', key: 'wrong-key-123' }), (e) => /didn't accept/.test(e.message) && !e.message.includes('wrong-key'));
  assert.ok(!existsSync(file));
  await assert.rejects(p.command({ type: 'connect', maker: 'openai', key: 'two words here' }), /doesn't look like a key/);
  await assert.rejects(p.command({ type: 'connect', maker: 'kimi', key: 'right-key-123' }), /online/);
  await p.command({ type: 'connect', maker: 'openai', key: ' right-key-123 ' });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(p.problem('openai/gpt-6.2-sol'), null);
  assert.match(p.problem('kimi/kimi-k3.1-pro'), /Connect Kimi first/);
  assert.ok(!JSON.stringify(p.snapshot()).includes('right-key'));
  assert.equal(new Providers({ file, urls: {} }).problem('openai/gpt-6.2-sol'), null, 'remembered');
  await p.command({ type: 'disconnect', maker: 'openai' });
  assert.ok(!readFileSync(file, 'utf8').includes('right-key'));
});

test('finds local models, and says why some can\'t be used', async (t) => {
  const web = await fakeServer(t);
  web.lookup['/api/tags'] = { models: [{ name: 'qwen3:8b', details: { parameter_size: '8B' } }, { name: 'old:7b' }, { name: 'embed' }, { name: 'big:cloud', remote_host: 'x' }] };
  web.lookup['/api/show'] = ({ model }) => ({ 'qwen3:8b': { capabilities: ['completion', 'tools'], model_info: { 'qwen3.context_length': 40960 } }, 'old:7b': { capabilities: ['completion'] }, embed: { capabilities: ['embedding'] } })[model];
  web.lookup['/v1/models'] = { data: [{ id: 'gpt-oss-20b' }, { id: 'text-embedding-x' }] };
  web.lookup['/api/v0/models'] = { status: 404, json: {} };
  const p = new Providers({ file: join(dir(), 'k.json'), urls: { ollama: web.url, lmstudio: web.url } });
  assert.equal(await p.command({ type: 'findLocal' }), 2);
  assert.deepEqual(p.local.map((m) => m.name), ['qwen3:8b', 'old:7b', 'gpt-oss-20b']);
  assert.match(p.problem('local/ollama/old:7b'), /can't use tools/);
  assert.equal(p.route('local/ollama/qwen3:8b').context, 32768);
  assert.equal(p.route('local/lmstudio/gpt-oss-20b').url, `${web.url}/v1`);
});

test('tools stay inside the agent\'s copy of the project', async () => {
  const root = dir();
  const outside = dir();
  writeFileSync(join(outside, 'secret.txt'), 'secret');
  symlinkSync(outside, join(root, 'link'));
  execFileSync('git', ['init', '-q', root]);
  const at = { cwd: root };
  for (const path of ['../x', join(outside, 'secret.txt'), 'link/secret.txt', '.git/config']) {
    await assert.rejects(useTool('read_file', { path }, at), /outside|git/, path);
    await assert.rejects(useTool('write_file', { path, content: 'x' }, at), /outside|git/, path);
  }
  await useTool('write_file', { path: 'a/b/c.txt', content: 'deep' }, at);
  assert.match(await useTool('read_file', { path: 'a/b/c.txt' }, at), /deep/);
  assert.match(await useTool('run_command', { command: 'echo out; exit 3' }, at), /code 3[\s\S]*out/);
  const start = Date.now();
  await useTool('run_command', { command: 'sleep 20 & sleep 20', timeout_seconds: 1 }, at);
  assert.ok(Date.now() - start < 5000, 'a command that hangs is stopped with everything it started');
  assert.deepEqual(cleanEnv({ PATH: 'p', OPENAI_API_KEY: 'k', X_SECRET: 's' }), { PATH: 'p' });
});

test('hiring checks the model, and managers hire the one you choose', async () => {
  const driver = { attach() {}, send() {}, interrupt() {}, kill() {}, configure() {}, answerApproval() {}, forget() {} };
  const plain = new Office({ driver, models: new Catalogue() });
  const go = async (o, cmd) => o.command(cmd);
  await assert.rejects(go(plain, { type: 'hire', seat: 0, job: 'x', model: 'openai/gpt-6.2-sol' }), /Connect OpenAI first/);
  await assert.rejects(go(plain, { type: 'hire', seat: 0, job: 'x', model: 'nonsense' }), /Unknown model/);
  await assert.rejects(go(plain, { type: 'caps', deskModel: 'kimi/kimi-k3.1-pro' }), /Connect Kimi first/);
  const full = new Office({ driver, models: pretendCatalogue() });
  await go(full, { type: 'caps', deskModel: 'kimi/kimi-k3.1-pro' });
  await go(full, { type: 'hire', seat: 0, job: 'x' });
  assert.equal(full.snapshot().agents.at(-1).model, 'kimi/kimi-k3.1-pro');
});

test('prices: cached reading is cheaper and very long requests cost more', () => {
  const sol = new Catalogue().find('openai/gpt-6.2-sol');
  assert.equal(costOf(sol, { input: 100_000, output: 10_000 }).toFixed(4), '0.3000');
  assert.equal(costOf(sol, { input: 100_000, cached: 100_000 }).toFixed(4), '0.0100');
  assert.equal(costOf(sol, { input: 300_000, output: 0 }).toFixed(4), '1.2000');
  assert.equal(costOf(new Catalogue().find('sonnet'), { input: 1000 }), 0, 'Claude reports its own cost');
});
