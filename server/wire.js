import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

/**
 * How to talk to each kind of model server. A conversation is a list of steps,
 * { kind: 'user' | 'model', items } with the items in the server's own format,
 * so hidden reasoning goes back exactly as it came.
 *
 * Each wire has:
 *   user(text) -> item
 *   result(call, text) -> item
 *   body({ model, system, tools, items, effort, context }) -> request body
 *   reader() -> { add(message), end() -> { items, text, calls, usage, cut } }
 */
const parseInput = (json) => { try { return JSON.parse(json || '{}'); } catch { return null; } };

// OpenAI: current models only accept tools through the Responses API.
export const responses = {
  path: '/responses',
  user: (content) => ({ role: 'user', content }),
  result: (call, output) => ({ type: 'function_call_output', call_id: call.id, output }),
  body: ({ model, system, tools, items, effort }) => ({
    model, instructions: system, input: items, stream: true,
    store: false, // the conversation is kept here, not at OpenAI
    ...(effort ? { reasoning: { effort } } : {}),
    tools: tools.map((t) => ({ type: 'function', strict: false, ...t })),
  }),
  reader() {
    let final = null;
    let seen = 0;
    return {
      add(event) {
        if (typeof event.delta === 'string') seen += event.delta.length;
        if (event.type === 'response.completed' || event.type === 'response.incomplete') final = event.response;
        if (event.type === 'response.failed') throw new ModelError(event.response?.error?.message ?? 'The model stopped unexpectedly.', { code: event.response?.error?.code });
        if (event.type === 'error') throw new ModelError(event.message ?? event.error?.message ?? 'The model stopped unexpectedly.', { code: event.code ?? event.error?.code });
      },
      get seen() { return seen; },
      end() {
        if (!final) return null;
        const items = final.output;
        const say = items.filter((i) => i.type === 'message').flatMap((i) => i.content).map((c) => c.text ?? c.refusal ?? '').join('\n');
        const u = final.usage ?? {};
        return {
          items, text: say,
          calls: items.filter((i) => i.type === 'function_call').map((i) => ({ id: i.call_id, name: i.name, input: parseInput(i.arguments) })),
          usage: { input: u.input_tokens, cached: u.input_tokens_details?.cached_tokens, written: u.input_tokens_details?.cache_write_tokens, output: u.output_tokens },
          cut: final.status === 'incomplete',
        };
      },
    };
  },
};

// On a ChatGPT plan, tools have to come in a named group.
export const planResponses = {
  ...responses,
  body: (request) => {
    const { tools, ...rest } = responses.body(request);
    return { ...rest, tools: [{ type: 'namespace', name: 'office', description: 'Everything you can do in this office.', tools }] };
  },
};

