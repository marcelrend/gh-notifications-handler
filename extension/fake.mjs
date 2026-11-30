// Pretend GitHub, used until a host is configured. Nothing here is real.
import { detail } from "./github.mjs";

const HOUR = 3_600_000;

export class FakeGitHub {
  constructor(anchor = Date.now()) {
    this.pollSeconds = 60;
    this.calls = [];
    const ago = (hours) => new Date(anchor - hours * HOUR).toISOString();
    const user = (login) => ({ login, __typename: login.endsWith("[bot]") ? "Bot" : "User" });
    const comment = (who, hours, bodyText) => ({ __typename: "IssueComment", createdAt: ago(hours), author: user(who), bodyText });
    const event = (type, who, hours) => ({ __typename: type, createdAt: ago(hours), actor: user(who) });
    const review = (who, hours, state, bodyText = "", inline = []) => ({
      __typename: "PullRequestReview", createdAt: ago(hours), author: user(who), state, bodyText,
      comments: { totalCount: inline.length, nodes: inline.map((t) => ({ bodyText: t })) },
    });
    const commit = (hours, messageHeadline) => ({ __typename: "PullRequestCommit", commit: { committedDate: ago(hours), messageHeadline } });
    const asked = (login, hours) => ({ createdAt: ago(hours), requestedReviewer: { __typename: "User", login } });

    this.nodes = new Map();
    this.threads = new Map();
    this.mineList = [];
    this.heads = {};
    this.opened = [];
    const talk = (id, kind, who, text, over = {}) => ({
      id, type: "thread", kind, stamp: `${id}-1`, who, url: "https://github.example.com/acme/api/pull/88", path: "src/search/limits.ts", hunk: "+  limiter.take(GLOBAL_KEY)", commentId: 1,
      trusted: true, question: text.includes("?"), text: `${who}: ${text}`, ...over,
    });
    // What the agent sees on the one PR that is worth shipping.
    this.talks = {
      "acme/api#88": [
        talk("ai-1", "ai", "checker[bot]", "Possible null here."), talk("ai-2", "ai", "checker[bot]", "This limit is never released."),
        talk("tenant", "person", "alex", "The limit should be per tenant."), talk("enough", "person", "alex", "Is 100 per minute enough for the big ones?"),
        talk("old-limit", "person", "kim", "What about the old limit, keep it too?"),
      ],
    };
    this.threadsOpen = { "acme/api#88": { "ai-1": "ai", "ai-2": "ai", tenant: "person", enough: "person", "old-limit": "person" } };
    this.updates = [
      ["Update dependency left-pad to v2", 30, { ci: "failed" }], ["Update node to v24", 200, { ci: "failed" }], ["Update eslint to v10", 400, { mergeable: "CONFLICTING" }],
      ["Update postgres to v18", 150, { reviewDecision: "REVIEW_REQUIRED" }], ["Update tiny-lib to v1.2", 2, {}],
    ].map(([title, hours, over], n) => ({
      key: `acme/shop#${700 + n}`, repo: "acme/shop", number: 700 + n, title, url: `https://github.example.com/acme/shop/pull/${700 + n}`, draft: false, createdAt: ago(hours),
      pushedAt: ago(hours), ci: "passed", mergeable: "MERGEABLE", reviewDecision: "APPROVED", ...over,
    }));
    const bump = (repo, number, state, over = {}) => ({
      repo: `acme/${repo}`, number, title: "Bump ui-kit from 4.1.0 to 4.2.0", url: `https://github.example.com/acme/${repo}/pull/${number}`, state, createdAt: ago(7), mergedAt: state === "MERGED" ? ago(4) : null, ci: "passed", mergeable: "MERGEABLE", ...over,
    });
    this.landed = [{
      key: "acme/ui-kit#77", repo: "acme/ui-kit", number: 77, title: "New empty state", url: "https://github.example.com/acme/ui-kit/pull/77", mergedAt: ago(8),
      updates: [bump("web", 322, "MERGED"), bump("search", 141, "MERGED"), bump("portal", 18, "MERGED"), bump("shop", 510, "OPEN"), bump("billing", 340, "OPEN"), bump("mobile", 151, "OPEN"), bump("docs", 61, "OPEN", { ci: "failed" })],
    }];
    this.reviewList = [];
    let id = 1000;

    const add = (repo, number, type, o) => {
      const page = type === "PullRequest" ? "pull" : "issues";
      this.nodes.set(`${repo}#${number}`, {
        number, title: o.title, url: `https://github.example.com/${repo}/${page}/${number}`,
        state: o.state ?? "OPEN", isDraft: o.draft ?? false, createdAt: ago(o.created ?? 120), updatedAt: ago(o.hours),
        author: user(o.author), labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
        reviewDecision: o.decision ?? null, mergeable: o.mergeable ?? "MERGEABLE",
        reviewRequests: { nodes: (o.asked ?? []).map(([login]) => ({ requestedReviewer: { __typename: "User", login } })) },
        asked: { nodes: (o.asked ?? []).map(([login, h]) => asked(login, h)) },
        comments: { nodes: (o.events ?? []).filter((e) => e.__typename === "IssueComment") },
        reviewThreads: { nodes: [
          ...(o.talks ?? []).map((nodes) => ({ isResolved: false, comments: { nodes } })),
          ...(o.said ?? []).map(([isResolved, isOutdated]) => ({ isResolved, isOutdated, comments: { nodes: [comment("you", 54, "What if this fails?")] } })),
          ...(o.ai ?? []).map((isResolved) => ({ isResolved, comments: { nodes: [comment("checker[bot]", o.hours, "Possible null here.")] } })),
        ] },
        headRefOid: o.head ?? "b".repeat(40), mergedBy: o.mergedBy ? user(o.mergedBy) : null,
        reviews: { nodes: (o.reviews ?? []).map(([login, state, h]) => ({ author: user(login), state, submittedAt: ago(h) })) },
        own: { nodes: o.reviewed ? [{ submittedAt: ago(o.reviewed), commit: { oid: "a".repeat(40) } }] : [] },
        early: { nodes: o.ai ? [comment("checker[bot]", o.hours, "Review done.")] : [] },
        commits: { nodes: [{ commit: { statusCheckRollup: o.ci ? { state: o.ci } : null } }] },
        tl: { nodes: o.events ?? [] }, body: o.body, headRefName: o.branch, files: o.files,
      });
      if (o.reason) this.notify(repo, number, type, o.title, o.reason, ago(o.hours), o.seen ? ago(o.seen) : null, ++id);
      if (o.mine) this.mineList.push({ repo, number });
      if (o.review) this.reviewList.push({ repo, number, direct: o.review === "direct" });
    };

    add("acme/payments", 412, "PullRequest", {
      title: "Retry failed webhooks with backoff", author: "sam", ai: [true, false], hours: 3, seen: 50, reason: "review_requested", review: "direct",
      ci: "SUCCESS", asked: [["you", 52]], decision: "REVIEW_REQUIRED", reviewed: 54, said: [[true, true], [true, false], [false, false]],
      events: [commit(6, "Cap retries at five"), commit(5, "Add jitter"), comment("sam", 3, "Fixed, retries are now capped at five. Ready for another look.")],
      body: [
        "## Summary", "This PR introduces a comprehensive, robust retry mechanism for webhook delivery.", "",
        "## Changes", "- Adds exponential backoff", "- Caps retries at 5", "- Failed webhooks are kept for 30 days", "",
        "## Testing", "Unit tests added.",
      ].join("\n"),
      files: [
        {
          file: "src/webhooks/send.ts", status: "modified", added: 5, removed: 1,
          patch: [
            "@@ -10,1 +10,5 @@", "-  await post(url, body)", "+  for (let attempt = 0; attempt < 5; attempt++) {",
            "+    try { return await post(url, body) }", "+    catch { await sleep(2 ** attempt * 1000 + Math.random() * 500) }", "+  }",
            "+  await failures.save(id, body)",
          ].join("\n"),
        },
        { file: "src/webhooks/failures.ts", status: "modified", added: 1, removed: 1, patch: "@@ -3,1 +3,1 @@\n-const KEEP_DAYS = 7\n+const KEEP_DAYS = 14" },
      ],
    });
    add("acme/api", 88, "PullRequest", {
      title: "Add rate limits to search", author: "you", ai: [true, false, false], hours: 5, seen: 30, reason: "author", mine: true, ci: "FAILURE", decision: "CHANGES_REQUESTED",
      events: [review("alex", 5, "CHANGES_REQUESTED", "The limit should be per tenant.", ["Use the tenant id here", "Same here"])],
    });
    add("acme/web", 301, "PullRequest", { title: "New empty state for reports", author: "you", ai: [true, true], hours: 96, mine: true, ci: "SUCCESS", decision: "REVIEW_REQUIRED", asked: [["alex", 97]] });
    add("acme/api", 91, "PullRequest", { title: "Remove unused feature flag", author: "you", ai: [], hours: 20, mine: true, ci: "SUCCESS", decision: "APPROVED" });
    add("acme/web", 310, "PullRequest", { title: "Try a smaller bundle", author: "you", hours: 30, mine: true, draft: true, ci: "PENDING" });
    add("acme/docs", 57, "Issue", {
      title: "Which regions do we support?", author: "kim", hours: 8, seen: 40, reason: "mention",
      events: [comment("kim", 8, "@you do you know if eu-north is live already?")],
    });
    add("acme/mobile", 140, "PullRequest", { title: "Upgrade camera library", author: "lee", hours: 12, reason: "review_requested", review: "team", ci: "SUCCESS", decision: "REVIEW_REQUIRED" });
    add("acme/search", 130, "PullRequest", {
      title: "Faster autocomplete", author: "jo", hours: 2, seen: 26, reason: "comment", ci: "SUCCESS", decision: "REVIEW_REQUIRED",
      events: [review("jo", 2, "COMMENTED", "", ["It drops the cache when you switch language. Is that fine?"])],
      talks: [[comment("you", 27, "What happens to the cache here?"), comment("jo", 2, "It drops the cache when you switch language. Is that fine?")]],
    });
    // Your team was asked, and someone else did it.
    add("acme/orders", 64, "PullRequest", {
      title: "Clean up old coupons", author: "lee", hours: 5, reason: "review_requested", review: "team", ci: "SUCCESS", decision: "APPROVED", reviews: [["kim", "APPROVED", 5]],
    });
    add("acme/search", 120, "PullRequest", {
      title: "Index product names", author: "jo", state: "MERGED", hours: 9, reason: "review_requested", mergedBy: "dana", reviews: [["dana", "APPROVED", 10]], events: [event("MergedEvent", "dana", 9)],
    });
    add("acme/infra", 77, "PullRequest", {
      title: "Move queue to new cluster", author: "kim", state: "MERGED", hours: 10, seen: 60, reason: "subscribed", events: [event("MergedEvent", "kim", 10)],
    });
    add("acme/roadmap", 12, "Issue", {
      title: "Q4 reliability status", author: "pat", hours: 14, seen: 180, reason: "subscribed", labels: ["status"],
      events: [comment("pat", 14, "Week 47: on track. Queue migration is done, alerting is next.")],
    });
    const requests = [[2201, "staging database", 18], [2202, "metrics dashboard", 26], [2207, "build logs", 40]];
    for (const [number, name, hours] of requests) {
      add("acme/it-requests", number, "Issue", {
        title: `Access request: ${name}`, author: "you", state: "CLOSED", hours, seen: hours + 30, reason: "author", labels: ["access-request"],
        events: [comment("helpdesk[bot]", hours, "Your request has been handled."), event("ClosedEvent", "helpdesk[bot]", hours)],
      });
    }
    add("acme/it-requests", 2210, "Issue", {
      title: "Access request: load test tool", author: "you", hours: 4, seen: 44, reason: "author", labels: ["access-request"],
      events: [comment("robin", 4, "Which team should be billed for this?")],
    });
    for (const [number, repo, hours] of [[501, "shop", 7], [332, "billing", 7], [88, "search", 8]]) {
      add(`acme/${repo}`, number, "PullRequest", {
        title: `Deploy shared-workflows v3.14.${number % 9} to ${repo}`, author: "deployer[bot]", state: "MERGED", hours, reason: "subscribed",
        labels: ["deploy"], events: [event("MergedEvent", "deployer[bot]", hours)],
      });
    }
    // You changed ui-kit, and every repo that uses it gets an update with your name in the changelog.
    for (const [number, repo, hours, author] of [[510, "shop", 6, "bumper[bot]"], [340, "billing", 6, "bumper[bot]"], [151, "mobile", 1, "svc-updates"]]) {
      add(`acme/${repo}`, number, "PullRequest", {
        title: "Bump ui-kit from 4.1.0 to 4.2.0", author, hours, reason: "mention", ci: "SUCCESS", branch: "bump/ui-kit", events: [commit(hours, "Bump ui-kit")],
        body: "Bumps [ui-kit](https://github.example.com/acme/ui-kit).\n- New empty state by @you in https://github.example.com/acme/ui-kit/pull/77",
      });
    }
    this.notify("acme/shop", null, "CheckSuite", "Deploy workflow run succeeded for main branch", "ci_activity", ago(7), null, ++id);
    this.notify("acme/design-kit", null, "Release", "design-kit 8.2.0", "subscribed", ago(22), null, ++id);
  }

