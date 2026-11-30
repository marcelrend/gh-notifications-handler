// Runs opencode for one question and returns its text. It can never edit, run or send anything.
import { execFile, spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const TIMEOUT_MS = 5 * 60_000;
// One command argument may hold about 128 KB on Linux and 32 KB in total on Windows.
export const PROMPT_LIMIT = process.platform === "win32" ? 28_000 : 90_000;

// opencode 1 and 2 write permissions differently.
export function lockedConfig(major, canRead) {
  const reading = canRead ? ["read", "grep", "glob"] : [];
  if (major >= 2) {
    return {
      permissions: [
        { action: "*", resource: "*", effect: "deny" },
        ...reading.map((action) => ({ action, resource: "*", effect: "allow" })),
        ...(canRead ? [
          { action: "read", resource: "*.env", effect: "deny" },
          { action: "read", resource: "*.env.*", effect: "deny" },
          { action: "external_directory", resource: "*", effect: "deny" },
        ] : []),
      ],
    };
  }
  const read = { "*": "allow", "*.env": "deny", "*.env.*": "deny" };
  return {
    share: "disabled",
    permission: { "*": "deny", ...(canRead ? { read, grep: "allow", glob: "allow", external_directory: "deny" } : {}) },
  };
}

export class OpenCode {
  constructor({ program = "opencode", model = "", root }) {
    this.program = program;
    this.model = model;
    this.root = root;
  }

  async major() {
    if (this.version === undefined) {
      const { stdout } = await run(this.program, ["--version"], { timeout: 20_000, windowsHide: true }).catch((error) => {
        throw new Error(error.code === "ENOENT" ? `"${this.program}" was not found. Check the AI program in Settings.` : `"${this.program}" did not start.`);
      });
      const found = /(\d+)\.\d+/.exec(stdout);
      if (!found || Number(found[1]) < 1) throw new Error(`"${this.program}" is not a known opencode version.`);
      this.version = Number(found[1]);
    }
    return this.version;
  }

  // Without `dir` AI sees only the prompt. With `dir` it may also read below that folder. The folder is ours and
  // holds the locked config, the repo sits one level deeper, so the repo's own opencode config is not its project config.
  async ask(prompt, { dir = null } = {}) {
    const major = await this.major();
    const cwd = dir ?? path.join(this.root, "ai");
    await mkdir(cwd, { recursive: true });
    await writeFile(path.join(cwd, "opencode.json"), JSON.stringify(lockedConfig(major, Boolean(dir)), null, 2));
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (/^(GH|GITHUB)_.*TOKEN$|^GH_INBOX/.test(name)) delete env[name];
    const args = ["run", ...(this.model ? ["--model", this.model] : []), prompt.slice(0, PROMPT_LIMIT)];
    return new Promise((resolve, reject) => {
      const child = spawn(this.program, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      let out = "";
      let problem = "";
      const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
      child.stdout.on("data", (d) => (out.length < 2_000_000 ? (out += d) : child.kill()));
      child.stderr.on("data", (d) => (problem = (problem + d).slice(-2000)));
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(new Error(`AI did not start: ${error.code ?? error.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out);
        else reject(new Error(code === null ? "AI took too long." : `AI stopped: ${problem.trim().split("\n").at(-1)?.slice(0, 160) || `code ${code}`}`));
      });
    });
  }
}

// Canned answers for the pretend data.
export class FakeAi {
  async ask(prompt) {
    await new Promise((resolve) => setTimeout(resolve, this.delay ?? 1200));
    if (prompt.startsWith("JOB: remarks")) {
      const ids = [...prompt.matchAll(/"id": ?"([^"]+)"/g)].map((m) => m[1]);
      const answers = [
        {
          gist: "Limit per tenant, not globally", verdict: "fix", reply: "Good point, the limit is now counted per tenant.",
          edits: [{ file: "src/search/limits.ts", find: "limiter.take(GLOBAL_KEY)", replace: "limiter.take(request.tenantId)" }],
        },
        { gist: "Is 100 per minute enough?", verdict: "reply", reply: "The busiest tenant peaks at 62 per minute, so 100 leaves room. I can add a metric if you like." },
        { gist: "Prefers a 503 over a 429", verdict: "discuss", reply: "I would keep 429, because clients already retry on it. Do you have a case that needs 503?" },
      ];
      return JSON.stringify({ remarks: ids.map((id, i) => ({ id, ...answers[i % 3] })) });
    }
    if (prompt.startsWith("JOB: self review")) {
      if (!prompt.includes("acme/billing")) return '{"findings": []}';
      return JSON.stringify({ findings: [{ gist: "Negative amounts round the wrong way", explain: "-0.5 becomes 0, credit notes end up one cent off.", verdict: "fix", edits: [{ file: "src/round.ts", find: "Math.round(v)", replace: "Math.sign(v) * Math.round(Math.abs(v))" }] }] });
    }
    if (prompt.startsWith("JOB: comments")) {
      const answers = {
        "ai-1": { gist: "Tenant can be missing", explain: "Requests without a tenant would crash.", verdict: "fix", reply: "Requests without a tenant are now refused.", edits: [{ file: "src/search/limits.ts", find: "request.tenantId", replace: "request.tenantId ?? reject()" }] },
        "ai-2": { gist: "Limit is released by a timer", explain: "The timer does it, so this is not a problem.", verdict: "reply", reply: "The limiter releases itself after a minute." },
        tenant: { gist: "Limit per tenant, not globally", explain: "One busy tenant now blocks everyone.", verdict: "fix", reply: "Good point, the limit is now counted per tenant.", edits: [{ file: "src/search/limits.ts", find: "limiter.take(GLOBAL_KEY)", replace: "limiter.take(request.tenantId)" }] },
        enough: { gist: "Is 100 per minute enough?", explain: "The busiest tenant peaks at 62 per minute.", verdict: "reply", reply: "The busiest tenant peaks at 62 per minute, so 100 leaves room." },
        "old-limit": {
          gist: "Keep the old limit too?", explain: "There is already a limit per address. Both would work together.", verdict: "discuss", question: "Keep the old limit too?", pick: null,
          options: [{ label: "Yes, keep", reply: "Yes, I keep it as a second line of defence." }, { label: "No, replace", reply: "No, the new one replaces it.", edits: [{ file: "src/search/limits.ts", find: "oldLimit();", replace: "" }] }],
        },
      };
      const told = /"told": "[^"]/.test(prompt);
      return JSON.stringify({ comments: [...prompt.matchAll(/"id": "([^"]+)"/g)].map((m) => ({ id: m[1], ...(told ? { gist: "Done the way you said", explain: "", verdict: "reply", reply: "I changed it as discussed." } : answers[m[1]]) })) });
    }
    if (prompt.startsWith("JOB: checks")) {
      return JSON.stringify({ gist: "Test still expects 60", explain: "The limit is now 100.", verdict: "fix", edits: [{ file: "test/limits.test.ts", find: "toBe(60)", replace: "toBe(100)" }] });
    }
    if (prompt.startsWith("JOB: conflict")) return '{"gist": "", "explain": "", "sure": true, "solved": []}';
    if (prompt.startsWith("JOB: learn")) {
      return JSON.stringify({
        rules: [
          { name: "Shared workflow deploys", when: { label: "deploy", author: "deployer[bot]" }, action: "done" },
          { name: "Handled access requests", when: { label: "access-request", state: "closed" }, action: "unsubscribe" },
        ],
      });
    }
    return JSON.stringify({
      cards: [
        {
          key: "acme/payments#412", headline: "Webhooks now retry 5 times", ask: "review", size: 2,
          changes: [{ kind: "new", text: "5 tries with growing pauses" }, { kind: "changed", text: "Failures kept 7 → 14 days" }],
          doubts: ["Text says 30 days, code says 14"],
        },
        { key: "acme/docs#57", headline: "Is eu-north live?", ask: "answer", size: 1, reply: "Hi Kim, I will check whether eu-north is live and come back to you today." },
        { key: "acme/it-requests#2210", headline: "Who pays for the load test tool?", ask: "answer", size: 1, reply: "Please bill this to our team. Tell me if you need a cost center." },
        { key: "acme/search#130", headline: "Cache drops on language switch", ask: "answer", size: 1, reply: "Fine by me, switching language is rare. Thanks for explaining." },
        { key: "acme/mobile#140", headline: "New camera library", ask: "review", size: 2, changes: [{ kind: "changed", text: "Camera library upgraded" }] },
        { key: "acme/mobile#151", headline: "ui-kit 4.2 comes to mobile", ask: "look", size: 1 },
      ],
    });
  }
}
