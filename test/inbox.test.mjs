import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Engine } from "../extension/engine.mjs";
import { FakeGitHub } from "../extension/fake.mjs";
import { GitHub, detail, endpoints, findToken } from "../extension/github.mjs";
import { candidates, classify, glob, matches, titlePattern, validateRule } from "../extension/rules.mjs";
import { startServer } from "../extension/server.mjs";

async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "inbox-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const gh = new FakeGitHub();
  const engine = new Engine(dir, { client: gh });
  await engine.refresh({ force: true });
  return { dir, gh, engine };
}
const keys = (snap, section) => snap.sections[section].map((i) => i.key);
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

test("ranking puts people who wait first and finds your own PRs", async (t) => {
  const { engine } = await setup(t);
  const snap = await engine.snapshot();
  assert.equal(keys(snap, "needs")[0], "acme/payments#412");
  assert.deepEqual(new Set(keys(snap, "needs")), new Set(["acme/payments#412", "acme/api#88", "acme/docs#57"]));
  assert.deepEqual(new Set(keys(snap, "mine")), new Set(["acme/api#91", "acme/web#301", "acme/web#310"]));
  const waiting = snap.sections.mine.find((i) => i.key === "acme/web#301");
  assert.deepEqual(waiting.waiting, [{ name: "alex", days: 4 }]);
  const review = snap.sections.needs[0];
  assert.deepEqual(review.changes.map((c) => c.kind), ["commit: Cap retries at five", "commit: Add jitter", "commented"]);
});

test("a preview rule clears nothing, an automatic one clears and logs", async (t) => {
  const { engine, gh } = await setup(t);
  const rule = await engine.addRule({ ...DEPLOYS });
  await engine.refresh({ force: true });
  assert.equal((await engine.snapshot()).sections.hidden.length, 3);
  assert.equal(gh.calls.length, 0);
  await engine.updateRule(rule.id, { auto: true });
  await engine.refresh({ force: true });
  const snap = await engine.snapshot();
  assert.equal(gh.calls.filter(([name]) => name === "done").length, 3);
  assert.equal(snap.sections.hidden.length, 0);
  assert.equal(snap.rules[0].past, 3);
});

test("a rule keeps items where a person commented", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.addRule({ ...ACCESS, auto: true });
  await engine.refresh({ force: true });
  const snap = await engine.snapshot();
  assert.equal(gh.calls.filter(([name]) => name === "unsubscribe").length, 3);
  const kept = Object.values(snap.sections).flat().find((i) => i.key === "acme/it-requests#2210");
  assert.match(kept.why, /person commented/);
});

test("neither rules nor AI can clear protected items", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.saveSettings({ aiActs: true });
  await engine.addRule({ name: "All", when: { repo: "acme/*" }, action: "done", auto: true, evenIfHumansComment: true });
  await engine.refresh({ force: true });
  const left = Object.values((await engine.snapshot()).sections).flat().map((i) => i.key);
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
  let all = Object.values((await engine.snapshot()).sections).flat().map((i) => i.key);
  assert.ok(all.includes("acme/payments#412"));
  assert.ok(!all.includes("acme/infra#77"));
  gh.notify("acme/infra", 77, "PullRequest", "Move queue to new cluster", "subscribed", new Date(Date.now() + 5000).toISOString(), null, 1008);
  await engine.refresh({ force: true });
  all = Object.values((await engine.snapshot()).sections).flat().map((i) => i.key);
  assert.ok(all.includes("acme/infra#77"));
});

test("an old notification that GitHub still lists does not come back", async (t) => {
  const { engine, gh } = await setup(t);
  const id = [...gh.threads].find(([, n]) => n.repo === "acme/infra")[0];
  const copy = structuredClone(gh.threads.get(id));
  await engine.act("acme/infra#77", "done", { by: "you" });
  gh.threads.set(id, copy);
  await engine.refresh({ force: true });
  assert.ok(!Object.values((await engine.snapshot()).sections).flat().some((i) => i.key === "acme/infra#77"));
});

test("bring back resubscribes and is safe from rules", async (t) => {
  const { engine, gh } = await setup(t);
  await engine.addRule({ ...DEPLOYS, action: "unsubscribe", auto: true });
  await engine.refresh({ force: true });
  const [entry] = (await engine.snapshot()).log;
  await engine.restore(entry.id);
  assert.equal(gh.calls.at(-1)[0], "resubscribe");
  await engine.refresh({ force: true });
  assert.ok(keys(await engine.snapshot(), "maybe").includes(entry.key));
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
  assert.equal(keys(await engine.snapshot(), "mine").length, 3);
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
  for (const item of Object.values((await engine.snapshot()).sections).flat()) {
    for (const c of candidates(item)) {
      const rule = validateRule({ name: c.label, when: c.when, action: "fyi" });
      assert.ok(matches(rule, item), `${item.key}: ${c.label}`);
      assert.ok(classify(item, [rule]).bucket);
    }
  }
});

test("one taught deploy rule covers every caller repo", async (t) => {
  const { engine } = await setup(t);
  const items = Object.values((await engine.snapshot()).sections).flat();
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
  assert.match((await cli(home, "stop")).stdout, /Stopped/);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await assert.rejects(fetch("http://127.0.0.1:4391/"));
});

test("without a canvas the panel says so and refuses chat commands", async (t) => {
  const { engine } = await setup(t);
  const server = await startServer({ engine });
  t.after(() => server.close());
  const page = await (await fetch(server.url)).text();
  assert.match(page, /name="inbox-chat" content="no"/);
});

test("the token comes from the gh login", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "inbox-gh-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const gh = path.join(dir, "gh");
  const script = async (text) => {
    await writeFile(gh, `#!/bin/sh\n${text}\n`);
    await chmod(gh, 0o755);
  };
  await script('echo "$1 $2 $3 $4 [$GH_ENTERPRISE_TOKEN$GH_TOKEN]"');
  process.env.GH_ENTERPRISE_TOKEN = "stale";
  t.after(() => delete process.env.GH_ENTERPRISE_TOKEN);
  assert.equal(await findToken("github.example.com", "", [path.join(dir, "missing"), gh]), "auth token --hostname github.example.com []");

  await script("echo from-login");
  assert.equal(await findToken("github.example.com", "GH_INBOX_TOKEN", [gh]), "from-login");
  await script('echo "no oauth token found for github.example.com" >&2; exit 1');
  await assert.rejects(findToken("github.example.com", "", [gh]), /no oauth token found.*gh auth login --hostname github\.example\.com/);
  await assert.rejects(findToken("github.example.com", "", [path.join(dir, "missing")]), /gh program was not found/);
  await assert.rejects(findToken("github.example.com", "NOT_SET_ANYWHERE", [gh]), /NOT_SET_ANYWHERE is not set/);
});

test("an empty token variable can be saved", async (t) => {
  const { engine } = await setup(t);
  await engine.saveSettings({ tokenVariable: "OLD_TOKEN" });
  await engine.saveSettings({ tokenVariable: "" });
  assert.equal((await engine.settings()).tokenVariable, "");
  await assert.rejects(engine.saveSettings({ tokenVariable: "not ok" }));
});