  notify(repo, number, type, title, reason, updatedAt, lastReadAt, id) {
    const base = `https://github.example.com/${repo}`;
    const tail = number ? `${type === "PullRequest" ? "pull" : "issues"}/${number}` : type === "Release" ? "releases" : "actions";
    this.threads.set(String(id), {
      thread: { id: String(id), updatedAt, lastReadAt, unread: true }, repo, number, type, title, reason, updatedAt, url: `${base}/${tail}`,
    });
  }

  async viewer() { return "you"; }
  async notifications() { return structuredClone([...this.threads.values()]); }
  async myPrs() { return structuredClone(this.mineList); }
  async reviewRequests() { return structuredClone(this.reviewList); }

  async enrich(refs) {
    const out = new Map();
    for (const ref of refs) {
      const node = this.nodes.get(`${ref.repo}#${ref.number}`);
      if (!node) continue;
      const after = ref.since ? Date.parse(ref.since) : 0;
      const tl = node.tl.nodes.filter((e) => Date.parse(e.createdAt ?? e.commit.committedDate) > after);
      out.set(ref.key, detail({ ...node, tl: { nodes: tl } }, ref, "you", this));
    }
    return out;
  }

  async landings() { return structuredClone(this.landed); }
  async changedFiles() { return { files: ["src/webhooks/send.ts"], total: 1, partial: false }; }
  async openPrsBy() { return structuredClone(this.updates); }

