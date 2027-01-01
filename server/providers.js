import { execFile } from 'node:child_process';
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { Catalogue, MAKERS, makerOf } from '../src/core/models.js';
import { ChatGPT } from './chatgpt.js';
import { chat, ollama, planResponses, post, responses } from './wire.js';

const exec = promisify(execFile);
const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/i;
const EFFORT_LABEL = /\s+\((Low|Medium|High|XHigh|Extra|Max)\)$/i;

const MIN_ROOM = 16_000; // tokens; less can't hold a job and the files it needs
const CLOUD_ROOM = 200_000;

const KEYED = new Set(['openai', 'kimi', 'kimi-plan']);

/**
 * The accounts and local model programs this office can use. Keys stay in one
 * file on this computer that only you can read, are sent only to the company
 * they belong to, and never go back to the page.
 */
export class Providers extends Catalogue {
  constructor({ file, urls = {}, signIn = {}, agyBin = 'agy', localContext = Number(process.env.OFFICE_LOCAL_CONTEXT) || 32_768 }) {
    super();
    this.file = file;
    this.agyBin = agyBin;
    this.localContext = localContext;
    this.agyReady = false;
    this.urls = { openai: 'https://api.openai.com/v1', kimi: 'https://api.moonshot.ai/v1', ollama: 'http://127.0.0.1:11434', lmstudio: 'http://127.0.0.1:1234', kimiPlan: ['https://api.kimi.ai/coding', 'https://api.kimi.com/coding'], ...urls };
    this.onChange = () => {}; // called with something to tell the player, or nothing
    this.keys = {};
    try { this.#read(); chmodSync(file, 0o600); } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`\nNote: ${file} couldn't be read, so OpenAI and Kimi need connecting again.`);
    }
    this.chatgpt = new ChatGPT({
      ...signIn,
      vault: { api: this.urls.openai, read: () => this.#fresh()['openai-plan'], change: async (work) => (await this.#change(async (keys) => { keys['openai-plan'] = await work(keys['openai-plan']); }))['openai-plan'] },
      onDone: (text) => { this.#note(); this.onChange(text); },
    });
    this.#note();
  }

  #read() { this.keys = JSON.parse(readFileSync(this.file, 'utf8')); return this.keys; }

  // Another office may have changed the file since we read it.
  #fresh() { try { return this.#read(); } catch { return this.keys; } }

  /** Changes the file while no other office can. */
  async #change(work) {
    const lock = `${this.file}.lock`;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    for (const end = Date.now() + 60_000; ;) {
      try { closeSync(openSync(lock, 'wx')); break; } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let age = 0;
        try { age = Date.now() - statSync(lock).mtimeMs; } catch { continue; }
        if (age > 45_000) rmSync(lock, { force: true }); // left behind by a crash: nothing here takes that long
        else if (Date.now() > end) throw new Error('Another office is busy with your sign-ins. Try again in a moment.');
        else await new Promise((r) => { setTimeout(r, 50); });
      }
    }
    try {
      const keys = this.#fresh();
      await work(keys);
      writeFileSync(`${this.file}.tmp`, JSON.stringify(keys), { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
      this.#note();
      return keys;
    } finally { rmSync(lock, { force: true }); }
  }

  #note() {
    const plan = this.keys['openai-plan'];
    this.connected = { claude: true, antigravity: this.agyReady, openai: Boolean(this.keys.openai), kimi: Boolean(this.keys.kimi), 'openai-plan': Boolean(plan?.refresh), 'kimi-plan': Boolean(this.keys['kimi-plan']) };
    this.planModels = (plan?.refresh && plan.models) || null;
  }

  /** Extra facts about a maker for the page. Never a key or a token. */
  about(id) {
    const plan = this.keys['openai-plan'];
    return id === 'openai-plan' ? { account: (plan?.refresh && plan.email) || null, returning: Boolean(plan?.client), welcome: Boolean(plan?.refresh && !plan.welcomed) } : {};
  }

  /** Settings the player changes from the page. */
  async command(cmd) {
    switch (cmd.type) {
      case 'connect': return this.connect(cmd.maker, cmd.key);
      case 'disconnect':
        if (cmd.maker === 'openai-plan') {
          if (!await this.chatgpt.signOut()) this.onChange('Signed out here, but OpenAI couldn\'t be told. To be sure, disconnect Agent Office in ChatGPT settings.');
          return;
        }
        if (!KEYED.has(cmd.maker)) throw new Error('Unknown company.');
        await this.#change((keys) => { delete keys[cmd.maker]; });
        return;
      case 'welcomed': await this.#change((keys) => { if (keys['openai-plan']) keys['openai-plan'].welcomed = true; }); return;
      case 'signIn': return this.chatgpt.start({ fresh: cmd.fresh === true });
      case 'findLocal': return this.findLocal();
      case 'findAntigravity': return this.findAntigravity();
      default: throw new Error('Unknown command.');
    }
  }

  async connect(maker, key) {
    if (!KEYED.has(maker)) throw new Error('Unknown company.');
    const { name } = MAKERS[maker];
    key = String(key ?? '').trim();
    if (!/^[\x21-\x7e]{8,400}$/.test(key)) throw new Error('That doesn\'t look like a key. Copy the whole key, without spaces.');
    // Kimi members belong to kimi.ai or to kimi.com, and the key doesn't say which.
    const places = maker === 'kimi-plan' ? this.urls.kimiPlan : [this.urls[maker]];
    const refused = (error) => error.status === 401 || error.status === 403;
    let place;
    try {
      for (place of places) {
        try { await post(`${place}${maker === 'kimi-plan' ? '/v1' : ''}/models`, { key, method: 'GET', quietMs: 15_000 }); break; } catch (error) { if (!refused(error) || place === places.at(-1)) throw error; }
      }
    } catch (error) {
      if (refused(error)) throw new Error(maker === 'kimi-plan' ? 'Kimi didn\'t accept that key. Membership keys come from the Kimi Code Console, not from the Kimi Platform.' : maker === 'kimi' ? 'Kimi didn\'t accept that key. If it came from the Kimi Code Console, choose "My membership" instead.' : `${name} didn't accept that key.`);
      throw new Error(`Couldn't check the key with ${name}. ${error.status ? `Their server answered ${error.status}.` : 'Is this computer online?'}`);
    }
    await this.#change((keys) => { keys[maker] = maker === 'kimi-plan' ? { key, url: place } : key; });
  }

  /** Looks up what the ChatGPT plan includes now, in the background. */
  refreshPlan() {
    if (this.chatgpt.ready) this.chatgpt.findModels().then(() => this.onChange(), () => {});
  }

  /** Fast check for whether the Antigravity CLI (`agy`) is installed. */
  async checkAntigravity() {
    try {
      await exec(this.agyBin, ['--version'], { timeout: 3000 });
      this.agyReady = true;
    } catch {
      this.agyReady = false;
    }
    this.#note();
    return this.agyReady;
  }

  /** Queries `agy models` for the models available to the signed-in Antigravity account. */
  async findAntigravity() {
    try {
      const { stdout } = await exec(this.agyBin, ['models'], { timeout: 15_000 });
      const models = parseAgyModels(stdout);
      this.agyReady = true;
      if (models.length) this.agyModels = models;
      this.#note();
      return models.length;
    } catch (error) {
      if (error.code === 'ENOENT') this.agyReady = false;
      this.#note();
      return 0;
    }
  }

  /** Looks up Antigravity models in the background so start-up stays instant. */
  refreshAntigravity() {
    if (this.agyReady) this.findAntigravity().then(() => this.onChange(), () => {});
  }

  /** How to start Claude Code for an agent whose model isn't Claude, or null. */
  throughClaude(id) {
    if (makerOf(id) !== 'kimi-plan') return null;
    const problem = this.problem(id);
    if (problem) throw new Error(problem);
    const { key, url } = this.#fresh()['kimi-plan'];
    // As in Kimi's own guide: kimi.com/code/docs/en/third-party-tools/claude-code.html
    // Its larger models hold more on dearer memberships, but this much works on all.
    const big = id.includes('flash');
    const model = `${id.split('/')[1]}${big ? '[1m]' : ''}`;
    const room = big ? '1048576' : '262144';
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC_|CLAUDE_CODE_)/.test(name)));
    for (const tier of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) env[tier] = model;
    return {
      model,
      info: this.find(id),
      env: {
        ...env,
        ANTHROPIC_BASE_URL: `${url}/`, ANTHROPIC_API_KEY: key,
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: room, CLAUDE_CODE_MAX_CONTEXT_TOKENS: room,
        CLAUDE_CONFIG_DIR: join(dirname(this.file), 'kimi-plan'), // well away from the player's own Claude sign-in
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CODE_MAX_RETRIES: '4', // it would try for minutes, though a used-up plan won't come back that soon
        ENABLE_TOOL_SEARCH: 'false', // only Claude's own servers understand it
      },
    };
  }

  /** Looks for models in Ollama and LM Studio. Returns how many can be used. */
  async findLocal() {
    const get = (url) => post(url, { method: 'GET', quietMs: 2000 });
    const [fromOllama, fromStudio] = await Promise.all([this.#ollamaModels(get).catch(() => []), this.#studioModels(get).catch(() => [])]);
    this.local = [...fromOllama, ...fromStudio];
    return this.local.filter((m) => !m.problem).length;
  }

  async #ollamaModels(get) {
    const { models = [] } = await get(`${this.urls.ollama}/api/tags`);
    // Ollama also lists models that run on its own servers, which aren't local.
    const here = models.filter((m) => !m.remote_host && !/[:-]cloud$/.test(m.name));
    return (await Promise.all(here.map(async ({ name, details }) => {
      const show = await post(`${this.urls.ollama}/api/show`, { body: { model: name }, quietMs: 5000 }).catch(() => ({}));
      const can = show.capabilities ?? [];
      if (can.length && !can.includes('completion')) return null; // not for conversation
      const most = Number(Object.entries(show.model_info ?? {}).find(([key]) => key.endsWith('.context_length'))?.[1]) || Infinity;
      return {
        id: `local/ollama/${name}`, name, about: ['Ollama', details?.parameter_size].filter(Boolean).join(', '),
        context: Math.min(most, this.localContext),
        ...(!can.includes('tools') ? { problem: 'it can\'t use tools, so it can\'t open files.' } : most < MIN_ROOM ? { problem: 'it can\'t remember enough for a job.' } : {}),
      };
    }))).filter(Boolean);
  }

  async #studioModels(get) {
    // LM Studio's own list says more than the standard one, if it is offered.
    const list = await get(`${this.urls.lmstudio}/api/v0/models`).catch(() => get(`${this.urls.lmstudio}/v1/models`));
    return (list.data ?? []).filter((m) => !/embed/i.test(`${m.type ?? ''} ${m.id}`)).map((m) => ({
      id: `local/lmstudio/${m.id}`, name: m.id, about: 'LM Studio',
      context: Number(m.loaded_context_length) || Math.min(Number(m.max_context_length) || Infinity, this.localContext),
      ...(m.loaded_context_length && m.loaded_context_length < MIN_ROOM ? { problem: 'load it in LM Studio with a context length of at least 16,000.' } : {}),
    }));
  }

  /** Where and how to reach a model. */
  route(id) {
    const problem = this.problem(id);
    if (problem) throw new Error(problem);
    const info = this.find(id);
    const maker = makerOf(id);
    if (maker === 'openai-plan') {
      return { info, wire: planResponses, url: this.urls.openai, auth: (stale) => this.chatgpt.token(stale), renews: true, model: id.slice(maker.length + 1), room: CLOUD_ROOM, resultLimit: 32_000 };
    }
    if (maker !== 'local') {
      const key = this.keys[maker];
      return { info, wire: maker === 'openai' ? responses : chat, url: this.urls[maker], auth: () => key, model: id.slice(maker.length + 1), room: CLOUD_ROOM, resultLimit: 32_000 };
    }
    const program = id.split('/')[1];
    return {
      info, wire: program === 'ollama' ? ollama : chat, url: program === 'ollama' ? this.urls.ollama : `${this.urls.lmstudio}/v1`,
      auth: () => null, model: id.slice(`local/${program}/`.length), context: info.context,
      room: info.context * 0.75, // the rest is for its answer
      resultLimit: Math.min(32_000, Math.round(info.context * 0.4)),
    };
  }

  /** A failed request, in words the player can act on. */
  explain(error, id) {
    const maker = makerOf(id);
    const company = MAKERS[maker].name;
    const model = this.find(id)?.name ?? id;
    if (maker === 'local') {
      if (/ECONNREFUSED|ENOTFOUND/.test(error.code)) return `${id.includes('/ollama/') ? 'Ollama' : 'LM Studio'} isn't running. Start it, then press Continue work.`;
      return `${model}: ${error.message}`;
    }
    if (maker === 'openai-plan') {
      if (/usage_limit/.test(error.code)) return 'You\'ve reached a ChatGPT limit, for your plan or for this app. Check chatgpt.com/settings/usage, then press Continue work.';
      if (/not_eligible/.test(error.code)) return 'OpenAI doesn\'t allow your ChatGPT account or workspace to use its plan in other apps. Use an API key instead.';
      if (error.status === 401) return 'ChatGPT no longer accepts your sign-in. Sign in again from the hiring screen, then press Continue work.';
      if (!error.status && !error.code) return error.message; // from signing in
    }
    if (error.status === 401) return `${company} no longer accepts your key. Connect it again from the monitor.`;
    if (/quota|balance|billing/i.test(error.code)) return `Your ${company} account has no credit left. Add some on their site, then press Continue work.`;
    if (error.status === 403 || error.status === 404) return `Your ${company} account can't use ${model}. ${error.message}`;
    if (error.status === 429) return `${company} says you're sending too much at once. Wait a little, then press Continue work.`;
    if (!error.status && /^E[A-Z_]+$/.test(error.code)) return `Couldn't reach ${company}. Check the internet connection, then press Continue work.`;
    return `${company}: ${error.message}`;
  }
}

export function parseAgyModels(stdout) {
  const seen = new Map();
  for (const raw of String(stdout ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\r/g, '').trim();
    const match = line.match(/^([a-z0-9][a-z0-9.-]*)\s{2,}(.+)$/i);
    if (!match) continue;
    const slug = match[1].replace(EFFORT_SUFFIX, '');
    const name = match[2].trim().replace(EFFORT_LABEL, '');
    if (!seen.has(slug)) seen.set(slug, { slug, name });
  }
  return [...seen.values()];
}
