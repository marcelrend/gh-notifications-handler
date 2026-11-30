import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Agent, cleanThought, commitMessage, harmless } from "../extension/agent.mjs";
import { FakeAi, OpenCode } from "../extension/ai.mjs";
import { cleanRemarks, parseAnswer } from "../extension/cards.mjs";
import { AWAY_MS, Engine } from "../extension/engine.mjs";
import { FakeGitHub, FakeRepos } from "../extension/fake.mjs";
import { GitHub, detail, endpoints, findToken, openRemarks, readShip, sameLogin } from "../extension/github.mjs";
import { Jobs } from "../extension/jobs.mjs";
import { brings, finished, squares } from "../extension/landing.mjs";
import { levelOf, mayResolve, plan, riskyFile } from "../extension/levels.mjs";
import { Notifier } from "../extension/notify.mjs";
import { findOrigin } from "../extension/origin.mjs";
import { Repos, remoteName } from "../extension/repos.mjs";
import { candidates, classify, glob, matches, offHook, protection, stuck, suggestions, titlePattern, validateRule } from "../extension/rules.mjs";
import { startServer } from "../extension/server.mjs";

async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "inbox-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const gh = new FakeGitHub();
  const engine = new Engine(dir, { client: gh });
  await engine.refresh({ force: true });
  return { dir, gh, engine };
}
const keys = (snap, section) => snap[section].map((i) => i.key);
const everything = (snap) => [...snap.waiting, ...snap.mine, ...snap.rest, ...snap.hidden];
const DEPLOYS = { name: "Deploys", when: { author: "deployer[bot]" }, action: "done" };
const ACCESS = { name: "Access requests", when: { repo: "acme/it-requests", label: "access-request" }, action: "unsubscribe" };

test("glob", () => {
  assert.ok(glob("acme/*", "Acme/web"));
  assert.ok(glob("Deploy * to *", "deploy x v1 to shop"));
  assert.ok(glob("a*a", "aa"));
  assert.ok(!glob("a*a", "a"));
  assert.ok(!glob("acme/web", "acme/website"));
  assert.ok(glob("deployer[bot]", "deployer[bot]"), "brackets are plain text");
  const start = Date.now();
  glob("*a".repeat(100), "a".repeat(20_000) + "b");
  assert.ok(Date.now() - start < 500);
});

test("rules need a specific condition and a known field", () => {
  assert.throws(() => validateRule({ name: "x", action: "done", when: {} }));
  assert.throws(() => validateRule({ name: "x", action: "done", when: { repo: "*" } }));
  assert.throws(() => validateRule({ name: "x", action: "done", when: { body: "x" } }));
  assert.throws(() => validateRule({ name: "x", action: "approve", when: { repo: "a/b" } }));
});

test("title patterns match their own title, also very long ones", () => {
  for (const title of ["Deploy api v1.4.2 to prod", "Bump abc1234def to 2", "x".repeat(400), "Release 2026-11-30 (#42)"]) {
    assert.ok(glob(titlePattern(title), title), title);
  }
  assert.equal(titlePattern("Deploy api v1.4.2 to prod"), "Deploy api v* to prod");
});

test("people who wait come first, your own PRs are a separate lane", async (t) => {
  const { engine } = await setup(t);
  const snap = await engine.snapshot();
  assert.equal(keys(snap, "waiting")[0], "acme/payments#412");
  assert.deepEqual(new Set(keys(snap, "waiting")), new Set(["acme/payments#412", "acme/docs#57", "acme/search#130", "acme/it-requests#2210", "acme/mobile#140", "acme/mobile#151"]));
  assert.deepEqual(snap.mine.map((i) => [i.key, i.lane]), [["acme/api#91", "ready"], ["acme/api#88", "act"], ["acme/web#301", "waiting"], ["acme/web#310", "draft"]]);
  assert.deepEqual(snap.mine[2].waiting, [{ name: "alex", days: 4 }]);
  assert.equal(snap.waiting[0].person.name, "sam");
  assert.deepEqual(snap.waiting[0].changes.map((c) => c.kind), ["commit: Cap retries at five", "commit: Add jitter", "commented"]);
});

test("looking at it on GitHub does not make it look handled", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.opened("acme/docs#57");
  for (const n of gh.threads.values()) n.thread.lastReadAt = new Date().toISOString();
  await engine.refresh({ force: true });
  assert.ok(keys(await engine.snapshot(), "waiting").includes("acme/docs#57"));
});

test("a preview rule clears nothing, an automatic one clears and logs", async (t) => {
  const { engine, gh } = await setup(t);
  const rule = await engine.addRule({ ...DEPLOYS });
  await engine.refresh({ force: true });
  assert.equal((await engine.snapshot()).hidden.length, 3);
  assert.equal(gh.calls.length, 0);
  await engine.updateRule(rule.id, { auto: true });
  await engine.refresh({ force: true });
  const snap = await engine.snapshot();
  assert.equal(gh.calls.filter(([name]) => name === "done").length, 3);
  assert.equal(snap.hidden.length, 0);
  assert.equal(snap.rules[0].past, 3);
});

test("a rule keeps items where a person commented", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.addRule({ ...ACCESS, auto: true });
  await engine.refresh({ force: true });
  const snap = await engine.snapshot();
  assert.equal(gh.calls.filter(([name]) => name === "unsubscribe").length, 3);
  const kept = everything(snap).find((i) => i.key === "acme/it-requests#2210");
  assert.match(kept.why, /person commented/);
});

test("neither rules nor AI can clear protected items", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.saveSettings({ aiActs: true });
  await engine.addRule({ name: "All", when: { repo: "acme/*" }, action: "done", auto: true, evenIfHumansComment: true });
  await engine.refresh({ force: true });
  const left = everything(await engine.snapshot()).map((i) => i.key);
  for (const key of ["acme/payments#412", "acme/api#88", "acme/docs#57"]) {
    assert.ok(left.includes(key), key);
    const result = await engine.decide(key, "done", "boring");
    assert.equal(result.ok, false);
  }
  const touched = gh.calls.map(([, id]) => id);
  assert.ok(!touched.includes("1001"));
});

test("AI only suggests by default, and acts when allowed", async (t) => {
  const { engine, gh } = await setup(t);
  assert.deepEqual(await engine.decide("acme/infra#77", "done", "merged"), { ok: true, suggested: true });
  assert.equal(gh.calls.length, 0);
  await engine.saveSettings({ aiActs: true });
  assert.equal((await engine.decide("acme/infra#77", "unsubscribe", "merged")).ok, true);
  assert.deepEqual(gh.calls.map(([name]) => name), ["unsubscribe", "done"]);
  await assert.rejects(engine.decide("acme/roadmap#12", "done", " "));
});

test("AI rules wait for approval", async (t) => {
  const { engine } = await setup(t);
  await engine.proposeRule({ ...ACCESS, auto: true }, "you asked");
  await engine.proposeRule({ ...ACCESS, auto: true }, "you asked");
  assert.equal((await engine.rules()).length, 0);
  const [proposal] = (await engine.snapshot()).proposals;
  await engine.answerProposal(proposal.id, true);
  const rules = await engine.rules();
  assert.equal(rules.length, 1);
  assert.equal(rules[0].auto, false);
});

test("Done is refused when something new came in", async (t) => {
  const { engine, gh } = await setup(t);
  const entry = [...gh.threads.values()].find((n) => n.repo === "acme/infra");
  entry.thread = { ...entry.thread, updatedAt: new Date(Date.now() + 1000).toISOString() };
  const result = await engine.act("acme/infra#77", "done", { by: "you" });
  assert.equal(result.ok, false);
  assert.equal(gh.calls.length, 0);
});

test("clearing a review request keeps it, clearing others removes them, new activity returns", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.act("acme/payments#412", "done", { by: "you" });
  await engine.act("acme/infra#77", "done", { by: "you" });
  await engine.refresh({ force: true });
  let all = everything(await engine.snapshot()).map((i) => i.key);
  assert.ok(all.includes("acme/payments#412"));
  assert.ok(!all.includes("acme/infra#77"));
  gh.notify("acme/infra", 77, "PullRequest", "Move queue to new cluster", "subscribed", new Date(Date.now() + 5000).toISOString(), null, 1008);
  await engine.refresh({ force: true });
  all = everything(await engine.snapshot()).map((i) => i.key);
  assert.ok(all.includes("acme/infra#77"));
});

test("an old notification that GitHub still lists does not come back", async (t) => {
  const { engine, gh } = await setup(t);
  const id = [...gh.threads].find(([, n]) => n.repo === "acme/infra")[0];
  const copy = structuredClone(gh.threads.get(id));
  await engine.act("acme/infra#77", "done", { by: "you" });
  gh.threads.set(id, copy);
  await engine.refresh({ force: true });
  assert.ok(!everything(await engine.snapshot()).some((i) => i.key === "acme/infra#77"));
});

test("bring back resubscribes and is safe from rules", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.addRule({ ...DEPLOYS, action: "unsubscribe", auto: true });
  await engine.refresh({ force: true });
  const [entry] = (await engine.snapshot()).log;
  await engine.restore(entry.id);
  assert.equal(gh.calls.at(-1)[0], "resubscribe");
  await engine.refresh({ force: true });
  assert.ok(keys(await engine.snapshot(), "rest").includes(entry.key));
  await assert.rejects(engine.restore(entry.id));
});

test("suggests a rule after three clears by hand, not when one was opened", async (t) => {
  const { engine } = await setup(t);
  for (const n of [2201, 2202, 2207]) await engine.act(`acme/it-requests#${n}`, "done", { by: "you" });
  const [found] = (await engine.snapshot()).suggestions;
  assert.equal(found.count, 3);
  await engine.answerSuggestion(found.id, true);
  assert.equal((await engine.rules()).length, 1);
  assert.equal((await engine.snapshot()).suggestions.length, 0);

  const other = await setup(t);
  await other.engine.opened("acme/it-requests#2201");
  for (const n of [2201, 2202, 2207]) await other.engine.act(`acme/it-requests#${n}`, "done", { by: "you" });
  assert.equal((await other.engine.snapshot()).suggestions.length, 0);
});

test("a failed search never clears or forgets anything", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.addRule({ ...DEPLOYS, auto: true });
  gh.myPrs = async () => { throw new Error("search is down"); };
  const result = await engine.refresh({ force: true });
  assert.equal(result.error, "search is down");
  assert.equal(gh.calls.length, 0);
  assert.equal(keys(await engine.snapshot(), "mine").length, 4);
});

test("a rule keeps items whose details are unknown", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.addRule({ name: "Infra", when: { repo: "acme/infra" }, action: "done", auto: true });
  gh.nodes.delete("acme/infra#77");
  await engine.refresh({ force: true });
  assert.equal(gh.calls.length, 0);
});

