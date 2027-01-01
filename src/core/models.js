// Who can sit at a desk. Prices are US dollars per million tokens, from the
// makers' own pages on 31 December 2026; update them here when they change:
// developers.openai.com/api/docs/pricing and platform.kimi.ai/docs/pricing/chat
// OpenAI and Kimi can each be paid in two ways. They are kept apart, down to the
// model ids, so that nobody moves from a plan to a paid key without being told.
export const MAKERS = {
  claude: { name: 'Claude', note: 'Uses your Claude sign-in' },
  antigravity: { name: 'Antigravity', plan: true, note: 'Uses your Antigravity CLI (agy) sign-in', usageUrl: 'https://antigravity.google/docs/plans' },
  'openai-plan': { name: 'ChatGPT plan', company: 'openai', plan: true, usageUrl: 'https://chatgpt.com/settings/usage' },
  openai: { name: 'OpenAI', keyUrl: 'https://platform.openai.com/api-keys', note: 'Billed to your OpenAI account' },
  'kimi-plan': { name: 'Kimi membership', company: 'kimi', plan: true, keyUrl: 'https://www.kimi.ai/code/console', usageUrl: 'https://www.kimi.ai/code/console' },
  kimi: { name: 'Kimi', keyUrl: 'https://platform.kimi.ai/console/api-keys', note: 'Billed to your Kimi account' },
  local: { name: 'This computer', note: 'Free and private, runs on your own machine' },
};

const EVERY_EFFORT = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' };
// Past this many tokens in one request, OpenAI charges more for all of it.
const LONG = { over: 272_000, input: 2, output: 1.5 };

const MODEL_LIST = [
  { id: 'sonnet', maker: 'claude', name: 'Sonnet', about: 'Good all-rounder for most jobs' },
  { id: 'opus', maker: 'claude', name: 'Opus', about: 'For hard or unclear jobs. Uses your plan faster' },
  { id: 'haiku', maker: 'claude', name: 'Haiku', about: 'Quick and light, for small jobs' },
  { id: 'antigravity/gemini-4-hydrogen', maker: 'antigravity', name: 'Gemini Hydrogen', about: 'Fast and capable across everyday tasks', price: { input: 1.5, output: 7.5, cached: 0.075 }, efforts: EVERY_EFFORT },
  { id: 'antigravity/gemini-helium', maker: 'antigravity', name: 'Gemini Helium', about: 'High-capability Gemini model for hard tasks', price: { input: 3, output: 15, cached: 0.15 }, efforts: EVERY_EFFORT },
  { id: 'antigravity/gemini-4-neon', maker: 'antigravity', name: 'Gemini 4 Neon', about: 'Flagship reasoning model for complex work', price: { input: 3, output: 15, cached: 0.15 }, efforts: EVERY_EFFORT },
  { id: 'antigravity/gemini-4-carbon', maker: 'antigravity', name: 'Gemini 4 Carbon', about: 'Frontier model for the hardest long-horizon jobs', price: { input: 4, output: 20 }, efforts: EVERY_EFFORT },
  { id: 'openai/gpt-6.2-sol', maker: 'openai', name: 'GPT-6.2 Sol', about: 'Complex work at a middle price', price: { input: 2, output: 10, cached: 0.1, written: 2.5, long: LONG }, efforts: EVERY_EFFORT },
  { id: 'openai/gpt-6.3-astra', maker: 'openai', name: 'GPT-6.3 Astra', about: 'The most capable, for the hardest jobs', price: { input: 8, output: 40, cached: 0.4, written: 10, long: LONG }, efforts: EVERY_EFFORT },
  { id: 'openai/gpt-6.1-terra', maker: 'openai', name: 'GPT-6.1 Terra', about: 'Everyday work and writing', price: { input: 1, output: 5, cached: 0.05, written: 1.25, long: LONG }, efforts: EVERY_EFFORT },
  { id: 'openai/gpt-6-luna', maker: 'openai', name: 'GPT-6 Luna', about: 'Very cheap, for small clear jobs', price: { input: 0.1, output: 0.5, cached: 0.01, written: 0.125, long: LONG }, efforts: EVERY_EFFORT },
  { id: 'kimi/kimi-k3.1-pro', maker: 'kimi', name: 'Kimi K3.1 Pro', about: 'The most capable Kimi, strong at code', price: { input: 2, output: 10, cached: 0.2 }, efforts: { low: 'low', medium: 'high', high: 'high', xhigh: 'max' } },
  { id: 'kimi/kimi-k3.2-flash', maker: 'kimi', name: 'Kimi K3.2 Flash', about: 'Fast and cheap, for everyday jobs', price: { input: 0.3, output: 1.2, cached: 0.006 }, efforts: EVERY_EFFORT },
];

