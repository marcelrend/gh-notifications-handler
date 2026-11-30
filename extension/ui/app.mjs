// The page. It draws the dataset and nothing else. Text is only ever inserted as text, never as HTML.
const secret = document.querySelector('meta[name="inbox-secret"]').content;
const $ = (id) => document.getElementById(id);
const main = $("main");
const sheet = $("sheet");

let state = null;
let view = "board";
let shown = "";
let open = null; // what the sheet shows: { kind, key }
let toastTimer = null;
const unfolded = new Set();
const drafts = new Map();

const ICONS = {
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  bubble: "M4 5h16v11H9l-5 4z", check: "M4 12l5 5L20 6", x: "M6 6l12 12 M18 6L6 18", wrench: "M14 6a4 4 0 0 0 5 5l-9 9-4-4 9-9z M14 6l4-3",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4z M10 21h4", rocket: "M5 15c0-7 5-12 14-12 0 9-5 14-12 14z M5 15l-2 6 6-2", ticket: "M3 7h18v4a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4z",
  tag: "M3 12V4h8l10 10-8 8z M7.5 8h.01", gear: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2",
  merge: "M7 8v8 M7 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M7 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M7 8c0 5 8 2 8 6 M17 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  refresh: "M20 11a8 8 0 1 0-2 6 M20 5v6h-6", spark: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z", board: "M3 4h8v8H3z M13 4h8v5h-8z M13 11h8v9h-8z M3 14h8v6H3z",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2", plus: "M12 5v14 M5 12h14", swap: "M4 8h14l-4-4 M20 16H6l4 4", minus: "M5 12h14", pen: "M4 20l1-5L16 4l4 4L9 19z",
  warn: "M12 3l10 18H2z M12 10v5 M12 18h.01", out: "M14 4h6v6 M20 4L10 14 M18 14v6H4V6h6", question: "M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2 M12 18h.01",
  plug: "M12 3v12 M7 10l5 5 5-5 M4 20h16", mute: "M6 16V11a6 6 0 0 1 9-5 M18 11v5l2 2H8 M10 21h4 M3 3l18 18",
  robot: "M5 9h14v10H5z M12 9V5 M9 14h.01 M15 14h.01 M2 13v3 M22 13v3",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1 1 M18 18l1 1 M5 19l1-1 M18 6l1-1", wind: "M3 9h11a3 3 0 1 0-3-3 M3 14h15a3 3 0 1 1-3 3 M3 19h6",
  flag: "M5 21V4h13l-3 4 3 4H5", copy: "M9 9h11v11H9z M5 15H4V4h11v1",
};
const ASK = { review: ["eye", "Review"], answer: ["bubble", "Answer"], approve: ["check", "Approve"], fix: ["wrench", "Fix"], look: ["bell", "Look"] };
const CHANGE = { new: "plus", changed: "swap", gone: "minus", fixed: "check" };
const VERDICT = { fix: ["wrench", "Fix is ready"], reply: ["bubble", "Reply is ready"], discuss: ["question", "You decide"] };

// ---- small helpers -----------------------------------------------------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name in node) node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const part of (ICONS[name] ?? ICONS.bell).split(/ (?=M)/)) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", part);
    svg.append(path);
  }
  return svg;
}

function avatar(name, small = false) {
  const label = String(name ?? "?");
  const node = el("span", { className: small ? "avatar small" : "avatar", title: label }, label.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase() || "?");
  node.style.setProperty("--hue", [...label].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 7));
  return node;
}

function ring(person) {
  const node = el("span", { className: "ring" }, avatar(person.name));
  // Full after three days.
  node.style.setProperty("--part", Math.min(100, Math.round((hours(person.since) / 72) * 100)));
  return node;
}

const hours = (at) => Math.max(0, (Date.now() - Date.parse(at)) / 3_600_000) || 0;
const ago = (at) => (hours(at) < 1 ? "now" : hours(at) < 24 ? `${Math.round(hours(at))}h` : `${Math.round(hours(at) / 24)}d`);
const size = (n) => n && el("span", { className: "size", role: "img", "aria-label": `Effort ${n} of 3`, title: ["", "Two minutes", "Ten minutes", "Longer"][n] },
  ...[1, 2, 3].map((i) => el("i", { className: i <= n ? "on" : "" })));
const iconButton = (name, label, onclick, extra = {}) => el("button", { className: "icon-button", "aria-label": label, title: label, onclick, ...extra }, icon(name));
const web = (url) => (/^https:\/\//.test(url ?? "") ? url : null);
const lastSaid = (item) => item.replied ?? item.changes.filter((c) => c.human && c.text).at(-1);
// A reply only makes sense when a person said something.
const askOf = (item) => (item.card?.ask === "answer" && item.ask !== "answer" && !lastSaid(item) ? item.ask : item.card?.ask ?? item.ask);
const headline = (item) => item.card?.headline ?? item.title;

function link(item, text, primary, url = item.url) {
  return web(url) && el("a", {
    className: primary ? "button main" : "button", href: url, target: "_blank", rel: "noreferrer noopener",
    onclick: () => void command("open", { key: item.key }).catch(() => {}),
  }, icon("out"), text);
}

async function call(path, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "x-inbox-secret": secret, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json();
  // The server was restarted: get the new page.
  if (response.status === 403) location.reload();
  if (!response.ok) throw new Error(json.error);
  return json;
}
const command = (name, input = {}) => call("/command", { name, ...input });

// Runs one action. Says something only when there is something to say.
async function act(work, done = "", undo = null) {
  try {
    const result = await work();
    await load(true);
    if (result?.ok === false) toast(result.reason);
    else if (done) toast(done, undo ? () => undo(result) : null);
    return result;
  } catch (error) {
    await load(true);
    toast(error.message);
    return { ok: false };
  }
}

function toast(text, undo = null) {
  clearTimeout(toastTimer);
  const box = $("toast");
  box.replaceChildren(text, ...(undo ? [el("button", { onclick: () => { box.hidden = true; undo(); } }, "Undo")] : []));
  // An open dialog covers the page, so the message has to live inside it.
  (sheet.open ? sheet : document.body).append(box);
  box.hidden = false;
  toastTimer = setTimeout(() => (box.hidden = true), undo ? 8000 : 5000);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    window.prompt("Copy this text", text);
  }
}