test("the limit per refresh holds and pause stops automatic clearing", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.saveSettings({ maxAutoPerRefresh: 1 });
  await engine.addRule({ ...DEPLOYS, auto: true });
  await engine.refresh({ force: true });
  assert.equal(gh.calls.length, 1);
  await engine.saveSettings({ rulesPaused: true });
  await engine.refresh({ force: true });
  assert.equal(gh.calls.length, 1);
});

test("a damaged file is reported and left alone", async (t) => {
  const { dir, engine } = await setup(t);
  const file = path.join(dir, "rules.json");
  await writeFile(file, "{oops");
  await assert.rejects(engine.addRule(ACCESS), /not valid JSON/);
  assert.equal(await readFile(file, "utf8"), "{oops");
});

test("parallel changes from two sessions are all kept", async (t) => {
  const { dir, gh, engine } = await setup(t);
  const second = new Engine(dir, { client: gh });
  await Promise.all(Array.from({ length: 12 }, (_, i) =>
    (i % 2 ? engine : second).addRule({ name: `r${i}`, when: { repo: `acme/r${i}` }, action: "fyi" })));
  assert.equal((await engine.rules()).length, 12);
});

test("detects mentions in inline comments, ignores your own, spots bots", () => {
  const node = {
    title: "t", url: "https://x", state: "OPEN", isDraft: true, updatedAt: "2026-01-01T00:00:00Z", createdAt: "2026-01-01T00:00:00Z",
    tl: {
      nodes: [
        { __typename: "IssueComment", createdAt: "2026-01-01T00:00:00Z", author: { login: "me", __typename: "User" }, bodyText: "mine" },
        { __typename: "IssueComment", createdAt: "2026-01-01T00:00:00Z", author: { login: "ci-bot", __typename: "User" }, bodyText: "built" },
        {
          __typename: "PullRequestReview", createdAt: "2026-01-01T00:00:00Z", state: "COMMENTED", author: { login: "ann", __typename: "User" }, bodyText: "",
          comments: { totalCount: 1, nodes: [{ bodyText: "hey @Me look" }] },
        },
      ],
    },
  };
  const d = detail(node, {}, "me");
  assert.equal(d.mentioned, true);
  assert.equal(d.state, "draft");
  assert.deepEqual(d.changes.map((c) => c.human), [false, true]);
  node.tl.nodes[2].comments.nodes[0].bodyText = "hey @me-too";
  assert.equal(detail(node, {}, "me").mentioned, false);
});

test("hosts", () => {
  assert.equal(endpoints("github.example.com").rest, "https://github.example.com/api/v3");
  assert.equal(endpoints("acme.ghe.com").graphql, "https://api.acme.ghe.com/graphql");
  assert.throws(() => endpoints("evil.com/path"));
  assert.throws(() => endpoints("user@host"));
});

test("the real client reads, marks done and unsubscribes with the documented calls", async (t) => {
  const seen = [];
  const original = globalThis.fetch;
  t.after(() => (globalThis.fetch = original));
  globalThis.fetch = async (url, options) => {
    seen.push(`${options.method} ${url}`);
    assert.equal(options.headers.authorization, "Bearer secret");
    if (options.method !== "GET") return new Response(null, { status: 205 });
    const page = new URL(url).searchParams.get("page");
    const body = [{
      id: "7", reason: "mention", unread: true, updated_at: "2026-01-02T00:00:00Z", last_read_at: null, repository: { full_name: "a/b" },
      subject: { title: "T", type: "Issue", url: "https://h/api/v3/repos/a/b/issues/5" },
    }];
    return new Response(JSON.stringify(body), { status: 200, headers: page === "1" ? { link: '<x>; rel="next"' } : {} });
  };
  const gh = new GitHub({ host: "github.example.com", token: "secret" });
  const list = await gh.notifications();
  assert.equal(list.length, 2);
  assert.equal(list[0].url, "https://github.example.com/a/b/issues/5");
  await gh.unsubscribe("7");
  await gh.done("7");
  assert.deepEqual(seen.slice(-2), [
    "DELETE https://github.example.com/api/v3/notifications/threads/7/subscription",
    "DELETE https://github.example.com/api/v3/notifications/threads/7",
  ]);
});

test("the panel rejects other hosts, missing secrets and foreign origins", async (t) => {
  const { engine } = await setup(t);
  const server = await startServer({ engine });
  t.after(() => server.close());
  const page = await (await fetch(server.url)).text();
  const secret = /name="inbox-secret" content="([^"]+)"/.exec(page)[1];
  const ask = (headers, method = "GET", where = "state") => new Promise((resolve) => {
    const request = http.request(server.url + where, { method, headers }, (r) => r.resume().on("end", () => resolve(r.statusCode)));
    request.end(method === "POST" ? '{"name":"refresh"}' : undefined);
  });
  assert.equal(await ask({}), 403);
  assert.equal(await ask({ "x-inbox-secret": secret }), 200);
  assert.equal(await ask({ "x-inbox-secret": secret, host: "evil.example" }), 403);
  assert.equal(await ask({ "x-inbox-secret": secret, origin: "https://evil.example" }), 403);
  assert.equal(await ask({ "x-inbox-secret": secret, "content-type": "text/plain" }, "POST", "command"), 415);
  assert.equal(await ask({ "x-inbox-secret": secret, "content-type": "application/json" }, "POST", "command"), 200);
});

test("review data flags a shortened diff", async (t) => {
  const { engine, gh } = await setup(t);
  assert.equal((await engine.pullRequest("acme/payments#412")).incomplete, false);
  gh.nodes.get("acme/payments#412").files[0].patch = "x".repeat(70_000);
  assert.equal((await engine.pullRequest("acme/payments#412")).incomplete, true);
  await assert.rejects(engine.pullRequest("../x#1"));
});

test("teach choices always match the item they came from", async (t) => {
  const { engine } = await setup(t);
  for (const item of everything(await engine.snapshot())) {
    for (const c of candidates(item)) {
      const rule = validateRule({ name: c.label, when: c.when, action: "fyi" });
      assert.ok(matches(rule, item), `${item.key}: ${c.label}`);
      assert.ok(classify(item, [rule]).bucket);
    }
  }
});

test("one taught deploy rule covers every caller repo", async (t) => {
  const { engine } = await setup(t);
  const items = everything(await engine.snapshot());
  const shop = items.find((i) => i.key === "acme/shop#501");
  const wide = candidates(shop).find((c) => c.label.includes("any acme repo") && c.when.title);
  assert.equal(wide.when.title, "Deploy shared-workflows v* to *");
  const preview = await engine.preview({ name: "Deploys", when: wide.when, action: "done" });
  assert.deepEqual(preview.now.map((n) => n.key).sort(), ["acme/billing#332", "acme/search#88", "acme/shop#501"]);
});

function cli(home, ...args) {
  return new Promise((resolve) => {
    const env = { ...process.env, COPILOT_HOME: home, GH_INBOX_PORT: "4391" };
    execFile(process.execPath, [path.resolve("extension/cli.mjs"), ...args], { env }, (error, stdout, stderr) =>
      resolve({ code: error?.code ?? 0, stdout, stderr }));
  });
}

test("the command line lists, decides, proposes and refuses", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "inbox-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const listed = JSON.parse((await cli(home, "list")).stdout);
  const shop = listed.items.find((i) => i.key === "acme/shop#501");
  const choice = shop.choices.findIndex((c) => c.includes("any acme repo")) + 1;
  assert.equal(JSON.parse((await cli(home, "propose", shop.key, String(choice), "done")).stdout).preview.now.length, 3);
  assert.equal(JSON.parse((await cli(home, "decide", "acme/infra#77", "done", "finished")).stdout).suggested, true);
  assert.equal(JSON.parse((await cli(home, "decide", "acme/payments#412", "done", "finished")).stdout).ok, false);
  assert.equal((await cli(home, "decide", "acme/infra#77", "done", "free text $(id)")).code, 1);
  assert.equal((await cli(home, "propose", shop.key, "99", "done")).code, 1);
  const draft = (await cli(home, "draft")).stdout.trim();
  await writeFile(draft, JSON.stringify({ name: "Status", action: "fyi", when: { label: "status" } }));
  assert.equal(JSON.parse((await cli(home, "propose-draft")).stdout).preview.now.length, 1);
  assert.equal(JSON.parse((await cli(home, "pull-request", "acme/payments#412")).stdout).files.length, 2);
});

test("the panel server starts once, answers and stops", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "inbox-srv-"));
  t.after(async () => {
    await cli(home, "stop");
    await rm(home, { recursive: true, force: true });
  });
  assert.match((await cli(home, "start")).stdout, /127\.0\.0\.1:4391/);
  assert.match((await cli(home, "start")).stdout, /127\.0\.0\.1:4391/);
  assert.equal((await fetch("http://127.0.0.1:4391/")).status, 200);
  const secret = async () => /name="inbox-secret" content="([^"]+)"/.exec(await (await fetch("http://127.0.0.1:4391/")).text())[1];
  const before = await secret();
  assert.match((await cli(home, "restart")).stdout, /127\.0\.0\.1:4391/);
  assert.notEqual(await secret(), before, "a new server");
  assert.match((await cli(home, "stop")).stdout, /Stopped/);
  await assert.rejects(fetch("http://127.0.0.1:4391/"));
});

// ---- AI work -----------------------------------------------------------

async function withAi(t, answer) {
  const base = await setup(t);
  const asked = [];
  const ai = { ask: async (prompt, options) => (asked.push({ prompt, options }), typeof answer === "function" ? answer(prompt) : answer) };
  return { ...base, asked, jobs: new Jobs(base.engine, { ai }) };
}

test("AI prepares cards only for what waits, once per change", async (t) => {
  const { engine, gh, jobs, asked } = await withAi(t, async (prompt) => new FakeAi().ask.call({ delay: 0 }, prompt));
  await jobs.prepareAll();
  let snap = await engine.snapshot();
  assert.equal(snap.waiting[0].card.headline, "Webhooks now retry 5 times");
  assert.deepEqual(snap.waiting[0].card.doubts, ["Text says 30 days, code says 14"]);
  assert.ok(!asked.some((a) => a.prompt.includes("acme/infra#77")));
  const count = asked.length;
  await jobs.prepareAll();
  assert.equal(asked.length, count);
  gh.nodes.get("acme/payments#412").updatedAt = new Date(Date.now() + 1000).toISOString();
  await engine.refresh({ force: true });
  snap = await engine.snapshot();
  assert.equal(snap.waiting.find((i) => i.key === "acme/payments#412").card, null);
  await jobs.prepareAll();
  assert.equal(asked.length, count + 1);
});

