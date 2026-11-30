// GitHub Enterprise client: REST for notifications, GraphQL for "what changed".
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import { brings } from "./landing.mjs";
import { findOrigin, isBump } from "./origin.mjs";

const run = promisify(execFile);

// Use the operating system's certificates, so company certificates are trusted.
try {
  if (tls.getCACertificates && tls.setDefaultCACertificates) {
    tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...tls.getCACertificates("system")]);
  }
} catch {
  // Older runtimes: set NODE_EXTRA_CA_CERTS instead.
}

export function endpoints(host) {
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host)) throw new Error("The host must look like github.example.com.");
  if (host === "github.com") return { rest: "https://api.github.com", graphql: "https://api.github.com/graphql" };
  if (host.endsWith(".ghe.com")) return { rest: `https://api.${host}`, graphql: `https://api.${host}/graphql` };
  return { rest: `https://${host}/api/v3`, graphql: `https://${host}/api/graphql` };
}

// The server may start without your login shell, so look beyond PATH too.
function ghPrograms() {
  const home = os.homedir();
  if (process.platform === "win32") {
    return ["gh", path.join(process.env.ProgramFiles ?? "C:\\Program Files", "GitHub CLI", "gh.exe")];
  }
  return [
    "gh", path.join(home, ".local/bin/gh"), path.join(home, "bin/gh"), "/usr/local/bin/gh", "/opt/homebrew/bin/gh",
    "/home/linuxbrew/.linuxbrew/bin/gh", "/snap/bin/gh",
  ];
}

// Uses the gh login. Token variables are hidden from gh, because it would prefer them over the login.
async function ghToken(host, programs) {
  const env = { ...process.env };
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]) delete env[name];
  for (const program of programs) {
    try {
      const { stdout } = await run(program, ["auth", "token", "--hostname", host], { env, timeout: 15_000, windowsHide: true });
      if (stdout.trim()) return stdout.trim();
      throw new Error(`gh has no token for ${host}.`);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "EACCES") continue;
      const said = error.killed ? "gh did not answer in time." : String(error.stderr || error.message).trim().split("\n")[0];
      throw new Error(`The gh login for ${host} did not work: ${said} Try: gh auth login --hostname ${host}`);
    }
  }
  throw new Error("The gh program was not found. Install GitHub CLI where the inbox server runs, then restart the server.");
}

export async function findToken(host, variable = "", programs = ghPrograms()) {
  if (variable && process.env[variable]) return process.env[variable];
  // Earlier versions saved GH_INBOX_TOKEN as the default name, so unset means: use the login.
  if (!variable || variable === "GH_INBOX_TOKEN") return ghToken(host, programs);
  throw new Error(`${variable} is not set for the inbox server. Set it and restart, or empty "Token variable" in Settings to use the gh login.`);
}

const REVIEWER = "requestedReviewer{__typename ...on User{login} ...on Team{name}}";
const PR_EVENTS = `
  __typename
  ...on IssueComment{createdAt author{login __typename} bodyText}
  ...on PullRequestReview{createdAt state author{login __typename} bodyText comments(first:20){totalCount nodes{bodyText}}}
  ...on PullRequestCommit{commit{committedDate messageHeadline}}
  ...on MergedEvent{createdAt actor{login __typename}}
  ...on ClosedEvent{createdAt actor{login __typename}}
  ...on ReopenedEvent{createdAt actor{login __typename}}
  ...on ReviewRequestedEvent{createdAt actor{login __typename} ${REVIEWER}}
  ...on ReadyForReviewEvent{createdAt actor{login __typename}}
  ...on HeadRefForcePushedEvent{createdAt actor{login __typename}}`;
const PR_TYPES =
  "ISSUE_COMMENT,PULL_REQUEST_REVIEW,PULL_REQUEST_COMMIT,MERGED_EVENT,CLOSED_EVENT,REOPENED_EVENT,REVIEW_REQUESTED_EVENT,READY_FOR_REVIEW_EVENT,HEAD_REF_FORCE_PUSHED_EVENT";
const ISSUE_EVENTS = `
  __typename
  ...on IssueComment{createdAt author{login __typename} bodyText}
  ...on ClosedEvent{createdAt actor{login __typename}}
  ...on ReopenedEvent{createdAt actor{login __typename}}
  ...on LabeledEvent{createdAt actor{login __typename} label{name}}
  ...on AssignedEvent{createdAt actor{login __typename}}`;
const ISSUE_TYPES = "ISSUE_COMMENT,CLOSED_EVENT,REOPENED_EVENT,LABELED_EVENT,ASSIGNED_EVENT";