// ---- loading -----------------------------------------------------------

async function load(force = false) {
  try {
    state = await call("/state");
  } catch (error) {
    $("error").hidden = false;
    $("error").textContent = error.message;
    return;
  }
  const text = JSON.stringify(state);
  if (!force && text === shown) return;
  shown = text;
  const typing = document.activeElement?.matches("input:not([type=checkbox]), textarea");
  // Never redraw what you are filling in.
  if (view !== "settings" && !(typing && main.contains(document.activeElement))) draw();
  if (sheet.open && !(typing && sheet.contains(document.activeElement))) drawSheet();
  drawWork();
}

function drawWork() {
  const { active, failed } = state.jobs;
  const label = { prepare: "Preparing", remarks: "Checking remarks", learn: "Learning" }[active[0]?.kind];
  $("work").replaceChildren(...(label ? [el("span", { className: "pulse" }), label] : state.demo ? ["Pretend data"] : []));
  const problem = state.error ?? failed[0] ?? state.notifyError;
  $("error").hidden = !problem;
  $("error").textContent = problem ?? "";
  document.title = waitingNow().length ? `(${waitingNow().length}) Inbox` : "Inbox";
}

function draw() {
  const scroll = window.scrollY;
  const focus = main.contains(document.activeElement) ? document.activeElement.closest("[data-key]")?.dataset.key : null;
  for (const b of document.querySelectorAll("#nav button")) b.setAttribute("aria-pressed", String(b.dataset.view === view));
  main.replaceChildren(...{ board: drawBoard, rules: drawRules, log: drawLog, settings: drawSettings }[view]().filter(Boolean));
  if (focus) main.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  window.scrollTo(0, scroll);
}

const title = (name, n = 0) => el("h2", {}, name, n > 0 && el("span", { className: "n" }, String(n)));

// ---- board -------------------------------------------------------------

function drawBoard() {
  if (state.away) return drawAway();
  const { waiting, mine, rest, hidden, landings } = state;
  return [
    title("Waiting for you", waitingNow().length),
    waiting.length ? el("div", { className: "tiles" }, ...waiting.map(drawTile)) : el("div", { className: "calm" }, icon("check"), "Nobody is waiting."),
    mine.length > 0 && title("Your delivery", mine.length),
    mine.length > 0 && el("div", { className: "tracks" }, drawNames(), ...mine.map(drawTrack)),
    landings.length > 0 && title("Where it landed"),
    landings.length > 0 && el("div", { className: "tracks" }, ...landings.map(drawLanding)),
    state.stuck.length > 0 && title("Stuck updates", state.stuck.length),
    state.stuck.length > 0 && el("div", { className: "piles" }, ...drawStuck()),
    (rest.length > 0 || hidden.length > 0 || state.skipped > 0 || ideas() > 0) && title("The rest", rest.length),
    el("div", { className: "piles" }, ...drawPiles()),
  ];
}

const waitingNow = () => state.waiting.filter((i) => !i.parked);
const preparing = (item) => state.jobs.active.some((j) => j.kind === "prepare") && !item.card && item.number;

function drawTile(item) {
  const [name, label] = ASK[askOf(item)] ?? ASK.look;
  return el("button", {
    className: `tile${preparing(item) ? " preparing" : ""}${item.parked ? " parked" : ""}`, "data-key": item.key, onclick: () => show("item", item.key),
    "aria-label": `${label}: ${headline(item)}, ${item.person.name ?? ""} waits ${ago(item.person.since)}`,
  },
  el("span", { className: "top" }, ring(item.person), icon(name)),
  el("span", { className: "head" }, headline(item)),
  el("span", { className: "foot" }, `${item.repo.split("/")[1]} · ${ago(item.person.since)}`, item.card?.doubts.length > 0 && icon("warn"), aiMark(item), dots(item), size(item.card?.size)));
}

// Your own earlier remarks: solved, the code there changed, or untouched.
function dots(item) {
  const r = item.look?.remarks;
  if (!r || r.done + r.moved + r.open === 0) return null;
  const words = `Your remarks: ${[[r.done, "resolved"], [r.moved, "with new code"], [r.open, "open"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(", ")}`;
  const list = [...Array(r.done).fill("done"), ...Array(r.moved).fill("moved"), ...Array(r.open).fill("open")];
  return el("span", { className: "dots", title: words, role: "img", "aria-label": words }, ...list.slice(0, 8).map((c) => el("i", { className: c })));
}

