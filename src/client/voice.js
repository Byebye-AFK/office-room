const PROBLEMS = {
  'not-allowed': 'The browser blocked the microphone. Allow it for this page to talk by voice.',
  'service-not-allowed': 'This browser has speech recognition turned off. Try Chrome or Safari, or type instead.',
  'audio-capture': 'No microphone was found. Connect one, or type instead.',
  'language-not-supported': 'This browser can\'t recognise your language. You can still type.',
  network: 'Speech recognition can\'t reach its service. Try Chrome or Safari, or type instead.',
};
const FATAL = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];

/**
 * The microphone, turned into text. While open it keeps listening: a pause ends
 * what you said and hands it over, and it starts afresh when the browser stops.
 */
export class Ears {
  constructor({ Recognition, lang = 'en-US', quietMs = 1500, onHearing = () => {}, onSaid, onProblem }) {
    Object.assign(this, { Recognition, lang, quietMs, onHearing, onSaid, onProblem });
    this.wanted = false;
    this.current = null; // one browser recognition at a time; it can't be reused straight away
    this.failures = 0;
  }

  open() { this.wanted = true; this.failures = 0; this.#begin(); }

  /** Stops at once. Anything half-said is dropped. */
  close() {
    this.wanted = false;
    clearTimeout(this.retry);
    if (this.current) { this.current.over = true; clearTimeout(this.current.quiet); this.current.recognition.abort(); }
  }

  /** You let go of the key: hand over what was said once the browser has finished with it. */
  finish() {
    this.wanted = false;
    clearTimeout(this.retry);
    if (this.current && !this.current.over) { clearTimeout(this.current.quiet); this.current.recognition.stop(); } else this.onSaid('');
  }

  #begin() {
    if (!this.wanted || this.current) return;
    const recognition = new this.Recognition();
    Object.assign(recognition, { lang: this.lang, continuous: true, interimResults: true });
    const turn = { recognition, text: '', over: false, quiet: null };
    this.current = turn;
    const handOver = () => {
      if (turn.over) return;
      turn.over = true;
      const said = turn.text.trim();
      if (said || !this.wanted) this.onSaid(said);
    };
    recognition.onresult = (event) => {
      if (turn.over) return;
      this.failures = 0;
      turn.text = [...event.results].map((r) => r[0].transcript.trim()).filter(Boolean).join(' ');
      this.onHearing(turn.text);
      clearTimeout(turn.quiet);
      // While a key is held, only letting go ends it.
      if (Number.isFinite(this.quietMs)) turn.quiet = setTimeout(() => { handOver(); recognition.abort(); }, this.quietMs);
    };
    recognition.onerror = ({ error }) => {
      if (turn.over || error === 'aborted' || error === 'no-speech') return;
      this.failures++;
      if (!FATAL.includes(error) && this.failures < 3) return;
      turn.over = true;
      this.wanted = false;
      this.onProblem(PROBLEMS[error] ?? `Voice didn't work (${error}). You can still type.`);
    };
    recognition.onend = () => {
      clearTimeout(turn.quiet);
      this.current = null;
      handOver();
      if (this.wanted) this.retry = setTimeout(() => this.#begin(), this.failures ? 1000 : 120);
    };
    try { recognition.start(); } catch (error) {
      this.current = null;
      this.wanted = false;
      this.onProblem(`Voice didn't work (${error.message}). You can still type.`);
    }
  }
}

// Which of the people have a woman's voice; the rest have a man's.
const WOMEN = ['sofia', 'ingrid', 'desk2', 'desk4', 'desk6', 'desk8'];
// Everyday voices found on Macs, Windows and in Chrome, best first. Computers
// also come with joke voices, so an unknown one is only used if none of these is there.
const KNOWN = {
  women: ['Ava', 'Samantha', 'Allison', 'Zoe', 'Karen', 'Moira', 'Serena', 'Tessa', 'Susan', 'Kate', 'Fiona', 'Zira', 'Jenny', 'Aria', 'Hazel', 'Google US English', 'Google UK English Female'],
  men: ['Evan', 'Tom', 'Alex', 'Daniel', 'Nathan', 'Aaron', 'Arthur', 'Oliver', 'Lee', 'Gordon', 'Reed', 'David', 'Mark', 'Guy', 'George', 'Google UK English Male'],
};
const named = (voice, name) => new RegExp(`(^|\\s)${name}($|\\s|\\()`, 'i').test(voice.name);

/** The voice for one of the people: always the same one on the same computer. */
export function voiceFor(look, voices, lang = 'en-US') {
  const speaks = voices.filter((v) => v.lang.replace('_', '-').slice(0, 2).toLowerCase() === lang.slice(0, 2).toLowerCase());
  const nearby = speaks.filter((v) => v.localService); // voices on the computer itself keep replies private
  const pool = nearby.length ? nearby : speaks;
  const woman = WOMEN.includes(look);
  const place = Math.max(0, (woman ? WOMEN : ['morgan', 'dante', 'desk1', 'desk3', 'desk5', 'desk7']).indexOf(look));
  const known = KNOWN[woman ? 'women' : 'men'].map((name) => pool.find((v) => named(v, name))).filter(Boolean);
  const choice = known.length ? known[place % known.length] : pool.find((v) => v.default) ?? pool[0] ?? null;
  // Sharing a voice? Then pitch tells people apart.
  const round = known.length ? Math.floor(place / known.length) : place + (woman ? 3 : 0);
  return { voice: choice, pitch: known.length ? 1 - round * 0.12 : (woman ? 1.15 : 0.8) - (place % 3) * 0.06 };
}

/** What to say out loud for a written reply: no symbols, code or links, and not a whole report. */
export function sayable(text, limit = 420) {
  const plain = String(text)
    .replace(/^\(Simulated\)\s*/, '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/^\s*\|.*$/gm, '')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*`]|__|~~/g, '');
  const lines = plain.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (/[.!?:;,]$/.test(l) ? l : `${l}.`));
  const sentences = lines.join(' ').match(/.+?[.!?]+(?=\s|$)|.+$/g)?.map((s) => s.trim()) ?? [];
  const out = [];
  let length = 0;
  for (const s of sentences) {
    if (length && length + s.length > limit) { out.push('The rest is in the chat.'); break; }
    out.push(s.length > limit ? `${s.slice(0, limit)}...` : s);
    length += s.length;
  }
  return out;
}

/** Reads replies out loud, one sentence at a time because browsers cut long ones off. */
export class Mouth {
  constructor({ synth = globalThis.speechSynthesis, Utterance = globalThis.SpeechSynthesisUtterance, lang = 'en-US' } = {}) {
    Object.assign(this, { synth, Utterance, lang });
    this.now = null; // who is talking
    synth?.getVoices(); // some browsers only load them once asked
  }