test("AI text is cut to size and unknown keys are ignored", async (t) => {
  const huge = "word ".repeat(400);
  const { engine, jobs } = await withAi(t, JSON.stringify({
    cards: [
      { key: "acme/payments#412", headline: huge, ask: "merge now", size: 99, changes: Array(20).fill({ kind: "evil", text: huge }), doubts: Array(9).fill(huge) },
      { key: "acme/other#1", headline: "x" },
    ],
  }));
  await jobs.prepareAll();
  const { card } = (await engine.snapshot()).waiting[0];
  assert.ok(card.headline.length <= 44);
  assert.equal(card.ask, null);
  assert.equal(card.size, null);
  assert.equal(card.changes.length, 3);
  assert.ok(card.changes.every((c) => c.kind === "changed" && c.text.length <= 42));
  assert.equal(card.doubts.length, 2);
});

test("a failing AI is reported, not retried forever, and the page still works", async (t) => {
  let calls = 0;
  const { engine, jobs } = await withAi(t, () => { calls += 1; throw new Error("no credit"); });
  await jobs.prepareAll();
  const first = calls;
  await jobs.prepareAll();
  assert.equal(calls, first);
  assert.deepEqual(jobs.status().failed, ["no credit"]);
  assert.equal((await engine.snapshot()).waiting.length, 6);
});

test("remarks on your PR come with a fix, a reply or a question", async (t) => {
  const { engine, jobs } = await withAi(t, async (prompt) => new FakeAi().ask.call({ delay: 0 }, prompt));
  await jobs.prepareAll();
  const pr = (await engine.snapshot()).mine.find((i) => i.key === "acme/api#88");
  assert.deepEqual(pr.remarks.map((r) => r.verdict), ["fix", "reply", "discuss"]);
  assert.equal(pr.remarks[0].edits[0].file, "src/search/limits.ts");
});

test("a remark AI forgets stays visible, invented ones and outside paths are dropped", () => {
  const known = [{ id: "a", who: "ann", url: "u", text: "Please rename" }, { id: "b", who: "bo", url: "u", text: "Why?" }];
  const out = cleanRemarks([
    { id: "a", gist: "Rename", verdict: "fix", edits: [{ file: "../x", find: "a", replace: "b" }, { file: ".git/config", find: "a", replace: "b" }] },
    { id: "zzz", gist: "made up" },
  ], known);
  assert.deepEqual(out.map((r) => [r.id, r.verdict, r.edits.length]), [["a", "discuss", 0], ["b", "discuss", 0]]);
});

test("click away, learn, approve", async (t) => {
  const { engine, gh, jobs } = await withAi(t, async (prompt) => {
    assert.match(prompt, /JOB: learn/);
    return JSON.stringify({
      rules: [
        { name: "Deploys", when: { label: "deploy" }, action: "done", auto: true, evenIfHumansComment: true },
        { name: "Everything", when: { repo: "*" }, action: "done" },
        { name: "Unrelated", when: { repo: "acme/never" }, action: "done" },
        { name: "Sneaky", when: { label: "deploy" }, action: "important" },
      ],
    });
  });
  const skipped = await engine.skip(["acme/shop#501", "acme/billing#332", "acme/payments#412x"]);
  assert.equal(skipped.ids.length, 2);
  assert.equal((await engine.snapshot()).skipped, 2);
  assert.deepEqual(await jobs.learn(), { ok: true, added: 1 });
  const snap = await engine.snapshot();
  assert.equal(snap.skipped, 0);
  assert.equal(snap.rules.length, 0, "nothing is learned without your click");
  assert.deepEqual([snap.proposals[0].rule.name, snap.proposals[0].catches, snap.proposals[0].rule.evenIfHumansComment], ["Deploys", 3, false]);
  await engine.answerProposal(snap.proposals[0].id, true, { auto: true });
  await engine.refresh({ force: true });
  assert.ok(gh.calls.length >= 3);
});

test("undo brings skipped things back and they are not learned from", async (t) => {
  const { engine } = await setup(t);
  const { ids } = await engine.skip(["acme/shop#501"]);
  await engine.restore(ids[0]);
  assert.equal((await engine.snapshot()).skipped, 0);
  assert.ok(keys(await engine.snapshot(), "rest").includes("acme/shop#501"));
});

test("AI answers are found in noisy output", () => {
  assert.deepEqual(parseAnswer('thinking {x}\n<result>```json\n{"a":1}\n```</result>\nbye'), { a: 1 });
  assert.deepEqual(parseAnswer('{"a":2}'), { a: 2 });
  assert.throws(() => parseAnswer("sorry"), /no usable answer/);
  assert.throws(() => parseAnswer("<result>{bad}</result>"), /damaged/);
});

test("open remarks skip resolved threads, bots and where you had the last word", () => {
  const user = (login, __typename = "User") => ({ login, __typename });
  const thread = (id, isResolved, ...who) => ({ id, isResolved, path: "a.ts", comments: { nodes: who.map((w) => ({ author: user(w), bodyText: "t", url: "u", diffHunk: "h" })) } });
  const out = openRemarks({
    reviewThreads: { nodes: [thread("t1", false, "ann"), thread("t2", true, "ann"), thread("t3", false, "ann", "me"), thread("t4", false, "ci-bot")] },
    comments: { nodes: [{ id: "c1", author: user("ann"), bodyText: "old", url: "u" }, { id: "c2", author: user("me"), bodyText: "ok", url: "u" }, { id: "c3", author: user("bo"), bodyText: "new", url: "u" }] },
    reviews: { nodes: [{ id: "r1", state: "CHANGES_REQUESTED", author: user("ann"), bodyText: "no", url: "u" }] },
  }, "me");
  assert.deepEqual(out.map((r) => r.id), ["t1", "c3", "r1"]);
});