// On a plan nothing is billed per token. The price is still used to count work
// towards the office's own daily limits, the same as for Claude.
export const MODELS = MODEL_LIST.flatMap((m) => {
  if (m.maker === 'openai') return [{ ...m, id: m.id.replace('/', '-plan/'), maker: 'openai-plan' }, m];
  if (m.maker === 'kimi') return [{ ...m, id: m.id.replace('/kimi-', '-plan/'), maker: 'kimi-plan' }, m];
  return [m];
});
const DEAREST = MODEL_LIST.find((m) => m.id === 'openai/gpt-6.3-astra');
const DEFAULT_AGY_PRICE = { input: 3, output: 15, cached: 0.15 };

export const makerOf = (id) => (String(id).includes('/') ? String(id).split('/')[0] : 'claude');

/** What one answer cost. `input` counts everything read, cached or not. */
export function costOf(model, { input = 0, cached = 0, written = 0, output = 0 }) {
  const p = model?.price;
  if (!p) return 0;
  const long = p.long && input > p.long.over ? p.long : { input: 1, output: 1 };
  const fresh = Math.max(0, input - cached - written);
  return ((fresh * p.input + cached * p.cached + written * (p.written ?? p.input)) * long.input + output * p.output * long.output) / 1e6;
}

/** The models this office can use right now. */
export class Catalogue {
  constructor({ connected = {}, local = [], planModels = null, agyModels = null } = {}) {
    this.planModels = planModels; // what the player's ChatGPT plan includes: { slug, name }
    this.agyModels = agyModels; // what the player's Antigravity CLI includes: { slug, name }
    this.connected = { claude: true, ...connected };
    this.local = local; // { id: 'local/…', name, about, problem? }
  }

  #onPlan() {
    return this.planModels.map(({ slug, name }) => {
      const id = `openai-plan/${slug}`;
      const known = MODELS.find((m) => m.id === id);
      // A model we have no price for counts as the dearest, to be careful.
      return known ?? { id, maker: 'openai-plan', name, about: 'Included in your plan', price: DEAREST.price, efforts: DEAREST.efforts };
    });
  }

  #onAntigravity() {
    return this.agyModels.map(({ slug, name }) => {
      const id = `antigravity/${slug}`;
      const known = MODELS.find((m) => m.id === id);
      return known ?? { id, maker: 'antigravity', name, about: 'Available via Antigravity CLI', price: DEFAULT_AGY_PRICE, efforts: EVERY_EFFORT };
    });
  }

  list() {
    let seenPlan = false;
    let seenAgy = false;
    const fixed = MODELS.flatMap((m) => {
      if (this.planModels && m.maker === 'openai-plan') {
        if (seenPlan) return [];
        seenPlan = true;
        return this.#onPlan();
      }
      if (this.agyModels && m.maker === 'antigravity') {
        if (seenAgy) return [];
        seenAgy = true;
        return this.#onAntigravity();
      }
      return [m];
    });
    return [...fixed, ...this.local.map((m) => ({ ...m, maker: 'local' }))];
  }

  find(id) { return this.list().find((m) => m.id === id); }

  /** Why this model can't be used, or null if it can. */
  problem(id) {
    const model = this.find(id);
    const maker = MAKERS[makerOf(id)];
    if (!model && makerOf(id) === 'openai-plan') return `Your ChatGPT plan doesn't include ${id.split('/')[1]}.`;
    if (!model && makerOf(id) === 'antigravity') return `Your Antigravity account doesn't include ${id.split('/')[1]}.`;
    if (!model) return makerOf(id) === 'local' ? 'That model isn\'t running on this computer.' : 'Unknown model.';
    if (model.problem) return `${model.name} can't work here: ${model.problem}`;
    if (model.maker !== 'local' && !this.connected[model.maker]) return `${model.maker === 'openai-plan' ? 'Sign in to ChatGPT' : model.maker === 'antigravity' ? 'Install and sign in to Antigravity (agy)' : `Connect ${maker.name}`} first to use ${model.name}.`;
    return null;
  }

  snapshot() {
    return {
      makers: Object.entries(MAKERS).map(([id, m]) => ({ id, company: id, ...m, ...this.about?.(id), ready: id === 'local' ? this.local.some((l) => !l.problem) : Boolean(this.connected[id]) })),
      list: this.list().map(({ id, maker, name, about, price, problem }) => ({ id, maker, name, about, price: price && { input: price.input, output: price.output }, problem })),
    };
  }
}

/** For simulated offices: everything is connected, and nothing is real. */
export const pretendCatalogue = () => new Catalogue({
  connected: { antigravity: true, openai: true, kimi: true, 'openai-plan': true, 'kimi-plan': true },
  local: [
    { id: 'local/ollama/qwen3:8b', name: 'qwen3:8b', about: 'Ollama (simulated)' },
    { id: 'local/lmstudio/gpt-oss-20b', name: 'gpt-oss-20b', about: 'LM Studio (simulated)' },
  ],
});