  async thread(id) {
    const found = this.threads.get(id);
    if (!found) throw Object.assign(new Error("Not found"), { status: 404 });
    return { updatedAt: found.thread.updatedAt };
  }

  async done(id) { this.calls.push(["done", id]); this.threads.delete(id); }
  async unsubscribe(id) { this.calls.push(["unsubscribe", id]); }
  async resubscribe(id) { this.calls.push(["resubscribe", id]); }

  async remarks(repo, number) {
    if (`${repo}#${number}` !== "acme/api#88") return [];
    const url = "https://github.example.com/acme/api/pull/88";
    return [
      { id: "r1", who: "alex", path: "src/search/limits.ts", url, text: "The limit should be per tenant.", hunk: "+  limiter.take(GLOBAL_KEY)" },
      { id: "r2", who: "alex", url, text: "Is 100 per minute enough for the big ones?" },
      { id: "r3", who: "dana", url, text: "Could this be a 503 instead?" },
    ];
  }

  // ---- for the agent ---------------------------------------------------

  async shipState(repo, number) {
    const key = `${repo}#${number}`;
    const node = this.nodes.get(key);
    if (!node) throw new Error("Not found");
    const ci = node.commits.nodes[0].commit.statusCheckRollup?.state;
    return structuredClone({
      title: node.title, url: node.url, state: node.state, draft: node.isDraft, mine: node.author.login === "you", fork: false, branch: `work-${number}`, head: this.heads[key] ?? "b".repeat(40),
      base: "main", baseHead: "a".repeat(40), defaultBranch: "main", mergeable: node.mergeable, reviewDecision: node.reviewDecision,
      checks: ci ? [{ id: 7, name: "unit tests", actions: true, state: ci === "FAILURE" ? "failed" : ci === "PENDING" ? "pending" : "passed" }] : [],
      talks: this.talks[key] ?? [], open: this.threadsOpen[key] ?? {}, comments: [],
    });
  }

