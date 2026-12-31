import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Catalogue, MAKERS, makerOf } from '../src/core/models.js';
import { chat, ollama, post, responses } from './wire.js';

const MIN_ROOM = 16_000; // tokens; less can't hold a job and the files it needs
const CLOUD_ROOM = 200_000;

/**
 * The accounts and local model programs this office can use. Keys stay in one
 * file on this computer that only you can read, are sent only to the company
 * they belong to, and never go back to the page.
 */
export class Providers extends Catalogue {
  constructor({ file, urls = {}, localContext = Number(process.env.OFFICE_LOCAL_CONTEXT) || 32_768 }) {
    super();
    this.file = file;
    this.localContext = localContext;
    this.urls = { openai: 'https://api.openai.com/v1', kimi: 'https://api.moonshot.ai/v1', ollama: 'http://127.0.0.1:11434', lmstudio: 'http://127.0.0.1:1234', ...urls };
    this.keys = {};
    try { this.keys = JSON.parse(readFileSync(file, 'utf8')); chmodSync(file, 0o600); } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`\nNote: ${file} couldn't be read, so OpenAI and Kimi need connecting again.`);
    }
    this.#note();
  }

  #note() { this.connected = { claude: true, openai: Boolean(this.keys.openai), kimi: Boolean(this.keys.kimi) }; }

  #keep() {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.keys), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
    this.#note();
  }

  /** Settings the player changes from the page. */
  async command(cmd) {
    switch (cmd.type) {
      case 'connect': return this.connect(cmd.maker, cmd.key);
      case 'disconnect':
        if (!['openai', 'kimi'].includes(cmd.maker)) throw new Error('Unknown company.');
        delete this.keys[cmd.maker];
        return this.#keep();
      case 'findLocal': return this.findLocal();
      default: throw new Error('Unknown command.');
    }
  }

  async connect(maker, key) {
    if (!['openai', 'kimi'].includes(maker)) throw new Error('Unknown company.');
    const { name } = MAKERS[maker];
    key = String(key ?? '').trim();
    if (!/^[\x21-\x7e]{8,400}$/.test(key)) throw new Error('That doesn\'t look like a key. Copy the whole key, without spaces.');
    try { await post(`${this.urls[maker]}/models`, { key, method: 'GET', quietMs: 15_000 }); } catch (error) {
      if (error.status === 401 || error.status === 403) throw new Error(`${name} didn't accept that key.`);
      throw new Error(`Couldn't check the key with ${name}. ${error.status ? `Their server answered ${error.status}.` : 'Is this computer online?'}`);
    }
    this.keys[maker] = key;
    this.#keep();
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
    if (maker !== 'local') {
      return { info, wire: maker === 'openai' ? responses : chat, url: this.urls[maker], key: this.keys[maker], model: id.slice(maker.length + 1), room: CLOUD_ROOM, resultLimit: 32_000 };
    }
    const program = id.split('/')[1];
    return {
      info, wire: program === 'ollama' ? ollama : chat, url: program === 'ollama' ? this.urls.ollama : `${this.urls.lmstudio}/v1`,
      model: id.slice(`local/${program}/`.length), context: info.context,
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
    if (error.status === 401) return `${company} no longer accepts your key. Connect it again from the monitor.`;
    if (/quota|balance|billing/i.test(error.code)) return `Your ${company} account has no credit left. Add some on their site, then press Continue work.`;
    if (error.status === 403 || error.status === 404) return `Your ${company} account can't use ${model}. ${error.message}`;
    if (error.status === 429) return `${company} says you're sending too much at once. Wait a little, then press Continue work.`;
    if (!error.status && /^E[A-Z_]+$/.test(error.code)) return `Couldn't reach ${company}. Check the internet connection, then press Continue work.`;
    return `${company}: ${error.message}`;
  }
}