// What is new since you reviewed it.
function lookChip(item) {
  const l = item.look;
  if (!l) return null;
  const r = l.remarks;
  const total = r.done + r.moved + r.open;
  const files = l.files === 0 ? "Nothing new since your review" : l.files === null ? null : `${l.files}${l.partial ? "+" : ""} file${l.files === 1 ? "" : "s"} changed since your review`;
  return el("ul", { className: "chips" },
    files && el("li", { className: l.files ? "changed" : "", title: l.names.join("\n") }, icon("eye"), el("span", {}, files)),
    total > 0 && el("li", {}, dots(item), el("span", {}, r.done === total ? "All your remarks resolved" : `${r.done} of your ${total} remark${total === 1 ? "" : "s"} resolved${r.moved ? `, ${r.moved} with new code` : ""}`)));
}

// ---- where your merged change landed -----------------------------------

const LAND = { in: ["check", "in"], open: ["clock", "open"], failed: ["warn", "stuck"], closed: ["minus", "closed"] };

function drawLanding(l) {
  const count = (s) => l.squares.filter((q) => q.state === s).length;
  const done = count("in");
  const all = l.squares.length - count("closed");
  const words = count("failed") ? `${count("failed")} stuck` : done === all ? "Everywhere" : `${all - done} to go`;
  return el("button", { className: "track land", "data-key": `land ${l.key}`, onclick: () => show("landing", l.key) },
    el("span", { className: "head" }, el("span", {}, l.title), el("span", { className: `say ${count("failed") ? "bad" : done === all ? "done" : "now"}` }, words)),
    el("span", { className: "squares", role: "img", "aria-label": l.squares.map((q) => `${q.repo}: ${LAND[q.state][1]}`).join(", ") },
      ...l.squares.slice(0, 60).map((q) => el("i", { className: q.state, title: `${q.repo.split("/")[1]}: ${LAND[q.state][1]}` }))),
    el("span", { className: "who" }, `${done}/${all}`));
}

function landingSheet(key) {
  const l = state.landings.find((x) => x.key === key);
  if (!l) return null;
  const example = [...state.waiting, ...state.rest].find((i) => i.origin && i.mutes.some((m) => m.id === "origin") && (i.origin === l.repo || l.repo.endsWith(`/${i.origin}`)));
  return [top(icon("plug"), el("strong", {}, l.title)),
    el("ul", { className: "orig lands" }, ...[...l.squares].sort((a, b) => Object.keys(LAND).indexOf(b.state) - Object.keys(LAND).indexOf(a.state)).map((q) => el("li", {},
      el("i", { className: `square ${q.state}` }),
      web(q.url) ? el("a", { href: q.url, target: "_blank", rel: "noreferrer noopener", title: q.title }, q.repo.split("/")[1]) : q.repo,
      el("span", { className: "age" }, LAND[q.state][1])))),
    el("div", { className: "buttons" }, link(l, "My PR", false), el("button", { className: "button quiet", onclick: () => act(() => command("hideLanding", { key })) }, icon("x"), "Hide")),
    example && neverRow(example, example.mutes.filter((m) => m.id === "origin"), (work) => work())];
}

// ---- back from holiday -------------------------------------------------

const over = (i) => Boolean(i.off) || i.state === "merged" || i.state === "closed";
const awayLists = () => {
  const all = [...state.waiting.filter((i) => !i.parked), ...state.rest];
  return {
    waits: waitingNow().filter((i) => !over(i)),
    settled: all.filter(over),
    // Only what is fully known may go in one click.
    updates: state.rest.filter((i) => !over(i)),
  };
};
const loose = (items) => items.filter((i) => !i.protected && i.known);

function drawAway() {
  const { waits, settled, updates } = awayLists();
  const mine = state.mine.filter((i) => i.lane === "act" || i.lane === "ready");
  const days = Math.max(1, Math.floor((Date.now() - Date.parse(state.away.from)) / 86_400_000));
  const card = (name, tone, picture, n, open, clear) => n > 0 && el("div", { className: `pack ${tone}` },
    el("button", { onclick: open }, icon(picture), el("b", {}, String(n)), el("span", {}, name)),
    clear?.length > 0 && el("button", { className: "clear", onclick: () => clearMany(clear) }, icon("x"), `Clear ${clear.length}`));
  return [
    el("h2", { className: "welcome" }, icon("sun"), "Welcome back", el("span", { className: "n" }, `${days} day${days === 1 ? "" : "s"}`)),
    el("div", { className: "packs" },
      card("Still waits for you", "wait", "bell", waits.length, () => show("item", waits[0].key)),
      card("Your own PRs", "own", "merge", mine.length, () => show("item", mine[0].key)),
      card("Settled without you", "ok", "check", settled.length, () => show("settled", ""), loose(settled)),
      card("Only updates", "", "wind", updates.length, () => show("updates", ""), loose(updates)),
      card("Cleared by your rules", "", "flag", state.away.gone, () => { view = "log"; draw(); })),
    el("div", { className: "buttons" }, el("button", { className: "button main", onclick: () => act(() => command("back")) }, icon("board"), "To the board")),
  ];
}

const settledSheet = () => listSheet(awayLists().settled, "Settled without you", "check");
const updatesSheet = () => listSheet(awayLists().updates, "Only updates", "wind");