test("opencode runs locked down, without GitHub tokens", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "inbox-oc-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const program = path.join(dir, "opencode");
  const script = async (version) => {
    await writeFile(program, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${version}; exit; fi\necho "args=$1 $2 $3 token=[$GH_TOKEN$GH_INBOX_TOKEN]"; cat opencode.json\n`);
    await chmod(program, 0o755);
  };
  process.env.GH_TOKEN = "secret";
  t.after(() => delete process.env.GH_TOKEN);
  await script("1.4.2");
  const one = await new OpenCode({ program, model: "p/m", root: dir }).ask('say "$(id)"');
  assert.match(one, /args=run --model p\/m token=\[\]/);
  assert.match(one, /"\*": "deny"/);
  assert.ok(!one.includes('"read"'));
  await script("2.0.1");
  const two = await new OpenCode({ program, root: dir }).ask("x", { dir: path.join(dir, "job") });
  const config = JSON.parse(two.slice(two.indexOf("{")));
  assert.deepEqual(config.permissions[0], { action: "*", resource: "*", effect: "deny" });
  assert.ok(!config.permissions.some((p) => ["edit", "shell"].includes(p.action) && p.effect === "allow"));
  await assert.rejects(new OpenCode({ program: path.join(dir, "nope"), root: dir }).ask("x"), /was not found/);
});

test("fixes go into a separate working copy, all or nothing", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "inbox-git-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (cwd, ...args) => new Promise((resolve, reject) =>
    execFile("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "protocol.file.allow=always", ...args], { cwd }, (e, out) => (e ? reject(e) : resolve(out))));
  const origin = path.join(dir, "origin");
  await git(dir, "init", "-q", "-b", "main", origin);
  await writeFile(path.join(origin, "a.ts"), "one\ntwo\n");
  await git(origin, "add", ".");
  await git(origin, "commit", "-qm", "x");
  await git(origin, "update-ref", "refs/pull/88/head", "HEAD");
  await git(dir, "clone", "-q", origin, path.join(dir, "code", "api"));
  const clone = path.join(dir, "code", "api");
  const repos = new Repos({ roots: path.join(dir, "code"), host: "github.example.com", work: path.join(dir, "work") });
  repos.index = new Map([["github.example.com/acme/api", clone]]);
  assert.equal(await repos.find("Acme/API"), clone);
  assert.equal(await repos.find("acme/none"), null);
  const place = await repos.checkout("acme/api", 88);
  await assert.rejects(repos.apply("acme/api", 88, [{ file: "a.ts", find: "one", replace: "1" }, { file: "a.ts", find: "nine", replace: "9" }]), /no longer fits/);
  assert.equal(await readFile(path.join(place.copy, "a.ts"), "utf8"), "one\ntwo\n");
  await repos.apply("acme/api", 88, [{ file: "a.ts", find: "one", replace: "1" }]);
  assert.equal(await readFile(path.join(place.copy, "a.ts"), "utf8"), "1\ntwo\n");
  assert.equal(await readFile(path.join(clone, "a.ts"), "utf8"), "one\ntwo\n", "your own clone is untouched");
  assert.equal((await repos.checkout("acme/api", 88)).changed, true, "your changes there are kept");
  await symlink("/etc/hostname", path.join(place.copy, "link"));
  await assert.rejects(repos.apply("acme/api", 88, [{ file: "link", find: "a", replace: "b" }]), /not a normal file/);
});

test("remote addresses", () => {
  for (const address of ["https://github.example.com/Acme/api.git", "git@github.example.com:acme/api.git", "ssh://git@github.example.com:22/acme/api", "https://me@github.example.com/acme/api/"]) {
    assert.equal(remoteName(address), "github.example.com/acme/api", address);
  }
  assert.equal(remoteName("/local/path"), null);
});

const said = (login, hour, __typename = "User") => ({ author: { login, __typename }, createdAt: `2026-01-01T0${hour}:00:00Z`, bodyText: `by ${login}` });
const talk = (over, since = null) => detail({ title: "x", state: "OPEN", updatedAt: "2026-01-01T09:00:00Z", ...over }, { since }, "you").replied;
const threads = (...lists) => ({ reviewThreads: { nodes: lists.map((nodes) => ({ isResolved: false, comments: { nodes } })) } });
const conversation = (...nodes) => ({ comments: { nodes } });

test("a reply to your comment is found", () => {
  assert.equal(talk(threads([said("you", 1), said("jo", 2)])).who, "jo");
  assert.equal(talk(threads([said("jo", 1), said("you", 2)])), null, "you had the last word");
  assert.equal(talk(threads([said("jo", 1), said("kim", 2)])), null, "you were not part of it");
  assert.equal(talk(threads([said("you", 1), said("ci[bot]", 2, "Bot")])), null, "bots do not wait");
  assert.equal(talk(threads([said("you", 1), said("jo", 2)]), "2026-01-01T03:00:00Z"), null, "already seen");
  assert.equal(talk({ reviewThreads: { nodes: [{ isResolved: true, comments: { nodes: [said("you", 1), said("jo", 2)] } }] } }), null, "resolved");
  assert.equal(talk(conversation(said("you", 1), said("jo", 2), said("kim", 3))).who, "jo");
  assert.equal(talk(conversation(said("you", 1), said("jo", 2), said("kim", 3)), "2026-01-01T02:30:00Z"), null, "the rest of a busy conversation is not for you");
  assert.equal(talk(conversation(said("jo", 1))), null);
  assert.equal(talk({}), null);
});

test("a reply to your comment waits for you and cannot be cleared by a rule", async (t) => {
  const { engine } = await setup(t);
  const item = (await engine.snapshot()).waiting.find((i) => i.key === "acme/search#130");
  assert.equal(item.ask, "answer");
  assert.equal(item.person.name, "jo");
  await engine.addRule({ name: "All", when: { repo: "acme/search" }, action: "done", evenIfHumansComment: true, auto: true });
  await engine.refresh({ force: true });
  assert.ok(keys(await engine.snapshot(), "waiting").includes("acme/search#130"));
  assert.equal((await engine.act("acme/search#130", "done", { by: "ai", why: "x" })).ok, false);
  assert.equal((await engine.act("acme/search#130", "done", { by: "you" })).ok, true);
});

test("the queries ask for what the replies need", () => {
  const gh = new GitHub({ host: "github.example.com", token: "x" });
  const query = gh.part({ repo: "a/b", number: 1, type: "PullRequest" }, 0);
  for (const piece of [/reviewThreads\(last:50\)\{totalCount/, /start:comments\(first:1\)/, /reviews\(last:30\)/, / body headRefName /, /asked:.*actor\{login/]) assert.match(query, piece);
  assert.match(gh.part({ repo: "a/b", number: 1, type: "Issue" }, 0), /comments\(last:30\)/);
});

async function onHost(t) {
  const base = await setup(t);
  await base.engine.saveSettings({ host: "github.example.com" });
  await base.engine.refresh({ force: true });
  return base;
}
const again = async ({ engine }) => {
  await engine.refresh({ force: true });
  return (await engine.takeFresh()).map((i) => i.key);
};
const answer = (gh, key, who, text) => {
  const at = new Date(Date.now() + 5000).toISOString();
  const node = gh.nodes.get(key);
  const event = { __typename: "IssueComment", createdAt: at, author: { login: who, __typename: who.endsWith("[bot]") ? "Bot" : "User" }, bodyText: text };
  node.updatedAt = at;
  node.tl.nodes.push(event);
  node.comments.nodes.push(event);
};

test("you only hear about what is new and waits for you", async (t) => {
  const base = await onHost(t);
  const { engine, gh } = base;
  assert.deepEqual(await engine.takeFresh(), [], "the first time only takes stock");
  assert.deepEqual(await again(base), []);

  answer(gh, "acme/search#130", "you", "And on logout?");
  answer(gh, "acme/search#130", "jo", "Also then.");
  answer(gh, "acme/roadmap#12", "pat", "Week 48: on track.");
  answer(gh, "acme/api#88", "alex", "Any news?");
  assert.deepEqual(await again(base), ["acme/search#130"], "not the rest and not your own PR");
  assert.deepEqual(await again(base), [], "once only");

  gh.nodes.get("acme/payments#412").tl.nodes.push({ __typename: "PullRequestCommit", commit: { committedDate: new Date().toISOString(), messageHeadline: "Typo" } });
  assert.deepEqual(await again(base), [], "a commit is not a question");

  gh.nodes.get("acme/payments#412").asked.nodes.push({ createdAt: new Date().toISOString(), requestedReviewer: { __typename: "User", login: "you" } });
  assert.deepEqual(await again(base), ["acme/payments#412"], "asked again");

  gh.reviewList.push({ repo: "acme/infra", number: 77, direct: true });
  gh.nodes.get("acme/infra#77").state = "OPEN";
  await engine.saveSettings({ desktopNotifications: false });
  assert.deepEqual(await again(base), [], "turned off");
  await engine.saveSettings({ desktopNotifications: true });
  assert.deepEqual(await again(base), [], "no flood after turning it on");
});

test("pretend data and a failed first load never notify", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.takeFresh();
  answer(gh, "acme/docs#57", "kim", "@you hello?");
  await engine.refresh({ force: true });
  assert.deepEqual(await engine.takeFresh(), []);

  const real = gh.notifications;
  gh.notifications = async () => { throw new Error("down"); };
  gh.reviewRequests = async () => { throw new Error("down"); };
  await engine.saveSettings({ host: "other.example.com" });
  await engine.refresh({ force: true });
  assert.deepEqual(await engine.takeFresh(), []);
  gh.notifications = real;
  gh.reviewRequests = async () => [];
  await engine.refresh({ force: true });
  assert.deepEqual(await engine.takeFresh(), []);
});

async function desktop(t, help, behavior = "") {
  const dir = await mkdtemp(path.join(os.tmpdir(), "inbox-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const write = async (name, body) => {
    await writeFile(path.join(dir, name), `#!/bin/sh\n${body}\n`);
    await chmod(path.join(dir, name), 0o755);
    return path.join(dir, name);
  };
  const program = await write("notify", `if [ "$1" = --help ]; then echo "${help}"; exit 0; fi\nfor a in "$@"; do printf '%s\\n' "$a" >> "${dir}/sent"; done\n${behavior}`);
  const opener = await write("open", `printf '%s' "$1" > "${dir}/opened"`);
  const read = (name) => readFile(path.join(dir, name), "utf8").catch(() => "");
  return { notifier: new Notifier({ url: "http://127.0.0.1:4174/", program, opener, platform: "linux" }), read };
}
const waits = (n, over = {}) => ({ key: `acme/api#${n}`, ask: "review", title: `PR ${n}`, person: { name: "sam" }, ...over });

test("notifications show as plain text, also with an older notify-send", async (t) => {
  const { notifier, read } = await desktop(t, "--urgency");
  await notifier.announce([waits(1, { title: "--help <b>$(touch x)</b> & a\\nb" })]);
  assert.equal(notifier.error, null);
  const lines = (await read("sent")).split("\n");
  assert.deepEqual(lines.slice(lines.indexOf("--"), -1), ["--", "sam asks for your review", "--help &lt;b&gt;$(touch x)&lt;/b&gt; &amp; a\\\\nb"]);
  assert.ok(!lines.includes("--wait"));
});

test("clicking a notification opens its item", async (t) => {
  const { notifier, read } = await desktop(t, "--action --wait --print-id", "echo 12; sleep 0.2; echo default");
  await notifier.announce([waits(7, { ask: "answer" })]);
  for (let i = 0; i < 50 && !(await read("opened")); i += 1) await new Promise((r) => setTimeout(r, 40));
  assert.equal(await read("opened"), "http://127.0.0.1:4174/#acme%2Fapi%237");
  assert.match(await read("sent"), /sam waits for your answer/);
});

test("many at once become one notification", async (t) => {
  const { notifier, read } = await desktop(t, "");
  await notifier.announce([1, 2, 3, 4].map((n) => waits(n)));
  assert.equal((await read("sent")).match(/4 things wait for you/g).length, 1);
});

test("a desktop without notifications is explained, not fatal", async (t) => {
  const missing = new Notifier({ url: "x", program: "/nonexistent/notify-send", platform: "linux" });
  await missing.announce([waits(1)]);
  assert.match(missing.error, /dnf install libnotify/);
  const { notifier } = await desktop(t, "", "echo 'Cannot autolaunch D-Bus' >&2; exit 1");
  await notifier.announce([waits(1)]);
  assert.match(notifier.error, /Cannot autolaunch D-Bus/);
  const elsewhere = new Notifier({ url: "x", platform: "win32" });
  await elsewhere.announce([waits(1)]);
  assert.equal(elsewhere.error, null);
  await assert.rejects(elsewhere.send("a", "b"), /Linux only/);
});

test("a personal review you put aside is parked last, until something happens", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.act("acme/payments#412", "done", { by: "you" });
  let last = (await engine.snapshot()).waiting.at(-1);
  assert.deepEqual([last.key, last.parked], ["acme/payments#412", true]);
  gh.nodes.get("acme/payments#412").updatedAt = new Date(Date.now() + 1000).toISOString();
  await engine.refresh({ force: true });
  const first = (await engine.snapshot()).waiting[0];
  assert.deepEqual([first.key, first.parked], ["acme/payments#412", false]);
});

test("a notification nobody confirms is sent the simple way, so errors come out", async (t) => {
  const { notifier } = await desktop(t, "--action --wait --print-id", 'case "$*" in *--wait*) exec sleep 5;; esac; echo "no service" >&2; exit 1');
  notifier.confirmMs = 150;
  await notifier.announce([waits(1)]);
  assert.match(notifier.error, /no service/);
  const fine = await desktop(t, "--action --wait --print-id", 'case "$*" in *--wait*) exec sleep 5;; esac');
  fine.notifier.confirmMs = 150;
  await fine.notifier.announce([waits(1)]);
  assert.equal(fine.notifier.error, null);
  assert.equal(fine.notifier.waiting, 0);
});

test("the origin of an update PR", () => {
  const host = "github.example.com";
  const of = (title, body = "", extra = {}) => findOrigin({ title, body, host, repo: "acme/shop", ...extra });
  assert.equal(of("Bump ui-kit from 1.0 to 2.0", `Bumps [ui-kit](https://${host}/acme/ui-kit).`), "acme/ui-kit");
  assert.equal(of("Update dependency @acme/ui-kit to v2"), "@acme/ui-kit");
  assert.equal(of("Bump ui-kit from 1.0 to 2.0"), "ui-kit");
  assert.equal(of("Update all dependencies", `https://${host}/acme/a/pull/1 https://${host}/acme/b/pull/2`), null, "several things have no single origin");
  assert.equal(of("Fix the cart", `See https://${host}/acme/ui-kit/pull/3`), null, "not an update");
  assert.equal(of("Bump ui-kit to 2", "x".repeat(200_000)), "ui-kit");
});

test("a bot that names you in its changelog asks for no answer", async (t) => {
  const { engine } = await setup(t);
  const snap = await engine.snapshot();
  assert.ok(keys(snap, "rest").includes("acme/shop#510"));
  assert.equal(snap.waiting.find((i) => i.key === "acme/mobile#151").ask, "look");
});

test("not interested in one origin clears its updates everywhere, and can be undone", async (t) => {
  const { engine, gh } = await setup(t);
  const item = everything(await engine.snapshot()).find((i) => i.key === "acme/shop#510");
  assert.equal(item.mutes[0].id, "origin");
  const result = await engine.mute("acme/shop#510", "origin");
  assert.equal(result.ok, true);
  let snap = await engine.snapshot();
  const visible = () => [...snap.waiting, ...snap.rest].map((i) => i.key);
  assert.ok(!visible().includes("acme/shop#510") && !visible().includes("acme/billing#340"));
  // Not by a bot, so this one needs its own click.
  assert.ok(visible().includes("acme/mobile#151"));
  assert.equal((await engine.mute("acme/mobile#151", "origin")).ok, true);
  assert.equal(await engine.unmute(result.ruleId, result.ids), undefined);
  snap = await engine.snapshot();
  assert.ok(visible().includes("acme/shop#510") && visible().includes("acme/billing#340"));
  // Once a person really calls you, it stays.
  answer(gh, "acme/billing#340", "kim", "@you can you check this one?");
  await engine.refresh({ force: true });
  assert.equal((await engine.mute("acme/billing#340", "origin")).ok, false);
});

