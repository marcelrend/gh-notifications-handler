// Finds out which repo or package an update PR brings in. No AI: it reads the title, branch and links.

const STRONG = /\b(bump(s|ed|ing)?|upgrad(e|es|ed|ing)|deps|dependenc(y|ies)|submodules?)\b|\bupdat(e|es|ed|ing)\b.*\b(to|from)\b.*\d/i;
const BOT_WORDS = /\b(sync|roll|pin|update|updates)\b/i;
const BRANCH = /^(dependabot|renovate|bump|deps|update)[/_-]/i;
const NOT_A_NAME = new Set(["version", "versions", "dependency", "dependencies", "deps", "package", "packages", "all", "release", "the", "minor", "major", "patch", "submodule", "submodules"]);
const NOT_AN_OWNER = new Set(["orgs", "users", "settings", "apps", "topics", "marketplace", "user-attachments", "sponsors", "features", "about", "login", "search", "notifications", "renovatebot", "dependabot"]);
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const shortName = (repo) => repo.split("/").at(-1);

export function isBump({ title = "", branch = "", bot = false }) {
  return STRONG.test(title) || BRANCH.test(branch ?? "") || (bot && BOT_WORDS.test(title));
}

// Other repos on the same server that the description links to.
function linked(body, host, own) {
  const found = new Map();
  const add = (owner, name) => {
    const repo = `${owner}/${name.replace(/\.git$/i, "").replace(/\.+$/, "")}`;
    if (NOT_AN_OWNER.has(owner.toLowerCase()) || repo.toLowerCase() === own.toLowerCase() || repo.endsWith("/")) return;
    if (!found.has(repo.toLowerCase())) found.set(repo.toLowerCase(), repo);
  };
  if (host) for (const m of body.matchAll(new RegExp(`https://${escaped(host)}/([\\w.-]+)/([\\w.-]+)`, "gi"))) add(m[1], m[2]);
  for (const m of body.matchAll(/(?:^|[\s(,])([\w.-]+)\/([\w.-]+)(?:#\d+|@[0-9a-f]{7,40})\b/gi)) add(m[1], m[2]);
  return [...found.values()];
}

const named = (title, name) => new RegExp(`(^|[^\\w-])${escaped(name)}(?![\\w-])`, "i").test(title);

export function findOrigin({ title = "", body = "", host = "", repo, branch = "", bot = false }) {
  if (!isBump({ title, branch, bot })) return null;
  const text = String(body ?? "").slice(0, 20_000);
  const repos = linked(text, host, repo);

  const inTitle = repos.filter((r) => named(title, r) || named(title, shortName(r)));
  if (inTitle.length === 1) return inTitle[0];
  // One PR that updates several things has no single origin.
  if (inTitle.length > 1) return null;

  const first = host && new RegExp(`^bumps? \\[[^\\]]*\\]\\(https://${escaped(host)}/([\\w.-]+/[\\w.-]+)`, "im").exec(text)?.[1];
  if (first && first.toLowerCase() !== repo.toLowerCase()) return first;

  // No link, but the title says it: "Bump ui-kit from 1.0 to 2.0".
  const name = /\b(?:bump|upgrade|update)s?\s+(?:(?:dependency|submodule|package|action)\s+)?[`"']?(@?[\w./-]*\w)[`"']?(?=(\s+(?:from|to)\s)|\s*$|\s)/i.exec(title);
  if (name && !NOT_A_NAME.has(name[1].toLowerCase()) && !/^v?\d/.test(name[1]) && (name[2] || /[-/@.]/.test(name[1]))) {
    return shortName(name[1]).toLowerCase() === shortName(repo).toLowerCase() ? null : name[1];
  }
  return repos.length === 1 ? repos[0] : null;
}
