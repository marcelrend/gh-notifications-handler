// Finds your local clones and keeps separate working copies for PR fixes. Never commits or pushes.
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { safePath } from "./cards.mjs";

const run = promisify(execFile);
const exists = (p) => stat(p).then(() => true, () => false);
const DEPTH = 3;

async function git(dir, ...args) {
  const { stdout } = await run("git", ["-C", dir, ...args], {
    timeout: 120_000, maxBuffer: 20_000_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
  }).catch((error) => {
    throw new Error(`git ${args[0]}: ${String(error.stderr || error.message).trim().split("\n").at(-1).slice(0, 160)}`);
  });
  return stdout;
}

// Understands https and ssh addresses: returns "host/owner/repo" in lower case.
export function remoteName(address) {
  const text = address.trim().replace(/\.git$/, "").replace(/\/$/, "");
  const found = /^(?:https?|ssh):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(text) ?? /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(text);
  return found ? `${found[1]}/${found[2]}`.toLowerCase() : null;
}

export class Repos {
  constructor({ roots, host, work }) {
    this.roots = roots.split(/[,;\n]/).map((r) => r.trim()).filter(Boolean).map((r) => (r.startsWith("~") ? path.join(os.homedir(), r.slice(1)) : r));
    this.host = host;
    this.work = work;
  }

  async load() {
    if (this.index) return;
    this.index = new Map();
    for (const root of this.roots) await this.scan(root, DEPTH);
  }

  // "owner/repo" of every clone from this host.
  async names() {
    await this.load();
    const start = `${this.host}/`.toLowerCase();
    return [...this.index.keys()].filter((n) => n.startsWith(start)).map((n) => n.slice(start.length));
  }

  async find(repo) {
    await this.load();
    return this.index.get(`${this.host}/${repo}`.toLowerCase()) ?? null;
  }

  async scan(dir, depth) {
    // A folder is a normal clone when .git is a directory. Worktrees have a .git file and are skipped.
    if (await stat(path.join(dir, ".git")).then((s) => s.isDirectory(), () => false)) {
      const name = remoteName(await git(dir, "remote", "get-url", "origin").catch(() => ""));
      if (name && !this.index.has(name)) this.index.set(name, dir);
      return;
    }
    if (depth === 0) return;
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") await this.scan(path.join(dir, entry.name), depth - 1);
    }
  }

  folder(repo, number) {
    const dir = path.join(this.work, `${repo.replace("/", "-")}-${Number(number)}`);
    return { dir, copy: path.join(dir, "repo") };
  }

  // Returns null when there is no local clone. A copy with your own changes in it is left as it is.
  async checkout(repo, number) {
    const clone = await this.find(repo);
    if (!clone) return null;
    const { dir, copy } = this.folder(repo, number);
    await git(clone, "fetch", "--quiet", "origin", `pull/${Number(number)}/head`);
    const head = (await git(clone, "rev-parse", "FETCH_HEAD")).trim();
    if (await exists(copy)) {
      if ((await git(copy, "status", "--porcelain")).trim()) return { dir, copy, changed: true };
      await git(copy, "checkout", "--quiet", "--detach", head);
    } else {
      await mkdir(dir, { recursive: true });
      await git(clone, "worktree", "prune");
      await git(clone, "worktree", "add", "--quiet", "--detach", copy, head);
    }
    return { dir, copy, changed: false };
  }

  // Applies edits only when each one fits exactly once. All or nothing.
  async apply(repo, number, edits) {
    const { copy } = this.folder(repo, number);
    if (!(await exists(copy))) throw new Error("There is no working copy of this repo.");
    const root = await realpath(copy);
    const texts = new Map();
    for (const edit of edits) {
      const file = safePath(edit.file);
      if (!file) throw new Error("An edit points outside the repo.");
      const full = path.join(root, file);
      const info = await lstat(full).catch(() => null);
      if (!info?.isFile() || path.dirname(await realpath(full)) !== path.dirname(full)) throw new Error(`${file} is not a normal file in the repo.`);
      await git(root, "ls-files", "--error-unmatch", "--", file);
      const text = texts.get(full) ?? (await readFile(full, "utf8"));
      if (text.split(edit.find).length !== 2) throw new Error(`The fix no longer fits ${file}.`);
      texts.set(full, text.split(edit.find).join(edit.replace));
    }
    for (const [full, text] of texts) await writeFile(full, text);
    return { copy };
  }
}