// In small steps, so a long list does not run into a time limit. It is not a lesson for AI.
async function clearMany(items) {
  const ids = [];
  let reason = null;
  for (let n = 0; n < items.length; n += 20) {
    toast(`Clearing ${Math.min(n + 20, items.length)} of ${items.length}`);
    const result = await act(() => command("skip", { keys: items.slice(n, n + 20).map((i) => i.key), quiet: true }));
    ids.push(...(result?.ids ?? []));
    reason ??= result?.reason ?? null;
    if (!result?.ids) break;
  }
  const kept = items.length - ids.length;
  if (!ids.length) return toast(reason ?? "Nothing was cleared.");
  toast(kept ? `${ids.length} gone, ${kept} kept` : `${ids.length} gone`, async () => {
    for (let n = 0; n < ids.length; n += 20) await act(() => command("undo", { ids: ids.slice(n, n + 20) }));
  });
}

// What the AI reviewer found: [state, words]. Null when you did not set one.
function aiState(item) {
  const ai = item.aiReview;
  if (!ai) return null;
  if (ai.open) return ["bad", `AI review: ${ai.open}${ai.partial ? "+" : ""} open`];
  if (!ai.ran) return ["", "AI review has not run"];
  if (ai.partial) return ["now", "AI review: too long to check"];
  return ["done", ai.total ? "AI review: all resolved" : "AI review: no remarks"];
}

function aiMark(item) {
  const ai = aiState(item);
  return ai && el("span", { className: `ai ${ai[0]}`, title: ai[1], role: "img", "aria-label": ai[1] }, icon("robot"), item.aiReview.open ? String(item.aiReview.open) : ai[0] === "done" ? icon("check") : "");
}

// The stops a PR passes: [name, picture, state, words].
function stops(item) {
  const draft = item.lane === "draft";
  const ai = aiState(item);
  const checks = { failed: ["bad", "Checks failed"], pending: ["now", "Checks are running"] }[item.ci] ?? ["done", "Checks passed"];
  const who = item.waiting.map((w) => `${w.name}${w.days ? ` ${w.days}d` : ""}`).join(", ");
  const review = item.reviewDecision === "CHANGES_REQUESTED" ? ["bad", "Changes requested"] : item.feedback ? ["bad", "New comments"]
    : item.reviewDecision === "APPROVED" ? ["done", "Approved"] : ["now", who ? `Waits for ${who}` : "Waits for review"];
  const merge = item.mergeable === "CONFLICTING" ? ["bad", "Merge conflict"] : item.lane === "ready" ? ["now", "Ready to merge"] : ["", "Not yet"];
  const list = [["Checks", "gear", ...checks], hasAi() && ["AI review", "robot", ...(ai ?? ["", "Unknown"])], ["Review", "eye", ...review], ["Merge", "merge", ...merge]].filter(Boolean);
  // A draft waits for you only, so problems are shown but nothing is asked of others.
  return draft ? list.map(([name, picture, now, words]) => [name, picture, name === "Review" && now === "now" ? "" : now, words]) : list;
}
const hasAi = () => state.mine.some((i) => i.aiReview);

// The one thing to know about this PR.
function status(item) {
  const list = stops(item);
  const problem = list.find((s) => s[2] === "bad");
  if (problem) return problem.slice(2);
  if (item.lane === "draft") return ["", "Draft"];
  return (list.find((s) => s[2] === "now") ?? list.find((s) => s[2] === "") ?? list.at(-1)).slice(2);
}

function line(list, draw) {
  const node = el("span", { className: "line" }, ...list.map(draw));
  node.style.setProperty("--n", list.length);
  return node;
}

const drawNames = () => el("div", { className: "track names", "aria-hidden": "true" }, el("span", {}), line(stops(state.mine[0]), ([name]) => el("span", {}, name)), el("span", {}));

function drawTrack(item) {
  const list = stops(item);
  const [tone, words] = status(item);
  const bar = line(list, ([name, picture, now, text]) => el("span", { className: `stop ${now}`, title: `${name}: ${text}` },
    name === "AI review" && now === "bad" ? String(item.aiReview.open) : icon(now === "done" ? "check" : now === "bad" ? "warn" : picture)));
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", list.map(([name, , , text]) => `${name}: ${text}`).join(", "));
  return el("button", { className: "track", "data-key": item.key, onclick: () => show("item", item.key) },
    el("span", { className: "head" }, el("span", {}, headline(item)), el("span", { className: `say ${words === "Ready to merge" ? "done" : tone}` }, words)),
    bar, el("span", { className: "who" }, ...blockers(item)));
}

const STUCK = { conflict: ["merge", "Merge conflict"], failed: ["warn", "Checks failed"], changes: ["pen", "Changes requested"], hanging: ["gear", "Checks hang"], review: ["eye", "Waits for review"], old: ["clock", "Not merged"] };

function drawStuck() {
  return Object.keys(STUCK).map((why) => [why, state.stuck.filter((p) => p.why === why)]).filter(([, list]) => list.length).map(([why, list]) =>
    el("span", { className: "pile" }, el("button", { onclick: () => show("stuck", why) }, icon(STUCK[why][0]), STUCK[why][1], el("b", {}, String(list.length)))));
}