const CHUNK = 10;
const NAME = /^[\w.-]+$/;
const SHA = /^[0-9a-f]{40,64}$/;
const UPDATE = `fragment update on PullRequest{number title url body headRefName state createdAt mergedAt mergeable author{login __typename}
  repository{nameWithOwner} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}`;

export class GitHub {
  constructor({ host, token }) {
    this.host = host;
    this.token = token;
    this.api = endpoints(host);
    this.pollSeconds = 60;
    this.aiReviewer = "";
    this.bots = [];
  }

  async rest(method, route, body) {
    const response = await fetch(this.api.rest + route, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${this.token}`,
        "user-agent": "github-inbox-triage",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const poll = Number(response.headers.get("x-poll-interval"));
    if (poll) this.pollSeconds = poll;
    if (!response.ok) {
      const detail = await response.json().then((j) => j.message, () => "");
      const hint = response.status === 403 && route.startsWith("/notifications")
        ? ` The token may lack access. For a gh login, try: gh auth refresh --hostname ${this.host} --scopes notifications`
        : "";
      const error = new Error(`GitHub answered ${response.status} to ${method} ${route.split("?")[0]}. ${detail ?? ""}`.trim() + hint);
      error.status = response.status;
      throw error;
    }
    const text = await response.text();
    return { data: text ? JSON.parse(text) : null, more: /rel="next"/.test(response.headers.get("link") ?? "") };
  }

  async graphql(query, variables) {
    const response = await fetch(this.api.graphql, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(45_000),
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
        "user-agent": "github-inbox-triage",
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) {
      throw Object.assign(new Error(`GitHub answered ${response.status} to a GraphQL query.`), { status: response.status });
    }
    const json = await response.json();
    if (!json.data) throw new Error(`GraphQL: ${json.errors?.[0]?.message ?? "no data"}`);
    return json.data;
  }

  async viewer() {
    this.login ??= (await this.graphql("query{viewer{login}}")).viewer.login;
    return this.login;
  }

  async notifications() {
    const all = [];
    for (let page = 1; page <= 10; page += 1) {
      const { data, more } = await this.rest("GET", `/notifications?per_page=50&page=${page}`);
      all.push(...data);
      if (!more) break;
    }
    return all.map((n) => {
      const number = /\/(?:pulls|issues)\/(\d+)$/.exec(n.subject.url ?? "")?.[1];
      const repo = n.repository.full_name;
      return {
        thread: { id: String(n.id), updatedAt: n.updated_at, lastReadAt: n.last_read_at, unread: n.unread },
        repo,
        type: n.subject.type,
        number: number ? Number(number) : null,
        title: n.subject.title,
        reason: n.reason,
        updatedAt: n.updated_at,
        url: this.webUrl(repo, n.subject.type, number),
      };
    });
  }

  webUrl(repo, type, number) {
    const base = `https://${this.host}/${repo}`;
    if (number) return `${base}/${type === "PullRequest" ? "pull" : "issues"}/${number}`;
    if (type === "Release") return `${base}/releases`;
    if (type === "Discussion") return `${base}/discussions`;
    if (type === "CheckSuite" || type === "WorkflowRun") return `${base}/actions`;
    return base;
  }

  async search(query) {
    const found = [];
    let after = null;
    for (let page = 0; page < 4; page += 1) {
      const { search } = await this.graphql(
        `query($q:String!,$after:String){search(type:ISSUE,query:$q,first:50,after:$after){
          pageInfo{hasNextPage endCursor} nodes{...on PullRequest{number repository{nameWithOwner}}}}}`,
        { q: query, after },
      );
      found.push(...search.nodes.filter((n) => n?.number).map((n) => ({ repo: n.repository.nameWithOwner, number: n.number })));
      if (!search.pageInfo.hasNextPage) break;
      after = search.pageInfo.endCursor;
    }
    return found;
  }

  myPrs() {
    return this.search("is:pr is:open archived:false author:@me");
  }

  async reviewRequests() {
    const [all, direct] = await Promise.all([
      this.search("is:pr is:open archived:false -author:@me review-requested:@me"),
      this.search("is:pr is:open archived:false -author:@me user-review-requested:@me"),
    ]);
    const mine = new Set(direct.map((r) => `${r.repo}#${r.number}`));
    return all.map((r) => ({ ...r, direct: mine.has(`${r.repo}#${r.number}`) }));
  }

  // refs: [{ key, repo, number, type, since }]. Returns a Map of key to details.
  async enrich(refs) {
    const login = await this.viewer();
    const out = new Map();
    const usable = refs.filter((r) => r.repo.split("/").length === 2 && r.repo.split("/").every((p) => NAME.test(p)));
    const chunks = [];
    for (let i = 0; i < usable.length; i += CHUNK) chunks.push(usable.slice(i, i + CHUNK));
    const work = chunks.map((chunk) => async () => {
      const data = await this.graphql(`query{${chunk.map((ref, i) => this.part(ref, i)).join("\n")}}`);
      chunk.forEach((ref, i) => {
        const node = data[`r${i}`]?.node;
        if (node) out.set(ref.key, detail(node, ref, login, this));
      });
    });
    // Three at a time: quick enough, and gentle on a shared server.
    await Promise.all([0, 1, 2].map(async () => {
      while (work.length) await work.shift()().catch((error) => (this.lastWarning = error.message));
    }));
    return out;
  }

  part({ repo, number, type, since }, index) {
    const [owner, name] = repo.split("/");
    const valid = since && !Number.isNaN(Date.parse(since));
    const range = valid ? `last:40,since:${JSON.stringify(new Date(since).toISOString())}` : "last:5";
    const pr = type === "PullRequest";
    const talk = "comments(last:30){nodes{author{login __typename} createdAt bodyText}}";
    const body = pr
      ? `number title url body headRefName state isDraft createdAt updatedAt reviewDecision mergeable author{login __typename} ${talk}
         headRefOid mergedBy{login}
         early:comments(first:10){nodes{author{login __typename}}} reviews(last:30){nodes{author{login __typename} state submittedAt}}
         ${this.login ? `own:reviews(last:5,author:${JSON.stringify(this.login)}){nodes{submittedAt commit{oid}}}` : ""}
         forced:timelineItems(last:1,itemTypes:[HEAD_REF_FORCE_PUSHED_EVENT]){nodes{...on HeadRefForcePushedEvent{createdAt}}}
         reviewThreads(last:50){totalCount nodes{isResolved isOutdated start:comments(first:1){nodes{author{login __typename}}} comments(last:10){nodes{author{login __typename} createdAt bodyText}}}}
         labels(first:10){nodes{name}} reviewRequests(first:10){nodes{${REVIEWER}}}
         commits(last:1){nodes{commit{statusCheckRollup{state}}}}
         asked:timelineItems(last:20,itemTypes:[REVIEW_REQUESTED_EVENT]){nodes{...on ReviewRequestedEvent{createdAt actor{login __typename} ${REVIEWER}}}}
         tl:timelineItems(${range},itemTypes:[${PR_TYPES}]){nodes{${PR_EVENTS}}}`
      : `number title url state createdAt updatedAt author{login __typename} ${talk} labels(first:10){nodes{name}}
         tl:timelineItems(${range},itemTypes:[${ISSUE_TYPES}]){nodes{${ISSUE_EVENTS}}}`;
    const field = pr ? "pullRequest" : "issue";
    return `r${index}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){node:${field}(number:${Number(number)}){${body}}}`;
  }

  async thread(id) {
    const { data } = await this.rest("GET", `/notifications/threads/${encodeURIComponent(id)}`);
    return { updatedAt: data.updated_at };
  }

  done(id) {
    return this.rest("DELETE", `/notifications/threads/${encodeURIComponent(id)}`);
  }

  unsubscribe(id) {
    return this.rest("DELETE", `/notifications/threads/${encodeURIComponent(id)}/subscription`);
  }

  resubscribe(id) {
    return this.rest("PUT", `/notifications/threads/${encodeURIComponent(id)}/subscription`, { ignored: false });
  }

  async pr(repo, number) {
    const route = `/repos/${repo.split("/").map(encodeURIComponent).join("/")}/pulls/${Number(number)}`;
    const [{ data: pull }, { data: files }] = await Promise.all([
      this.rest("GET", route),
      this.rest("GET", `${route}/files?per_page=100`),
    ]);
    return {
      title: pull.title,
      author: pull.user?.login,
      description: pull.body ?? "",
      changedFiles: pull.changed_files,
      files: files.map((f) => ({ file: f.filename, status: f.status, added: f.additions, removed: f.deletions, patch: f.patch })),
    };
  }

  // Open remarks by other people on one PR, newest word not yours.
  async remarks(repo, number) {
    const [owner, name] = repo.split("/");
    const login = await this.viewer();
    const data = await this.graphql(
      `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
        reviewThreads(last:50){nodes{id isResolved path comments(first:30){nodes{author{login __typename} bodyText diffHunk url}}}}
        comments(last:20){nodes{id author{login __typename} bodyText url}}
        reviews(last:20){nodes{id state author{login __typename} bodyText url}}}}}`,
      { owner, name, number: Number(number) },
    );
    return openRemarks(data.repository.pullRequest, login, this.bots);
  }

  // ---- for the agent: your own PRs only, see agent.mjs -----------------

  async shipState(repo, number) {
    const [owner, name] = repo.split("/");
    const login = await this.viewer();
    const word = "author{login __typename} authorAssociation bodyText";
    const data = await this.graphql(
      `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){defaultBranchRef{name} pullRequest(number:$number){
        title url state isDraft author{login} isCrossRepository headRefName headRefOid baseRefName baseRefOid mergeable reviewDecision
        reviewThreads(last:60){nodes{id isResolved path start:comments(first:1){nodes{databaseId diffHunk ${word}}} comments(last:30){nodes{id url ${word}}}}}
        comments(last:50){nodes{id url ${word}}}
        reviews(last:30){nodes{id state url ${word}}}
        commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{__typename
          ...on CheckRun{databaseId name status conclusion checkSuite{app{slug}}}
          ...on StatusContext{context state}}}}}}}}}}`,
      { owner, name, number: Number(number) },
    );
    const { pullRequest, defaultBranchRef } = data.repository ?? {};
    if (!pullRequest) throw Object.assign(new Error("This PR was not found."), { status: 404 });
    return readShip({ ...pullRequest, defaultBranch: defaultBranchRef?.name }, login, this);
  }

  // Answers a review thread. GitHub wants the id of its first comment, so the id of the thread is not used.
  async reply(repo, number, commentId, body) {
    const { data } = await this.rest("POST", `/repos/${this.path(repo)}/pulls/${Number(number)}/comments/${Number(commentId)}/replies`, { body });
    return data.html_url;
  }

  async comment(repo, number, body) {
    const { data } = await this.rest("POST", `/repos/${this.path(repo)}/issues/${Number(number)}/comments`, { body });
    return data.html_url;
  }

  async resolve(threadId) {
    const data = await this.graphql("mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}", { id: threadId });
    if (!data.resolveReviewThread?.thread?.isResolved) throw new Error("GitHub did not resolve the thread.");
  }

  // What a failed check says: its notes, and the end of its log when it is a GitHub Actions job.
  async checkLog(repo, check) {
    const notes = await this.rest("GET", `/repos/${this.path(repo)}/check-runs/${Number(check.id)}/annotations?per_page=20`).then(
      ({ data }) => data.map((a) => `${a.path}:${a.start_line} ${a.message}`).join("\n"), () => "");
    const log = check.actions ? await this.jobLog(repo, check.id).catch(() => "") : "";
    return `${notes.slice(0, 4000)}\n${log.slice(-8000)}`.trim();
  }

  // The log is on another address, which must not get the token.
  async jobLog(repo, id) {
    const first = await fetch(`${this.api.rest}/repos/${this.path(repo)}/actions/jobs/${Number(id)}/logs`, {
      redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${this.token}`, "user-agent": "github-inbox-triage" },
    });
    if (first.ok) return first.text();
    const target = first.headers.get("location") ?? "";
    if (!target.startsWith("https://")) return "";
    const second = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    return second.ok ? second.text() : "";
  }

  async rerun(repo, id) {
    await this.rest("POST", `/repos/${this.path(repo)}/actions/jobs/${Number(id)}/rerun`);
  }

  // Where a branch would go, and if it ever had a PR.
  async branchInfo(repo, branch) {
    const owner = repo.split("/")[0];
    const { data: about } = await this.rest("GET", `/repos/${this.path(repo)}`);
    const { data: prs } = await this.rest("GET", `/repos/${this.path(repo)}/pulls?state=all&per_page=1&head=${encodeURIComponent(`${owner}:${branch}`)}`);
    return { base: about.default_branch, hasPr: prs.length > 0 };
  }

  async openPr(repo, { title, body, head, base }) {
    const { data } = await this.rest("POST", `/repos/${this.path(repo)}/pulls`, { title, body, head, base });
    return data.number;
  }

  path(repo) {
    return repo.split("/").map(encodeURIComponent).join("/");
  }

  // Which files of a PR differ from what you reviewed. Compares the files themselves, so it also works after a force push.
  // Null: that commit is gone.
  async changedFiles(repo, number, from) {
    if (!SHA.test(from)) return null;
    const [owner, name] = repo.split("/").map(encodeURIComponent);
    const files = [];
    let more = true;
    for (let page = 1; more && page <= 3; page += 1) {
      const answer = await this.rest("GET", `/repos/${owner}/${name}/pulls/${Number(number)}/files?per_page=100&page=${page}`);
      files.push(...answer.data);
      more = answer.more;
    }
    const changed = [];
    for (let i = 0; i < Math.max(1, files.length); i += 50) {
      const chunk = files.slice(i, i + 50);
      const { repository } = await this.graphql(
        `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){there:object(oid:${JSON.stringify(from)}){__typename}
          ${chunk.map((f, n) => `f${n}:object(expression:${JSON.stringify(`${from}:${f.filename}`)}){oid}`).join("\n")}}}`,
        { owner: repo.split("/")[0], name: repo.split("/")[1] },
      );
      if (!repository?.there) return null;
      chunk.forEach((f, n) => {
        const old = repository[`f${n}`]?.oid ?? null;
        if (f.status === "removed" ? old : old ? old !== f.sha : f.status !== "modified") changed.push(f.filename);
      });
    }
    return { files: changed.slice(0, 50), total: changed.length, partial: more };
  }

  // Your merged PRs, with the update PRs in other repos that bring them in.
  async landings(since) {
    const day = new Date(since).toISOString().slice(0, 10);
    const { search } = await this.graphql(
      `query($q:String!){search(type:ISSUE,query:$q,first:25){nodes{...on PullRequest{number title url mergedAt repository{nameWithOwner}
        timelineItems(last:80,itemTypes:[CROSS_REFERENCED_EVENT]){nodes{...on CrossReferencedEvent{source{__typename ...update}}}}}}}}${UPDATE}`,
      { q: `is:pr is:merged author:@me merged:>=${day} sort:updated-desc` },
    );
    const prs = search.nodes.filter((n) => n?.mergedAt).map((n) => ({
      key: `${n.repository.nameWithOwner}#${n.number}`, repo: n.repository.nameWithOwner, number: n.number, title: n.title, url: n.url, mergedAt: n.mergedAt,
      updates: n.timelineItems.nodes.map((e) => e?.source).filter((s) => s?.__typename === "PullRequest").map((s) => ({ ...this.update(s), named: true })),
    }));
    // An update PR does not always name yours, so also look for the repo in titles.
    const repos = [...new Set(prs.map((p) => p.repo))].filter((r) => r.split("/").every((part) => NAME.test(part))).slice(0, 8);
    if (repos.length) {
      const data = await this.graphql(`query{${repos.map((repo, n) =>
        `r${n}:search(type:ISSUE,query:${JSON.stringify(`is:pr in:title "${repo.split("/")[1]}" created:>=${day} sort:created-desc`)},first:50){nodes{...update}}`).join("\n")}}${UPDATE}`);
      for (const pr of prs) {
        for (const node of data[`r${repos.indexOf(pr.repo)}`]?.nodes ?? []) {
          if (node?.number && !pr.updates.some((u) => u.url === node.url)) pr.updates.push(this.update(node));
        }
      }
    }
    for (const pr of prs) pr.updates = pr.updates.filter((u) => brings(pr, u, this.host)).map(({ body, ...u }) => u);
    return prs.filter((p) => p.updates.length);
  }

  update(node) {
    return {
      repo: node.repository.nameWithOwner, number: node.number, title: node.title, url: node.url, body: node.body, branch: node.headRefName, bot: isAnyBot(node.author, this.bots),
      state: node.state, createdAt: node.createdAt, mergedAt: node.mergedAt ?? null, mergeable: node.mergeable ?? null,
      ci: CI[node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state] ?? null,
    };
  }

  // Open PRs by one author. Reads the repos themselves, so it also works for apps that search cannot find.
  async openPrsBy(author, repos) {
    const usable = repos.filter((r) => r.split("/").length === 2 && r.split("/").every((p) => NAME.test(p)));
    const found = [];
    const page = (repo, alias, after) => {
      const [owner, name] = repo.split("/");
      return `${alias}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){nameWithOwner pullRequests(states:OPEN,first:100${after ? `,after:${JSON.stringify(after)}` : ""}){
        pageInfo{hasNextPage endCursor} nodes{number author{login __typename}}}}`;
    };
    for (let i = 0; i < usable.length; i += CHUNK) {
      const chunk = usable.slice(i, i + CHUNK);
      const data = await this.graphql(`query{${chunk.map((repo, n) => page(repo, `r${n}`)).join("\n")}}`);
      for (let [n, repo] of chunk.entries()) {
        let part = data[`r${n}`];
        for (let pages = 1; part; pages += 1) {
          for (const pr of part.pullRequests.nodes) if (sameLogin(pr?.author?.login, author)) found.push({ repo: part.nameWithOwner, number: pr.number });
          const { hasNextPage, endCursor } = part.pullRequests.pageInfo;
          part = hasNextPage && pages < 5 ? (await this.graphql(`query{${page(repo, "r0", endCursor)}}`)).r0 : null;
        }
      }
    }
    const out = [];
    for (let i = 0; i < Math.min(found.length, 200); i += CHUNK) {
      const chunk = found.slice(i, i + CHUNK);
      const data = await this.graphql(`query{${chunk.map(({ repo, number }, n) => {
        const [owner, name] = repo.split("/");
        return `r${n}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){node:pullRequest(number:${Number(number)}){
          title url isDraft createdAt reviewDecision mergeable commits(last:1){nodes{commit{committedDate statusCheckRollup{state}}}}}}`;
      }).join("\n")}}`);
      chunk.forEach(({ repo, number }, n) => {
        const node = data[`r${n}`]?.node;
        if (!node) return;
        const commit = node.commits?.nodes?.[0]?.commit;
        out.push({
          key: `${repo}#${number}`, repo, number, title: node.title, url: node.url, draft: node.isDraft, createdAt: node.createdAt,
          reviewDecision: node.reviewDecision ?? null, mergeable: node.mergeable ?? null, ci: CI[commit?.statusCheckRollup?.state] ?? null, pushedAt: commit?.committedDate ?? null,
        });
      });
    }
    return out;
  }
}

