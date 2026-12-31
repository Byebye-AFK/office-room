const HANG_UP = /^(ok(ay)?[, ]+)?(hang up|end (the |this )?call|good ?bye|bye( bye)?)[.! ]*$/i;

/**
 * A phone call with one agent. You talk, a pause sends it, and they answer out
 * loud. The microphone is off while they talk, or they would hear themselves.
 */
export class Call {
  constructor({ agent, look, ears, mouth, send, onChange = () => {}, onEnd = () => {}, idleMs = 5 * 60_000, now = Date.now }) {
    Object.assign(this, { agent, look, mouth, send, onChange, onEnd, idleMs, now });
    this.id = agent.id;
    this.replies = [];
    this.hearing = false;
    this.speaking = false;
    this.muted = false;
    this.over = false;
    this.caption = '';
    this.lastActive = now();
    this.asked = new Set(agent.approvals.map((a) => a.id));
    this.ears = ears({
      onHearing: (text) => { this.hearing = true; this.lastActive = this.now(); this.#show(`You: ${text}`); },
      onSaid: (text) => this.#said(text),
      onProblem: (problem) => this.end(problem),
    });
    this.ears.open();
  }

  get status() {
    if (this.speaking) return 'speaking';
    if (this.agent.approvals.length) return 'approval';
    if (this.hearing) return 'hearing';
    if (this.muted) return 'muted';
    return this.agent.status === 'working' ? 'thinking' : 'listening';
  }

  #show(caption) { this.caption = caption; this.onChange(); }

  #said(text) {
    this.hearing = false;
    if (this.over) return;
    this.lastActive = this.now();
    if (HANG_UP.test(text)) { this.end(); return; }
    if (/[\p{L}\p{N}]/u.test(text)) { this.#show(`You: ${text}`); this.send(text); }
    this.#next();
  }

  /** Something the agent said, to be read out when nobody else is talking. */
  reply(text) { if (!this.over) { this.replies.push(text); this.#next(); } }

  #next() {
    if (this.over || this.speaking || this.hearing) return;
    const text = this.replies.shift();
    if (text === undefined) { if (!this.muted) this.ears.open(); this.onChange(); return; }
    this.speaking = true;
    this.ears.close();
    this.#show(`${this.agent.name}: ${text}`);
    this.mouth.say(text, { id: this.id, look: this.look }, () => {
      this.speaking = false;
      this.lastActive = this.now();
      this.#next();
    });
  }

  /** Cuts them off so you can talk. */
  interrupt() { this.replies = []; if (this.speaking) this.mouth.stop(); }

  mute() {
    this.muted = !this.muted;
    this.hearing = false;
    this.lastActive = this.now();
    if (this.muted) this.ears.close();
    this.#next();
  }

  update(agent) {
    if (this.over) return;
    if (!agent) { this.end(`${this.agent.name} left the office. Call ended.`); return; }
    this.agent = agent;
    if (agent.status === 'down') { this.end(`${agent.name} was knocked out. Call ended.`); return; }
    for (const a of agent.approvals) {
      if (this.asked.has(a.id)) continue;
      this.asked.add(a.id);
      this.reply('I need your okay for something. It\'s on your screen.');
    }
    this.onChange();
  }

  /** Hangs up by itself when it's been quiet for long, so the microphone isn't left on. */
  tick() {
    if (this.speaking || this.hearing || this.agent.status === 'working') this.lastActive = this.now();
    else if (this.now() - this.lastActive > this.idleMs) this.end('Nobody spoke for a while, so the call ended.');
  }

  end(reason = '') {
    if (this.over) return;
    this.over = true;
    this.replies = [];
    this.ears.close();
    if (this.speaking) this.mouth.stop();
    this.onEnd(reason);
  }
}