function stuckSheet(why) {
  const list = state.stuck.filter((p) => p.why === why);
  if (!list.length) return null;
  return [top(icon(STUCK[why][0]), el("strong", {}, STUCK[why][1])),
    el("ul", { className: "orig" }, ...list.map((p) => el("li", {},
      el("span", { className: "fact" }, p.repo.split("/")[1]),
      web(p.url) ? el("a", { href: p.url, target: "_blank", rel: "noreferrer noopener", title: p.title }, p.title) : p.title,
      el("span", { className: "age" }, ago(p.createdAt)),
      iconButton("x", `Hide ${p.title} until something changes`, () => act(() => command("ignoreStuck", { keys: [p.key] }))))))];
}

function blockers(item) {
  if (item.lane === "act") {
    const n = item.remarks?.filter((r) => !r.used).length;
    return [el("span", { className: "badge" }, icon("wrench"), n ? String(n) : "")];
  }
  if (item.lane === "ready") return [el("span", { className: "badge ok" }, icon("check"))];
  return item.waiting.slice(0, 2).flatMap((w) => [avatar(w.name, true), w.days ? `${w.days}d` : ""]);
}

const ideas = () => state.proposals.length + state.suggestions.length;

function piles(items) {
  const map = new Map();
  for (const item of items) {
    if (!map.has(item.group.id)) map.set(item.group.id, { ...item.group, items: [] });
    map.get(item.group.id).items.push(item);
  }
  return [...map.values()].sort((a, b) => b.items.length - a.items.length);
}

function drawPiles() {
  const out = piles(state.rest).map((pile) => {
    const loose = pile.items.filter((i) => !i.protected);
    return el("span", { className: pile.id === "off" ? "pile off" : "pile" },
      el("button", { onclick: () => show("pile", pile.id) }, icon(pile.icon), pile.name, pile.items.length > 1 && el("b", {}, String(pile.items.length))),
      loose.length > 0 && el("button", { className: "x", "aria-label": pile.id === "off" ? `Clear ${pile.name}` : `Don't care about ${pile.name}`, title: pile.id === "off" ? "Clear" : "Don't care", onclick: () => skip(loose) }, icon("x")));
  });
  if (state.hidden.length) {
    out.push(el("span", { className: "pile" },
      el("button", { onclick: () => show("hidden", "") }, icon("flag"), "By your rules", el("b", {}, String(state.hidden.length))),
      el("button", { className: "x", "aria-label": "Clear what your rules match", title: "Clear", onclick: clearHidden }, icon("x"))));
  }
  if (ideas()) out.push(el("button", { className: "spark", onclick: () => show("ideas", "") }, icon("spark"), `${ideas()} idea${ideas() === 1 ? "" : "s"}`));
  if (state.skipped) {
    const busy = state.jobs.active.some((j) => j.kind === "learn");
    out.push(el("button", { className: "spark", disabled: busy, title: "AI looks for patterns in what you clicked away", onclick: learn }, icon("spark"), busy ? "Learning" : `Learn from ${state.skipped}`));
  }
  return out;
}

const undoSkip = (result) => act(() => command("undo", { ids: result.ids }));
const skip = (items) => act(() => command("skip", { keys: items.map((i) => i.key) }), items.length > 1 ? `${items.length} gone` : "Gone", undoSkip);

async function learn() {
  const started = act(() => command("learn"));
  setTimeout(() => load(), 300);
  const result = await started;
  if (result?.added) show("ideas", "");
}

const clearHidden = () => act(async () => {
  for (const item of state.hidden.filter((i) => i.hasThread)) await command("act", { key: item.key, action: item.rule.action });
}, "Cleared");

// ---- sheet: one thing at a time ----------------------------------------

function show(kind, key) {
  open = { kind, key };
  unfolded.clear();
  drawSheet();
  if (open && !sheet.open) sheet.showModal();
}

function drawSheet() {
  const body = open && { item: itemSheet, pile: pileSheet, hidden: hiddenSheet, ideas: ideasSheet, stuck: stuckSheet, landing: landingSheet, settled: settledSheet, updates: updatesSheet }[open.kind](open.key);
  if (body) {
    const box = $("toast");
    sheet.replaceChildren(el("div", { className: "sheet" }, ...body.filter(Boolean)), box.hidden ? "" : box);
    if (box.hidden) document.body.append(box);
  } else {
    open = null;
    sheet.close();
  }
}

const top = (...left) => el("div", { className: "sheet-top" }, ...left, iconButton("x", "Close", () => sheet.close(), { className: "icon-button close" }));

function itemSheet(key) {
  const item = [...state.waiting, ...state.mine, ...state.rest].find((i) => i.key === key);
  if (!item) return null;
  return item.mine ? mineSheet(item) : otherSheet(item);
}