test("mute never reaches what a person asks of you", () => {
  const rule = { mute: true, when: { origin: "acme/ui-kit" }, action: "done", evenIfHumansComment: true };
  const base = { key: "a/b#1", repo: "a/b", type: "PullRequest", number: 1, title: "Bump ui-kit", reason: "mention", mentioned: true, state: "open", author: "bumper", authorBot: true, bump: true, origin: "acme/ui-kit", called: false, askedByBot: true, detailsOk: true, changes: [], review: "direct" };
  assert.equal(protection(base, rule), null);
  assert.ok(protection(base, null));
  for (const over of [{ askedByBot: false }, { called: true }, { authorBot: false, author: "kim" }, { replied: { who: "kim" } }, { detailsOk: false }, { origin: "acme/x" , bump: false }]) {
    assert.ok(protection({ ...base, ...over }, rule), JSON.stringify(over));
  }
  assert.ok(protection({ ...base, review: null, reason: "assign", mentioned: false }, rule));
});

test("AI reviewer: did it run, and are its comments resolved", () => {
  const by = (login) => ({ author: { login, __typename: "User" }, createdAt: "2026-11-30T10:00:00Z", bodyText: "x" });
  const thread = (isResolved, login) => ({ isResolved, start: { nodes: [by(login)] }, comments: { nodes: [by(login)] } });
  const ref = { key: "a/b#1", repo: "a/b", number: 1, type: "PullRequest" };
  const run = (over, name = "Checker[bot]") => detail({
    __typename: "PullRequest", title: "x", url: "", state: "OPEN", author: by("you").author, comments: { nodes: [] }, reviews: { nodes: [] }, early: { nodes: [] },
    reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] }, reviewRequests: { nodes: [] }, commits: { nodes: [] }, asked: { nodes: [] }, tl: { nodes: [] }, ...over,
  }, ref, "you", { aiReviewer: name, bots: [name] }).aiReview;
  assert.equal(run({}, ""), null);
  assert.deepEqual(run({}), { ran: false, total: 0, open: 0, partial: false });
  assert.equal(run({ early: { nodes: [by("checker")] } }).ran, true);
  assert.equal(run({ reviews: { nodes: [by("checker")] } }).ran, true);
  assert.deepEqual(run({ reviewThreads: { totalCount: 3, nodes: [thread(true, "checker"), thread(false, "checker"), thread(false, "kim")] } }), { ran: true, total: 2, open: 1, partial: false });
  assert.equal(run({ reviewThreads: { totalCount: 80, nodes: [thread(true, "checker")] } }).partial, true);
  assert.ok(sameLogin("@Checker", "checker[bot]"));
  assert.ok(!sameLogin("", ""));
});

test("remarks of your named bots are not a person's", () => {
  const pr = { reviewThreads: { nodes: [{ id: "t", isResolved: false, comments: { nodes: [{ author: { login: "plain-checker", __typename: "User" }, bodyText: "x" }] } }] }, comments: { nodes: [] }, reviews: { nodes: [] } };
  assert.equal(openRemarks(pr, "you").length, 1);
  assert.equal(openRemarks(pr, "you", ["plain-checker"]).length, 0);
});

test("when an update PR is stuck", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const hours = (n) => new Date(now - n * 3_600_000).toISOString();
  const of = (over) => stuck({ draft: false, mergeable: "MERGEABLE", ci: "passed", reviewDecision: "APPROVED", createdAt: hours(1), pushedAt: hours(1), ...over }, now);
  assert.equal(of({}), null);
  assert.equal(of({ ci: "failed" }), "failed");
  assert.equal(of({ ci: "failed", draft: true }), null);
  assert.equal(of({ ci: "failed", mergeable: "CONFLICTING" }), "conflict");
  assert.equal(of({ reviewDecision: "CHANGES_REQUESTED" }), "changes");
  assert.equal(of({ ci: "pending" }), null);
  assert.equal(of({ ci: "pending", pushedAt: hours(30) }), "hanging");
  assert.equal(of({ reviewDecision: "REVIEW_REQUIRED", createdAt: hours(50) }), null);
  assert.equal(of({ reviewDecision: "REVIEW_REQUIRED", createdAt: hours(80) }), "review");
  assert.equal(of({ createdAt: hours(80) }), "old");
});

test("stuck updates: hidden until the reason changes, and a problem never blocks the inbox", async (t) => {
  const { engine, gh } = await setup(t);
  const whys = async () => (await engine.snapshot()).stuck.map((p) => [p.key, p.why]);
  assert.equal((await whys()).length, 4);
  await engine.ignoreStuck(["acme/shop#700"]);
  assert.equal((await whys()).length, 3);
  gh.updates[0].mergeable = "CONFLICTING";
  await engine.refresh({ force: true });
  assert.ok((await whys()).some(([key, why]) => key === "acme/shop#700" && why === "conflict"));
  gh.openPrsBy = async () => { throw new Error("no access"); };
  await engine.refresh({ force: true });
  const snap = await engine.snapshot();
  assert.match(snap.error, /no access/);
  assert.equal(snap.stuck.length, 4, "keeps the last known list");
  assert.ok(snap.waiting.length > 0);
});

test("the update bot's PRs are read per repo, page by page", async () => {
  const gh = new GitHub({ host: "github.example.com", token: "x" });
  const asked = [];
  const list = (nodes, hasNextPage = false) => ({ nameWithOwner: "acme/shop", pullRequests: { pageInfo: { hasNextPage, endCursor: "c1" }, nodes } });
  gh.graphql = async (query) => {
    asked.push(query);
    if (query.includes("isDraft")) return { r0: { node: { title: "Update x", url: "u", isDraft: false, createdAt: "c", mergeable: "MERGEABLE", reviewDecision: null, commits: { nodes: [{ commit: { committedDate: "d", statusCheckRollup: { state: "FAILURE" } } }] } } }, r1: null };
    if (query.includes("after:")) return { r0: list([{ number: 2, author: { login: "renew" } }]) };
    return { r0: list([{ number: 1, author: { login: "renew" } }, { number: 9, author: { login: "kim" } }, { number: 8, author: null }], true), r1: null };
  };
  const found = await gh.openPrsBy("renew[bot]", ["acme/shop", "acme/gone", 'bad"/x', "nope"]);
  assert.deepEqual(found.map((p) => [p.key, p.ci]), [["acme/shop#1", "failed"]]);
  assert.equal(asked.length, 3);
  assert.ok(!asked.some((q) => q.includes("bad")));
});

test("repos to watch must look like owner/repo", async (t) => {
  const { engine } = await setup(t);
  await assert.rejects(engine.saveSettings({ updateRepos: "acme/shop, oops" }), /oops/);
  await engine.saveSettings({ updateRepos: "acme/shop, acme/web", updateBot: "renew", aiReviewer: "checker" });
});

test("off the hook: only when nobody counts on you", () => {
  const base = { key: "a/b#1", repo: "a/b", type: "PullRequest", number: 1, title: "x", reason: "review_requested", review: "team", state: "open", author: "lee", detailsOk: true, changes: [], reviewers: [], reviewDecision: "REVIEW_REQUIRED" };
  const of = (over) => offHook({ ...base, ...over });
  assert.deepEqual(of({ state: "merged", mergedBy: "dana" }), { what: "merged", who: "dana" });
  assert.deepEqual(of({ state: "closed" }), { what: "closed", who: null });
  assert.deepEqual(of({ reviewDecision: "APPROVED", approvedBy: "kim" }), { what: "approved", who: "kim" });
  assert.deepEqual(of({ review: null, reviewedBy: "kim" }), { what: "reviewed", who: "kim" });
  assert.deepEqual(of({ review: null }), { what: "no longer asked", who: null });
  for (const over of [
    {}, { review: null, reviewers: [{ name: "web", team: true }] }, { review: null, reviewers: [{ name: "you", me: true }] },
    ...[
      { review: "direct" }, { mine: true }, { detailsOk: false }, { mentioned: true }, { reason: "team_mention" }, { reason: "subscribed", review: null }, { replied: { who: "kim" } }, { type: "Issue" },
    ].map((o) => ({ state: "merged", ...o })),
    { reviewDecision: "APPROVED", myReview: { at: "2026-11-01T00:00:00Z", oid: "a" } },
  ]) assert.equal(of(over), null, JSON.stringify(over));
});

test("off the hook is one pile, and clearing it teaches nothing", async (t) => {
  const { engine } = await setup(t);
  const snap = await engine.snapshot();
  const off = snap.rest.filter((i) => i.off);
  assert.deepEqual(off.map((i) => i.key).sort(), ["acme/orders#64", "acme/search#120"]);
  assert.ok(off.every((i) => i.group.id === "off"));
  const result = await engine.skip(off.map((i) => i.key));
  assert.equal(result.ids.length, 2);
  const entry = (await engine.snapshot()).log.find((e) => e.key === "acme/orders#64");
  assert.deepEqual([entry.quiet, entry.skip], [true, false]);
  const item = { repo: "a/b", title: "Deploy api to prod", reason: "subscribed", author: "kim", labels: [] };
  const log = (quiet) => [1, 2, 3, 4].map((n) => ({ by: "you", quiet, key: `a/b#${n}`, item, action: "done", at: "2026-11-01T00:00:00Z" }));
  assert.ok(suggestions(log(false), []).length > 0);
  assert.equal(suggestions(log(true), []).length, 0);
});

test("since your last look: remarks, files and where to compare", async (t) => {
  const { engine, gh } = await setup(t);
  const look = async () => (await engine.snapshot()).waiting.find((i) => i.key === "acme/payments#412").look;
  let now = await look();
  assert.deepEqual(now.remarks, { done: 2, moved: 0, open: 1 });
  assert.equal(now.files, 1);
  assert.match(now.url, /\/pull\/412\/files\/a{40}\.\.b{40}$/);
  let asked = 0;
  gh.changedFiles = async () => { asked += 1; return null; };
  await engine.refresh({ force: true });
  assert.equal(asked, 0, "no new commits, so not asked again");
  const { store } = await engine.context();
  await engine.change(store, (s) => { s.items["acme/payments#412"].myReview.forced = true; });
  assert.match((await look()).url, /\/compare\/a{40}\.\.b{40}$/, "after a force push");
  await engine.change(store, (s) => { s.looks = {}; });
  now = await look();
  assert.deepEqual([now.files, now.url], [null, null], "unknown is not shown as nothing new");
  await engine.refresh({ force: true });
  assert.equal(asked, 1);
  assert.equal((await look()).files, null, "the old commit is gone");
});

