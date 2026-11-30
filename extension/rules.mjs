// Pure functions: rule matching, protection and ranking. No network, no AI.

export const ACTIONS = ["done", "unsubscribe", "fyi", "important"];
export const FIELDS = ["repo", "type", "reason", "title", "author", "label", "state"];
export const BUCKETS = ["needs", "mine", "maybe", "fyi", "hidden"];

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

// Reasons an item may never be cleared by a rule or by AI. Only you can.
export function protection(item) {
  if (item.review === "direct" && open(item)) return "your review is requested";
  if (item.mine && open(item)) return "it is your open PR";
  if (item.mentioned || item.reason === "mention") return "you were mentioned";
  if (item.reason === "assign" && item.state !== "closed" && item.state !== "merged") return "it is assigned to you";
  if (item.reason === "approval_requested") return "a deployment waits for your approval";
  if (item.reason === "security_alert") return "it is a security alert";
  if (item.reason === "invitation") return "it is an invitation";
  return null;
}

// Softer check for rules: a person wrote something, or the details are unknown.
function ruleBlock(rule, item) {
  const hard = protection(item);
  if (hard) return hard;
  if (!isCode(item) || rule.evenIfHumansComment) return null;
  if (!item.detailsOk) return "its details could not be loaded";
  return item.changes.some((c) => c.human && c.text) ? "a person commented since you last looked" : null;
}

const days = (iso, now) => Math.max(0, Math.floor((now - Date.parse(iso)) / 86_400_000));

export function waitingOn(item, now = Date.now()) {
  return (item.reviewers ?? []).map((r) => ({ name: r.name, days: r.since ? days(r.since, now) : null }));
}

// Decides the section, the order in it, and says why.
export function classify(item, rules, now = Date.now()) {
  const hit = rules.filter((rule) => matches(rule, item));
  const clearing = hit.find((rule) => rule.action === "done" || rule.action === "unsubscribe");
  const blocked = clearing ? ruleBlock(clearing, item) : null;
  const base = rank(item, now);
  const important = hit.find((rule) => rule.action === "important");
  if (important) {
    return { ...base, bucket: "needs", score: base.score + 100, rule: important, why: `Your rule: ${important.name}` };
  }
  if (clearing && !blocked) return { ...base, bucket: "hidden", rule: clearing, why: `Your rule: ${clearing.name}` };
  if (clearing) return { ...base, rule: clearing, blocked, why: `${base.why} (kept: ${blocked})` };
  const fyi = hit.find((rule) => rule.action === "fyi");
  if (fyi && !protection(item)) return { ...base, bucket: "fyi", rule: fyi, why: `Your rule: ${fyi.name}` };
  return base;
}

function rank(item, now) {
  const age = days(item.updatedAt, now);
  const fresh = item.changes?.length ?? 0;
  const at = (bucket, score, why) => ({ bucket, score, why, rule: null, blocked: null });

  if (item.mine && open(item)) {
    if (needsFix(item)) {
      const what = [
        item.ci === "failed" && "CI failed",
        item.reviewDecision === "CHANGES_REQUESTED" && "changes requested",
        item.mergeable === "CONFLICTING" && "merge conflict",
      ].filter(Boolean);
      return at("needs", 80, `Your PR: ${what.join(", ")}`);
    }
    if (item.changes?.some((c) => c.human && c.text)) return at("needs", 70, "Someone replied on your PR");
    if (item.state === "draft") return at("mine", 10, "Your draft");
    if (item.reviewDecision === "APPROVED" && item.ci !== "pending") return at("mine", 60, "Approved, ready to merge");
    const waiting = waitingOn(item, now);
    if (waiting.length) {
      const longest = Math.max(...waiting.map((w) => w.days ?? 0));
      const names = waiting.map((w) => w.name).join(", ");
      return at("mine", 30 + Math.min(longest, 20), `Waiting for ${names}${longest ? `, ${longest}d` : ""}`);
    }
    return at("mine", 25, item.ci === "pending" ? "CI is running" : "No reviewer requested");
  }
  if (item.review === "direct" && open(item)) {
    return at("needs", 90 + Math.min(age, 9), "Your review is requested");
  }
  const guard = protection(item);
  if (guard === "a deployment waits for your approval") return at("needs", 88, "Deployment needs your approval");
  if (guard === "it is a security alert") return at("needs", 75, "Security alert");
  if (guard === "you were mentioned") return at(fresh ? "needs" : "maybe", fresh ? 78 : 45, "You were mentioned");
  if (guard === "it is assigned to you") return at(fresh ? "needs" : "maybe", fresh ? 65 : 40, "Assigned to you");
  if (guard) return at("maybe", 35, "Invitation");
  if (item.review === "team" && open(item)) return at("maybe", 50, "Your team's review is requested");
  if (item.reason === "team_mention") return at("maybe", 40, "Your team was mentioned");
  if (item.changes?.some((c) => c.human && c.text)) return at("maybe", 35, "New comments");
  if (item.state === "merged" || item.state === "closed") return at("fyi", 20, `Now ${item.state}`);
  if (item.type === "CheckSuite") return at("fyi", 15, "Workflow run");
  if (item.type === "Release") return at("fyi", 12, "New release");
  return at("fyi", 10, fresh ? "Updated" : "No visible change");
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
  if (/\[bot\]$|-bot$/i.test(item.author ?? "")) {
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

// Finds things you keep clearing by hand. Opening one counts as interest.
export function suggestions(log, rules, dismissed = [], minimum = 3) {
  const groups = new Map();
  for (const entry of log) {
    if (entry.by !== "you" || entry.restored || !entry.item) continue;
    for (const c of candidates(entry.item).filter((c) => c.when.title || c.when.reason || c.when.label)) {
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
