import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Call } from '../src/client/call.js';
import { Ears, Mouth, sayable, voiceFor } from '../src/client/voice.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A stand-in for the browser's speech recognition, which only one page part may use at a time.
function fakeRecognition() {
  const all = [];
  return { all, get live() { return all.filter((r) => r.on); }, Recognition: class {
    constructor() { all.push(this); this.on = false; }
    start() { assert.equal(all.filter((r) => r.on).length, 0, 'two recognitions at once'); this.on = true; }
    #end() { if (this.on) setTimeout(() => { this.on = false; this.onend(); }, 1); }
    abort() { this.#end(); }
    stop() { this.#end(); }
    hear(...parts) { this.onresult({ results: parts.map((transcript) => [{ transcript }]) }); }
    fail(error) { this.onerror({ error }); this.#end(); }
  } };
}

function listen(options = {}) {
  const mic = fakeRecognition();
  const said = [];
  const problems = [];
  const ears = new Ears({ Recognition: mic.Recognition, quietMs: 20, onSaid: (t) => said.push(t), onProblem: (p) => problems.push(p), ...options });
  return { mic, said, problems, ears };
}

test('a pause ends a sentence and listening goes on', async () => {
  const { mic, said, ears } = listen();
  ears.open();
  mic.live[0].hear('add a');
  await wait(10);
  mic.live[0].hear('add a login page', ' and test it');
  await wait(200);
  assert.deepEqual(said, ['add a login page and test it']);
  mic.live[0].hear('thanks');
  await wait(200);
  assert.deepEqual(said, ['add a login page and test it', 'thanks']);
  assert.equal(mic.live.length, 1);
  ears.close();
  await wait(150);
  assert.equal(mic.live.length, 0);
});

test('the browser stopping by itself loses nothing', async () => {
  const { mic, said, ears } = listen({ quietMs: 5000 });
  ears.open();
  mic.live[0].hear('half a thought');
  mic.live[0].stop();
  await wait(200);
  assert.deepEqual(said, ['half a thought']);
  assert.equal(mic.live.length, 1);
  ears.close();
});

test('closing and opening quickly never runs two microphones', async () => {
  const { mic, said, ears } = listen();
  for (let i = 0; i < 5; i++) { ears.open(); ears.close(); }
  ears.open();
  await wait(200);
  assert.equal(mic.live.length, 1);
  assert.deepEqual(said, []);
  ears.close();
});

test('holding a key only ends when you let go', async () => {
  const { mic, said, ears } = listen({ quietMs: Infinity });
  ears.open();
  mic.live[0].hear('wait');
  await wait(50);
  assert.deepEqual(said, []);
  mic.live[0].hear('wait for it');
  ears.finish();
  await wait(20);
  assert.deepEqual(said, ['wait for it']);
  ears.open();
  await wait(5);
  ears.finish();
  await wait(20);
  assert.deepEqual(said, ['wait for it', '']);
});

test('a blocked microphone is reported once and not retried; a hiccup is retried', async () => {
  const blocked = listen();
  blocked.ears.open();
  blocked.mic.live[0].fail('not-allowed');
  await wait(200);
  assert.equal(blocked.problems.length, 1);
  assert.equal(blocked.mic.all.length, 1);
  const shaky = listen();
  shaky.ears.open();
  shaky.mic.live[0].fail('no-speech');
  await wait(200);
  assert.equal(shaky.problems.length, 0);
  assert.equal(shaky.mic.live.length, 1);
  shaky.ears.close();
});

function phone(options = {}) {
  const log = [];
  let clock = 0;
  let done = null;
  const heard = {};
  const mouth = { say: (text, who, end) => { log.push(`says ${text}`); done = end; }, stop: () => { log.push('cut off'); done(); } };
  const agent = { id: 'manager-1', name: 'Sofia', status: 'idle', approvals: [] };
  const call = new Call({
    agent, look: 'sofia', mouth, now: () => clock, send: (t) => log.push(`send ${t}`), onEnd: (r) => log.push(`end ${r}`),
    ears: (on) => { Object.assign(heard, on); return { open: () => log.push('mic on'), close: () => log.push('mic off') }; }, ...options,
  });
  return { call, log, agent, heard, finishTalking: () => done(), later: (ms) => { clock += ms; call.tick(); } };
}

test('a call goes back and forth with the microphone off while they talk', () => {
  const { call, log, heard, finishTalking } = phone();
  heard.onSaid('how is it going');
  call.reply('Fine.');
  call.reply('Two left.');
  assert.equal(call.status, 'speaking');
  finishTalking();
  finishTalking();
  assert.equal(call.status, 'listening');
  assert.deepEqual(log, ['mic on', 'send how is it going', 'mic on', 'mic off', 'says Fine.', 'mic off', 'says Two left.', 'mic on']);
});

test('they wait for you to finish before answering', () => {
  const { call, log, heard } = phone();
  heard.onHearing('and also');
  call.reply('Done.');
  assert.ok(!log.includes('says Done.'));
  heard.onSaid('and also this');
  assert.deepEqual(log.slice(-3), ['send and also this', 'mic off', 'says Done.']);
});

test('cutting in drops the rest, and muting keeps the microphone off', () => {
  const { call, log } = phone();
  call.reply('One.');
  call.reply('Two.');
  call.interrupt();
  assert.ok(!log.includes('says Two.'));
  assert.equal(log.at(-1), 'mic on');
  call.mute();
  assert.equal(call.status, 'muted');
  assert.equal(log.at(-1), 'mic off');
});

test('noise is not sent, and goodbye hangs up without costing anything', () => {
  const { log, heard } = phone();
  heard.onSaid('');
  heard.onSaid('...');
  heard.onSaid('Goodbye.');
  assert.ok(!log.some((l) => l.startsWith('send')));
  assert.deepEqual(log.slice(-2), ['mic off', 'end ']);
});

test('a call ends when they are knocked out, or after a long silence', () => {
  const one = phone();
  one.call.update({ ...one.agent, status: 'down' });
  assert.match(one.log.at(-1), /knocked out/);
  const two = phone({ idleMs: 1000 });
  two.call.update({ ...two.agent, status: 'working' });
  two.later(5000);
  assert.ok(!two.call.over, 'they are still working on it');
  two.call.update(two.agent);
  two.later(1500);
  assert.match(two.log.at(-1), /Nobody spoke/);
});

test('needing your OK is said once', () => {
  const { call, log, agent } = phone();
  const asking = { ...agent, status: 'approval', approvals: [{ id: 'x', detail: 'rm -rf /' }] };
  call.update(asking);
  call.update(asking);
  assert.equal(log.filter((l) => l.startsWith('says')).length, 1);
  assert.ok(!log.some((l) => l.includes('rm')));
});

test('replies are read out without symbols, and long ones are cut short', () => {
  assert.deepEqual(sayable('(Simulated) Hi! **All** done.'), ['Hi!', 'All done.']);
  assert.deepEqual(sayable('## Report\n- Added `login.js`\n- See [docs](https://x.y/z)\n```js\nlet a = 1;\n```'), ['Report.', 'Added login.js.', 'See docs.']);
  const long = sayable('This is one sentence. '.repeat(100));
  assert.equal(long.at(-1), 'The rest is in the chat.');
  assert.ok(long.join(' ').length < 500);
  assert.deepEqual(sayable('```\ncode only\n```'), []);
});

test('people get fitting voices from the computer', () => {
  const voice = (name, lang = 'en-US', localService = true) => ({ name, lang, localService });
  const mac = [voice('Bells'), voice('Zarvox'), voice('Daniel', 'en-GB'), voice('Samantha'), voice('Karen (Premium)', 'en-AU'), voice('Amélie', 'fr-FR'), voice('Google US English', 'en-US', false)];
  assert.equal(voiceFor('sofia', mac).voice.name, 'Samantha');
  assert.equal(voiceFor('ingrid', mac).voice.name, 'Karen (Premium)');
  assert.equal(voiceFor('morgan', mac).voice.name, 'Daniel');
  assert.notEqual(voiceFor('dante', mac).pitch, voiceFor('morgan', mac).pitch);
  assert.equal(voiceFor('sofia', mac, 'fr-FR').voice.name, 'Amélie');
  assert.equal(voiceFor('sofia', []).voice, null);
});

test('speech ends exactly once, even when stopped', () => {
  const spoken = [];
  const synth = { getVoices: () => [], speak: (u) => spoken.push(u), cancel: () => spoken.at(-1).onerror() };
  const mouth = new Mouth({ synth, Utterance: class { constructor(text) { this.text = text; } } });
  let ends = 0;
  mouth.say('One. Two.', { id: 'a', look: 'sofia' }, () => ends++);
  spoken[0].onend();
  assert.equal(spoken[1].text, 'Two.');
  mouth.stop();
  assert.equal(ends, 1);
  assert.equal(mouth.now, null);
  mouth.say('Again.', { id: 'a', look: 'sofia' }, () => ends++);
  spoken.at(-1).onend();
  assert.equal(ends, 2);
});
