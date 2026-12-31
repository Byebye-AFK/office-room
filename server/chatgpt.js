import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createRemoteJWKSet, jwtVerify } from 'jose';

// Sign in with ChatGPT for apps that run on the player's own computer:
// developers.openai.com/siwc/token-sharing-open-source
const APP = 'Agent Office';
const NEW_CLIENT = 'dynamic_agent_client'; // OpenAI answers with an id made for this player
const PLAN_USE = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN_USE}`;
const RESOURCE = 'https://api.openai.com/v1';
const CALLBACK = '/auth/callback';
const ENDED = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
const random = () => randomBytes(32).toString('base64url');
const same = (a, b) => { const [x, y] = [Buffer.from(String(a ?? '')), Buffer.from(b)]; return x.length === y.length && timingSafeEqual(x, y); };

const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:18px/1.5 system-ui;display:grid;place-content:center;min-height:90vh;margin:0 24px;text-align:center"><h1 style="font-size:26px;margin:0 0 8px">${title}</h1><p style="margin:0">${text}</p>`;

/**
 * The player's ChatGPT account. `vault` keeps one record for it, holding the
 * tokens while signed in, and afterwards only what is needed to sign in again.
 */
export class ChatGPT {
  constructor({ vault, onDone = () => {}, issuer = 'https://auth.openai.com', waitMs = 10 * 60_000 }) {
    Object.assign(this, { vault, onDone, issuer, waitMs });
    this.jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    this.renewing = null;
  }

  get record() { return this.vault.read(); }

  get ready() { return Boolean(this.record?.refresh); }

