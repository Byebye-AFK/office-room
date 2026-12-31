import { Office } from '../core/office.js';
import { pretendCatalogue } from '../core/models.js';
import { SimDriver } from '../core/sim-driver.js';

const KEY_NAME = 'agent-office-key';
const SAVE_KEY = 'agent-office-demo-v1';

/** Talks to the local office server, reconnecting if it goes away. */
class ServerConnection {
  constructor(handlers) {
    this.handlers = handlers;
    this.waiting = new Map();
    this.nextRef = 1;
    // The key arrives in the link and is kept for reloads of this tab.
    if (location.hash.length > 1) {
      sessionStorage.setItem(KEY_NAME, location.hash.slice(1));
      history.replaceState(null, '', location.pathname);
    }
    this.#connect();
  }

  #connect() {
    const ws = new WebSocket(`ws://${location.host}/ws`, ['office', `key-${sessionStorage.getItem(KEY_NAME) ?? ''}`]);
    this.ws = ws;
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === 'state') this.handlers.onState(message.state, message.info);
      else if (message.type === 'toast') this.handlers.onToast(message.text);
      else if (message.type === 'reply') {
        const waiting = this.waiting.get(message.ref);
        this.waiting.delete(message.ref);
        if (message.error) waiting?.reject(new Error(message.error));
        else waiting?.resolve(message.value);
      }
    };
    ws.onopen = () => this.handlers.onOnline(true);
    ws.onclose = ({ code }) => {
      if (code === 4001) { this.handlers.onLockedOut(); return; }
      this.handlers.onOnline(false);
      for (const { reject } of this.waiting.values()) reject(new Error('The office server is not answering.'));
      this.waiting.clear();
      setTimeout(() => this.#connect(), 1500);
    };
  }

  send(command) {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) { reject(new Error('The office server is not answering.')); return; }
      const ref = this.nextRef++;
      this.waiting.set(ref, { resolve, reject });
      this.ws.send(JSON.stringify({ ...command, ref }));
    });
  }
}

/** Runs the whole office inside the page with simulated agents. */
class DemoConnection {
  constructor(handlers) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(SAVE_KEY)); } catch { /* storage may be blocked; start fresh */ }
    let queued = false;
    const publish = () => {
      if (queued) return;
      queued = true;
      setTimeout(() => {
        queued = false;
        handlers.onState(structuredClone(this.office.snapshot()), { mode: 'sim' });
        try { localStorage.setItem(SAVE_KEY, JSON.stringify(this.office.serialize())); } catch { /* not saved; the demo still works */ }
      }, 60);
    };
    this.office = new Office({ driver: new SimDriver(), models: pretendCatalogue(), saved, onChange: publish, onToast: handlers.onToast });
    setInterval(() => this.office.tick(), 1000);
    handlers.onOnline(true);
    publish();
  }

  send(command) { return this.office.command(command); }
}

export function connect(handlers) {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  return local && !import.meta.env.DEV && !window.AGENT_OFFICE_DEMO ? new ServerConnection(handlers) : new DemoConnection(handlers);
}