// Kimi, LM Studio and most other servers.
export const chat = {
  path: '/chat/completions',
  user: (content) => ({ role: 'user', content }),
  result: (call, content) => ({ role: 'tool', tool_call_id: call.id, content }),
  body: ({ model, system, tools, items, effort }) => ({
    model, messages: [{ role: 'system', content: system }, ...items], stream: true, stream_options: { include_usage: true },
    ...(effort ? { reasoning_effort: effort } : {}),
    tools: tools.map((t) => ({ type: 'function', function: t })),
  }),
  reader() {
    const message = { role: 'assistant', content: '' };
    const calls = [];
    let usage = null;
    let finish = null;
    let seen = 0;
    return {
      add(event) {
        if (event.error) throw new ModelError(event.error.message ?? String(event.error), { code: event.error.code ?? event.error.type });
        if (event.usage) usage = event.usage;
        const choice = event.choices?.[0];
        if (!choice) return;
        if (choice.usage) usage = choice.usage;
        const { content, reasoning_content: thought, tool_calls: parts } = choice.delta ?? {};
        if (content) { message.content += content; seen += content.length; }
        if (thought) { message.reasoning_content = (message.reasoning_content ?? '') + thought; seen += thought.length; }
        for (const part of parts ?? []) {
          const call = calls[part.index ?? 0] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
          if (part.id) call.id = part.id;
          if (part.function?.name) call.function.name += part.function.name;
          if (part.function?.arguments) { call.function.arguments += part.function.arguments; seen += part.function.arguments.length; }
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      },
      get seen() { return seen; },
      end() {
        if (!finish) return null;
        const whole = calls.filter(Boolean);
        if (whole.length) message.tool_calls = whole;
        return {
          items: [message], text: message.content,
          calls: whole.map((c) => ({ id: c.id, name: c.function.name, input: parseInput(c.function.arguments) })),
          usage: usage && { input: usage.prompt_tokens, cached: usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens, written: usage.prompt_tokens_details?.cache_write_tokens, output: usage.completion_tokens },
          cut: finish === 'length',
        };
      },
    };
  },
};

// Ollama's own API, because only that one lets us ask for enough memory. Its
// default on most computers is too small to hold even a short job.
export const ollama = {
  path: '/api/chat',
  user: (content) => ({ role: 'user', content }),
  result: (call, content) => ({ role: 'tool', tool_name: call.name, content }),
  body: ({ model, system, tools, items, context }) => ({
    model, messages: [{ role: 'system', content: system }, ...items], stream: true, options: { num_ctx: context },
    tools: tools.map((t) => ({ type: 'function', function: t })),
  }),
  reader() {
    const message = { role: 'assistant', content: '' };
    let last = null;
    let seen = 0;
    return {
      add(event) {
        if (event.error) throw new ModelError(event.error);
        const { content, thinking, tool_calls: calls } = event.message ?? {};
        if (content) { message.content += content; seen += content.length; }
        if (thinking) { message.thinking = (message.thinking ?? '') + thinking; seen += thinking.length; }
        if (calls) (message.tool_calls ??= []).push(...calls);
        if (event.done) last = event;
      },
      get seen() { return seen; },
      end: () => last && {
        items: [message], text: message.content,
        calls: (message.tool_calls ?? []).map((c, i) => ({ id: String(i), name: c.function.name, input: c.function.arguments ?? {} })),
        usage: { input: last.prompt_eval_count, output: last.eval_count },
        cut: last.done_reason === 'length',
      },
    };
  },
};

export class ModelError extends Error {
  constructor(message, { status = 0, code = '', retryAfter = 0 } = {}) {
    super(message);
    Object.assign(this, { status, code: String(code ?? ''), retryAfter });
  }
}

const AGENT = 'agent-office/0.1.0'; // always the truth: some services only allow agents they know

/**
 * Sends one request and hands over each JSON message as it streams in.
 * Node's own fetch gives up after five silent minutes, which a slow local
 * model or a long think can exceed, so this uses plain requests.
 */
export function post(url, { key, body, signal, onMessage, method = 'POST', quietMs = 20 * 60_000 }) {
  return new Promise((done, fail) => {
    const target = new URL(url);
    const payload = body ? JSON.stringify(body) : '';
    const req = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, {
      method, signal,
      headers: { 'user-agent': AGENT, ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}), ...(key ? { authorization: `Bearer ${key}` } : {}) },
    }, (res) => {
      res.setEncoding('utf8');
      const ok = res.statusCode >= 200 && res.statusCode < 300;
      let rest = '';
      const line = (raw) => {
        const data = raw.startsWith('data:') ? raw.slice(5).trim() : raw.trim();
        if (!data.startsWith('{')) return; // blank lines, "event:" names, comments and [DONE]
        onMessage(JSON.parse(data));
      };
      res.on('data', (chunk) => {
        rest += chunk;
        if (!ok || !onMessage) return;
        const lines = rest.split('\n');
        rest = lines.pop();
        try { lines.forEach(line); } catch (error) { onMessage = () => {}; rest = ''; fail(error instanceof SyntaxError ? new ModelError('The server sent something unreadable.') : error); req.destroy(); } // not destroy(error): with the answer already in, nobody would catch it
      });
      res.on('error', fail);
      res.on('end', () => {
        if (!ok) {
          let error = {};
          try { const said = JSON.parse(rest); error = said.error ?? (typeof said.detail === 'string' ? said.detail : {}); } catch { /* not JSON */ }
          if (typeof error === 'string') error = { message: error };
          fail(new ModelError(error.message ?? `The server answered ${res.statusCode}.`, { status: res.statusCode, code: error.code ?? error.type, retryAfter: Number(res.headers['retry-after']) || 0 }));
          return;
        }
        try {
          if (!onMessage) done(JSON.parse(rest));
          else { if (rest) line(rest); done(); }
        } catch (error) { fail(error instanceof SyntaxError ? new ModelError('The server sent something unreadable.') : error); }
      });
    });
    req.setTimeout(quietMs, () => req.destroy(new ModelError('The model stopped answering.', { code: 'quiet' })));
    req.on('error', fail);
    req.end(payload);
  });
}
