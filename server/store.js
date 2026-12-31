import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Saves the office to one JSON file, replaced whole so it is never half-written. */
export class Store {
  constructor(dataDir) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'office.json');
    this.lockFile = join(dataDir, 'open.lock');
  }

  /** Two offices sharing one project would run the same agents twice. */
  lock() {
    try { writeFileSync(this.lockFile, String(process.pid), { flag: 'wx' }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(readFileSync(this.lockFile, 'utf8'));
      if (pid && isAlive(pid)) throw new Error(`This office is already open (process ${pid}). Close it first.`);
      writeFileSync(this.lockFile, String(process.pid)); // left behind by a crash
    }
  }

  unlock() { rmSync(this.lockFile, { force: true }); }

  load() {
    let text;
    try { text = readFileSync(this.file, 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    try { return JSON.parse(text); } catch {
      throw new Error(`${this.file} is damaged. Move it aside to start a new office.`);
    }
  }

  save(state) {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  saveSoon(getState) {
    this.timer ??= setTimeout(() => { this.timer = null; this.save(getState()); }, 500);
  }
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}
