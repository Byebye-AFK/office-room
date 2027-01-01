import { canListen, canSpeak, createEars } from './voice.js';
import { renderMarkdown } from './markdown.js';
import { statusColor, statusLabel } from './status.js';

const $ = (id) => document.getElementById(id);
const money = (n) => `$${n.toFixed(2)}`;
const small = (n) => `$${n < 1 ? n.toFixed(2) : n}`;
const recall = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage may be blocked */ } };
const COMPANIES = { claude: 'Claude', antigravity: 'Antigravity', openai: 'OpenAI', kimi: 'Kimi', local: 'This computer' };
const EFFORTS = [['low', 'Quick'], ['medium', 'Normal'], ['high', 'Careful']];

/** Small DOM helper. Text always goes in as text, never as markup. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}
const CALL_STATUS = { listening: 'Listening', hearing: 'Listening', thinking: 'Working on it, you can keep talking', speaking: 'Talking', muted: 'You are muted', approval: 'Needs your OK: press E at them, or open the monitor', sending: 'Let go of T to send' };
const label = (text, field) => el('label', {}, text, field);

export class Hud {
  constructor({ send, onDrop, onView, onClose, onCall, onMute, onCutIn, onListen, onVoices, onSound, onSharp, play }) {
    Object.assign(this, { onCall, onMute, onCutIn, onListen, onVoices, onSound, onSharp, play });
    this.sendCommand = send;
    this.onDrop = onDrop;
    this.onView = onView;
    this.onClose = onClose;
    this.state = null;
    this.info = {};
    this.online = true;
    this.chatId = null;
    this.callId = null; // who the strip at the top is about
    this.drafts = new Map();
    const savedWidth = Number(recall('agent-office-chat-width'));
    if (savedWidth >= 320) this.#setChatWidth(savedWidth, false);
    this.#bar();
    for (const id of ['hire', 'monitor', 'welcome']) $(id).addEventListener('close', () => onClose());
  }

  /** Runs a command; problems show as a message instead of vanishing. */
  async run(command, onError = (text) => this.toast(text), onValue = () => {}) {
    try { onValue(await this.sendCommand(command)); return true; } catch (error) { this.play('refuse'); onError(error.message); return false; }
  }

  get busy() { return this.chatId !== null || Boolean(document.querySelector('dialog[open]')); }

  toast(text) {
    const node = el('div', {}, text);
    $('toasts').append(node);
    while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
    setTimeout(() => node.remove(), 5000);
  }

  prompt(text) {
    $('prompt').hidden = !text;
    if (text && $('prompt').textContent !== text) $('prompt').textContent = text;
  }

  #bar() {
    $('bar').append(
      el('span', { id: 'holding' }), el('button', { type: 'button', id: 'drop', onclick: () => this.onDrop() }, el('kbd', {}, 'G'), 'Put down'),
      el('button', { type: 'button', id: 'view', onclick: () => this.onView() }, el('kbd', {}, 'V'), 'First person'),
      el('button', { type: 'button', onclick: () => this.openMonitor() }, el('kbd', {}, 'M'), 'Monitor'),
    );
    if (canSpeak) $('bar').append(el('button', { type: 'button', id: 'voices', onclick: () => this.onVoices() }, 'Voices on'));
    $('bar').append(
      el('button', { type: 'button', id: 'sound', onclick: () => this.onSound() }, el('kbd', {}, 'N'), 'Sound on'),
      el('button', { type: 'button', id: 'sharp', onclick: () => this.onSharp?.() }, 'Quality: Auto'),
    );
    $('voice-keys').hidden = !canListen;
    this.setHolding(null);
  }

  setSound(on) { $('sound').lastChild.textContent = on ? 'Sound on' : 'Sound off'; }

  setSharp(locked) { if ($('sharp')) $('sharp').textContent = locked ? 'Quality: Sharp' : 'Quality: Auto'; }

  setVoices(on) { if (canSpeak) $('voices').textContent = on ? 'Voices on' : 'Voices off'; }

  /** The strip at the top while you're on a call or holding the key to talk. */
  showCall(call) {
    const strip = $('call');
    if (this.callId !== (call?.id ?? null)) {
      this.callId = call?.id ?? null;
      strip.replaceChildren(...(call ? [
        el('div', { className: 'row' }, el('i'), el('b', {}, call.name), el('span', { role: 'status' }),
          ...(call.holding ? [] : [
            el('button', { type: 'button', className: 'cut', onclick: () => this.onCutIn() }, el('kbd', {}, 'T'), 'Cut in'),
            el('button', { type: 'button', className: 'mute', onclick: () => this.onMute() }, el('kbd', {}, 'X'), el('span', {}, 'Mute')),
            el('button', { type: 'button', className: 'go', onclick: () => this.onCall(call.id) }, el('kbd', {}, 'C'), 'Hang up')])),
        el('p', { className: 'words' })] : []));
    }
    strip.hidden = !call;
    document.body.classList.toggle('calling', Boolean(call));
    this.#callButton();
    if (!call) return;
    strip.dataset.status = call.status;
    const status = strip.querySelector('[role=status]');
    if (status.textContent !== CALL_STATUS[call.status]) status.textContent = CALL_STATUS[call.status];
    const words = strip.querySelector('.words');
    words.textContent = call.caption.length > 240 ? `...${call.caption.slice(-240)}` : call.caption;
    words.hidden = !call.caption;
    if (call.holding) return;
    strip.querySelector('.cut').hidden = call.status !== 'speaking';
    strip.querySelector('.mute').lastChild.textContent = call.muted ? 'Unmute' : 'Mute';
  }

  #callButton() {
    const button = $('call-them');
    if (!button) return;
    const on = this.callId === this.chatId;
    button.textContent = on ? 'Hang up' : 'Call';
    button.classList.toggle('go', on);
    $('speak').hidden = this.callId !== null;
  }

  setHolding(name, throwable = false) {
    $('holding').textContent = !name ? 'Empty hands' : throwable ? `Click to throw ${name}` : `${name[0].toUpperCase()}${name.slice(1)} in hand`;
    $('drop').hidden = !name;
  }

  setRoom(room) {
    if (room === this.room) return;
    this.room = room;
    document.body.dataset.room = room.name;
  }

  setView(third) { $('view').lastChild.textContent = third ? 'Third person' : 'First person'; }

  update(state, info) {
    this.state = state;
    this.info = info;
    this.#status();
    if (this.chatId) this.#renderChat();
    if ($('monitor').open) { this.#renderMonitor(); this.#renderModels(); }
    if ($('hire').open) this.refreshHire?.();
    if (state.models.makers.some((m) => m.welcome)) this.#welcomePlan();
  }

  /** Shown once, after the first sign-in to ChatGPT. */
  #welcomePlan() {
    if (this.planDialog) return;
    const dialog = this.planDialog = el('dialog', { 'aria-labelledby': 'plan-title' });
    dialog.append(el('h2', { id: 'plan-title' }, 'You\'re using your ChatGPT plan'),
      el('p', {}, 'Agents you hire on it use your ChatGPT plan. You can manage usage in ', el('a', { href: 'https://chatgpt.com/settings/usage', target: '_blank', rel: 'noopener noreferrer' }, 'ChatGPT settings'), '.'),
      el('button', { type: 'button', className: 'go', onclick: () => dialog.close() }, 'Got it'));
    dialog.addEventListener('close', async () => { dialog.remove(); await this.run({ type: 'welcomed' }); this.planDialog = null; });
    document.body.append(dialog);
    if (document.pointerLockElement) document.exitPointerLock();
    dialog.showModal();
  }

  #modelName(id) { return this.state.models.list.find((m) => m.id === id)?.name ?? id.split('/').at(-1); }

  /** A menu of every model that can be used now, by maker. */
  #modelMenu(current, onPick, label) {
    const { makers, list } = this.state.models;
    const menu = el('select', { 'aria-label': label }, ...makers.map((maker) => {
      const group = el('optgroup', { label: maker.name }, ...list.filter((m) => m.maker === maker.id && (!m.problem || m.id === current)).map((m) => el('option', { value: m.id }, m.name)));
      return group.childElementCount && group;
    }).filter(Boolean));
    if (!list.some((m) => m.id === current)) menu.append(el('option', { value: current }, `${this.#modelName(current)} (not found)`));
    menu.value = current;
    menu.onchange = async () => { if (!await onPick(menu.value)) menu.value = current; };
    return menu;
  }

  setOnline(online) { this.online = online; if (this.state) this.#status(); }

  #status() {
    const { state, info } = this;
    const need = state.agents.filter((a) => a.status === 'approval');
    $('status').replaceChildren(...[
      !this.online && el('span', { className: 'alert' }, 'Reconnecting to the office server'),
      el('span', {}, info.mode === 'sim' ? 'Simulated agents, nothing is spent' : `Project: ${info.project}`),
      el('span', {}, `${money(state.spentToday)} of ${money(state.caps.dailyCapUsd)} today`),
      state.paused && el('span', { className: 'alert' }, 'Office budget used up'),
      need.length > 0 && el('span', { className: 'alert' }, `${need.map((a) => a.name).join(', ')} need${need.length === 1 ? 's' : ''} your OK`),
    ].filter(Boolean));
  }

  // ---- talking to one agent ---------------------------------------------------

  openChat(id) {
    this.closeChat(false);
    this.chatId = id;
    const chat = $('chat');
    const text = el('textarea', { id: 'message', 'aria-label': 'Message', maxLength: 8000, value: this.drafts.get(id) ?? '' });
    text.addEventListener('input', () => this.drafts.set(id, text.value));
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
    const submit = async () => {
      const message = text.value.trim();
      if (!message) return;
      this.stopListening();
      if (await this.run({ type: 'talk', id, text: message })) { text.value = ''; this.drafts.delete(id); }
    };
    // Speak writes what you say into the box, so you can check it before sending.
    const mic = el('button', { type: 'button', id: 'speak' }, 'Speak');
    const call = el('button', { type: 'button', id: 'call-them', onclick: () => { this.stopListening(); this.onCall(id); } }, 'Call');
    mic.onclick = () => {
      if (this.listening) { this.listening.finish(); this.stopListening(false); return; }
      let before = text.value.trim();
      const put = (said) => { text.value = [before, said].filter(Boolean).join(' '); this.drafts.set(id, text.value); };
      this.onListen();
      this.listening = createEars({ quietMs: Infinity, onHearing: put, onSaid: (said) => { if (chat.contains(text)) { put(said); before = text.value; } }, onProblem: (problem) => { this.stopListening(); this.toast(problem); } });
      this.listening.open();
      if (this.listening) mic.textContent = 'Listening, press to stop';
    };
    chat.replaceChildren(
      this.#resizeHandle(),
      el('div', { id: 'who' }), el('div', { id: 'actions' }),
      el('div', { id: 'log', tabIndex: 0 }),
      el('form', { id: 'say', onsubmit: (e) => { e.preventDefault(); submit(); } }, text,
        el('div', { className: 'row' }, el('button', { type: 'submit', className: 'go' }, 'Send'), canListen && mic, canListen && call, el('button', { type: 'button', onclick: () => this.closeChat() }, 'Close'))),
    );
    chat.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); this.closeChat(); } };
    chat.hidden = false;
    document.body.classList.add('chatting');
    this.chatKey = this.actionKey = null;
    if (canListen) this.#callButton();
    this.#renderChat();
    text.focus();
  }

  #chatBounds() {
    return { min: 320, max: Math.max(320, Math.min(960, innerWidth - 40)) };
  }

  #setChatWidth(px, save = true) {
    const { min, max } = this.#chatBounds();
    const width = Math.round(Math.min(max, Math.max(min, px)));
    document.documentElement.style.setProperty('--chat-w', `${width}px`);
    const handle = $('chat-resize');
    if (handle) {
      handle.setAttribute('aria-valuemax', String(max));
      handle.setAttribute('aria-valuenow', String(width));
    }
    if (save) remember('agent-office-chat-width', String(width));
    return width;
  }

  #resizeHandle() {
    const { min, max } = this.#chatBounds();
    const current = Math.round($('chat').getBoundingClientRect().width || Number(recall('agent-office-chat-width')) || 440);
    const handle = el('div', {
      id: 'chat-resize',
      role: 'separator',
      tabIndex: 0,
      'aria-orientation': 'vertical',
      'aria-label': 'Resize chat panel',
      'aria-valuemin': String(min),
      'aria-valuemax': String(max),
      'aria-valuenow': String(current),
      title: 'Drag to resize (double-click to reset)',
    });
    let dragging = false;
    const stop = (e) => {
      if (!dragging) return;
      dragging = false;
      delete $('chat').dataset.resizing;
      if (e?.pointerId != null && handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      this.#setChatWidth($('chat').getBoundingClientRect().width, true);
    };
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      $('chat').dataset.resizing = '1';
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.#setChatWidth(innerWidth - e.clientX, false);
    });
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
    handle.addEventListener('dblclick', () => this.#setChatWidth(440, true));
    handle.addEventListener('keydown', (e) => {
      const now = $('chat').getBoundingClientRect().width || 440;
      const step = e.shiftKey ? 64 : 24;
      if (e.key === 'ArrowLeft') { e.preventDefault(); this.#setChatWidth(now + step, true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); this.#setChatWidth(now - step, true); }
      else if (e.key === 'Home') { e.preventDefault(); this.#setChatWidth(this.#chatBounds().max, true); }
      else if (e.key === 'End') { e.preventDefault(); this.#setChatWidth(this.#chatBounds().min, true); }
    });
    return handle;
  }

  closeChat(notify = true) {
    if (this.chatId === null) return;
    this.stopListening();
    this.chatId = null;
    $('chat').hidden = true;
    document.body.classList.remove('chatting');
    $('chat').replaceChildren();
    if (notify) this.onClose();
  }

  stopListening(drop = true) {
    if (drop) this.listening?.close();
    this.listening = null;
    if ($('speak')) $('speak').textContent = 'Speak';
  }

  #renderChat() {
    const a = this.state.agents.find((x) => x.id === this.chatId);
    if (!a) { this.closeChat(); return; }
    const boss = a.bossId === 'you' ? 'you' : this.state.agents.find((x) => x.id === a.bossId)?.name;
    const maker = this.state.models.makers.find((m) => a.model.startsWith(`${m.id}/`));
    $('who').replaceChildren(
      el('div', { className: 'row spread' }, el('h2', {}, a.name), el('span', { className: 'facts' }, el('i', { className: 'dot', style: `background:${statusColor(a)}` }), statusLabel(a))),
      el('p', { className: 'facts' }, `${a.kind === 'manager' ? 'Manager' : `Desk agent, works for ${boss}`} · ${this.#modelName(a.model)}, ${a.effort} thinking · ${money(a.spentToday)} today`),
      ...(maker?.plan ? [el('p', { className: 'facts' }, `Using ${maker.name}. `, this.#usageLink(maker))] : []),
      ...(a.status === 'working' ? [el('p', { className: 'facts' }, a.activity)] : []),
    );
    this.#renderActions(a);
    const key = `${a.log.length}|${a.log.at(-1)?.at}|${a.log.at(-1)?.text.length}`;
    if (key === this.chatKey) return;
    this.chatKey = key;
    const log = $('log');
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60 || !log.childElementCount;
    log.replaceChildren(...a.log.map((line) => {
      const system = line.who === 'you' || line.who === 'office';
      return el('div', { className: `msg${system ? ` ${line.who}` : ''}` },
        ...(system ? [line.text] : [el('b', {}, line.who), el('div', { className: 'md' }, renderMarkdown(line.text))]));
    }));
    if (!a.log.length) log.append(el('div', { className: 'msg office' }, a.kind === 'manager' ? 'Give a brief, and this manager will hire desk agents for it.' : 'Nothing said yet.'));
    if (atEnd) log.scrollTop = log.scrollHeight;
  }

  #renderActions(a) {
    const key = JSON.stringify([a.status, a.merged, a.interrupted, a.bossId, a.inbox, a.approvals, a.model, this.state.models.list.map((m) => [m.id, m.problem]), this.state.agents.filter((x) => x.kind === 'manager').map((x) => x.status === 'down')]);
    if (key === this.actionKey) return; // keep focus and open menus while nothing here changed
    this.actionKey = key;
    const button = (text, command, className = '') => el('button', { type: 'button', className, onclick: () => this.run({ id: a.id, ...command }) }, text);
    const parts = a.approvals.map((p) => el('div', { className: 'ask' }, el('b', {}, `${a.name} asks to:`), el('pre', {}, p.detail),
      el('div', { className: 'row' }, button('Allow', { type: 'approve', approvalId: p.id, allow: true }, 'go'), button('Refuse', { type: 'approve', approvalId: p.id, allow: false }))));
    const row = el('div', { className: 'row' });
    const running = a.status === 'working' || a.status === 'approval';
    if (a.status === 'down') row.append(button('Revive', { type: 'revive' }, 'go'));
    if (a.status === 'idle' && (a.interrupted || a.inbox)) row.append(button('Continue work', { type: 'continue' }, 'go'));
    if (running) row.append(button('Stop', { type: 'stop' }));
    if (a.kind === 'desk') {
      if (!running && !a.merged && a.status === 'done') row.append(button('Merge work', { type: 'merge' }, a.bossId === 'you' ? 'go' : ''));
      const boss = el('select', { 'aria-label': 'Boss' }, el('option', { value: 'you' }, 'Works for you'),
        ...this.state.agents.filter((m) => m.kind === 'manager').map((m) => el('option', { value: m.id, disabled: m.status === 'down' }, `Works for ${m.name}${m.status === 'down' ? ' (down)' : ''}`)));
      boss.value = a.bossId;
      boss.style.width = 'auto';
      boss.onchange = async () => { if (!await this.run({ type: 'assign', id: a.id, bossId: boss.value })) boss.value = a.bossId; };
      const clear = el('button', { type: 'button' }, 'Clear desk');
      clear.onclick = () => {
        if (a.merged || clear.dataset.sure) { this.run({ type: 'dismiss', id: a.id }); return; }
        clear.dataset.sure = '1';
        clear.textContent = 'Not merged. Clear anyway?';
      };
      row.append(boss, clear);
    } else {
      const team = this.state.agents.filter((x) => x.bossId === a.id);
      if (a.status === 'down' && team.length) parts.push(el('p', { className: 'facts' }, `${team.map((t) => t.name).join(', ')} will wait until ${a.name} is revived or you give them a new boss.`));
    }
    if (!running && a.status !== 'down') {
      const menu = this.#modelMenu(a.model, (model) => this.run({ type: 'model', id: a.id, model }), 'Model');
      menu.style.width = 'auto';
      row.append(menu);
    }
    if (row.childElementCount) parts.push(row);
    $('actions').replaceChildren(...parts);
  }

  // ---- hiring --------------------------------------------------------------------

  openHire(seat) {
    const dialog = $('hire');
    const sim = this.info.mode === 'sim';
    const models = () => this.state.models;
    let picked = recall('agent-office-model') ?? this.state.caps.deskModel;
    if (!models().list.some((m) => m.id === picked && !m.problem)) picked = this.state.caps.deskModel;
    let effort = recall('agent-office-effort') ?? 'medium';
    if (!EFFORTS.some(([id]) => id === effort)) effort = 'medium';
    let maker = models().list.find((m) => m.id === picked)?.maker ?? 'claude';

    const job = el('textarea', { required: true, maxLength: 8000, rows: 3, placeholder: 'For example: Add a dark theme to the settings page and test it.' });
    const name = el('input', { maxLength: 24, placeholder: 'Pick one for me' });
    const boss = el('select', {}, el('option', { value: 'you' }, 'You'), ...this.state.agents.filter((a) => a.kind === 'manager' && a.status !== 'down').map((a) => el('option', { value: a.id }, a.name)));
    const error = el('p', { className: 'error', role: 'alert', hidden: true });
    const fail = (text) => { error.textContent = text; error.hidden = !text; };
    const tabs = el('div', { className: 'tabs', role: 'group', 'aria-label': 'Who makes the model' });
    const cards = el('div', { className: 'cards' });
    const submit = el('button', { type: 'submit', className: 'go' });

    const price = (m) => (m.maker === 'local' ? 'Free' : models().makers.find((x) => x.id === m.maker).plan ? `On your ${models().makers.find((x) => x.id === m.maker).name}` : m.price ? `${small(m.price.input)} in, ${small(m.price.output)} out per million tokens` : 'On your Claude plan');
    const card = (m) => {
      const radio = el('input', { type: 'radio', name: 'model', value: m.id, checked: m.id === picked, disabled: Boolean(m.problem) });
      radio.onchange = () => { picked = m.id; draw(); };
      return el('label', { className: 'card' }, radio, el('b', {}, m.name), el('span', {}, m.about), el('small', {}, m.problem ? `Can't be used: ${m.problem}` : price(m)));
    };
    const ways = (company) => models().makers.filter((m) => m.company === company);
    // Shows a company, or one of the ways to pay it, starting with one that works.
    const show = (makers) => {
      maker = (makers.find((m) => m.ready) ?? makers[0]).id;
      const first = models().list.find((x) => x.maker === maker && !x.problem);
      if (first) picked = first.id;
      draw();
    };
    const tab = (name, key, on, onclick) => el('button', { type: 'button', 'data-key': key, 'aria-pressed': String(on), onclick }, name);
    const draw = () => {
      const { makers, list } = models();
      const focus = document.activeElement?.dataset?.key ?? (document.activeElement?.name === 'model' ? 'model' : null);
      const now = makers.find((m) => m.id === maker);
      tabs.replaceChildren(...Object.entries(COMPANIES).map(([id, text]) => tab(text, id, id === now.company, () => show(ways(id)))));
      const mine = list.filter((m) => m.maker === maker);
      const parts = [];
      const both = ways(now.company);
      if (both.length > 1) parts.push(el('div', { className: 'ways', role: 'group', 'aria-label': 'How to pay' }, ...both.map((m) => tab(!m.plan ? 'API key' : m.id === 'kimi-plan' ? 'My membership' : 'My ChatGPT plan', `way-${m.id}`, m.id === maker, () => show([m])))));
      if (maker === 'local') parts.push(this.#localPanel(mine, sim), ...mine.map(card));
      else if (now.ready) parts.push(...(now.plan ? [this.#planNote(now)] : []), ...mine.map(card));
      else parts.push(now.id === 'openai-plan' ? this.#signInPanel(now) : now.id === 'antigravity' ? this.#antigravityPanel(now) : this.#connectPanel(now), ...mine.map((m) => el('div', { className: 'card off' }, el('b', {}, m.name), el('span', {}, m.about), el('small', {}, price(m)))));
      cards.replaceChildren(...parts);
      const chosen = list.find((m) => m.id === picked);
      const ok = chosen && !chosen.problem && chosen.maker === maker;
      submit.disabled = !ok;
      submit.textContent = ok ? `Hire with ${chosen.name}` : 'Choose a model first';
      if (focus === 'model') cards.querySelector(`input[value="${CSS.escape(picked)}"]`)?.focus();
      else if (focus) form.querySelector(`[data-key="${focus}"]`)?.focus();
    };
    // Something connected or disappeared while the form was open. Leave a half-typed key alone.
    let seen = JSON.stringify(models());
    this.refreshHire = () => { const next = JSON.stringify(models()); if (next !== seen) { seen = next; const first = models().list.find((x) => x.maker === maker && !x.problem); if (first && models().list.find((x) => x.id === picked)?.maker !== maker) picked = first.id; draw(); } };

    const levels = el('div', { className: 'tabs', role: 'group', 'aria-label': 'How hard they think' });
    const drawLevels = () => levels.replaceChildren(...EFFORTS.map(([id, text]) => el('button', { type: 'button', 'aria-pressed': String(id === effort), onclick: () => { effort = id; drawLevels(); [...levels.children].find((b) => b.getAttribute('aria-pressed') === 'true').focus(); } }, text)));

    const form = el('form', {},
      el('div', { className: 'row spread' }, el('h2', {}, `Hire for desk ${seat + 1}`), el('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel')),
      label('What should they do?', job),
      el('div', { className: 'pair' }, label('Name', name), label('Reports to', boss)),
      el('fieldset', {}, el('legend', {}, 'Model'), tabs, cards),
      el('fieldset', {}, el('legend', {}, 'Thinking'), levels),
      el('footer', {}, error, submit));
    form.onsubmit = async (e) => {
      e.preventDefault();
      fail('');
      if (!await this.run({ type: 'hire', seat, job: job.value, name: name.value, bossId: boss.value, model: picked, effort }, fail)) return;
      remember('agent-office-model', picked);
      remember('agent-office-effort', effort);
      dialog.close();
    };
    draw();
    drawLevels();
    dialog.replaceChildren(form);
    dialog.showModal();
    job.focus();
  }

  #usageLink(maker) { return maker.usageUrl ? el('a', { href: maker.usageUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Manage usage') : ''; }

  #planNote(maker) {
    return el('p', { className: 'plan-note' }, el('b', {}, `Using ${maker.name}`), maker.account && ` ${maker.account} `, ' ', this.#usageLink(maker));
  }

  /** Signing in happens on OpenAI's own page. The office never sees the password. */
  #signInPanel(maker) {
    const problem = el('p', { className: 'error', role: 'alert', hidden: true });
    const waiting = el('p', { hidden: true });
    const begin = async (fresh) => {
      problem.hidden = true;
      const tab = window.open('about:blank', '_blank'); // opened now, while the click still allows it
      let url;
      if (!await this.run({ type: 'signIn', fresh }, (text) => { problem.textContent = text; problem.hidden = false; }, (value) => { url = value; })) { tab?.close(); return; }
      if (tab) { tab.opener = null; tab.location.replace(url); }
      waiting.replaceChildren('Finish signing in on the ChatGPT page. ', el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, tab ? 'Open it again' : 'Open the ChatGPT page'));
      waiting.hidden = false;
      waiting.scrollIntoView({ block: 'center' });
    };
    return el('div', { className: 'connect' }, el('b', {}, 'Use your ChatGPT plan'),
      el('p', {}, 'Work counts towards the usage in your ChatGPT plan or credits. OpenAI doesn\'t bill it per token.'),
      el('div', { className: 'row' }, el('button', { type: 'button', className: 'chatgpt', 'data-oai-siwc-button': '', onclick: () => begin(false) }, 'Continue with ChatGPT'),
        maker.returning && el('button', { type: 'button', onclick: () => begin(true) }, 'Use a different account')),
      waiting, problem,
      el('p', { className: 'facts' }, 'The sign-in is kept in a file only you can read, on this computer. Files these agents open are sent to OpenAI.'));
  }

  /** Asks for a company's key. It goes to the office server on this computer and never comes back to the page. */
  #connectPanel(maker) {
    const key = el('input', { type: 'password', autocomplete: 'off', spellcheck: false, 'aria-label': `${maker.name} API key`, placeholder: `Paste your ${maker.name} API key` });
    const problem = el('p', { className: 'error', role: 'alert', hidden: true });
    const save = el('button', { type: 'button', className: 'go' }, 'Connect');
    const connect = async () => {
      if (!key.value.trim()) { key.focus(); return; }
      problem.hidden = true;
      save.disabled = true;
      save.textContent = 'Checking';
      const ok = await this.run({ type: 'connect', maker: maker.id, key: key.value }, (text) => { problem.textContent = text; problem.hidden = false; });
      save.disabled = false;
      save.textContent = 'Connect';
      if (ok) { key.value = ''; this.play('done'); this.toast(`${maker.name} is connected.`); }
    };
    save.onclick = connect;
    key.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); connect(); } };
    const link = (text) => el('a', { href: maker.keyUrl, target: '_blank', rel: 'noopener noreferrer' }, text);
    return el('div', { className: 'connect' }, el('b', {}, `Connect ${maker.plan ? 'your ' : ''}${maker.name}`),
      maker.plan ? el('p', {}, 'Kimi gives members a key for other apps. Create it in the ', link('Kimi Code Console'), ' and paste it here. Work counts towards your membership. Your plan must include Kimi Code.')
        : el('p', {}, 'You need an API key. ', link('Get one here'), `. ${maker.note}, separately from any chat subscription.`),
      el('div', { className: 'row nowrap' }, key, save), problem,
      el('p', { className: 'facts' }, `The key is kept in a file only you can read, on this computer. Files these agents open are sent to ${COMPANIES[maker.company]}.`));
  }

  #antigravityPanel() {
    const check = el('button', { type: 'button' }, 'Check again');
    check.onclick = async () => {
      check.disabled = true;
      check.textContent = 'Checking';
      await this.run({ type: 'findAntigravity' });
      check.disabled = false;
      check.textContent = 'Check again';
    };
    return el('div', { className: 'connect' }, el('b', {}, 'Connect Antigravity'),
      el('p', {}, 'Install the Antigravity CLI (agy) and sign in by running ', el('code', {}, 'agy'), ' in your terminal, then check again.'),
      check);
  }

  #localPanel(found, sim) {
    const look = el('button', { type: 'button' }, 'Look again');
    look.onclick = async () => {
      look.disabled = true;
      look.textContent = 'Looking';
      await this.run({ type: 'findLocal' });
      look.disabled = false;
      look.textContent = 'Look again';
    };
    return el('div', { className: 'connect' }, el('b', {}, found.length ? 'Models on this computer' : 'No models found on this computer'),
      el('p', {}, found.length ? 'Free, and nothing leaves your computer. They are slower and make more mistakes than the paid ones.' : 'Start Ollama or LM Studio and download a model that can use tools, such as Qwen 3 or gpt-oss. Then look again.'),
      !sim && look);
  }

  // ---- monitor ---------------------------------------------------------------------

  openMonitor() {
    if (!this.state || document.querySelector('dialog[open]')) return;
    this.closeChat(false);
    if (document.pointerLockElement) document.exitPointerLock();
    const { caps } = this.state;
    const field = (value, max, step) => el('input', { type: 'number', min: 0, max, step, required: true, value: String(value) });
    const daily = field(caps.dailyCapUsd, 10000, 0.5);
    const each = field(caps.agentBudgetUsd, 1000, 0.5);
    const desks = field(caps.desks, 6, 1);
    desks.min = '1';
    const form = el('form', { className: 'caps' }, label('Office, $ per day', daily), label('Each agent, $ per day', each), label('Desks', desks), el('button', { type: 'submit' }, 'Save limits'));
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (await this.run({ type: 'caps', dailyCapUsd: daily.valueAsNumber, agentBudgetUsd: each.valueAsNumber, desks: desks.valueAsNumber })) this.toast('Limits saved.');
    };
    const dialog = $('monitor');
    dialog.replaceChildren(el('div', { className: 'row spread' }, el('h2', {}, 'Everyone in the office'), el('button', { type: 'button', onclick: () => dialog.close() }, 'Close')), el('div', { className: 'list', id: 'people' }), form, el('div', { id: 'models' }));
    this.monitorKey = this.modelsKey = null;
    this.#renderMonitor();
    this.#renderModels();
    dialog.showModal();
  }

  #renderMonitor() {
    const rows = this.state.agents.map((a) => [a.id, a.name, statusLabel(a), statusColor(a), a.status === 'working' ? a.activity : a.job || a.activity, money(a.spentToday)]);
    const key = JSON.stringify(rows);
    if (key === this.monitorKey) return;
    this.monitorKey = key;
    const focused = document.activeElement?.dataset?.agent;
    $('people').replaceChildren(...rows.map(([id, name, status, color, what, cost]) => el('button', { type: 'button', 'data-agent': id, onclick: () => { $('monitor').close(); this.openChat(id); } },
      el('b', {}, name), el('span', {}, el('i', { className: 'dot', style: `background:${color}` }), status), el('span', { className: 'what' }, what), el('span', { className: 'cost' }, cost))));
    if (focused) $('people').querySelector(`[data-agent="${CSS.escape(focused)}"]`)?.focus();
  }

  // Which model the managers hire, and which companies are connected.
  #renderModels() {
    const { models, caps } = this.state;
    const key = JSON.stringify([models, caps.deskModel]);
    if (key === this.modelsKey) return;
    this.modelsKey = key;
    const connected = models.makers.filter((m) => m.company !== 'claude' && m.company !== 'antigravity' && m.id !== 'local' && m.ready);
    $('models').replaceChildren(
      label('When managers hire, use', this.#modelMenu(caps.deskModel, async (deskModel) => { const ok = await this.run({ type: 'caps', deskModel }); if (ok) this.toast(`Managers now hire ${this.#modelName(deskModel)}.`); return ok; }, 'Model that managers hire')),
      ...(this.info.mode === 'sim' ? [] : connected.map((m) => el('button', { type: 'button', onclick: () => this.run({ type: 'disconnect', maker: m.id }) }, m.id === 'openai-plan' ? 'Sign out of ChatGPT' : `Disconnect ${m.name}${m.plan ? '' : ' API key'}`))));
  }

  lockedOut() {
    const dialog = $('welcome');
    dialog.replaceChildren(el('h2', {}, 'This link is missing its key'), el('p', {}, 'Open the full link that the office printed in your terminal. It changes each time the office starts.'));
    if (!dialog.open) dialog.showModal();
  }

  // ---- welcome -----------------------------------------------------------------------

  openWelcome(onStart) {
    const dialog = $('welcome');
    const sim = this.info.mode === 'sim';
    const items = [
      'Walk up to a manager and press E to give a brief. They hire desk agents for it.',
      canListen && 'To talk out loud, look at someone nearby and hold T while you speak, or press C to call them and keep talking.',
      'Go through the opening on the right to the desks. Press E at an empty one, choose a model and hire someone yourself.',
      'The weapons are in their own room, through the door in the right wall. Walk up to one and press E to take it with you.',
      'Almost anything small can be picked up and thrown: take a book off a shelf, then click to throw it at someone.',
      'Click to use a weapon. Two whacks with the bat make an agent think harder; the third knocks them out.',
      'Look at someone on the floor and press R to revive them. G puts a weapon down.',
    ].filter(Boolean);
    dialog.replaceChildren(el('h2', {}, 'Welcome to your office'), el('ul', {}, ...items.map((t) => el('li', {}, t))),
      el('p', { className: 'facts' }, sim ? 'The agents here are simulated: they act out work, follow all the rules, and cost nothing.' : `These are real AI agents working on ${this.info.project}. They stop at your limits: ${money(this.state.caps.agentBudgetUsd)} each and ${money(this.state.caps.dailyCapUsd)} in total per day.`),
      matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches ? el('p', { className: 'error' }, 'This prototype needs a keyboard and mouse to walk around.') : '',
      el('div', { className: 'row', style: 'margin-top:16px' }, el('button', { type: 'button', className: 'go', onclick: () => { dialog.close(); onStart(); } }, 'Walk in')));
    dialog.showModal();
  }
}