export function openRemarks(pr, login, bots = []) {
  const isBot = (actor) => isAnyBot(actor, bots);
  const out = [];
  for (const thread of pr.reviewThreads?.nodes ?? []) {
    const comments = thread?.comments.nodes ?? [];
    const last = comments.at(-1);
    if (!last || thread.isResolved || last.author?.login === login || isBot(last.author)) continue;
    out.push({
      id: thread.id, who: last.author.login, path: thread.path, url: last.url, hunk: comments[0].diffHunk,
      text: comments.map((c) => `${c.author?.login}: ${c.bodyText}`).join("\n"),
    });
  }
  const comments = pr.comments?.nodes ?? [];
  const mine = comments.findLastIndex((c) => c.author?.login === login);
  for (const c of comments.slice(mine + 1)) {
    if (c.bodyText && !isBot(c.author)) out.push({ id: c.id, who: c.author.login, url: c.url, text: c.bodyText });
  }
  for (const r of pr.reviews?.nodes ?? []) {
    if (r.bodyText && r.state === "CHANGES_REQUESTED" && r.author?.login !== login && !isBot(r.author)) {
      out.push({ id: r.id, who: r.author.login, url: r.url, text: r.bodyText });
    }
  }
  return out;
}

const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];
const FAILED = ["FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE"];

