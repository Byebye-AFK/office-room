import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const LIMIT = 30_000; // characters returned from one tool
const cut = (text, from = 'end') => {
  if (text.length <= LIMIT) return text;
  return from === 'end' ? `${text.slice(0, LIMIT)}\n[Cut here: too long]` : `[Start left out: too long]\n${text.slice(-LIMIT)}`;
};
const text = (description) => ({ type: 'string', description });
const tool = (name, description, properties, required = Object.keys(properties)) => ({ name, description, parameters: { type: 'object', properties, required, additionalProperties: false } });

export const READ_TOOLS = [
  tool('list_files', 'List the files in the project, or in one folder of it.', { folder: text('Folder, relative to the project. Leave out for everything.') }, []),
  tool('read_file', 'Read a text file, with line numbers.', { path: text('File, relative to the project'), first_line: { type: 'integer', description: 'Start here (default 1)' }, line_count: { type: 'integer', description: 'How many lines (default 800)' } }, ['path']),
  tool('search_files', 'Search the project\'s files for a pattern (extended regular expression).', { pattern: text('What to look for'), folder: text('Only look in this folder or file') }, ['pattern']),
];
export const WRITE_TOOLS = [
  tool('edit_file', 'Replace one piece of text in a file. old_text must match exactly and appear only once.', { path: text('File, relative to the project'), old_text: text('The exact text to replace, without line numbers'), new_text: text('What to put there') }),
  tool('write_file', 'Create a file, or replace all of its contents.', { path: text('File, relative to the project'), content: text('The whole file') }),
  tool('run_command', 'Run a shell command in the project folder, for example to run the tests. The player has to allow each one, so prefer the other tools for reading and editing.', { command: text('The command'), timeout_seconds: { type: 'integer', description: 'Default 120, at most 600' } }, ['command']),
];

/** The real location of `path`, which must be inside `root` even through links. */
async function inside(root, path, { writing = false } = {}) {
  const base = await realpath(root);
  const wanted = resolve(base, String(path || '.'));
  let known = wanted;
  const missing = [];
  for (;;) { // a new file has no real path yet, so check the folder it lands in
    try { known = await realpath(known); break; } catch (error) {
      if (error.code !== 'ENOENT' || dirname(known) === known) throw error;
      missing.unshift(basename(known));
      known = dirname(known);
    }
  }
  const real = join(known, ...missing);
  const from = relative(base, real);
  if (from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from)) throw new Error('That is outside your copy of the project.');
  if (from.split(sep).some((part) => part.toLowerCase() === '.git')) throw new Error(`Leave git's own files alone${writing ? '' : '; use the search and read tools on project files'}.`);
  return { real, from: from || '.' };
}

const git = async (cwd, args, signal) => (await run('git', ['--no-pager', '-c', 'core.fsmonitor=false', ...args], { cwd, signal, maxBuffer: 32 * 1024 * 1024 })).stdout;

/** Keys the office was started with are nobody's business but the office's. */
export function cleanEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/(_API_KEY|_AUTH_TOKEN|_OAUTH_TOKEN|_SECRET)$/i.test(name)));
}

export function runCommand(command, { cwd, signal, seconds = 120 }) {
  return new Promise((done) => {
    const windows = process.platform === 'win32';
    // Its own group, so everything it started can be stopped with it.
    const child = spawn(command, { cwd, shell: windows ? true : '/bin/bash', detached: !windows, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let ended = '';
    const add = (chunk) => { output = (output + chunk).slice(-LIMIT * 2); };
    child.stdout.setEncoding('utf8').on('data', add);
    child.stderr.setEncoding('utf8').on('data', add);
    const stop = (why) => {
      ended ||= why;
      if (windows) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }).on('error', () => {});
      else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => stop(`Stopped after ${seconds} seconds.`), seconds * 1000);
    const aborted = () => stop('Stopped by the office.');
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) aborted();
    const finish = (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      done(`${ended || `Exit code ${code}.`}\n${cut(output, 'start').trim()}`.trim());
    };
    child.on('error', (error) => { output += error.message; finish('unknown'); });
    child.on('exit', (code) => {
      // Something left running in the background would keep the output open.
      const wait = setTimeout(() => { stop(''); finish(code); }, 1000);
      child.on('close', () => { clearTimeout(wait); finish(code); });
    });
  });
}

