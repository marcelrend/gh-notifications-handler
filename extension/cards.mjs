// The dataset between AI and page. Whatever AI returns is checked and cut to these sizes here,
// so the page can never become a wall of text.

export const ASKS = ["review", "answer", "approve", "fix", "look"];
export const CHANGE_KINDS = ["new", "changed", "gone", "fixed"];
export const VERDICTS = ["fix", "reply", "discuss"];
export const LIMITS = { headline: 44, change: 42, changes: 3, doubt: 60, doubts: 2, gist: 52, reply: 600, remarks: 20, edits: 8, ruleName: 36 };

export function short(value, limit) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
const array = (value, limit) => (Array.isArray(value) ? value.slice(0, limit) : []);
const long = (value, limit) => String(value ?? "").trim().slice(0, limit);

export function cleanCard(raw) {
  if (!raw || typeof raw !== "object") return null;
  const headline = short(raw.headline, LIMITS.headline);
  if (!headline) return null;
  return {
    headline,
    ask: pick(raw.ask, ASKS, null),
    size: pick(Number(raw.size), [1, 2, 3], null),
    changes: array(raw.changes, LIMITS.changes)
      .map((c) => ({ kind: pick(c?.kind, CHANGE_KINDS, "changed"), text: short(c?.text, LIMITS.change) }))
      .filter((c) => c.text),
    doubts: array(raw.doubts, LIMITS.doubts).map((d) => short(d, LIMITS.doubt)).filter(Boolean),
    reply: long(raw.reply, LIMITS.reply),
  };
}

// Edits are only accepted for relative paths inside the repo.
export function safePath(value) {
  const file = String(value ?? "").replaceAll("\\", "/");
  const parts = file.split("/");
  const bad = !file || file.startsWith("/") || /^[a-z]:/i.test(file) || /[\0\n]/.test(file);
  return bad || parts.some((p) => p === ".." || p === "." || p === "" || p.toLowerCase() === ".git") ? null : file;
}

export function cleanEdits(raw) {
  return array(raw, LIMITS.edits)
    .map((e) => ({ file: safePath(e?.file), find: String(e?.find ?? ""), replace: String(e?.replace ?? "") }))
    .filter((e) => e.file && e.find && e.find !== e.replace && e.find.length + e.replace.length < 20_000);
}

export function cleanRemarks(raw, known) {
  const byId = new Map(known.map((k) => [k.id, k]));
  const out = [];
  for (const r of array(raw, LIMITS.remarks)) {
    const source = byId.get(String(r?.id));
    if (!source || out.some((o) => o.id === source.id)) continue;
    const edits = cleanEdits(r.edits);
    const verdict = pick(r.verdict, VERDICTS, "discuss");
    out.push({
      id: source.id, who: source.who, url: source.url, path: source.path ?? null,
      gist: short(r.gist, LIMITS.gist) || short(source.text, LIMITS.gist),
      verdict: verdict === "fix" && !edits.length ? "discuss" : verdict,
      reply: long(r.reply, LIMITS.reply), edits: verdict === "fix" ? edits : [],
    });
  }
  // A remark AI forgot must stay visible.
  for (const k of known) {
    if (!out.some((o) => o.id === k.id)) {
      out.push({ id: k.id, who: k.who, url: k.url, path: k.path ?? null, gist: short(k.text, LIMITS.gist), verdict: "discuss", reply: "", edits: [] });
    }
  }
  return out;
}

// Finds the JSON answer in what an AI program printed.
export function parseAnswer(text) {
  const marked = [...String(text).matchAll(/<result>([\s\S]*?)<\/result>/g)].at(-1)?.[1];
  const source = (marked ?? text).replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "");
  const from = source.indexOf("{");
  const to = source.lastIndexOf("}");
  if (from < 0 || to < from) throw new Error("AI gave no usable answer.");
  try {
    return JSON.parse(source.slice(from, to + 1));
  } catch {
    throw new Error("AI gave a damaged answer.");
  }
}