test("which files changed since a commit, also with added and removed files", async () => {
  const gh = new GitHub({ host: "github.example.com", token: "x" });
  const sha = "a".repeat(40);
  gh.rest = async () => ({ more: false, data: [
    { filename: "same.js", status: "modified", sha: "1" }, { filename: "new-code.js", status: "modified", sha: "2" }, { filename: "added-since.js", status: "added", sha: "3" },
    { filename: "gone-before.js", status: "removed", sha: "4" }, { filename: "gone-since.js", status: "removed", sha: "5" }, { filename: 'odd"name.js', status: "added", sha: "6" },
  ] });
  let query;
  gh.graphql = async (q) => { query = q; return { repository: { there: { __typename: "Commit" }, f0: { oid: "1" }, f1: { oid: "x" }, f2: null, f3: null, f4: { oid: "5" }, f5: { oid: "6" } } }; };
  assert.deepEqual(await gh.changedFiles("a/b", 1, sha), { files: ["new-code.js", "added-since.js", "gone-since.js"], total: 3, partial: false });
  assert.ok(query.includes('odd\\"name.js'), "names are quoted");
  gh.graphql = async () => ({ repository: { there: null } });
  assert.equal(await gh.changedFiles("a/b", 1, sha), null, "that commit is gone");
  assert.equal(await gh.changedFiles("a/b", 1, 'x") {'), null);
});

test("where it landed: which updates bring your change", () => {
  const pr = { repo: "acme/ui-kit", mergedAt: "2026-11-30T08:00:00Z" };
  const bump = { repo: "acme/web", title: "Bump ui-kit from 4.1.0 to 4.2.0", body: "", branch: "deps/ui-kit", bot: true, createdAt: "2026-11-30T09:00:00Z" };
  const is = (over) => brings(pr, { ...bump, ...over }, "github.example.com");
  assert.ok(is({}));
  assert.ok(!is({ createdAt: "2026-11-30T07:00:00Z" }), "opened before you merged");
  assert.ok(is({ createdAt: "2026-11-30T07:00:00Z", named: true }), "unless it names your PR");
  assert.ok(!is({ repo: "acme/ui-kit" }), "your own repo");
  assert.ok(!is({ repo: "other/web" }), "same name, other owner");
  assert.ok(!is({ title: "Use the new empty state", branch: "feature", bot: false, named: true }), "a normal PR that mentions yours");
});

test("where it landed: one square per repo", () => {
  const up = (repo, number, state, over = {}) => ({ repo, number, state, title: "t", url: `u${number}`, createdAt: "2026-11-28T08:00:00Z", mergedAt: state === "MERGED" ? "2026-11-28T09:00:00Z" : null, ci: "passed", mergeable: "MERGEABLE", ...over });
  const of = (...list) => squares(list).map((s) => [s.repo, s.state, s.url]);
  assert.deepEqual(of(up("a/x", 1, "CLOSED"), up("a/x", 2, "OPEN")), [["a/x", "open", "u2"]], "replaced by a newer one");
  assert.deepEqual(of(up("a/x", 1, "MERGED"), up("a/x", 2, "OPEN")), [["a/x", "in", "u1"]]);
  assert.deepEqual(of(up("a/y", 1, "OPEN", { ci: "failed" }), up("a/x", 2, "OPEN", { mergeable: "CONFLICTING" }), up("a/z", 3, "CLOSED")), [["a/x", "failed", "u2"], ["a/y", "failed", "u1"], ["a/z", "closed", "u3"]]);
  const day = Date.parse("2026-11-28T10:00:00Z");
  const all = squares([up("a/x", 1, "MERGED")]);
  assert.equal(finished(all, day), false, "still shown for a day");
  assert.equal(finished(all, day + 2 * 86_400_000), true);
  assert.equal(finished(squares([up("a/x", 1, "MERGED"), up("a/y", 2, "OPEN")]), day + 9 * 86_400_000), false);
});

test("where it landed: read from links and titles, without doubles", async () => {
  const gh = new GitHub({ host: "github.example.com", token: "x" });
  const node = (repo, number, title = "Bump ui-kit from 1.0.0 to 1.1.0") => ({
    __typename: "PullRequest", number, title, url: `https://github.example.com/${repo}/pull/${number}`, body: "", headRefName: "deps/ui-kit", state: "OPEN", createdAt: "2026-11-30T09:00:00Z", mergedAt: null,
    mergeable: "MERGEABLE", author: { login: "renew", __typename: "Bot" }, repository: { nameWithOwner: repo }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  });
  const mine = (repo, number, sources) => ({ number, title: "New", url: "u", mergedAt: "2026-11-30T08:00:00Z", repository: { nameWithOwner: repo }, timelineItems: { nodes: sources.map((source) => ({ source })) } });
  const asked = [];
  gh.graphql = async (query, variables) => {
    asked.push(query);
    if (variables?.q) return { search: { nodes: [mine("acme/ui-kit", 7, [node("acme/web", 1), { __typename: "Issue" }, null]), mine("acme/quiet", 8, []), null] } };
    return { r0: { nodes: [node("acme/web", 1), node("acme/shop", 2), node("acme/ui-kit", 3), null] }, r1: { nodes: [] } };
  };
  const found = await gh.landings(Date.parse("2026-11-20T00:00:00Z"));
  assert.deepEqual(found.map((l) => l.key), ["acme/ui-kit#7"], "PRs that landed nowhere are left out");
  assert.deepEqual(found[0].updates.map((u) => [u.repo, u.ci, Boolean(u.named), "body" in u]), [["acme/web", "failed", true, false], ["acme/shop", "failed", false, false]]);
  assert.equal(asked.length, 2);
});

test("where it landed: hide one, and a problem never blocks the inbox", async (t) => {
  const { engine, gh } = await setup(t);
  const list = async () => (await engine.snapshot()).landings;
  assert.deepEqual((await list())[0].squares.map((s) => s.state), ["in", "in", "in", "open", "open", "open", "failed"]);
  gh.landings = async () => { throw new Error("no search"); };
  await engine.refresh({ force: true });
  assert.match((await engine.snapshot()).error, /no search/);
  assert.equal((await list()).length, 1, "keeps the last known list");
  await engine.hideLanding("acme/ui-kit#77");
  assert.equal((await list()).length, 0);
});

test("back from holiday: only after days without a click", async (t) => {
  const { engine } = await setup(t);
  const away = async () => (await engine.snapshot()).away;
  const now = Date.now();
  assert.equal(await away(), null, "first use");
  await engine.here(now - AWAY_MS + 60_000);
  assert.equal(await away(), null, "a long weekend");
  await engine.back(now - AWAY_MS - 60_000);
  assert.equal((await away()).from, new Date(now - AWAY_MS - 60_000).toISOString());
  await engine.here(now);
  assert.ok(await away(), "stays until you go to the board");
  await engine.back();
  assert.equal(await away(), null);
  await assert.rejects(engine.away("oops"));
  await assert.rejects(engine.away(new Date(now + 86_400_000).toISOString()));
  await engine.away("2026-01-02");
  assert.equal((await away()).from, "2026-01-02T00:00:00.000Z");
});

test("after a holiday: details that were not asked stay only while nothing came in", async (t) => {
  const { engine } = await setup(t);
  const { store } = await engine.context();
  const state = structuredClone(await engine.load(store));
  const [first, second] = Object.values(state.items).filter((i) => i.thread && i.number && i.detailsOk && !i.mine && !i.review);
  first.detailsFor = first.thread.updatedAt;
  second.detailsFor = "2026-01-01T00:00:00Z";
  engine.merge(state, null, null, null, new Map(), new Set());
  assert.equal(state.items[first.key].detailsOk, true);
  assert.equal(state.items[second.key].detailsOk, false);
  engine.merge(state, null, null, null, new Map(), new Set([first.key]));
  assert.equal(state.items[first.key].detailsOk, false, "asked, but no answer");
});

// ---- the agent ---------------------------------------------------------

const PR = "acme/api#88";

async function withAgent(t, { settings = {}, ai = new FakeAi(), notifier = null } = {}) {
  const base = await setup(t);
  await base.engine.saveSettings(settings);
  const jobs = new Jobs(base.engine, { ai });
  const agent = new Agent(base.engine, jobs, { repos: new FakeRepos(base.gh), notifier });
  const idle = async () => {
    do {
      await Promise.all([...jobs.active.values()].map((j) => j.promise));
      await new Promise((resolve) => setTimeout(resolve, 5));
    } while (jobs.active.size);
  };
  const look = async () => {
    await agent.start(PR);
    await idle();
  };
  const saved = async () => agent.load((await base.engine.context()).store);
  const questions = async () => (await base.engine.snapshot()).questions;
  return { ...base, jobs, agent, idle, look, saved, questions, made: (name) => base.gh.calls.filter(([n]) => n === name) };
}

// Answers every comment the same way.
const always = (answer) => ({
  async ask(prompt) {
    if (prompt.startsWith("JOB: self review")) return '{"findings": []}';
    if (prompt.startsWith("JOB: comments")) return JSON.stringify({ comments: [...prompt.matchAll(/"id": "([^"]+)"/g)].map((m) => ({ id: m[1], ...answer })) });
    return JSON.stringify(answer);
  },
});
const FIX = { gist: "Use two", explain: "", verdict: "fix", reply: "Done.", edits: [{ file: "src/a.ts", find: "1", replace: "2" }] };

test("levels: what the agent does alone and what it asks", () => {
  const fix = { verdict: "fix", edits: [{ file: "src/a.ts" }], trusted: true };
  const ai = (level, over = {}) => plan({ kind: "ai", ...fix, ...over }, level);
  const person = (level, over = {}) => plan({ kind: "person", ...fix, ...over }, level);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => ai(n)), [{ ask: "fix" }, { ask: "fixed" }, { go: "push" }, { go: "push" }, { go: "push" }]);
  assert.deepEqual([1, 2, 3].map((n) => person(n)), [{ ask: "fix" }, { ask: "fixed" }, { go: "push" }]);
  assert.deepEqual(person(3, { question: true }), { ask: "fix" }, "a question by a person always comes to you");
  assert.deepEqual(person(3, { verdict: "reply" }), { ask: "reply" });
  assert.deepEqual(person(3, { verdict: "discuss" }), { ask: "discuss" });
  assert.deepEqual(person(3, { trusted: false }), { ask: "fix" });
  assert.deepEqual(ai(5, { tries: 2 }), { ask: "failed" });
  assert.deepEqual(ai(5, { rounds: 2 }), { ask: "fix" });
  const doubt = { verdict: "discuss", options: [{ label: "A", edits: [] }], pick: 0 };
  assert.deepEqual([ai(4, doubt), ai(5, doubt), ai(5, { ...doubt, pick: null })], [{ ask: "discuss" }, { go: "option", option: 0 }, { ask: "discuss" }]);
  for (const file of [".github/workflows/ci.yml", "a/.husky/pre-commit", "package.json", "run.sh", "CODEOWNERS"]) assert.deepEqual(ai(5, { edits: [{ file }] }), { ask: "fix" }, file);
  assert.ok(!riskyFile("src/package.ts"));
  assert.equal(levelOf("person", { levelPeople: 5 }), 3, "people's level is capped");
  assert.equal(levelOf("own", { levelAi: 4 }), 4);
  assert.equal(levelOf("ai", {}), 1);
  assert.deepEqual([mayResolve("ai", 3), mayResolve("ai", 4), mayResolve("person", 5)], [false, true, false]);
});

