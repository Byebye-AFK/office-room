// Working on a ChatGPT plan or a Kimi membership instead of an API key.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { ClaudeDriver, explain } from '../server/claude-driver.js';
import { ModelDriver } from '../server/model-driver.js';
import { Providers } from '../server/providers.js';
import { makerOf, pretendCatalogue } from '../src/core/models.js';
import { Office } from '../src/core/office.js';

const settle = (ms = 15) => new Promise((r) => { setTimeout(r, ms); });
const until = async (check, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await settle(10)) { const v = check(); if (v) return v; } throw new Error(`Waited too long for ${check}`); };
const dir = () => mkdtempSync(join(tmpdir(), 'office-plans-'));
const { privateKey, publicKey } = await generateKeyPair('RS256');
const { privateKey: wrongKey } = await generateKeyPair('RS256');

/** Stands in for OpenAI: signing in, tokens, models and answers. */
async function fakeOpenAI(t) {
  const it = { requests: [], tokenCalls: [], revoked: [], scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct', sub: 'user-1', key: privateKey, access: new Set(), refresh: null, n: 0, answers: [], codes: new Map() };
  const jwk = { ...await exportJWK(publicKey), kid: 'k1', alg: 'RS256' };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', async () => {
      const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      const bearer = req.headers.authorization?.slice(7);
      if (req.url === '/.well-known/jwks.json') return json(200, { keys: [jwk] });
      if (req.url === '/.well-known/openid-configuration') return json(200, { revocation_endpoint: `${it.url}/revoke` });
      if (req.url === '/revoke') { it.revoked.push(new URLSearchParams(raw).get('token')); return res.writeHead(200).end(); }
      if (req.url === '/api/accounts/oauth/token') {
        const form = Object.fromEntries(new URLSearchParams(raw));
        it.tokenCalls.push(form);
        await settle(30);
        let nonce;
        if (form.grant_type === 'authorization_code') { nonce = it.codes.get(form.code); } else if (form.refresh_token !== it.refresh) return json(400, { error: 'invalid_grant' });
        const access = `access-${++it.n}`;
        it.access = new Set([access]);
        it.refresh = `refresh-${it.n}`;
        const id_token = await new SignJWT({ nonce, email: 'player@example.com' }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(it.url).setAudience(form.client_id).setSubject(it.sub).setExpirationTime('1h').sign(it.key);
        return json(200, { access_token: access, refresh_token: it.refresh, id_token, expires_in: 3600, scope: it.scope });
      }
      if (req.url === '/v1/models') return it.access.has(bearer) ? json(200, { models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' }, { slug: 'gpt-new', display_name: 'GPT New', visibility: 'list' }, { slug: 'secret', visibility: 'hide' }] }) : json(401, {});
      it.requests.push({ bearer, agent: req.headers['user-agent'], body: JSON.parse(raw) });
      if (!it.access.has(bearer)) return json(401, { detail: 'not accepted' });
      const a = it.answers.shift() ?? { text: 'Done.' };
      if (a.status) return json(a.status, { error: { code: a.code, message: 'no' } });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const output = [...(a.text ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: a.text }] }] : []), ...(a.call ? [{ type: 'function_call', namespace: 'office', call_id: 'c1', name: a.call[0], arguments: JSON.stringify(a.call[1]) }] : [])];
      return res.end(`data: ${JSON.stringify(a.failed ? { type: 'response.failed', response: { error: { code: a.failed, message: 'no' } } } : { type: 'response.completed', response: { status: 'completed', output, usage: { input_tokens: 1000, output_tokens: 100 } } })}\n\n`);
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  it.url = `http://127.0.0.1:${server.address().port}`;
  return it;
}

