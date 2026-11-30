// Pure functions: rule matching, protection and ranking. No network, no AI.

export const ACTIONS = ["done", "unsubscribe", "fyi", "important"];
export const FIELDS = ["repo", "type", "reason", "title", "author", "label", "state", "origin"];
export const BUCKETS = ["waiting", "mine", "rest", "hidden"];

const list = (value) => (Array.isArray(value) ? value : [value]);

// `*` is the only wildcard. Matching is linear, so no pattern can hang the panel.
export function glob(pattern, text) {
  const parts = String(pattern).toLowerCase().split("*");
  const value = String(text ?? "").toLowerCase();
  if (parts.length === 1) return parts[0] === value;
  if (!value.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (const part of parts.slice(1, -1)) {
    const found = value.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  const last = parts.at(-1);
  return value.length - last.length >= at && value.endsWith(last);
}

export function validateRule(input) {
  if (!input || typeof input !== "object") throw new Error("A rule must be an object.");
  const name = String(input.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("A rule needs a name.");
  if (!ACTIONS.includes(input.action)) throw new Error(`Action must be one of: ${ACTIONS.join(", ")}.`);
  const when = {};
  for (const [field, value] of Object.entries(input.when ?? {})) {
    if (!FIELDS.includes(field)) throw new Error(`Unknown condition "${field}". Use: ${FIELDS.join(", ")}.`);
    const values = list(value).map((v) => String(v).trim()).filter(Boolean);
    if (!values.length || values.length > 30 || values.some((v) => v.length > 200)) {
      throw new Error(`Condition "${field}" needs 1 to 30 short values.`);
    }
    when[field] = values.length === 1 ? values[0] : values;
  }
  const specific = Object.values(when).flatMap(list).some((v) => v.replaceAll("*", "").length > 0);
  if (!specific) throw new Error("A rule needs at least one specific condition.");
  return { name, when, action: input.action, evenIfHumansComment: input.evenIfHumansComment === true };
}

export function matches(rule, item) {
  return Object.entries(rule.when).every(([field, wanted]) => {
    const actual = field === "label" ? item.labels ?? [] : [item[field]];
    return list(wanted).some((pattern) => actual.some((value) => value != null && glob(pattern, value)));
  });
}

const open = (item) => item.state === "open" || item.state === "draft";
const isCode = (item) => item.type === "PullRequest" || item.type === "Issue";
export const needsFix = (item) =>
  item.ci === "failed" || item.reviewDecision === "CHANGES_REQUESTED" || item.mergeable === "CONFLICTING";

export const byBot = (item) => item.authorBot ?? /\[bot\]$|-bot$/i.test(item.author ?? "");
// A bot's update PR that only names you in its changelog. Nobody waits for you there.
const automatic = (item) => Boolean(item.bump && item.detailsOk && byBot(item) && !item.called);
// You said yourself, with a button, that you do not want updates that come from this origin.
const muted = (item, rule) => Boolean(rule?.mute && rule.when.origin && item.origin && item.bump && item.detailsOk && !item.called
  && (byBot(item) || list(rule.when.author ?? []).some((a) => a.toLowerCase() === item.author?.toLowerCase())));

// Reasons an item may never be cleared by a rule or by AI. Only you can.
export function protection(item, rule = null) {
  const mute = muted(item, rule);
  if (item.review === "direct" && open(item) && !(mute && byBot(item) && item.askedByBot)) return "your review is requested";
  if (item.mine && open(item)) return "it is your open PR";
  if ((item.mentioned || item.reason === "mention") && !mute && !automatic(item)) return "you were mentioned";
  if (item.replied) return "someone replied to you";
  if (item.reason === "assign" && item.state !== "closed" && item.state !== "merged") return "it is assigned to you";
  if (item.reason === "approval_requested") return "a deployment waits for your approval";
  if (item.reason === "security_alert") return "it is a security alert";
  if (item.reason === "invitation") return "it is an invitation";
  return null;
}

// Softer check for rules: a person wrote something, or the details are unknown.
function ruleBlock(rule, item) {
  const hard = protection(item, rule);
  if (hard) return hard;
  if (!isCode(item)) return null;
  if (!item.detailsOk) return "its details could not be loaded";
  if (rule.evenIfHumansComment) return item.reason === "author" && humanText(item) ? "someone replied on something you opened" : null;
  return item.changes.some((c) => c.human && c.text) ? "a person commented since you last looked" : null;
}

const days = (iso, now) => Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000));

export function waitingOn(item, now = Date.now()) {
  return (item.reviewers ?? []).map((r) => ({ name: r.name, days: r.since ? days(r.since, now) : null }));
}

// Your team was asked, or you were, and that is no longer needed. Null: someone may still count on you.
export function offHook(item) {
  if (item.type !== "PullRequest" || item.mine || !item.detailsOk || item.review === "direct" || item.reason === "team_mention") return null;
  if ((item.reason !== "review_requested" && item.review !== "team") || protection(item)) return null;
  if (item.state === "merged") return { what: "merged", who: item.mergedBy ?? null };
  if (item.state === "closed") return { what: "closed", who: null };
  // You reviewed it yourself, so the follow-up may be yours too.
  if (item.myReview) return null;
  if (item.reviewDecision === "APPROVED") return { what: "approved", who: item.approvedBy ?? null };
  if (item.review || (item.reviewers ?? []).some((r) => r.me || r.team)) return null;
  return item.reviewedBy ? { what: "reviewed", who: item.reviewedBy } : { what: "no longer asked", who: null };
}

// Decides the section, the order in it, and says why.
export function classify(item, rules, now = Date.now()) {
  const hit = rules.filter((rule) => matches(rule, item));
  const clearing = hit.find((rule) => rule.action === "done" || rule.action === "unsubscribe");
  const blocked = clearing ? ruleBlock(clearing, item) : null;
  const base = rank(item, now);
  const important = hit.find((rule) => rule.action === "important");
  if (important) {
    return { ...base, bucket: base.bucket === "mine" ? "mine" : "waiting", score: base.score + 100, rule: important, why: `Your rule: ${important.name}` };
  }
  if (clearing && !blocked) return { ...base, bucket: "hidden", rule: clearing, why: `Your rule: ${clearing.name}` };
  if (clearing) return { ...base, rule: clearing, blocked, why: `${base.why} (kept: ${blocked})` };
  const fyi = hit.find((rule) => rule.action === "fyi");
  if (fyi && !protection(item)) return { ...base, bucket: "rest", rule: fyi, why: `Your rule: ${fyi.name}` };
  return base;
}

const humanText = (item) => (item.changes ?? []).some((c) => c.human && c.text);

// Where your own PR stands. "act" = you, "ready" = merge it, "waiting" = others, "draft".
export function lane(item) {
  if (needsFix(item) || humanText(item)) return "act";
  if (item.state === "draft") return "draft";
  if (item.reviewDecision === "APPROVED" && item.ci !== "pending") return "ready";
  return "waiting";
}

function rank(item, now) {
  const age = item.updatedAt ? days(item.updatedAt, now) : 0;
  const fresh = item.changes?.length ?? 0;
  const at = (bucket, score, why, ask = "look") => ({ bucket, score, why, ask, rule: null, blocked: null });

  // Your own delivery. It can usually wait longer than people who wait for you.
  if (item.mine && open(item)) {
    const longest = Math.max(0, ...waitingOn(item, now).map((w) => w.days ?? 0));
    const score = { ready: 60, act: 50, waiting: 20 + Math.min(longest, 20), draft: 5 }[lane(item)];
    return at("mine", score, lane(item), lane(item) === "act" ? "fix" : "look");
  }
  if (offHook(item)) return at("rest", 15, "Off the hook");
  if (item.review === "direct" && open(item)) return at("waiting", 90 + Math.min(age, 9), "Your review is requested", "review");
  const guard = protection(item);
  if (item.replied && !(guard === "you were mentioned" && fresh)) return at("waiting", 70, "Reply to your comment", "answer");
  if (guard === "a deployment waits for your approval") return at("waiting", 95, "Deployment needs your approval", "approve");
  if (guard === "it is a security alert") return at("waiting", 75, "Security alert");
  if (guard === "you were mentioned") return fresh ? at("waiting", 80, "You were mentioned", item.bump && !item.called ? "look" : "answer") : at("rest", 45, "You were mentioned");
  if (guard === "it is assigned to you") return fresh ? at("waiting", 65, "Assigned to you") : at("rest", 40, "Assigned to you");
  if (guard) return at("rest", 35, "Invitation");
  // Someone replied on something you opened, so they probably wait for your answer.
  if (item.reason === "author" && humanText(item)) return at("waiting", 60, "Reply on something you opened", "answer");
  if (item.review === "team" && open(item)) return at("waiting", 40, "Your team's review is requested", "review");
  if (item.reason === "team_mention") return at("rest", 40, "Your team was mentioned");
  if (humanText(item)) return at("rest", 30, "New comments");
  if (item.state === "merged" || item.state === "closed") return at("rest", 20, `Now ${item.state}`);
  return at("rest", 10, fresh ? "Updated" : "No visible change");
}

// The person a tile shows, and since when they wait.
export function person(item, me) {
  const said = item.replied ?? (item.changes ?? []).filter((c) => c.human && c.text).at(-1);
  if (item.review) {
    const asked = (item.reviewers ?? []).find((r) => r.name === me)?.since;
    return { name: item.author, since: asked ?? item.updatedAt };
  }
  return { name: said?.who ?? item.author, since: said?.at ?? item.updatedAt };
}

const STUCK_DAYS = 3;

// Why an open PR of the update bot does not get in by itself. Null: give it time.
export function stuck(pr, now = Date.now()) {
  if (pr.draft) return null;
  if (pr.mergeable === "CONFLICTING") return "conflict";
  if (pr.ci === "failed") return "failed";
  if (pr.reviewDecision === "CHANGES_REQUESTED") return "changes";
  if (pr.ci === "pending" && pr.pushedAt && days(pr.pushedAt, now) >= 1) return "hanging";
  if (days(pr.createdAt, now) < STUCK_DAYS) return null;
  return pr.reviewDecision === "REVIEW_REQUIRED" ? "review" : "old";
}

const FOLDED = { Release: "Releases", CheckSuite: "Workflow runs", WorkflowRun: "Workflow runs", Discussion: "Discussions" };

// Piles for the rest, so many similar things become one thing to click away.
export function groupOf(item) {
  if (item.origin) return { id: `origin ${item.origin}`, icon: "plug", name: `${item.origin.split("/").at(-1)} updates` };
  if (FOLDED[item.type]) return { id: `type ${item.type}`, icon: item.type === "Release" ? "tag" : "gear", name: FOLDED[item.type] };
  const label = item.labels?.[0];
  if (label) return { id: `label ${label}`, icon: /deploy|release/i.test(label) ? "rocket" : "ticket", name: label.replaceAll("-", " ") };
  if (byBot(item) && item.author) return { id: `author ${item.author}`, icon: "gear", name: item.author.replace(/\[bot\]$/, "") };
  if (item.state === "merged") return { id: "merged", icon: "merge", name: "Merged" };
  return { id: `repo ${item.repo}`, icon: "bubble", name: item.repo.split("/")[1] };
}

const escape = (text) => String(text).replaceAll("*", "");

// "Deploy api v1.4.2 to prod" becomes "Deploy api v* to prod".
export function titlePattern(title) {
  return escape(title)
    .replace(/\b[0-9a-f]{7,40}\b/gi, (m) => (/\d/.test(m) ? "*" : m))
    .replace(/\d+(?:[.\-:/]\d+)*/g, "*")
    .replace(/\*(?:[\s.]*\*)+/g, "*")
    .replace(/^(.{180}).+$/s, "$1*");
}

// Ready-made, increasingly broad choices for the Teach menu. No AI involved.
export function candidates(item) {
  const out = [];
  const org = item.repo.split("/")[0];
  const short = item.repo.split("/")[1];
  const pattern = titlePattern(item.title);
  const solid = pattern.replaceAll("*", "").trim().length >= 6;
  const add = (label, when) => out.push({ label, when });
  if (item.origin) add(`Updates from ${item.origin.split("/").at(-1)} in any repo`, { origin: item.origin });
  if (solid) add(`Titles like "${pattern}" in ${short}`, { repo: item.repo, title: pattern });
  // The same message in many repos often differs only by the repo name.
  const wide = pattern.toLowerCase().split(short.toLowerCase()).reduce(
    (out, part) => {
      const text = pattern.slice(out.at, out.at + part.length);
      return { at: out.at + part.length + short.length, text: out.text === null ? text : `${out.text}*${text}` };
    },
    { at: 0, text: null },
  ).text;
  if (wide.replaceAll("*", "").trim().length >= 6) {
    add(`Titles like "${wide}" in any ${org} repo`, { repo: `${org}/*`, title: wide });
  }
  if (byBot(item) && item.author) {
    add(`Anything by ${item.author} in any ${org} repo`, { repo: `${org}/*`, author: item.author });
  }
  for (const label of (item.labels ?? []).slice(0, 3)) {
    add(`${item.type} labelled "${label}" in ${short}`, { repo: item.repo, type: item.type, label });
  }
  if (item.author) add(`Anything by ${item.author} in ${short}`, { repo: item.repo, author: item.author });
  if (item.reason) {
    add(`${item.type} in ${short} with reason "${item.reason}"`, { repo: item.repo, type: item.type, reason: item.reason });
  }
  add(`Everything in ${short}`, { repo: item.repo });
  return out.filter((c, i) => out.findIndex((o) => JSON.stringify(o.when) === JSON.stringify(c.when)) === i);
}

// The "Not interested in" buttons. Only those that would really clear this item.
export function mutes(item) {
  const out = [];
  const add = (id, label, rule) => {
    const full = { name: `No ${label}`, action: "done", evenIfHumansComment: false, ...rule };
    if (classify(item, [full]).bucket === "hidden") out.push({ id, label, rule: full });
  };
  const short = item.repo.split("/")[1];
  if (item.origin) {
    // An author that is not a bot could be a person, so then only updates by that author count.
    const by = byBot(item) || !item.author ? {} : { author: item.author };
    add("origin", `${item.origin.split("/").at(-1)} updates`, { when: { origin: item.origin, ...by }, mute: true, evenIfHumansComment: true });
  } else if (item.bump) {
    const wide = candidates(item).find((c) => c.when.title && c.when.repo.endsWith("/*"));
    if (wide) add("title", "titles like this", { when: wide.when });
  }
  add("repo", `all of ${short}`, { when: { repo: item.repo }, evenIfHumansComment: true });
  return out;
}

// Finds things you keep clearing by hand. Opening one counts as interest.
export function suggestions(log, rules, dismissed = [], minimum = 3) {
  const groups = new Map();
  for (const entry of log) {
    if (entry.by !== "you" || entry.restored || entry.quiet || !entry.item) continue;
    for (const c of candidates(entry.item).filter((c) => c.when.title || c.when.reason || c.when.label || c.when.origin)) {
      const id = JSON.stringify(c.when);
      const group = groups.get(id) ?? { id, ...c, done: 0, unsubscribe: 0, opened: 0, keys: new Set() };
      group[entry.action] += 1;
      if (entry.opened) group.opened += 1;
      group.keys.add(entry.key);
      groups.set(id, group);
    }
  }
  const good = [...groups.values()]
    .filter((g) => g.keys.size >= minimum && g.opened === 0 && !dismissed.includes(g.id))
    .filter((g) => !rules.some((r) => [...g.keys].every((k) => log.some((e) => e.key === k && e.item && matches(r, e.item)))))
    .sort((a, b) => b.keys.size - a.keys.size || Object.keys(b.when).length - Object.keys(a.when).length);
  const used = new Set();
  return good
    .filter((g) => {
      if ([...g.keys].some((k) => used.has(k))) return false;
      g.keys.forEach((k) => used.add(k));
      return true;
    })
    .slice(0, 3)
    .map((g) => ({
      id: g.id,
      label: g.label,
      when: g.when,
      count: g.keys.size,
      action: g.unsubscribe > g.done ? "unsubscribe" : "done",
    }));
}