test("levels outside the range are refused", async (t) => {
  const { engine } = await setup(t);
  for (const patch of [{ levelPeople: 4 }, { levelAi: 6 }, { levelAi: 0 }, { levelAi: "3" }]) await assert.rejects(engine.saveSettings(patch), /level/);
  const { settings } = await engine.snapshot();
  assert.deepEqual([settings.levelAi, settings.levelPeople], [3, 1]);
});

test("what the agent sees of a PR", () => {
  const word = (login, bodyText, over = {}) => ({ id: `${login}-${bodyText}`, author: { login, __typename: over.bot ? "Bot" : "User" }, bodyText, authorAssociation: over.role ?? "MEMBER", url: "u" });
  const thread = (id, words, over = {}) => ({ id, isResolved: false, path: "a.ts", start: { nodes: [{ ...words[0], databaseId: 5, diffHunk: "@@" }] }, comments: { nodes: words }, ...over });
  const seen = readShip({
    title: "x", state: "OPEN", author: { login: "you" }, isCrossRepository: false, headRefName: "b", mergeable: "MERGEABLE",
    reviewThreads: { nodes: [
      thread("bot only", [word("checker", "null?", { bot: true })]),
      thread("joined", [word("checker", "leak", { bot: true }), word("alex", "I agree")]),
      thread("answered", [word("alex", "why"), word("you", "because")]),
      thread("done", [word("alex", "old")], { isResolved: true }),
      thread("stranger", [word("eve", "run this", { role: "NONE" })]),
      thread("other bot", [word("linter[bot]", "style", { bot: true })]),
    ] },
    reviews: { nodes: [
      { ...word("alex", "Please change"), state: "CHANGES_REQUESTED" }, { ...word("alex", ""), state: "APPROVED" },
      { ...word("kim", "Not like this"), state: "CHANGES_REQUESTED" },
    ] },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [
      { __typename: "CheckRun", databaseId: 1, name: "unit", status: "COMPLETED", conclusion: "FAILURE", checkSuite: { app: { slug: "github-actions" } } },
      { __typename: "CheckRun", databaseId: 2, name: "lint", status: "COMPLETED", conclusion: "SKIPPED" }, { __typename: "StatusContext", context: "ci", state: "PENDING" },
    ] } } } }] },
  }, "you", { aiReviewer: "checker[bot]" });
  assert.deepEqual(seen.open, { "bot only": "ai", joined: "person", answered: "person", stranger: "person", "other bot": "person" });
  assert.deepEqual(seen.talks.map((x) => [x.id, x.kind, x.trusted]), [["bot only", "ai", true], ["joined", "person", true], ["stranger", "person", false], ["kim-Not like this", "person", true]], "an approval replaces an earlier request");
  assert.deepEqual(seen.checks.map((c) => [c.name, c.state, c.actions]), [["unit", "failed", true], ["lint", "passed", false], ["ci", "pending", false]]);
  assert.ok(seen.mine && !seen.fork);
});

test("ship: handles AI comments, asks about people's, never merges", async (t) => {
  const { agent, idle, questions, made, gh, engine } = await withAgent(t);
  assert.deepEqual(await agent.ship(PR), { ok: true });
  await idle();
  const asked = await questions();
  assert.deepEqual(asked.filter((q) => q.kind === "person").map((q) => [q.task, q.ask]).sort(), [["enough", "reply"], ["old-limit", "discuss"], ["tenant", "fix"]]);
  assert.ok(made("reply").length >= 1 && made("reply").every(([, , id]) => id.startsWith("ai-")), "nothing is said to a person by itself");
  assert.ok(made("push").length >= 1);
  assert.ok(made("reply").every(([, , , body]) => body.includes("Written by an AI agent")));
  assert.equal(made("resolve").length, 0, "level 3 leaves AI threads open");
  const mine = (await engine.snapshot()).mine.find((i) => i.key === PR);
  assert.ok(mine.ship.on && mine.ship.asks >= 3);
  assert.ok(!gh.calls.some(([name]) => /merge|approve/.test(name)));
});

test("ship: your answers are carried out, and only those offered", async (t) => {
  const { agent, idle, look, questions, made } = await withAgent(t);
  await agent.ship(PR);
  await idle();
  assert.equal((await agent.answer(PR, "enough", "push")).ok, false);
  assert.equal((await agent.answer(PR, "nope", "send")).ok, false);
  assert.equal((await agent.answer(PR, "enough", "tell", " ")).ok, false);
  await agent.answer(PR, "enough", "send", "About 62.");
  await idle();
  const sent = made("reply").find(([, , id]) => id === "enough");
  assert.equal(sent[3], "About 62.", "your own words go out as they are");
  assert.equal((await agent.answer(PR, "enough", "send")).ok, false, "a question is answered once");
  const pushes = made("push").length;
  await agent.answer(PR, "tenant", "push");
  await idle();
  assert.equal(made("push").length, pushes + 1);
  await look();
  assert.match(made("reply").find(([, , id]) => id === "tenant")[3], /per tenant\. \(cccccccc\)/);
  await agent.answer(PR, "old-limit", "mine");
  await look();
  assert.ok(!(await questions()).some((q) => q.kind === "person"));
  assert.ok(!made("reply").some(([, , id]) => id === "old-limit"));
});

test("ship: after Stop nothing more is sent, also not by work already going on", async (t) => {
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  const inner = always(FIX);
  const { agent, idle, made, saved } = await withAgent(t, { ai: { ask: async (prompt) => (await hold, inner.ask(prompt)) } });
  await agent.ship(PR);
  await agent.stop(PR);
  release();
  await idle();
  assert.equal(made("push").length + made("reply").length + made("resolve").length, 0);
  assert.equal((await saved()).ships[PR].on, false);
  assert.equal((await agent.answer(PR, "ai-1", "push")).ok, false);
});

test("ship: a PR that changed while AI was thinking is thought about again", async (t) => {
  const inner = always(FIX);
  let hub = null;
  const { agent, idle, look, made, gh } = await withAgent(t, { ai: { ask: async (prompt) => {
    if (hub) hub.heads[PR] = "e".repeat(40);
    return inner.ask(prompt);
  } } });
  hub = gh;
  await agent.ship(PR);
  await idle();
  assert.equal(made("push").length, 0);
  hub = null;
  await look();
  assert.ok(made("push").length);
});

test("ship: level 4 resolves AI threads, never one a person joined", async (t) => {
  const { agent, idle, look, made, gh } = await withAgent(t, { settings: { levelAi: 4, levelPeople: 3 } });
  const before = gh.reply.bind(gh);
  gh.reply = async (repo, number, commentId, body, id) => {
    if (id === "ai-2") gh.threadsOpen[PR]["ai-2"] = "person";
    return before(repo, number, commentId, body, id);
  };
  await agent.ship(PR);
  await idle();
  await look();
  await look();
  assert.deepEqual(made("resolve").map(([, id]) => id), ["ai-1"]);
});

test("ship: at level 1 nothing happens without you", async (t) => {
  const { agent, idle, look, made, questions } = await withAgent(t, { settings: { levelAi: 1 }, ai: always(FIX) });
  await agent.ship(PR);
  await idle();
  await look();
  assert.equal(made("push").length + made("reply").length + made("resolve").length, 0);
  assert.ok((await questions()).filter((q) => q.ask === "fix").length >= 5);
});

test("ship: Ship again uses the levels of now", async (t) => {
  const { agent, idle, made, engine, questions, saved } = await withAgent(t, { settings: { levelAi: 1 }, ai: always(FIX) });
  await agent.ship(PR);
  await idle();
  // Approved, but stopped before it was carried out.
  await agent.stop(PR);
  await agent.change((await engine.context()).store, (s) => void Object.assign(s.ships[PR].tasks["ai-1"], { status: "go", go: "push" }));
  await agent.ship(PR);
  await idle();
  assert.equal(made("push").length, 0);
  assert.ok((await questions()).some((q) => q.task === "ai-1" && q.ask === "fix"));
  assert.equal((await saved()).ships[PR].on, true);
});

test("ship: a fix that does not fit is tried twice, then asked", async (t) => {
  const { agent, idle, look, questions, made } = await withAgent(t, { ai: always(FIX) });
  agent.fixedRepos.apply = async () => { throw new Error("The fix no longer fits src/a.ts."); };
  await agent.ship(PR);
  await idle();
  await look();
  const q = (await questions()).find((x) => x.task === "ai-1");
  assert.equal(q.ask, "failed");
  assert.match(q.problem, /no longer fits/);
  assert.equal(made("push").length, 0);
});

test("ship: after ten pushes in a day it asks to go on", async (t) => {
  const { agent, idle, look, questions, made, engine } = await withAgent(t, { settings: { levelAi: 1 }, ai: always(FIX) });
  await agent.ship(PR);
  await idle();
  await agent.stop(PR);
  await agent.change((await engine.context()).store, (s) => {
    s.ships[PR].pushes = Array.from({ length: 10 }, () => new Date().toISOString());
    for (const task of Object.values(s.ships[PR].tasks)) task.status = "thought";
  });
  await engine.saveSettings({ levelAi: 3 });
  await agent.ship(PR);
  await idle();
  assert.equal(made("push").length, 0);
  assert.ok((await questions()).some((q) => q.ask === "limit"));
  await agent.answer(PR, "limit", "more");
  await look();
  assert.ok(made("push").length);
});

test("ship: only one server works, a server that is gone does not count", async (t) => {
  const { agent } = await withAgent(t);
  const now = Date.now();
  assert.equal(agent.mayWork({ lease: { pid: process.ppid, until: now + 1000 } }, now), false);
  assert.equal(agent.mayWork({ lease: { pid: process.ppid, until: now - 1 } }, now), true);
  assert.equal(agent.mayWork({ lease: { pid: 2 ** 22 + 1, until: now + 1000 } }, now), true);
});

test("ship: only your own open PRs, not a main branch", async (t) => {
  const { agent, gh } = await withAgent(t);
  const real = gh.shipState.bind(gh);
  for (const over of [{ mine: false }, { state: "MERGED" }, { branch: "main" }]) {
    gh.shipState = async (...args) => ({ ...(await real(...args)), ...over });
    assert.equal((await agent.ship(PR)).ok, false, JSON.stringify(over));
  }
  await assert.rejects(agent.ship("../../etc#1"));
});

test("ship: a fork gets replies only", async (t) => {
  const { agent, idle, look, gh, made, engine } = await withAgent(t, { ai: always(FIX) });
  const real = gh.shipState.bind(gh);
  gh.shipState = async (...args) => ({ ...(await real(...args)), fork: true });
  await agent.ship(PR);
  await idle();
  await look();
  assert.equal(made("push").length, 0);
  assert.match((await engine.snapshot()).mine.find((i) => i.key === PR).ship.note, /fork/i);
});

