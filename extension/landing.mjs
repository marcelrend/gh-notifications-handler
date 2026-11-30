// Where a change of yours landed: the update PRs in other repos that bring it in. No network, no AI.
import { findOrigin, isBump } from "./origin.mjs";

const DAY = 86_400_000;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

// "ui-kit", "@acme/ui-kit" or "acme/ui-kit" can all mean the repo acme/ui-kit.
function comesFrom(origin, repo, target) {
  if (!origin) return false;
  const [owner, name] = repo.split("/");
  if (same(origin, repo) || same(origin, `@${repo}`)) return true;
  return same(origin, name) && same(target.split("/")[0], owner);
}

// Does this update PR bring in your change? Yes when it names your PR, or when it was opened after you merged.
export function brings(pr, update, host) {
  if (same(update.repo, pr.repo) || !isBump(update)) return false;
  if (update.named) return true;
  return comesFrom(findOrigin({ ...update, host }), pr.repo, update.repo) && Date.parse(update.createdAt) >= Date.parse(pr.mergedAt);
}

const ORDER = ["in", "open", "failed", "closed"];

// One square per repo. A repo can have several update PRs, for example when a newer one replaced the first.
export function squares(updates) {
  const repos = new Map();
  for (const u of updates) repos.set(u.repo, [...(repos.get(u.repo) ?? []), u]);
  return [...repos].map(([repo, list]) => {
    const newest = (found) => found.sort((a, b) => b.number - a.number)[0];
    const merged = newest(list.filter((u) => u.state === "MERGED"));
    const open = newest(list.filter((u) => u.state === "OPEN"));
    const pick = merged ?? open ?? newest(list);
    const state = merged ? "in" : !open ? "closed" : open.ci === "failed" || open.mergeable === "CONFLICTING" ? "failed" : "open";
    return { repo, state, url: pick.url, title: pick.title, at: pick.mergedAt ?? pick.createdAt };
  }).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.repo.localeCompare(b.repo));
}

// Landed everywhere: still shown for a day, so you see that it is done.
export function finished(list, now = Date.now()) {
  return list.every((s) => s.state === "in" || s.state === "closed") && list.every((s) => now - Date.parse(s.at) > DAY);
}
