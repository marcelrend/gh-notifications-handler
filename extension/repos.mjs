// Finds your local clones and keeps separate working copies for PR fixes.
// Only the agent commits and pushes, from its own copy, on PRs you put on Ship. Never with force.
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { safePath } from "./cards.mjs";

const run = promisify(execFile);
const exists = (p) => stat(p).then(() => true, () => false);
const DEPTH = 3;
const RECENT_MS = 14 * 86_400_000;
// Hooks would run code from the copy, which holds AI's edits. Your checks on GitHub run instead.
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
const CONFLICT = /^<{7} [^\n]*\n([\s\S]*?)(?:^\|{7}[^\n]*\n[\s\S]*?)?^={7}\r?\n([\s\S]*?)^>{7} [^\n]*(?:\n|$)/gm;
const MARKER = /^(<{7}|={7}|>{7}|\|{7})( |\r?$)/m;

async function git(dir, ...args) {
  return gitIn(dir, args);
}

async function gitIn(dir, args, timeout = 120_000) {
  const { stdout } = await run("git", ["-C", dir, ...args], {
    timeout, maxBuffer: 20_000_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", SSH_ASKPASS_REQUIRE: "never", GIT_EDITOR: "true" },
  }).catch((error) => {
    throw new Error(`git ${args.find((a) => /^[a-z]/.test(a) && !a.includes("="))}: ${String(error.stderr || error.message).trim().split("\n").at(-1).slice(0, 160)}`);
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
  async apply(repo, number, edits, { dry = false } = {}) {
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
    if (!dry) for (const [full, text] of texts) await writeFile(full, text);
    return { copy };
  }

  // ---- for the agent ---------------------------------------------------

  // The copy exactly at this commit. `left` is what the agent itself left there. Anything else is yours and stays.
  async fresh(repo, number, head, left = null) {
    const place = await this.checkout(repo, number);
    if (!place) return null;
    const { copy } = place;
    if (place.changed) {
      if (!left || (await this.mark(repo, number)) !== left) throw new Error("You changed the agent's copy. Undo or move that first.");
      await git(copy, "reset", "--quiet", "--hard");
      await this.checkout(repo, number);
    }
    if ((await git(copy, "rev-parse", "HEAD")).trim() !== head) throw Object.assign(new Error("The PR just changed."), { again: true });
    return place;
  }

  // Changes when anything in the copy changes.
  async mark(repo, number) {
    const { copy } = this.folder(repo, number);
    const all = (await git(copy, "status", "--porcelain")) + (await git(copy, "diff", "HEAD"));
    return createHash("sha256").update(all).digest("hex");
  }

  async commit(repo, number, message) {
    const { copy } = this.folder(repo, number);
    await git(copy, ...NO_HOOKS, "commit", "--quiet", "--all", "--message", message);
    return (await git(copy, "rev-parse", "HEAD")).trim();
  }

  // A normal push of the copy to the branch of the PR, only when that branch is still where we started.
  async push(repo, number, { branch, head }) {
    const { copy } = this.folder(repo, number);
    await git(copy, "check-ref-format", `refs/heads/${branch}`);
    const there = (await git(copy, "ls-remote", "origin", `refs/heads/${branch}`)).split(/\s/)[0];
    if (there !== head) throw Object.assign(new Error("The PR just changed."), { again: true });
    await git(copy, ...NO_HOOKS, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
  }

  // Brings the base branch in. Returns the conflicts as [{ id, file, ours, theirs }], or null when AI cannot solve this kind.
  async mergeBase(repo, number, base) {
    const { copy } = this.folder(repo, number);
    await git(copy, "check-ref-format", `refs/heads/${base}`);
    await git(copy, "fetch", "--quiet", "origin", `refs/heads/${base}`);
    const target = (await git(copy, "rev-parse", "FETCH_HEAD")).trim();
    const problem = await git(copy, ...NO_HOOKS, "-c", "rerere.enabled=false", "-c", "merge.conflictStyle=merge", "merge", "--quiet", "--no-commit", "--no-ff", target).then(() => null, (e) => e);
    const files = (await git(copy, "diff", "--name-only", "--diff-filter=U", "-z")).split("\0").filter(Boolean);
    if (problem && !files.length) throw problem;
    const out = [];
    for (const file of files) {
      const full = path.join(copy, file);
      const stages = (await git(copy, "ls-files", "-u", "--", file)).trim().split("\n").length;
      const info = await lstat(full).catch(() => null);
      if (!safePath(file) || stages < 3 || !info?.isFile()) return null;
      const text = await readFile(full, "utf8");
      const found = [...text.matchAll(CONFLICT)];
      if (!found.length || MARKER.test(text.replace(CONFLICT, ""))) return null;
      found.forEach((m, n) => out.push({ id: `${file}#${n + 1}`, file, ours: m[1], theirs: m[2] }));
    }
    return out;
  }

  // Puts one text in place of each conflict of an unfinished merge. All or nothing.
  async settle(repo, number, conflicts, texts) {
    const { copy } = this.folder(repo, number);
    const ready = new Map();
    for (const file of new Set(conflicts.map((c) => c.file))) {
      let n = 0;
      const text = (await readFile(path.join(copy, file), "utf8")).replace(CONFLICT, () => {
        n += 1;
        const answer = texts[`${file}#${n}`];
        if (typeof answer !== "string") throw new Error("A conflict has no answer.");
        return answer === "" || answer.endsWith("\n") ? answer : `${answer}\n`;
      });
      if (MARKER.test(text)) throw new Error("A conflict is not solved.");
      ready.set(file, text);
    }
    for (const [file, text] of ready) await writeFile(path.join(copy, file), text);
    for (const file of ready.keys()) await git(copy, "add", "--", file);
  }

  // Throws away an unfinished merge in the copy. Only called right after we made it.
  async undo(repo, number) {
    await git(this.folder(repo, number).copy, "reset", "--quiet", "--hard");
  }

  // The branch you are on in each clone, when you committed on it lately.
  async branches(now = Date.now()) {
    await this.load();
    const start = `${this.host}/`.toLowerCase();
    const out = [];
    for (const [name, dir] of [...this.index].filter(([n]) => n.startsWith(start)).slice(0, 100)) {
      const branch = (await git(dir, "symbolic-ref", "--quiet", "--short", "HEAD").catch(() => "")).trim();
      if (!branch || ["main", "master", "develop"].includes(branch)) continue;
      const [at, sha, email] = (await git(dir, "log", "-1", "--format=%ct%n%H%n%ae").catch(() => "")).trim().split("\n");
      const me = (await git(dir, "config", "user.email").catch(() => "")).trim();
      if (!sha || email !== me || now - Number(at) * 1000 > RECENT_MS) continue;
      out.push({ repo: name.slice(start.length), branch, sha, at: new Date(Number(at) * 1000).toISOString() });
    }
    return out;
  }

  // Commit subjects that are on the branch and not on the base, oldest first.
  async subjects(repo, branch, base) {
    const clone = await this.find(repo);
    const text = await git(clone, "log", "--reverse", "--no-merges", "--format=%s", "--max-count=30", `refs/remotes/origin/${base}..refs/heads/${branch}`);
    return text.trim().split("\n").filter(Boolean);
  }

  async template(repo) {
    const clone = await this.find(repo);
    for (const name of [".github/pull_request_template.md", ".github/PULL_REQUEST_TEMPLATE.md", "pull_request_template.md"]) {
      const text = await readFile(path.join(clone, name), "utf8").catch(() => null);
      if (text) return text.slice(0, 10_000);
    }
    return "";
  }

  // Pushes your own commits, exactly as you would. Your hooks run, because these are your commits.
  async pushBranch(repo, branch, sha) {
    const clone = await this.find(repo);
    const now = (await git(clone, "rev-parse", `refs/heads/${branch}`)).trim();
    if (now !== sha) throw new Error("The branch just changed. Look again.");
    await gitIn(clone, ["push", "--quiet", "origin", `${sha}:refs/heads/${branch}`], 15 * 60_000);
  }
}
