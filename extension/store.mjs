// Small JSON store shared by every Copilot session on this machine.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const CANVAS_ID = "github-inbox-triage";
const FORMAT = "github-inbox-triage";
const VERSION = 1;
const STALE_LOCK_MS = 30_000;

export function dataDir() {
  const home = process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot");
  return path.join(home, "extension-data", CANVAS_ID);
}

export class Store {
  constructor(dir) {
    this.dir = dir;
  }

  file(name) {
    return path.join(this.dir, name);
  }

  // Returns `fallback` only when the file does not exist. Damaged files raise an
  // error, so they are never silently replaced by an empty one.
  async read(name, fallback) {
    let text;
    try {
      text = await readFile(this.file(name), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return structuredClone(fallback);
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(`${this.file(name)} is not valid JSON (${error.message}). Fix it or move it away.`);
    }
    if (parsed?.format !== FORMAT || parsed.version !== VERSION || parsed.data === undefined) {
      throw new Error(`${this.file(name)} has an unknown format. Fix it or move it away.`);
    }
    return parsed.data;
  }

  async write(name, data) {
    await mkdir(this.dir, { recursive: true });
    const temp = this.file(`.${name}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, JSON.stringify({ format: FORMAT, version: VERSION, data }, null, 2), { mode: 0o600 });
      await rename(temp, this.file(name));
    } finally {
      await rm(temp, { force: true });
    }
  }

  // Cross-process lock. Never hold it during network calls.
  async locked(work) {
    await mkdir(this.dir, { recursive: true });
    const lock = this.file(".lock");
    const giveUpAt = Date.now() + 10_000;
    for (;;) {
      try {
        await mkdir(lock);
        break;
      } catch (error) {
        // Windows reports a lock that is being removed as EPERM.
        if (error.code !== "EEXIST" && error.code !== "EPERM") throw error;
        const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
        if (age > STALE_LOCK_MS) await rmdir(lock).catch(() => {});
        else if (Date.now() > giveUpAt) throw new Error("Another session is busy saving the inbox. Try again.");
        else await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }
    try {
      return await work();
    } finally {
      await rmdir(lock).catch(() => {});
    }
  }
}