// One PR as the agent sees it. Every comment is by you, by the AI reviewer you configured, by a person, or by another bot (ignored).
export function readShip(pr, login, { aiReviewer = "", bots = [] } = {}) {
  const by = (c) => (c.author?.login === login ? "me" : sameLogin(c.author?.login, aiReviewer) ? "ai" : isAnyBot(c.author, bots) ? "bot" : "person");
  const word = (c) => ({ id: c.id, by: by(c), who: c.author?.login ?? null, text: String(c.bodyText ?? ""), trusted: TRUSTED.includes(c.authorAssociation), url: c.url });
  const talks = [];
  const open = {};
  for (const thread of pr.reviewThreads?.nodes ?? []) {
    const start = thread?.start?.nodes?.[0];
    const words = (thread?.comments?.nodes ?? []).filter(Boolean).map(word);
    const last = words.at(-1);
    if (!start || !last || thread.isResolved) continue;
    const all = [word(start), ...words];
    const people = all.filter((w) => w.by === "person");
    open[thread.id] = people.length || all[0].by !== "ai" ? "person" : "ai";
    if (last.by === "me" || last.by === "bot") continue;
    talks.push({
      id: thread.id, type: "thread", kind: open[thread.id], stamp: last.id, who: (people.at(-1) ?? last).who, url: last.url, path: thread.path, hunk: start.diffHunk,
      commentId: start.databaseId, trusted: people.every((w) => w.trusted), question: people.at(-1)?.text.includes("?") ?? false,
      text: words.map((w) => `${w.who}: ${w.text}`).join("\n"),
    });
  }
  const loose = (c, stamp) => ({ id: c.id, type: "comment", kind: "person", stamp, who: c.who, url: c.url, path: null, hunk: null, trusted: c.trusted, question: c.text.includes("?"), text: `${c.who}: ${c.text}` });
  const comments = (pr.comments?.nodes ?? []).filter(Boolean).map(word);
  // Only what someone thinks now: an approval replaces their earlier request.
  const opinions = new Map((pr.reviews?.nodes ?? []).filter((n) => ["CHANGES_REQUESTED", "APPROVED", "DISMISSED"].includes(n?.state)).map((n) => [n.author?.login, n]));
  for (const n of opinions.values()) {
    const r = word(n);
    if (n.state === "CHANGES_REQUESTED" && r.text && r.by === "person") talks.push(loose(r, r.id));
  }
  const checks = (pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []).filter(Boolean).map((c) => {
    if (c.__typename === "StatusContext") return { id: null, name: c.context, actions: false, state: ["FAILURE", "ERROR"].includes(c.state) ? "failed" : c.state === "SUCCESS" ? "passed" : "pending" };
    const state = c.status !== "COMPLETED" ? "pending" : FAILED.includes(c.conclusion) ? "failed" : "passed";
    return { id: c.databaseId, name: c.name, actions: c.checkSuite?.app?.slug === "github-actions", state };
  });
  return {
    title: pr.title, url: pr.url, state: pr.state, draft: Boolean(pr.isDraft), mine: pr.author?.login === login, fork: Boolean(pr.isCrossRepository),
    branch: pr.headRefName, head: pr.headRefOid, base: pr.baseRefName, baseHead: pr.baseRefOid, defaultBranch: pr.defaultBranch ?? null,
    mergeable: pr.mergeable, reviewDecision: pr.reviewDecision ?? null, checks, talks,
    open, // unresolved threads: "ai" when only the AI reviewer and you spoke
    // Conversation comments have no threads: agent.mjs decides which are still open.
    comments: comments.map((c) => ({ ...loose(c, c.id), by: c.by })),
  };
}