  say(text, { id, look }, done = () => {}) {
    this.stop();
    const sentences = sayable(text);
    if (!this.synth || !sentences.length) { done(); return; }
    const turn = { id, done };
    this.now = turn;
    const { voice, pitch } = voiceFor(look, this.synth.getVoices(), this.lang);
    const next = () => {
      if (this.now !== turn) return;
      clearTimeout(this.watchdog);
      const sentence = sentences.shift();
      if (!sentence) { this.now = null; done(); return; }
      const u = new this.Utterance(sentence);
      Object.assign(u, { lang: voice?.lang ?? this.lang, pitch, rate: 1.05 });
      if (voice) u.voice = voice;
      let ended = false;
      const end = () => { if (!ended) { ended = true; next(); } };
      u.onend = u.onerror = end;
      this.utterance = u; // some browsers forget one that nobody holds, and then never finish it
      this.watchdog = setTimeout(end, 5000 + sentence.length * 130);
      this.synth.speak(u);
    };
    next();
  }

  stop() {
    const turn = this.now;
    this.now = null;
    clearTimeout(this.watchdog);
    if (!turn) return;
    this.synth.cancel();
    turn.done();
  }
}

const Recognition = globalThis.window?.SpeechRecognition ?? globalThis.window?.webkitSpeechRecognition;

/** Whether this page can listen. The online demo's page isn't allowed to use the microphone. */
export const canListen = Boolean(Recognition) && !globalThis.window?.AGENT_OFFICE_DEMO;
export const canSpeak = Boolean(globalThis.speechSynthesis && globalThis.SpeechSynthesisUtterance);

const lang = globalThis.navigator?.language || 'en-US';
export const createEars = (options) => new Ears({ Recognition, lang, ...options });
export const createMouth = () => new Mouth({ lang });
