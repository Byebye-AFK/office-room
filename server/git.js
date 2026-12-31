import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MERGED = 'office/merged';
const DIFF_LIMIT = 20000;

/**
 * Gives each desk agent its own copy of the project, and collects finished
 * work on the `office/merged` branch. The branch you have checked out is
 * never touched; you merge `office/merged` into it when you're happy.
 */
export class Worktrees {
  constructor({ project, dataDir }) {
    this.project = project;
    this.root = join(dataDir, 'worktrees');
    this.mergedDir = join(this.root, 'merged');
    this.noHooks = join(dataDir, 'no-hooks'); // stays empty
    this.identity = [];
    this.queue = Promise.resolve();
  }

  async git(cwd, ...args) {
    try {
      // Agents can edit the project's hook scripts, and nobody has approved
      // those edits yet, so the office's own git commands never run hooks.
      const safe = ['-c', `core.hooksPath=${this.noHooks}`, '-c', 'commit.gpgsign=false', ...this.identity, ...args];
      const { stdout } = await run('git', safe, { cwd, maxBuffer: 32 * 1024 * 1024 });
      return stdout.trim();
    } catch (error) {
      throw new Error((error.stderr || error.stdout || error.message).trim().split('\n').slice(-4).join(' '));
    }
  }

  // Git locks its files, so office operations take turns.
  #inTurn(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }

  async init() {
    const top = await this.git(this.project, 'rev-parse', '--show-toplevel').catch(() => {
      throw new Error(`${this.project} is not a git repository. Run "git init" there and make a first commit.`);
    });
    this.project = top;
    const head = await this.git(top, 'rev-parse', '--verify', 'HEAD').catch(() => {
      throw new Error(`${top} has no commits yet. Make a first commit so agents can copy the project.`);
    });
    // Git refuses to commit without a name. Yours is used if you have set one.
    for (const [key, fallback] of [['user.name', 'Agent Office'], ['user.email', 'agent-office@localhost']]) {
      const yours = await this.git(top, 'config', '--get', key).catch(() => '');
      if (!yours) this.identity.push('-c', `${key}=${fallback}`);
    }
    mkdirSync(this.root, { recursive: true });
    mkdirSync(this.noHooks, { recursive: true });
    await this.git(top, 'worktree', 'prune');
    if (!existsSync(this.mergedDir)) {
      const exists = await this.git(top, 'rev-parse', '--verify', `refs/heads/${MERGED}`).then(() => true, () => false);
      await this.git(top, 'worktree', 'add', ...(exists ? [this.mergedDir, MERGED] : ['-b', MERGED, this.mergedDir, head]));
    }
    // Bring in commits you made since last time.
    try { await this.git(this.mergedDir, 'merge', '--no-edit', head); } catch (error) {
      await this.git(this.mergedDir, 'merge', '--abort').catch(() => {});
      return `Your latest commits conflict with ${MERGED}, so agents won't see them until you merge the two. (${error.message})`;
    }
    return null;
  }

  create(agentId) {
    return this.#inTurn(async () => {
      const slug = `${agentId}-${randomBytes(3).toString('hex')}`;
      const path = join(this.root, slug);
      const branch = `office/${slug}`;
      await this.git(this.project, 'worktree', 'add', '-b', branch, path, MERGED);
      return { path, branch };
    });
  }

  async #commit({ path }, message) {
    await this.git(path, 'add', '-A');
    const dirty = await this.git(path, 'status', '--porcelain');
    if (dirty) await this.git(path, 'commit', '-m', message);
  }

  async #refuseConflicts({ path }) {
    const files = await this.git(path, 'diff', '--name-only', '--diff-filter=U');
    if (files) throw new Error(`There are unresolved conflicts in ${files.split('\n').join(', ')}. Ask the agent to fix them first.`);
  }

  merge(worktree, message) {
    return this.#inTurn(async () => {
      await this.#refuseConflicts(worktree);
      await this.#commit(worktree, message);
      const ahead = Number(await this.git(this.mergedDir, 'rev-list', '--count', `HEAD..${worktree.branch}`));
      if (!ahead) return 'There were no file changes to merge.';
      try {
        await this.git(this.mergedDir, 'merge', '--no-ff', '-m', message, worktree.branch);
      } catch (error) {
        await this.git(this.mergedDir, 'merge', '--abort').catch(() => {});
        throw new Error(`Merge conflict, nothing was changed. Ask the agent to run "git merge ${MERGED}" in their copy, fix the conflicts and finish again. (${error.message})`);
      }
      return `Merged into ${MERGED}.`;
    });
  }

  review(worktree, message) {
    return this.#inTurn(async () => {
      await this.#refuseConflicts(worktree);
      await this.#commit(worktree, message);
      const range = `${MERGED}...${worktree.branch}`;
      const stat = await this.git(this.project, 'diff', '--stat', range);
      if (!stat) return 'No file changes.';
      const diff = await this.git(this.project, 'diff', range);
      const cut = diff.length > DIFF_LIMIT ? `\n[Diff cut at ${DIFF_LIMIT} characters. Read the rest in ${worktree.path}]` : '';
      return `${stat}\n\n${diff.slice(0, DIFF_LIMIT)}${cut}`;
    });
  }

  /** Commits anything left, then removes the copy. The branch stays in git. */
  remove(worktree, message) {
    return this.#inTurn(async () => {
      if (!existsSync(worktree.path)) return;
      await this.#commit(worktree, message);
      await this.git(this.project, 'worktree', 'remove', worktree.path);
    });
  }
}