const CI = { SUCCESS: "passed", FAILURE: "failed", ERROR: "failed", PENDING: "pending", EXPECTED: "pending" };
// A bot is "name" in one API and "name[bot]" in the other.
const plainLogin = (login) => String(login ?? "").trim().toLowerCase().replace(/^@/, "").replace(/\[bot\]$/, "");
export const sameLogin = (a, b) => plainLogin(a) !== "" && plainLogin(a) === plainLogin(b);
export const isAnyBot = (actor, names = []) => !actor || actor.__typename === "Bot" || /\[bot\]$|-bot$/i.test(actor.login) || names.some((n) => sameLogin(n, actor.login));
const reviewerName = (r) => r?.login ?? r?.name ?? "someone";

// The newest answer by a person to something you wrote. In a review thread that is any later comment.
// A normal conversation has no threads, so there only the first person after you counts.
function replyToYou(node, ref, login, isBot) {
  const found = [];
  const byMe = (c) => c?.author?.login === login;
  for (const thread of node.reviewThreads?.nodes ?? []) {
    if (!thread || thread.isResolved) continue;
    const comments = thread.comments?.nodes ?? [];
    const last = comments.findLast((c) => !isBot(c?.author));
    if (last && !byMe(last) && comments.some(byMe)) found.push(last);
  }
  const people = (node.comments?.nodes ?? []).filter((c) => !isBot(c?.author));
  const next = people[people.findLastIndex(byMe) + 1];
  if (next && people.some(byMe)) found.push(next);
  const since = ref.since ? Date.parse(ref.since) : 0;
  const newest = found.filter((c) => Date.parse(c.createdAt) > since).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).at(-1);
  return newest ? { who: newest.author.login, at: newest.createdAt, text: String(newest.bodyText ?? "").slice(0, 400) } : null;
}