async function setup(t) {
  const web = await fakeOpenAI(t);
  const data = dir();
  const file = join(data, 'keys.json');
  const told = [];
  const open = () => {
    const p = new Providers({ file, urls: { openai: `${web.url}/v1`, ollama: 'http://127.0.0.1:9', lmstudio: 'http://127.0.0.1:9' }, signIn: { issuer: web.url } });
    p.onChange = (text) => { if (text) told.push(text); };
    t.after(() => p.chatgpt.cancel());
    return p;
  };
  const saved = () => JSON.parse(readFileSync(file, 'utf8'))['openai-plan'];
  /** Plays the browser: "allows" the request and goes back to the office's listener. */
  const allow = async (address, change = {}) => {
    const asked = new URL(address).searchParams;
    const code = `code-${Math.random()}`;
    web.codes.set(code, change.nonce ?? asked.get('nonce'));
    const back = new URL(asked.get('redirect_uri'));
    back.search = new URLSearchParams({ code, state: asked.get('state'), ...(asked.get('client_id') === 'dynamic_agent_client' ? { client_id: 'oaiapp_mine' } : {}), ...change.query });
    return fetch(back);
  };
  return { web, data, file, told, open, saved, allow, p: open() };
}

test('ChatGPT: signs in the documented way and keeps the tokens to itself', async (t) => {
  const s = await setup(t);
  assert.match(s.p.problem('openai-plan/gpt-6.2-sol'), /Sign in to ChatGPT/);
  const address = await s.p.command({ type: 'signIn' });
  const asked = new URL(address).searchParams;
  assert.equal(new URL(address).pathname, '/api/accounts/authorize');
  assert.equal(asked.get('client_id'), 'dynamic_agent_client');
  assert.equal(asked.get('agent_name_hint'), 'Agent Office');
  assert.match(asked.get('ext_agent_host_id'), /^urn:uuid:[0-9a-f-]{36}$/);
  assert.match(asked.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.equal(asked.get('code_challenge_method'), 'S256');
  assert.equal((await s.allow(address)).status, 200);
  const [form] = s.web.tokenCalls;
  assert.equal(form.client_id, 'oaiapp_mine');
  assert.equal(form.redirect_uri, asked.get('redirect_uri'));
  assert.ok(form.code_verifier.length >= 43);
  assert.match(s.told.at(-1), /Signed in/);
  assert.equal(statSync(s.file).mode & 0o777, 0o600);
  const seen = s.p.snapshot();
  assert.equal(seen.makers.find((m) => m.id === 'openai-plan').welcome, true, 'explained once');
  await s.p.command({ type: 'welcomed' });
  await s.p.command({ type: 'disconnect', maker: 'openai-plan' });
  await s.allow(await s.p.command({ type: 'signIn' }));
  assert.equal(s.p.about('openai-plan').welcome, false, 'and never again');
  assert.ok(!/access-|refresh-|oaiapp|eyJ/.test(JSON.stringify(seen)), 'nothing secret reaches the page');
  assert.equal(seen.makers.find((m) => m.id === 'openai-plan').account, 'player@example.com');
  assert.deepEqual(s.p.list().filter((m) => m.maker === 'openai-plan').map((m) => m.name), ['GPT-6.2 Sol', 'GPT New'], 'the plan\'s own list');
  assert.match(s.p.problem('openai/gpt-6.2-sol'), /Connect OpenAI first/, 'a plan is not an API key');
  assert.match(s.p.problem('openai-plan/gpt-6.3-astra'), /doesn't include/);
});

test('ChatGPT: answers that aren\'t right are never used', async (t) => {
  const s = await setup(t);
  const attempt = async (change, prepare) => { prepare?.(); return s.allow(await s.p.command({ type: 'signIn' }), change); };
  assert.equal((await attempt({ query: { state: 'guess' } })).status, 400);
  assert.equal(s.web.tokenCalls.length, 0, 'a wrong state gets nowhere');
  await attempt({ nonce: 'other' });
  assert.match(s.told.at(-1), /couldn't be verified/);
  await attempt({}, () => { s.web.key = wrongKey; });
  assert.match(s.told.at(-1), /couldn't be verified/);
  s.web.key = privateKey;
  await attempt({ query: { error: 'access_denied' } });
  assert.match(s.told.at(-1), /permission/);
  await attempt({}, () => { s.web.scope = 'openid profile email'; });
  assert.match(s.told.at(-1), /permission/);
  assert.ok(!s.p.chatgpt.ready);
  assert.equal(s.saved().access, undefined);
  s.web.scope += ' chatgpt.tokens.use.direct';
  const again = new URL(await s.p.command({ type: 'signIn' }));
  assert.equal(again.searchParams.get('client_id'), 'oaiapp_mine', 'the same registration is used again');
  assert.equal(again.searchParams.get('prompt'), 'consent');
  await s.allow(again.href);
  assert.ok(s.p.chatgpt.ready);
});

test('ChatGPT: signing out tells OpenAI, and another account needs a fresh start', async (t) => {
  const s = await setup(t);
  await s.allow(await s.p.command({ type: 'signIn' }));
  const { host } = s.saved();
  await s.p.command({ type: 'disconnect', maker: 'openai-plan' });
  assert.deepEqual(s.web.revoked, ['refresh-1']);
  assert.deepEqual(s.saved(), { host, client: 'oaiapp_mine', subject: 'user-1' });
  s.web.sub = 'user-2';
  await s.allow(await s.p.command({ type: 'signIn' }));
  assert.match(s.told.at(-1), /different ChatGPT account/);
  const fresh = await s.p.command({ type: 'signIn', fresh: true });
  assert.equal(new URL(fresh).searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(new URL(fresh).searchParams.get('ext_agent_host_id'), host, 'still the same computer');
  await s.allow(fresh);
  assert.ok(s.p.chatgpt.ready);
});

test('ChatGPT: two open offices renew a sign-in once, and a dead one says so', async (t) => {
  const s = await setup(t);
  await s.allow(await s.p.command({ type: 'signIn' }));
  const other = s.open();
  const expire = () => { const keys = JSON.parse(readFileSync(s.file, 'utf8')); keys['openai-plan'].expires = 0; writeFileSync(s.file, JSON.stringify(keys)); };
  expire();
  const tokens = await Promise.all([s.p.chatgpt.token(), s.p.chatgpt.token(), other.chatgpt.token(), other.chatgpt.token()]);
  assert.deepEqual(new Set(tokens), new Set(['access-2']));
  assert.equal(s.web.tokenCalls.filter((f) => f.grant_type === 'refresh_token').length, 1);
  assert.ok(!existsSync(`${s.file}.lock`));
  expire();
  s.web.refresh = 'used by someone else';
  await assert.rejects(s.p.chatgpt.token(), /sign-in has ended/);
  assert.ok(!s.p.chatgpt.ready);
});

test('an agent works on the ChatGPT plan, and never moves to a paid key', async (t) => {
  const s = await setup(t);
  await s.allow(await s.p.command({ type: 'signIn' }));
  const folder = dir();
  execFileSync('git', ['init', '-q', folder]);
  writeFileSync(join(folder, 'hello.txt'), 'hello');
  const driver = new ModelDriver({ providers: s.p, folderFor: async () => folder, dataDir: s.data, waits: [5] });
  const office = new Office({ driver, models: s.p });
  driver.attach(office);
  t.after(() => driver.closeAll());
  const agent = (id) => office.snapshot().agents.find((a) => a.id === id);
  s.web.answers.push({ call: ['read_file', { path: 'hello.txt' }] }, { text: 'It says hello.' });
  s.web.access = new Set(); // turned away early: it should renew once and carry on
  const id = await office.command({ type: 'hire', seat: 0, job: 'Read it', model: 'openai-plan/gpt-6.2-sol' });
  await until(() => agent(id).status === 'done');
  assert.equal(agent(id).log.at(-1).text, 'It says hello.');
  const good = s.web.requests.at(-1);
  assert.match(good.agent, /^agent-office\//);
  assert.equal(good.body.model, 'gpt-6.2-sol');
  assert.equal(good.body.store, false);
  assert.equal(good.body.tools.length, 1);
  assert.equal(good.body.tools[0].type, 'namespace');
  assert.ok(good.body.tools[0].tools.some((x) => x.name === 'read_file'));
  assert.match(JSON.stringify(good.body.input), /1.*hello/);
  assert.ok(agent(id).spentToday > 0, 'it counts towards the office\'s limits');
  for (const answer of [{ status: 429, code: 'subscription_sharing_usage_limit_exceeded' }, { failed: 'subscription_sharing_usage_limit_exceeded' }]) {
    const before = s.web.requests.length;
    s.web.answers.push(answer);
    await office.command({ type: 'talk', id, text: 'More' });
    await until(() => agent(id).status === 'idle' && s.web.requests.length > before);
    assert.match(JSON.stringify(agent(id).log.at(-1)), /reached a ChatGPT limit/);
    assert.equal(s.web.requests.length, before + 1, 'a limit isn\'t tried again');
  }
});

test('Kimi membership: finds where the key belongs and runs through Claude Code', async (t) => {
  const file = join(dir(), 'keys.json');
  const tried = [];
  const server = createServer((req, res) => { tried.push(req.url); res.writeHead(req.url.startsWith('/com/') && req.headers.authorization === 'Bearer member-key' ? 200 : 401, { 'content-type': 'application/json' }).end('{"data":[]}'); });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const p = new Providers({ file, urls: { kimiPlan: [`${base}/ai/coding`, `${base}/com/coding`] } });
  await assert.rejects(p.command({ type: 'connect', maker: 'kimi-plan', key: 'other-key' }), /Kimi Code Console/);
  tried.length = 0;
  await p.command({ type: 'connect', maker: 'kimi-plan', key: 'member-key' });
  assert.deepEqual(tried, ['/ai/coding/v1/models', '/com/coding/v1/models']);
  assert.match(p.problem('kimi/kimi-k3.1-pro'), /Connect Kimi first/);
  assert.equal(p.throughClaude('sonnet'), null);

  process.env.ANTHROPIC_AUTH_TOKEN = 'the-players-own';
  t.after(() => { delete process.env.ANTHROPIC_AUTH_TOKEN; });
  const started = [];
  const query = ({ options }) => {
    started.push(options);
    const q = (async function* () {
      yield { type: 'system', subtype: 'init', session_id: 's1' };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'Done', total_cost_usd: 99, modelUsage: { x: { inputTokens: 100_000, outputTokens: 10_000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } };
    })();
    q.interrupt = async () => {};
    q.close = () => {};
    return q;
  };
  const driver = new ClaudeDriver({ worktrees: { mergedDir: '/tmp', root: '/tmp', create: async () => ({ path: '/tmp', branch: 'x' }) }, query, setupFor: (id) => p.throughClaude(id) });
  const office = new Office({ driver, models: p });
  const id = await office.command({ type: 'hire', seat: 0, job: 'x', model: 'kimi-plan/k3.1-pro' });
  await until(() => office.snapshot().agents.find((a) => a.id === id).status === 'done');
  const [{ env, model, maxBudgetUsd }] = started;
  assert.equal(model, 'k3.1-pro');
  assert.equal(env.ANTHROPIC_BASE_URL, `${base}/com/coding/`);
  assert.equal(env.ANTHROPIC_API_KEY, 'member-key');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined, 'the player\'s Claude sign-in never goes to Kimi');
  assert.match(env.CLAUDE_CONFIG_DIR, /kimi-plan$/);
  assert.equal(maxBudgetUsd / 2.5 <= 2, true);
  assert.equal(office.snapshot().agents.find((a) => a.id === id).spentToday.toFixed(2), '0.30', 'counted at Kimi\'s price');
  await office.command({ type: 'hire', seat: 1, job: 'y' });
  await until(() => started.length === 2);
  assert.equal(started[1].env, undefined, 'Claude agents are untouched');
});

test('Kimi\'s refusals are explained in Kimi\'s terms, and Claude\'s are left alone', () => {
  // The first two are what the real Claude Code says when a server answers 429 and 401.
  const kimi = { other: {} };
  const limit = 'API Error: Request rejected (429) · You\'ve reached your 5-hour usage limit';
  assert.match(explain(kimi, limit), /^Kimi: You've reached your 5-hour usage limit\. Your quota/);
  assert.match(explain(kimi, 'Invalid API key · Please run /login'), /membership key/);
  assert.equal(explain({}, limit), limit);
});

test('plans and keys stay separate all the way to the model ids', () => {
  const list = pretendCatalogue().list();
  assert.equal(new Set(list.map((m) => m.id)).size, list.length);
  assert.ok(list.every((m) => makerOf(m.id) === m.maker));
  assert.ok(list.some((m) => m.id === 'kimi-plan/k3.2-flash') && list.some((m) => m.id === 'kimi/kimi-k3.2-flash'));
});