  /** Starts a sign-in and returns the address to open. The answer comes back to a listener on this computer. */
  async start({ fresh = false } = {}) {
    this.cancel();
    const old = fresh ? null : this.record;
    const host = this.record?.host ?? `urn:uuid:${randomUUID()}`;
    await this.vault.change((r) => (fresh ? { host, welcomed: r?.welcomed } : { ...r, host }));
    const attempt = { state: random(), nonce: random(), verifier: random(), client: old?.client ?? null, subject: old?.subject ?? null };
    const server = createServer((req, res) => this.#callback(attempt, req, res));
    await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
    attempt.server = server;
    attempt.redirect = `http://127.0.0.1:${server.address().port}${CALLBACK}`;
    attempt.timer = setTimeout(() => this.cancel(attempt), this.waitMs);
    attempt.timer.unref();
    this.attempt = attempt;
    const query = new URLSearchParams({
      client_id: attempt.client ?? NEW_CLIENT,
      ...(attempt.client ? {} : { agent_name_hint: APP }),
      ext_agent_host_id: host,
      ...(attempt.client && old.id ? { id_token_hint: old.id } : {}),
      ...(attempt.client && old.refused ? { prompt: 'consent' } : {}),
      response_type: 'code', redirect_uri: attempt.redirect, scope: SCOPE, resource: RESOURCE,
      state: attempt.state, nonce: attempt.nonce,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
    });
    return `${this.issuer}/api/accounts/authorize?${query}`;
  }

  cancel(attempt = this.attempt) {
    if (!attempt) return;
    clearTimeout(attempt.timer);
    attempt.server.close();
    if (this.attempt === attempt) this.attempt = null;
  }

  async #callback(attempt, req, res) {
    const answer = (status, title, text) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close' }).end(page(title, text));
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== CALLBACK) { answer(404, 'Not found', ''); return; }
    // Anything can knock on this port, so a wrong answer doesn't end the attempt.
    if (this.attempt !== attempt || attempt.used || !same(url.searchParams.get('state'), attempt.state)) { answer(400, 'This sign-in has expired', 'Go back to the office and start again.'); return; }
    attempt.used = true;
    try {
      await this.#finish(attempt, url.searchParams);
      answer(200, 'You\'re signed in', 'You can close this tab and go back to the office.');
      this.onDone('Signed in to ChatGPT.');
    } catch (error) {
      answer(400, 'That didn\'t work', 'Go back to the office to see why.');
      this.onDone(error.message);
    } finally { this.cancel(attempt); }
  }

  async #finish(attempt, given) {
    const refused = 'ChatGPT didn\'t give the office permission to use your plan. Try again and allow it, or use an API key.';
    if (given.get('error')) throw new Error(given.get('error') === 'access_denied' ? refused : 'ChatGPT couldn\'t sign you in. Try again.');
    const issued = given.get('client_id');
    if (attempt.client && issued && issued !== attempt.client) throw new Error('ChatGPT answered for a different sign-in. Try again.');
    const client = attempt.client ?? issued;
    if (!client || client === NEW_CLIENT || !given.get('code')) throw new Error('ChatGPT\'s answer was incomplete. Try again.');
    const tokens = await this.#tokens({ grant_type: 'authorization_code', client_id: client, code: given.get('code'), code_verifier: attempt.verifier, redirect_uri: attempt.redirect, resource: RESOURCE });
    const { payload } = await jwtVerify(String(tokens.id_token), this.jwks, { issuer: this.issuer, audience: client }).catch(() => { throw new Error('ChatGPT\'s answer couldn\'t be verified, so it wasn\'t used. Try again.'); });
    if (payload.nonce !== attempt.nonce || !payload.sub) throw new Error('ChatGPT\'s answer couldn\'t be verified, so it wasn\'t used. Try again.');
    if (attempt.subject && payload.sub !== attempt.subject) throw new Error('That is a different ChatGPT account. To switch, choose "Use a different account".');
    const known = { client, subject: payload.sub };
    if (!String(tokens.scope).split(' ').includes(PLAN_USE)) {
      await this.vault.change((r) => ({ host: r?.host, welcomed: r?.welcomed, ...known, id: tokens.id_token, refused: true }));
      throw new Error(refused);
    }
    if (!tokens.refresh_token) throw new Error('ChatGPT\'s answer was incomplete. Try again.');
    await this.vault.change((r) => ({ host: r?.host, welcomed: r?.welcomed, ...known, email: payload.email ?? null, id: tokens.id_token, ...this.#kept(tokens) }));
    await this.findModels().catch(() => {}); // the usual ones are listed until this works
  }

  #kept(tokens) { return { access: tokens.access_token, refresh: tokens.refresh_token, expires: Date.now() + (Number(tokens.expires_in) || 3600) * 1000 }; }

  async #tokens(fields) {
    const res = await fetch(`${this.issuer}/api/accounts/oauth/token`, { method: 'POST', body: new URLSearchParams(fields), signal: AbortSignal.timeout(30_000) })
      .catch(() => { throw new Error('Couldn\'t reach ChatGPT. Check the internet connection.'); });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.access_token) return body;
    const code = typeof body.error === 'string' ? body.error : body.error?.code;
    throw Object.assign(new Error(`ChatGPT's sign-in service answered ${res.status}. Try again in a moment.`), { ended: ENDED.has(code) });
  }

  /** A token that works now. `stale` is one that was just turned away. */
  async token(stale = null) {
    const usable = (r) => r?.access && r.access !== stale && r.expires - Date.now() > 5 * 60_000;
    const now = this.record;
    if (usable(now)) return now.access;
    // Each renewal replaces the token it used, so only one may happen at a time,
    // also when two offices are open: the vault makes them take turns.
    this.renewing ??= this.vault.change(async (r) => {
      if (usable(r)) return r;
      if (!r?.refresh) throw new Error('You\'re not signed in to ChatGPT. Sign in from the hiring screen.');
      try {
        const tokens = await this.#tokens({ grant_type: 'refresh_token', client_id: r.client, refresh_token: r.refresh, resource: RESOURCE });
        return { ...r, ...this.#kept({ refresh_token: r.refresh, ...tokens }), id: tokens.id_token ?? r.id };
      } catch (error) {
        if (!error.ended) throw error;
        return { host: r.host, welcomed: r.welcomed, client: r.client, subject: r.subject, id: r.id };
      }
    }).finally(() => { this.renewing = null; });
    const after = await this.renewing;
    if (after.access) return after.access;
    this.onDone();
    throw new Error('Your ChatGPT sign-in has ended. Sign in again from the hiring screen, then press Continue work.');
  }

  /** Asks which models this account's plan includes. */
  async findModels() {
    const res = await fetch(`${this.vault.api}/models`, { headers: { authorization: `Bearer ${await this.token()}` }, signal: AbortSignal.timeout(20_000) });
    const { models } = res.ok ? await res.json() : {};
    const list = (Array.isArray(models) ? models : []).filter((m) => m.visibility === 'list' && m.slug).map((m) => ({ slug: String(m.slug), name: String(m.display_name || m.slug) }));
    if (list.length) await this.vault.change((r) => (r?.refresh ? { ...r, models: list } : r));
  }

  /** Forgets the tokens. Returns false if OpenAI couldn't be told. */
  async signOut() {
    this.cancel();
    const { refresh, client } = this.record ?? {};
    let told = !refresh;
    for (let i = 0; i < 3 && !told; i++) {
      try {
        const { revocation_endpoint: end } = await (await fetch(`${this.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8000) })).json();
        if (new URL(end).origin !== new URL(this.issuer).origin) break;
        told = (await fetch(end, { method: 'POST', body: new URLSearchParams({ token: refresh, token_type_hint: 'refresh_token', client_id: client }), signal: AbortSignal.timeout(8000) })).ok;
      } catch { /* try again */ }
      if (!told) await new Promise((r) => { setTimeout(r, 300 * 2 ** i); });
    }
    await this.vault.change((r) => ({ host: r?.host, welcomed: r?.welcomed, client: r?.client, subject: r?.subject }));
    return told;
  }
}