function otherSheet(item) {
  const card = item.card;
  const ask = askOf(item);
  const said = lastSaid(item);
  return [
    top(ring(item.person), el("span", {}, `${item.person.name ?? ""} · ${ago(item.person.since)}`), size(card?.size)),
    el("h3", {}, headline(item)),
    lookChip(item),
    aiChip(item),
    card && el("ul", { className: "chips" },
      ...card.doubts.map((d) => el("li", { className: "doubt" }, icon("warn"), el("span", {}, d))),
      ...card.changes.map((c) => el("li", { className: c.kind }, icon(CHANGE[c.kind]), el("span", {}, c.text)))),
    !card && said && el("ul", { className: "chips" }, el("li", {}, icon("bubble"), el("span", {}, said.text.slice(0, 140)))),
    ask === "answer" && replyBox(item.key, card?.reply ?? ""),
    el("div", { className: "buttons" },
      ask === "answer" ? copyAndOpen(item, () => drafts.get(item.key) ?? card?.reply ?? "", item.url) : item.look?.url ? link(item, "What's new", true, item.look.url) : link(item, ASK[ask]?.[1] ?? "Open", true),
      item.look?.url && ask !== "answer" && link(item, "Open", false),
      item.look?.url && ask === "answer" && link(item, "What's new", false, item.look.url),
      (item.hasThread || item.pinned || item.review === "team") && el("button", { className: "button", onclick: () => finish(item) }, icon("check"), "Done"),
      !item.protected && el("button", { className: "button quiet", title: "Don't care", "aria-label": "Don't care", onclick: () => next(item, () => skip([item])) }, icon("x"))),
    neverRow(item, item.mutes, (work) => next(item, work)),
  ];
}

// "Not interested in": one click makes a rule, and Undo takes it back.
function neverRow(item, choices, run) {
  return choices.length > 0 && el("div", { className: "never" }, icon("mute"), "Not interested in",
    ...choices.map((m) => el("button", { onclick: () => run(() => mute(item, m)) }, m.label)));
}

async function mute(item, choice) {
  let result = null;
  return act(async () => {
    result = await command("mute", { key: item.key, id: choice.id });
    return result;
  }, `No more ${choice.label}`, () => act(() => command("unmute", { ruleId: result.ruleId, ids: result.ids }), "Back"));
}

function aiChip(item) {
  const ai = aiState(item);
  return ai && el("ul", { className: "chips" }, el("li", { className: { bad: "gone", done: "new" }[ai[0]] ?? "" }, icon("robot"), el("span", {}, ai[1])));
}

// Done moves straight on to the next person who waits.
const finish = (item) => next(item, () => act(() => command("act", { key: item.key, action: "done" })));

async function next(item, work) {
  const queue = waitingNow();
  const at = queue.findIndex((i) => i.key === item.key);
  const following = at < 0 ? null : queue[at + 1]?.key ?? queue[at - 1]?.key;
  const result = await work();
  if (result?.ok === false) return;
  if (following && state.waiting.some((i) => i.key === following)) show("item", following);
  else sheet.close();
}

function replyBox(id, text) {
  return el("div", { className: "draft" }, el("span", { className: "hint" }, icon("copy"), "Draft. You paste it on GitHub, nothing is sent."), el("textarea", { "aria-label": "Your reply", placeholder: "Your reply", value: drafts.get(id) ?? text, oninput: (e) => drafts.set(id, e.target.value) }));
}

function copyAndOpen(item, text, url, primary = true) {
  return web(url) && el("button", {
    className: primary ? "button main" : "button",
    onclick: async () => {
      await copy(text());
      window.open(url, "_blank", "noreferrer,noopener");
      command("open", { key: item.key }).catch(() => {});
      toast("Copied. Paste it there.");
    },
  }, icon("copy"), "Copy and open");
}

function mineSheet(item) {
  const checking = state.jobs.active.some((j) => j.kind === "remarks" && j.key === item.key);
  const facts = [
    item.ci === "failed" && ["gone", "x", "Checks failed"],
    item.mergeable === "CONFLICTING" && ["gone", "merge", "Merge conflict"],
    ...(item.lane === "waiting" ? item.waiting.map((w) => ["changed", "clock", `${w.name}${w.days ? `, ${w.days}d` : ""}`]) : []),
  ].filter(Boolean);
  const nudge = `Hi ${item.waiting.map((w) => `@${w.name}`).join(" ")}, could you take a look at "${item.title}"? ${item.url}`;
  const canNudge = item.lane === "waiting" && item.waiting.length > 0;
  return [
    top(icon("merge"), el("span", {}, `${item.repo.split("/")[1]} #${item.number}`)),
    el("h3", {}, headline(item)),
    facts.length > 0 && el("ul", { className: "chips" }, ...facts.map(([kind, name, text]) => el("li", { className: kind }, icon(name), el("span", {}, text)))),
    aiChip(item),
    checking && el("ul", { className: "chips" }, el("li", {}, el("span", { className: "pulse" }), el("span", {}, "AI is checking the remarks"))),
    ...(item.remarks ?? []).map((r) => remarkRow(item, r)),
    el("div", { className: "buttons" },
      canNudge && el("button", { className: "button main", onclick: async () => { await copy(nudge); toast("Nudge copied."); } }, icon("bell"), "Nudge"),
      link(item, item.lane === "ready" ? "Merge" : "Open", !canNudge && !item.remarks?.length),
      workspaceLink(item),
      item.hasThread && el("button", { className: "button", onclick: () => finish(item) }, icon("check"), "Seen")),
  ];
}

// Opens a new Agents session in the working copy, with the question filled in but not sent.
function workspaceLink(item) {
  if (!item.copy || !item.remarks?.some((r) => r.used)) return null;
  const prompt = `Look at the uncommitted changes for PR ${item.key}. Check them, run the tests, and tell me if they are right. Do not push.`;
  const plain = item.copy.replaceAll("\\", "/");
  const folder = state.wsl ? `vscode-remote://wsl+${state.wsl}${plain}` : `file://${plain.startsWith("/") ? "" : "/"}${plain}`;
  return el("a", { className: "button", href: `vscode://agents/new?prompt=${encodeURIComponent(prompt)}&workspace=${encodeURIComponent(folder)}` }, icon("pen"), "Work on it");
}