  async reply(repo, number, commentId, body, threadId) {
    this.calls.push(["reply", `${repo}#${number}`, threadId, body]);
    const key = `${repo}#${number}`;
    this.talks[key] = (this.talks[key] ?? []).filter((t) => t.id !== threadId);
    return `https://github.example.com/${repo}/pull/${number}#r${this.calls.length}`;
  }

  async comment(repo, number, body) {
    this.calls.push(["comment", `${repo}#${number}`, body]);
    return `https://github.example.com/${repo}/pull/${number}#c${this.calls.length}`;
  }

  async resolve(id) {
    this.calls.push(["resolve", id]);
    for (const open of Object.values(this.threadsOpen)) delete open[id];
    const left = this.nodes.get("acme/api#88").reviewThreads.nodes.find((t) => !t.isResolved && t.comments.nodes[0].author.login === "checker[bot]");
    if (left) left.isResolved = true;
  }

  async checkLog() { return "limits.test.ts: expected 100 but got 60"; }
  async rerun() {}
  async branchInfo(repo, branch) { return { base: "main", hasPr: this.opened.includes(`${repo}@${branch}`) }; }

  async openPr(repo, { title, head }) {
    this.opened.push(`${repo}@${head}`);
    const now = new Date().toISOString();
    this.nodes.set(`${repo}#420`, {
      ...structuredClone(this.nodes.get("acme/api#91")), number: 420, title, url: `https://github.example.com/${repo}/pull/420`, createdAt: now, updatedAt: now, reviewDecision: "REVIEW_REQUIRED",
      files: [{ file: "src/round.ts", status: "modified", added: 1, removed: 0, patch: "@@ -1 +1 @@\n+return Math.round(v)" }],
    });
    this.mineList.push({ repo, number: 420 });
    return 420;
  }