// Did the AI reviewer run, and are its inline comments resolved?
function aiReview(node, name) {
  if (!name) return null;
  const by = (c) => sameLogin(c?.author?.login, name);
  const list = node.reviewThreads?.nodes ?? [];
  const threads = list.filter((t) => t && by(t.start?.nodes?.[0] ?? t.comments?.nodes?.[0]));
  const said = [...(node.early?.nodes ?? []), ...(node.comments?.nodes ?? []), ...(node.reviews?.nodes ?? [])];
  return {
    ran: threads.length > 0 || said.some(by), total: threads.length, open: threads.filter((t) => !t.isResolved).length,
    // Very long reviews are not read completely, so then "all resolved" is not certain.
    partial: (node.reviewThreads?.totalCount ?? 0) > list.length,
  };
}

// The inline remarks you started: resolved, unresolved but the code there changed, or untouched.
function remarksOf(node, login) {
  const mine = (node.reviewThreads?.nodes ?? []).filter((t) => t && (t.start?.nodes?.[0] ?? t.comments?.nodes?.[0])?.author?.login === login);
  const done = mine.filter((t) => t.isResolved).length;
  const moved = mine.filter((t) => !t.isResolved && t.isOutdated).length;
  return { done, moved, open: mine.length - done - moved };
}