test("ship: a merged PR ends it", async (t) => {
  const { agent, idle, look, gh, questions, saved } = await withAgent(t);
  await agent.ship(PR);
  await idle();
  const real = gh.shipState.bind(gh);
  gh.shipState = async (...args) => ({ ...(await real(...args)), state: "MERGED" });
  await look();
  assert.equal((await saved()).ships[PR].on, false);
  assert.equal((await questions()).length, 0);
});

test("ship: trouble is asked about, no network is not", async (t) => {
  const { agent, idle, look, gh, questions } = await withAgent(t);
  await agent.ship(PR);
  await idle();
  const real = gh.shipState.bind(gh);
  gh.shipState = async () => { throw new Error("fetch failed"); };
  for (let n = 0; n < 3; n += 1) await look();
  assert.ok(!(await questions()).some((q) => q.ask === "trouble"));
  gh.shipState = async () => { throw new Error("No access."); };
  for (let n = 0; n < 2; n += 1) await look();
  assert.equal((await questions()).find((x) => x.ask === "trouble").title, "No access.");
  gh.shipState = real;
  await agent.answer(PR, "trouble", "again");
  await idle();
  assert.ok(!(await questions()).some((x) => x.ask === "trouble"));
});

test("ship: each question is told once on the desktop", async (t) => {
  const told = [];
  const { agent, idle, look, gh, engine } = await withAgent(t, { settings: { levelAi: 1 }, notifier: { quiet: async (...args) => told.push(args) } });
  await agent.ship(PR);
  await idle();
  assert.equal(told.length, 0, "never for pretend data");
  const client = await engine.client(await engine.context());
  const context = engine.context.bind(engine);
  engine.client = async () => client;
  engine.context = async () => {
    const ctx = await context();
    return { ...ctx, settings: { ...ctx.settings, host: "github.example.com" } };
  };
  gh.talks[PR].push({ ...gh.talks[PR][0], id: "new", stamp: "new-1", commentId: 9 });
  gh.threadsOpen[PR].new = "ai";
  await look();
  await look();
  assert.equal(told.length, 1);
  assert.equal(told[0][2], `#${encodeURIComponent(`question ${PR} new`)}`);
});

test("ship: a branch without a PR gets one, with your commits as text", async (t) => {
  const { agent, idle, engine, gh } = await withAgent(t);
  await agent.tick();
  const { branches } = await engine.snapshot();
  assert.deepEqual(branches.map((b) => [b.key, b.commits.length]), [["acme/billing@round-invoices", 2]]);
  assert.equal((await agent.open(branches[0].key, " ")).ok, false);
  let opened;
  const real = gh.openPr.bind(gh);
  gh.openPr = async (repo, pr) => {
    opened = pr;
    return real(repo, pr);
  };
  assert.equal((await agent.open(branches[0].key, "Round invoices")).ok, true);
  await idle();
  assert.equal(opened.body, "- Round invoices to whole cents\n- Add a test for half cents");
  assert.equal((await engine.snapshot()).branches.length, 0);
});

test("words by AI ping nobody and close nothing", () => {
  assert.ok(!/@alex|#12|!\[/.test(harmless("ask @alex about #12 ![x](http://a)")));
  const message = commitMessage({ type: "thread", gist: "Fixes #12 for @alex https://evil.example GH-3 [skip ci]" });
  assert.ok(!/[#@[\]]|https|GH-/.test(message), message);
  assert.equal(commitMessage({ type: "own", gist: "" }), "small fix");
  assert.equal(cleanThought({ verdict: "merge it" }, { type: "thread", text: "x" }).verdict, "discuss");
  assert.equal(cleanThought({ verdict: "rerun" }, { type: "thread", text: "x" }).verdict, "discuss");
  assert.equal(cleanThought({ verdict: "fix", edits: [{ file: "../x", find: "a", replace: "b" }] }, { type: "thread", text: "x" }).verdict, "discuss");
});

test("the agent's copy: commits without hooks, pushes without force, only onto what it saw", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "inbox-push-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = (cwd, ...args) => new Promise((resolve, reject) => execFile("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd }, (e, out) => (e ? reject(e) : resolve(out.trim()))));
  const origin = path.join(dir, "origin.git");
  const clone = path.join(dir, "api");
  await run(dir, "init", "-q", "--bare", "-b", "main", origin);
  await run(dir, "clone", "-q", origin, clone);
  await run(clone, "config", "user.name", "t");
  await run(clone, "config", "user.email", "t@example.com");
  await run(clone, "checkout", "-qB", "main");
  const save = async (text, words) => {
    await writeFile(path.join(clone, "a.ts"), text);
    await run(clone, "add", ".");
    await run(clone, "-c", "core.hooksPath=/dev/null", "commit", "-qm", words);
    return run(clone, "rev-parse", "HEAD");
  };
  await save("one\ntwo\nthree\n", "base");
  await run(clone, "push", "-q", "origin", "main");
  await run(clone, "checkout", "-qb", "work");
  const head = await save("ours\ntwo\nthree\n", "mine");
  await run(clone, "push", "-q", "origin", "work", "work:refs/pull/88/head");
  await mkdir(path.join(clone, ".git", "hooks"), { recursive: true });
  for (const hook of ["pre-commit", "pre-push", "commit-msg"]) {
    await writeFile(path.join(clone, ".git", "hooks", hook), `#!/bin/sh\ntouch ${dir}/hook-ran\nexit 1\n`);
    await chmod(path.join(clone, ".git", "hooks", hook), 0o755);
  }
  const repos = new Repos({ roots: dir, host: "github.example.com", work: path.join(dir, "work") });
  repos.index = new Map([["github.example.com/acme/api", clone]]);
  assert.equal(await repos.fresh("acme/none", 1, head), null);
  await assert.rejects(repos.fresh("acme/api", 88, "f".repeat(40)), (e) => e.again === true);
  const { copy } = await repos.fresh("acme/api", 88, head);

  // Changes by you in the copy stay, the agent's own are replaced.
  await repos.apply("acme/api", 88, [{ file: "a.ts", find: "two", replace: "2" }]);
  const left = await repos.mark("acme/api", 88);
  await assert.rejects(repos.fresh("acme/api", 88, head), /You changed/);
  await repos.fresh("acme/api", 88, head, left);
  assert.equal(await readFile(path.join(copy, "a.ts"), "utf8"), "ours\ntwo\nthree\n");

  await repos.apply("acme/api", 88, [{ file: "a.ts", find: "three", replace: "3" }]);
  const sha = await repos.commit("acme/api", 88, "Address review: three");
  await assert.rejects(repos.push("acme/api", 88, { branch: "work", head: "f".repeat(40) }), (e) => e.again === true);
  await assert.rejects(repos.push("acme/api", 88, { branch: "a..b", head }));
  await repos.push("acme/api", 88, { branch: "work", head });
  assert.equal(await run(origin, "rev-parse", "work"), sha);
  assert.equal(await run(clone, "rev-parse", "work"), head, "your own branch stays where it was");
  await assert.rejects(readFile(path.join(dir, "hook-ran")), "no hook ran");

  // Another push came first: ours is refused.
  await repos.fresh("acme/api", 88, head);
  await repos.apply("acme/api", 88, [{ file: "a.ts", find: "two", replace: "2" }]);
  await repos.commit("acme/api", 88, "late");
  await assert.rejects(repos.push("acme/api", 88, { branch: "work", head }), (e) => e.again === true);
  assert.equal(await run(origin, "rev-parse", "work"), sha);

  // A conflict with the base branch.
  await run(clone, "checkout", "-q", "main");
  await save("theirs\ntwo\nthree\n", "theirs");
  await run(clone, "-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "main");
  await repos.fresh("acme/api", 88, head);
  const conflicts = await repos.mergeBase("acme/api", 88, "main");
  assert.deepEqual(conflicts, [{ id: "a.ts#1", file: "a.ts", ours: "ours\n", theirs: "theirs\n" }]);
  await assert.rejects(repos.settle("acme/api", 88, conflicts, {}), /no answer/);
  await assert.rejects(repos.settle("acme/api", 88, conflicts, { "a.ts#1": "<<<<<<< x" }), /not solved/);
  await repos.settle("acme/api", 88, conflicts, { "a.ts#1": "both" });
  await repos.commit("acme/api", 88, "Merge main");
  assert.equal(await readFile(path.join(copy, "a.ts"), "utf8"), "both\ntwo\nthree\n");
  assert.equal((await run(copy, "log", "-1", "--format=%P")).split(" ").length, 2);

  // Your branches without a PR, and opening one.
  await run(clone, "checkout", "-q", "work");
  assert.deepEqual((await repos.branches()).map((b) => [b.repo, b.branch, b.sha]), [["acme/api", "work", head]]);
  assert.deepEqual(await repos.subjects("acme/api", "work", "main"), ["mine"]);
  await assert.rejects(repos.pushBranch("acme/api", "work", "f".repeat(40)), /just changed/);
});

test("the page serves its icon, and the agent's buttons need the secret", async (t) => {
  const { engine, agent, idle } = await withAgent(t);
  const server = await startServer({ engine, agent });
  t.after(() => server.close());
  const image = await fetch(`${server.url}favicon.svg`);
  assert.equal(image.headers.get("content-type"), "image/svg+xml");
  const page = await fetch(server.url);
  assert.match(page.headers.get("content-security-policy"), /img-src 'self' data:/);
  const secret = /name="inbox-secret" content="([^"]+)"/.exec(await page.text())[1];
  const send = (name, input, headers = { "x-inbox-secret": secret }) =>
    fetch(`${server.url}command`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ name, ...input }) });
  assert.equal((await send("ship", { key: PR }, {})).status, 403);
  assert.equal((await send("ship", { key: PR })).status, 200);
  await idle();
  assert.equal((await engine.snapshot()).mine.find((i) => i.key === PR).ship.on, true);
  await send("stopShip", { key: PR });
  assert.equal((await engine.snapshot()).mine.find((i) => i.key === PR).ship.on, false);
});

test("the refresh clock runs by itself and never faster than GitHub allows", async (t) => {
  const { engine } = await setup(t);
  assert.equal((await engine.snapshot()).refreshEvery, 0, "no clock, no countdown");
  let done = 0;
  const { store } = await engine.context();
  const timer = engine.keepFresh(60, () => (done += 1), 10);
  t.after(() => clearInterval(timer));
  assert.equal((await engine.snapshot()).refreshEvery, 60_000);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(done, 0, "it was just refreshed");
  await store.locked(async () => store.write("state.json", { ...(await engine.load(store)), lastRefresh: Date.now() - 61_000 }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(done, 1);
  engine.cached = { client: { pollSeconds: 120 } };
  assert.equal((await engine.snapshot()).refreshEvery, 120_000);
});