/** Does one tool's work in the agent's own folder. Throws with a reason it can act on. */
export async function useTool(name, input, { cwd, signal }) {
  switch (name) {
    case 'list_files': {
      const { from } = await inside(cwd, input.folder);
      const files = await git(cwd, ['ls-files', '-co', '--exclude-standard', '--', `:(literal)${from}`], signal);
      return cut(files.trim()) || 'No files there.';
    }
    case 'read_file': {
      const { real } = await inside(cwd, input.path);
      const body = await readFile(real, 'utf8');
      if (body.includes('\0')) throw new Error('That is not a text file.');
      const lines = body.split('\n');
      const first = Math.max(1, input.first_line ?? 1);
      const part = lines.slice(first - 1, first - 1 + (input.line_count ?? 800));
      const left = lines.length - (first - 1) - part.length;
      return cut(part.map((line, i) => `${first + i}\t${line}`).join('\n') + (left > 0 ? `\n[${left} more lines]` : ''));
    }
    case 'search_files': {
      const { from } = await inside(cwd, input.folder);
      try { return cut(await git(cwd, ['grep', '-nIE', '--untracked', '-e', String(input.pattern), '--', `:(literal)${from}`], signal)); } catch (error) {
        if (error.code === 1 && !error.stderr) return 'Nothing found.';
        throw new Error((error.stderr || error.message).trim());
      }
    }
    case 'edit_file': {
      const { real, from } = await inside(cwd, input.path, { writing: true });
      const body = await readFile(real, 'utf8');
      const times = input.old_text ? body.split(input.old_text).length - 1 : 0;
      if (times !== 1) throw new Error(times ? `old_text appears ${times} times. Include more of the lines around it.` : 'old_text is not in the file. Read the file again and copy it exactly.');
      await writeFile(real, body.replace(input.old_text, () => input.new_text));
      return `Changed ${from}.`;
    }
    case 'write_file': {
      const { real, from } = await inside(cwd, input.path, { writing: true });
      await mkdir(dirname(real), { recursive: true });
      await writeFile(real, input.content);
      return `Wrote ${from}.`;
    }
    case 'run_command': return runCommand(input.command, { cwd, signal, seconds: Math.min(600, Math.max(1, input.timeout_seconds ?? 120)) });
    default: throw new Error(`There is no tool called ${name}.`);
  }
}

/** Models sometimes leave out or misname an input; tell them rather than guess. */
export function checkInput(definition, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'The input must be a JSON object.';
  const { properties, required } = definition.parameters;
  for (const name of required) if (input[name] == null) return `"${name}" is missing.`;
  for (const [name, value] of Object.entries(input)) {
    if (!properties[name]) return `There is no input called "${name}".`;
    if (value == null) { delete input[name]; continue; }
    if (properties[name].type === 'integer' ? !Number.isInteger(value) : typeof value !== 'string') return `"${name}" must be ${properties[name].type === 'integer' ? 'a whole number' : 'text'}.`;
  }
  return null;
}

export function describe(name, input) {
  const file = String(input.path ?? '').split(/[\\/]/).pop();
  switch (name) {
    case 'read_file': return `Reading ${file}`;
    case 'edit_file': case 'write_file': return `Editing ${file}`;
    case 'list_files': return 'Looking through the files';
    case 'search_files': return `Searching for ${String(input.pattern).slice(0, 40)}`;
    case 'run_command': return `Running ${String(input.command).split('\n')[0].slice(0, 50)}`;
    case 'hire_desk_agent': return 'Hiring';
    case 'review_work': return 'Reviewing work';
    case 'merge_work': return 'Merging work';
    default: return 'Checking on the team';
  }
}