export function detail(node, ref, login, { aiReviewer = "", bots = [] } = {}) {
  const isBot = (actor) => isAnyBot(actor, bots);
  const mention = new RegExp(`(^|[^\\w-])@${login.replace(/[^\w-]/g, "\\$&")}(?![\\w-])`, "i");
  const changes = [];
  let mentioned = false;
  for (const event of node.tl?.nodes ?? []) {
    if (!event) continue;
    const actor = event.author ?? event.actor ?? null;
    if (actor?.login === login) continue;
    const inline = event.comments?.nodes?.map((c) => c.bodyText) ?? [];
    const text = [event.bodyText, ...inline].filter(Boolean).join("\n");
    if (text && mention.test(text)) mentioned = true;
    changes.push({
      kind: kind(event),
      who: actor?.login ?? null,
      human: Boolean(actor) && !isBot(actor),
      text: text.slice(0, 400),
      at: event.createdAt ?? event.commit?.committedDate ?? null,
    });
  }
  const checks = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  const asked = node.asked?.nodes ?? [];
  // A person wrote your name in a comment. A changelog in a description does not count here.
  const words = [...(node.comments?.nodes ?? []), ...(node.reviewThreads?.nodes ?? []).flatMap((t) => t?.comments?.nodes ?? [])];
  const called = words.some((c) => c && !isBot(c.author) && c.author.login !== login && mention.test(c.bodyText ?? ""));
  const request = asked.filter((a) => a && reviewerName(a.requestedReviewer) === login).at(-1);
  const bot = isBot(node.author);
  const about = { title: node.title, body: node.body, branch: node.headRefName, repo: ref.repo, host: URL.canParse(node.url ?? "") ? new URL(node.url).host : "", bot };
  const pull = ref.type === "PullRequest" || node.headRefName !== undefined;
  const others = (node.reviews?.nodes ?? []).filter((r) => r?.submittedAt && !isBot(r.author) && r.author.login !== login && r.author.login !== node.author?.login);
  const myReview = (node.own?.nodes ?? []).filter((r) => r?.submittedAt).at(-1);
  return {
    authorBot: bot,
    bump: pull && isBump(about),
    origin: pull && ref.repo ? findOrigin(about) : null,
    called: called || changes.some((c) => c.human && mention.test(c.text)),
    askedByBot: Boolean(request?.actor) && isBot(request.actor),
    title: node.title,
    url: node.url,
    state: node.isDraft && node.state === "OPEN" ? "draft" : node.state.toLowerCase(),
    author: node.author?.login ?? null,
    labels: node.labels?.nodes?.map((l) => l.name) ?? [],
    updatedAt: node.updatedAt,
    reviewDecision: node.reviewDecision ?? null,
    mergeable: node.mergeable ?? null,
    ci: CI[checks] ?? null,
    head: node.headRefOid ?? null,
    branch: node.headRefName ?? null,
    mergedBy: node.mergedBy?.login ?? null,
    approvedBy: others.findLast((r) => r.state === "APPROVED")?.author.login ?? null,
    reviewedBy: others.at(-1)?.author.login ?? null,
    myReview: myReview ? {
      at: myReview.submittedAt, oid: myReview.commit?.oid ?? null,
      forced: (node.forced?.nodes ?? []).some((f) => Date.parse(f?.createdAt) > Date.parse(myReview.submittedAt)),
    } : null,
    myRemarks: pull ? remarksOf(node, login) : null,
    reviewers: (node.reviewRequests?.nodes ?? []).map(({ requestedReviewer: r }) => ({
      name: reviewerName(r), team: r?.__typename === "Team", me: r?.login === login,
      since: asked.filter((a) => a && reviewerName(a.requestedReviewer) === reviewerName(r)).at(-1)?.createdAt ?? node.createdAt,
    })),
    changes,
    mentioned,
    replied: replyToYou(node, ref, login, isBot),
    aiReview: pull ? aiReview(node, aiReviewer) : null,
    detailsOk: true,
  };
}

function kind(event) {
  switch (event.__typename) {
    case "IssueComment": return "commented";
    case "PullRequestReview": {
      const verb = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", DISMISSED: "had a review dismissed" }[event.state] ?? "reviewed";
      const count = event.comments?.totalCount ?? 0;
      return count ? `${verb}, ${count} inline comment${count === 1 ? "" : "s"}` : verb;
    }
    case "PullRequestCommit": return `commit: ${event.commit.messageHeadline}`;
    case "MergedEvent": return "merged it";
    case "ClosedEvent": return "closed it";
    case "ReopenedEvent": return "reopened it";
    case "ReviewRequestedEvent": return `asked ${reviewerName(event.requestedReviewer)} to review`;
    case "ReadyForReviewEvent": return "marked it ready for review";
    case "HeadRefForcePushedEvent": return "force-pushed";
    case "LabeledEvent": return `added label ${event.label?.name ?? ""}`;
    case "AssignedEvent": return "changed the assignee";
    default: return "updated it";
  }
}
