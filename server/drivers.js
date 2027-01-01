import { makerOf } from '../src/core/models.js';

/** Sends each agent's work to whatever runs their model. */
// Kimi lets its members use their plan through Claude Code, which is what runs Claude.
const THROUGH_CLAUDE = new Set(['claude', 'kimi-plan']);

export class Drivers {
  constructor({ claude, models, agy = null }) { Object.assign(this, { claude, models, agy }); }

  #for(agent) {
    const maker = makerOf(agent.model);
    if (maker === 'antigravity' && this.agy) return this.agy;
    return THROUGH_CLAUDE.has(maker) ? this.claude : this.models;
  }

  attach(office) { this.claude.attach(office); this.models.attach(office); this.agy?.attach(office); }
  send(agent, ...rest) { return this.#for(agent).send(agent, ...rest); }
  interrupt(agent) { return this.#for(agent).interrupt(agent); }
  kill(agent) { return this.#for(agent).kill(agent); }
  configure(agent) { return this.#for(agent).configure(agent); }
  answerApproval(agent, ...rest) { return this.#for(agent).answerApproval(agent, ...rest); }

  // Everyone's work is an ordinary git copy, whoever did it.
  merge(agent) { return this.claude.merge(agent); }
  review(agent) { return this.claude.review(agent); }
  async dismiss(agent) {
    await this.models.forget(agent);
    await this.claude.dismiss(agent);
  }

  async closeAll() { await Promise.all([this.claude.closeAll(), this.models.closeAll(), this.agy?.closeAll()]); }
}