function remarkRow(item, r) {
  const id = `${item.key} ${r.id}`;
  const [name, label] = r.used ? ["check", "Fix is in the working copy"] : VERDICT[r.verdict];
  const isOpen = unfolded.has(id);
  const fold = () => {
    if (isOpen) unfolded.delete(id);
    else unfolded.add(id);
    drawSheet();
  };
  const useFix = () => act(async () => {
    const result = await command("useFix", { key: item.key, id: r.id });
    return result.note ? { ok: false, reason: result.note } : result;
  }, "Fix is in the working copy. Nothing was pushed.");
  return el("div", { className: "remark" },
    el("button", { "aria-expanded": String(isOpen), onclick: fold },
      avatar(r.who, true), r.gist, el("span", { className: `mark ${r.used ? "used" : r.verdict}`, title: label, role: "img", "aria-label": label }, icon(name))),
    isOpen && el("div", { className: "body" },
      ...r.edits.map((e) => el("div", { className: "diff", title: e.file }, el("del", {}, e.find), el("ins", {}, e.replace))),
      replyBox(id, r.reply),
      el("div", { className: "buttons" },
        r.edits.length > 0 && !r.used && el("button", { className: "button main", onclick: useFix }, icon("wrench"), "Use fix"),
        copyAndOpen(item, () => drafts.get(id) ?? r.reply, r.url, r.used || !r.edits.length))));
}

function listSheet(items, name, picture) {
  if (!items.length) return null;
  return [
    top(icon(picture), el("strong", {}, name)),
    el("ul", { className: "orig" }, ...items.map((i) => el("li", {},
      web(i.url)
        ? el("a", { href: i.url, target: "_blank", rel: "noreferrer noopener", title: i.title, onclick: () => void command("open", { key: i.key }).catch(() => {}) }, i.title)
        : i.title,
      i.off && el("span", { className: "age" }, `${i.off.who ?? ""} ${i.off.what}`.trim()),
      i.protected
        ? iconButton("check", `Done with ${i.title}`, () => act(() => command("act", { key: i.key, action: "done" })))
        : iconButton("x", i.off ? `Clear ${i.title}` : `Don't care about ${i.title}`, () => skip([i]))))),
  ];
}

function pileSheet(id) {
  const pile = piles(state.rest).find((p) => p.id === id);
  if (!pile) return null;
  const loose = pile.items.filter((i) => !i.protected);
  return [...listSheet(pile.items, pile.name, pile.icon),
    loose.length > 1 && el("div", { className: "buttons" }, el("button", { className: "button main", onclick: () => { sheet.close(); skip(loose); } }, icon("x"), id === "off" ? "Clear" : "Don't care")),
    pileMute(pile)];
}

function pileMute(pile) {
  const kind = pile.id.split(" ")[0];
  const item = pile.items.find((i) => i.mutes.some((m) => m.id === kind));
  return item && neverRow(item, item.mutes.filter((m) => m.id === kind), (work) => { sheet.close(); return work(); });
}

const hiddenSheet = () => listSheet(state.hidden, "By your rules", "flag");

function ideasSheet() {
  if (!ideas()) return null;
  const row = (name, when, catches, keeps, answer) => el("div", { className: "rule dialog-rule" },
    icon("spark"), el("span", { className: "name" }, name),
    el("span", { className: "facts" }, el("span", { className: "badge ok", title: "Would have caught" }, icon("check"), String(catches)),
      keeps > 0 && el("span", { className: "badge", title: "Kept, because a person commented or it is protected" }, icon("eye"), String(keeps)), ...facts(when)),
    el("span", { className: "end" },
      el("button", { className: "button main", onclick: () => act(() => answer(true, true), "Learned") }, "Always"),
      el("button", { className: "button", title: "Only put them in a pile", onclick: () => act(() => answer(true, false), "Learned") }, "Pile up"),
      iconButton("x", "No", () => act(() => answer(false, false)))));
  return [
    top(icon("spark"), el("strong", {}, "Ideas")),
    ...state.proposals.map((p) => row(p.rule.name, p.rule.when, p.catches, p.keeps, (accept, auto) => command("proposal", { id: p.id, accept, auto }))),
    ...state.suggestions.map((s) => row(s.label, s.when, s.count, 0, (accept, auto) => command("suggestion", { id: s.id, accept, auto }))),
  ];
}

const facts = (when) => Object.values(when).flat().map((v) => el("span", { className: "fact" }, v));

// ---- other views -------------------------------------------------------

function drawRules() {
  return [title("Rules", state.rules.length),
    !state.rules.length && el("p", {}, "Click things away, then let AI learn."),
    ...state.rules.map((r) => {
      const clears = r.action === "done" || r.action === "unsubscribe";
      return el("div", { className: "rule" }, icon({ unsubscribe: "bell", done: "check", important: "flag", fyi: "eye" }[r.action]),
        el("span", { className: "name" }, r.name),
        el("span", { className: "end" }, r.past > 0 && el("span", { className: "badge ok", title: "Cleared so far" }, String(r.past)),
          clears && el("input", {
            type: "checkbox", className: "switch", checked: r.auto, "aria-label": `Clear automatically: ${r.name}`, title: "Clear automatically",
            onchange: (e) => act(() => command("updateRule", { id: r.id, patch: { auto: e.target.checked } })),
          }),
          iconButton("x", `Delete ${r.name}`, () => act(() => command("removeRule", { id: r.id })))),
        el("span", { className: "facts" }, ...facts(r.when)));
    })];
}