  async pr(repo, number) {
    const node = this.nodes.get(`${repo}#${number}`);
    if (!node) throw new Error("Not found");
    return { title: node.title, author: node.author.login, description: node.body ?? "", changedFiles: node.files?.length ?? 0, files: node.files ?? [] };
  }
}

// Pretend clones: nothing on disk is touched.
export class FakeRepos {
  constructor(gh) { this.gh = gh; }
  async fresh() { return { dir: null, copy: "pretend copy" }; }
  async apply() { return { copy: "pretend copy" }; }
  async commit() { return "c".repeat(40); }
  async mark() { return "mark"; }
  async undo() {}
  async mergeBase() { return []; }
  async settle() {}
  async branches() { return [{ repo: "acme/billing", branch: "round-invoices", sha: "d".repeat(40), at: new Date().toISOString() }]; }
  async subjects() { return ["Round invoices to whole cents", "Add a test for half cents"]; }
  async template() { return ""; }
  async pushBranch() {}

  // After a push the pretend checks pass.
  async push(repo, number) {
    const key = `${repo}#${number}`;
    this.gh.calls.push(["push", key]);
    this.gh.heads[key] = Math.random().toString(16).slice(2, 10).repeat(5);
    this.gh.nodes.get(key).commits.nodes[0].commit.statusCheckRollup = { state: "SUCCESS" };
  }
}