function drawLog() {
  return [title("Cleared"), !state.log.length && el("p", {}, "Nothing yet."),
    el("ul", { className: "orig" }, ...state.log.map((e) => el("li", {}, icon({ rule: "flag", ai: "spark" }[e.by] ?? (e.skip ? "x" : "check")),
      web(e.url) ? el("a", { href: e.url, target: "_blank", rel: "noreferrer noopener" }, e.title) : e.title,
      e.canRestore && iconButton("refresh", `Bring back ${e.title}`, () => act(() => command("restore", { id: e.id }), "Back")))))];
}

function drawSettings() {
  const s = state.settings;
  const text = (name, hint) => el("input", { type: "text", value: s[name], placeholder: hint });
  const toggle = (name) => el("input", { type: "checkbox", className: "switch", checked: s[name] });
  const inputs = {
    host: text("host", "github.example.com"), aiProgram: text("aiProgram", "opencode"), aiModel: text("aiModel", "Default model"),
    repoRoots: text("repoRoots", "~/workspace"), guidance: el("textarea", { value: s.guidance }), tokenVariable: text("tokenVariable", "Empty: your gh login"),
    aiReviewer: text("aiReviewer", "Login of the bot"), updateBot: text("updateBot", "Login of the bot"), updateRepos: text("updateRepos", "Empty: your cloned repos. Or: owner/repo, owner/repo"),
    desktopNotifications: toggle("desktopNotifications"), rulesPaused: toggle("rulesPaused"),
  };
  const day = (back) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
  const since = el("input", { type: "date", "aria-label": "Away since", max: day(0), value: day(7) });
  const field = (label, name) => el("label", { className: inputs[name].type === "checkbox" ? "field row" : "field" }, el("span", {}, label), inputs[name]);
  const save = () => act(async () => {
    await command("settings", { patch: Object.fromEntries(Object.entries(inputs).map(([n, i]) => [n, i.type === "checkbox" ? i.checked : i.value.trim()])) });
    command("refresh").then(() => load()).catch(() => {});
  }, "Saved");
  return [title("Settings"),
    field("GitHub host", "host"), field("AI program", "aiProgram"), field("AI model", "aiModel"), field("Folders with your repos", "repoRoots"),
    field("AI reviewer on PRs", "aiReviewer"), field("Update bot", "updateBot"), field("Repos to watch for it", "updateRepos"),
    field("What you care about", "guidance"), field("Token variable", "tokenVariable"), field("Desktop notifications", "desktopNotifications"), field("Pause rules", "rulesPaused"),
    el("div", { className: "buttons" }, el("button", { className: "button main", onclick: save }, "Save"),
      el("button", { className: "button", onclick: () => act(() => command("testNotification"), "Sent") }, icon("bell"), "Test notification")),
    title("I was away"),
    el("div", { className: "buttons awayrow" }, since, el("button", {
      className: "button", onclick: async () => {
        const result = await act(() => command("away", { since: since.value }));
        if (result?.ok === false) return;
        view = "board";
        draw();
      },
    }, icon("sun"), "Show what happened"))];
}

// ---- start -------------------------------------------------------------

for (const [id, name, label] of [["board", "board", "Board"], ["rules", "flag", "Rules"], ["log", "clock", "Cleared"], ["settings", "gear", "Settings"]]) {
  $("nav").append(iconButton(name, label, () => { view = id; if (state) draw(); }, { "data-view": id }));
}
$("refresh").append(icon("refresh"));
$("refresh").addEventListener("click", () => act(() => command("refresh")));
sheet.addEventListener("close", () => {
  // This event comes late: by then the next sheet may already be open.
  if (sheet.open) return;
  open = null;
  document.body.append($("toast"));
});
sheet.addEventListener("click", (event) => event.target === sheet && sheet.close());
sheet.addEventListener("keydown", (event) => {
  if (event.target.matches("input, textarea") || event.ctrlKey || event.metaKey || event.altKey || open?.kind !== "item") return;
  const item = state.waiting.find((i) => i.key === open.key);
  if (!item) return;
  if (event.key === "e" && item.hasThread) finish(item);
  if (event.key === "x" && !item.protected) next(item, () => skip([item]));
});

// A desktop notification opens the page at its item.
function fromAddress() {
  let key = "";
  try {
    key = decodeURIComponent(location.hash.slice(1));
  } catch {
    // Not one of our addresses.
  }
  if (key && state) show("item", key);
  if (location.hash) history.replaceState(null, "", location.pathname);
}

// Tells the server that you are really here, at most once in five minutes.
let told = 0;
function here() {
  if (!state || Date.now() - told < 300_000) return;
  told = Date.now();
  command("here").catch(() => {});
}
for (const kind of ["pointerdown", "keydown"]) document.addEventListener(kind, here, { capture: true, passive: true });

await load(true);
fromAddress();
window.addEventListener("hashchange", () => load(true).then(fromAddress));
setInterval(() => load(), 3000);
