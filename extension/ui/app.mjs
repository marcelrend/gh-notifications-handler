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
  lock: "M6 11h12v9H6z M8 11V8a4 4 0 0 1 8 0v3", stop: "M7 7h10v10H7z", down: "M6 9l6 6 6-6", up: "M6 15l6-6 6 6",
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
  const label = { prepare: "Preparing", remarks: "Checking remarks", learn: "Learning", agent: "Agent works" }[active[0]?.kind];
  $("work").replaceChildren(...(label ? [el("span", { className: "pulse" }), label] : state.demo ? ["Pretend data"] : []));
  const problem = state.error ?? failed[0] ?? state.notifyError;
  $("error").hidden = !problem;
  $("error").textContent = problem ?? "";
  const waits = waitingNow().length + state.questions.length;
  document.title = waits ? `(${waits}) Inbox` : "Inbox";
  tick();
}

function draw() {
  const scroll = window.scrollY;
  const focus = main.contains(document.activeElement) ? document.activeElement.closest("[data-key]")?.dataset.key : null;
  for (const b of document.querySelectorAll("#nav button")) {
    b.setAttribute("aria-selected", String(b.dataset.view === view));
    b.tabIndex = b.dataset.view === view ? 0 : -1;
  }
  main.replaceChildren(...{ board: drawBoard, rules: drawRules, log: drawLog, settings: drawSettings }[view]().filter(Boolean));
  if (focus) main.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  window.scrollTo(0, scroll);
}

const title = (name, n = 0, hint = "") => el("h2", {}, name, n > 0 && el("span", { className: "n" }, String(n)), hint && el("small", {}, hint));

// ---- board -------------------------------------------------------------

function drawBoard() {
  if (state.away) return drawAway();
  const { waiting, mine, rest, hidden, landings, questions, branches } = state;
  return [
    title("Waiting for you", waitingNow().length + questions.length),
    waiting.length + questions.length ? el("div", { className: "tiles" }, ...questions.map(drawQuestion), ...waiting.map(drawTile)) : el("div", { className: "calm" }, icon("check"), "Nobody is waiting."),
    mine.length + branches.length > 0 && title("Your delivery", mine.length),
    mine.length + branches.length > 0 && el("div", { className: "tracks" }, mine.length > 0 && drawNames(), ...mine.map(drawTrack), ...branches.map(drawBranch)),
    landings.length > 0 && title("Where it landed"),
    landings.length > 0 && el("div", { className: "tracks" }, ...landings.map(drawLanding)),
    state.stuck.length > 0 && title("Stuck updates", state.stuck.length),
    state.stuck.length > 0 && el("div", { className: "piles" }, ...drawStuck()),
    (rest.length + hidden.length + state.skipped + ideas() + clearedToday().length > 0) && title("No action needed", rest.length, "Nobody waits for you here"),
    el("div", { className: "cards" }, ...drawPiles()),
    el("div", { className: "piles after" }, ...drawAfter()),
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
      card("Questions by the agent", "wait", "robot", state.questions.length, () => show("question", state.questions[0].id)),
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

const drawNames = () => el("div", { className: "trackrow names", "aria-hidden": "true" }, el("div", { className: "track" }, el("span", {}), line(stops(state.mine[0]), ([name]) => el("span", {}, name)), el("span", {})));

function drawTrack(item) {
  const list = stops(item);
  const [tone, words] = status(item);
  const bar = line(list, ([name, picture, now, text]) => el("span", { className: `stop ${now}`, title: `${name}: ${text}` },
    name === "AI review" && now === "bad" ? String(item.aiReview.open) : icon(now === "done" ? "check" : now === "bad" ? "warn" : picture)));
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", list.map(([name, , , text]) => `${name}: ${text}`).join(", "));
  const asks = item.ship?.on ? item.ship.asks : 0;
  const say = asks ? el("span", { className: "say bad" }, `${asks} question${asks === 1 ? "" : "s"} for you`)
    : el("span", { className: `say ${words === "Ready to merge" ? "done" : tone}` }, atWork(item) && el("span", { className: "pulse" }), item.ship?.on ? `Agent: ${words}` : words);
  return el("div", { className: "trackrow" },
    el("button", { className: "track", "data-key": item.key, onclick: () => show("item", item.key) }, el("span", { className: "head" }, el("span", {}, headline(item)), say), bar, el("span", { className: "who" }, ...blockers(item))),
    item.lane === "ready" && !item.ship?.on ? mergeLink(item) : shipButton(item));
}

const mergeLink = (item) => web(item.url) && el("a", { className: "ship", href: item.url, target: "_blank", rel: "noreferrer noopener", "aria-label": `Merge ${headline(item)}`, title: "Opens GitHub, where you merge it" }, icon("merge"), "Merge");

// ---- Ship: the agent works on your own PR ------------------------------

const atWork = (item) => state.jobs.active.some((j) => j.kind === "agent" && j.key === item.key);
const stopShip = (key) => act(() => command("stopShip", { key }), "Agent stopped, work kept");

function shipButton(item, look = "ship") {
  const on = item.ship?.on;
  return el("button", {
    className: on ? `${look} on` : look, "data-key": `ship ${item.key}`, "aria-label": `${on ? "Stop the agent on" : "Ship"} ${headline(item)}`,
    title: on ? "Stop the agent. Its work is kept." : "The agent reviews it, then handles checks, conflicts and comments. You merge.",
    onclick: () => (on ? stopShip(item.key) : act(() => command("ship", { key: item.key }))),
  }, icon(on ? "stop" : "rocket"), on ? "Stop" : "Ship");
}

// A branch you pushed or committed to lately, without a PR.
function drawBranch(b) {
  const open = () => show("branch", b.key);
  return el("div", { className: "trackrow" },
    el("button", { className: "track", "data-key": `branch ${b.key}`, onclick: open },
      el("span", { className: "head" }, el("span", {}, b.commits[0]), el("span", { className: "say" }, "No PR yet")), el("span", { className: "fact mono" }, b.branch), el("span", { className: "who" }, ago(b.at))),
    el("button", { className: "ship", "aria-label": `Ship ${b.branch}`, title: "Opens the PR, then the agent takes it from there", onclick: open }, icon("rocket"), "Ship"));
}

function branchSheet(key) {
  const b = state.branches.find((x) => x.key === key);
  if (!b) return null;
  const id = `branch ${key}`;
  const value = () => drafts.get(id) ?? (b.commits.length === 1 ? b.commits[0] : b.branch.split("/").at(-1).replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase()));
  const open = async () => {
    const result = await act(() => command("openBranch", { key, title: value() }), "PR opened, the agent works on it");
    if (result?.ok !== false) sheet.close();
  };
  return [
    top(icon("rocket"), el("span", {}, `${b.repo.split("/")[1]} · ${b.branch}`)),
    el("label", { className: "field wide" }, el("span", {}, "Title of the PR"), el("input", { type: "text", value: value(), oninput: (e) => drafts.set(id, e.target.value) })),
    el("ul", { className: "chips" }, ...b.commits.slice(0, 8).map((c) => el("li", {}, icon("pen"), el("span", {}, c)))),
    el("div", { className: "buttons" }, el("button", { className: "button main", onclick: open }, icon("rocket"), "Open PR and ship"),
      el("button", { className: "button quiet", title: "Until it has new commits", onclick: () => act(() => command("hideBranch", { key })) }, icon("x"), "Hide")),
  ];
}

const pictureOf = (q, small = false) => (q.who ? avatar(q.who, small) : el("span", { className: "bot" }, icon("robot")));
// These are only answered after you saw what would be sent.
const SEE = { push: ["eye", "Look at the fix"], send: ["eye", "Read the reply"] };

function drawQuestion(q) {
  const open = () => show("question", q.id);
  const go = (b) => (SEE[b.id] ? open() : answer(q, b.id));
  const list = q.buttons.filter((b) => b.id !== "keep");
  return el("div", { className: "tile asks" },
    el("button", { className: "open", "data-key": q.id, onclick: open, "aria-label": `Question by the agent: ${q.title}, on ${q.about}` },
      el("span", { className: "top" }, pictureOf(q), icon("robot")),
      el("span", { className: "head" }, q.title),
      el("span", { className: "foot" }, `${q.who ?? "Agent"} on ${q.about}`)),
    el("span", { className: "answers" }, ...list.map((b, n) => el("button", { className: n ? "" : "first", onclick: () => go(b) }, SEE[b.id]?.[1] ?? b.label))));
}

async function answer(q, choice, text = "") {
  // You do it yourself: go where it is.
  if (choice === "mine" && web(q.url)) window.open(q.url, "_blank", "noreferrer,noopener");
  const result = await act(() => command("answer", { key: q.key, task: q.task, choice, text }), choice === "stop" ? "Agent stopped, work kept" : "");
  if (result?.ok === false) return;
  drafts.delete(`reply ${q.id}`);
  drafts.delete(`tell ${q.id}`);
  if (open?.kind !== "question" && sheet.open) return;
  const following = state.questions.find((x) => x.id !== q.id);
  if (sheet.open && following) show("question", following.id);
  else if (sheet.open) sheet.close();
}

const diff = (e) => e.find && el("div", { className: "diff", title: e.file }, el("b", {}, e.file), el("del", {}, e.find), el("ins", {}, e.replace));

function questionSheet(id) {
  const q = state.questions.find((x) => x.id === id);
  if (!q) return null;
  const tell = `tell ${id}`;
  const say = () => answer(q, "tell", drafts.get(tell) ?? "");
  const sends = q.buttons.some((b) => b.id === "send");
  const many = q.options.some((o) => o.edits.length || o.reply);
  return [
    top(pictureOf(q), el("span", {}, `${q.who ?? "Agent"} on ${q.about}`)),
    el("h3", {}, q.title),
    el("ul", { className: "chips" },
      q.problem && el("li", { className: "doubt" }, icon("warn"), el("span", {}, q.problem)),
      q.explain && el("li", {}, icon("robot"), el("span", {}, q.explain)),
      q.said && el("li", {}, icon("bubble"), el("span", {}, q.said))),
    ...q.edits.map(diff),
    ...q.solved.map((s) => el("div", { className: "diff" }, el("b", {}, s.file), el("ins", {}, s.text))),
    ...(many ? q.options.map((o) => el("div", { className: "option" }, el("strong", {}, o.label), o.reply && el("span", {}, o.reply), ...o.edits.map(diff))) : []),
    sends ? replyBox(`reply ${id}`, q.reply, "Sent to GitHub when you click Send reply")
      : q.reply && !q.options.length && el("ul", { className: "chips" }, el("li", { title: "The reply that goes with it" }, icon("pen"), el("span", {}, q.reply))),
    el("div", { className: "buttons" },
      ...q.buttons.map((b, n) => el("button", { className: n ? "button" : "button main", onclick: () => answer(q, b.id, b.id === "send" ? drafts.get(`reply ${id}`) ?? q.reply : "") }, b.label)),
      q.task !== "limit" && link(q, "Open", false)),
    q.tell && el("div", { className: "tell" },
      el("input", { type: "text", "aria-label": "Tell the agent what to do", placeholder: "Or tell the agent what to do", value: drafts.get(tell) ?? "", oninput: (e) => drafts.set(tell, e.target.value), onkeydown: (e) => e.key === "Enter" && say() }),
      iconButton("bubble", "Tell the agent", say)),
    el("button", { className: "stopline", onclick: () => stopShip(q.key) }, icon("stop"), "Stop the agent on this PR"),
  ];
}

// What the agent did, and what it wants to know.
function agentPanel(item) {
  const s = item.ship;
  if (!s || (!s.on && !s.log.length)) return null;
  return el("div", { className: "agent" },
    el("div", { className: "agent-top" }, icon("robot"), el("strong", {}, s.on ? (atWork(item) ? "Agent works" : s.asks ? "Agent has questions" : "Agent keeps watch") : "Agent is off"), atWork(item) && el("span", { className: "pulse" })),
    s.note && el("span", { className: "hint" }, icon("warn"), s.note),
    s.on && el("div", { className: "answers" }, ...state.questions.filter((q) => q.key === item.key).map((q) => el("button", { className: "first", onclick: () => show("question", q.id) }, icon("question"), q.title))),
    el("ul", { className: "log" }, ...s.log.map((l) => el("li", {}, icon(l.icon), el("span", {}, l.text), el("span", { className: "age" }, ago(l.at))))));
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
  if (item.ship?.on && item.lane !== "ready") return [el("span", { className: "badge own" }, icon("robot"), item.ship.asks ? String(item.ship.asks) : "")];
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

// Why nobody waits for you, in plain words.
const ROLE = {
  subscribed: "You follow this repo", manual: "You follow this one", author: "You opened it", comment: "You commented on it", mention: "You were mentioned", team_mention: "Your team was mentioned",
  review_requested: "Your review was asked", assign: "Assigned to you", state_change: "You changed its state", ci_activity: "A workflow you started", invitation: "You were invited", mine: "You opened it",
};
const OFF = { merged: ["Merged by", "Merged"], closed: ["Closed by", "Closed"], approved: ["Approved by", "Already approved"], reviewed: ["Reviewed by", "Already reviewed"], "no longer asked": ["", "Review no longer asked"] };
const WHY = {
  "You were mentioned": "Mentioned earlier, nothing new", "Assigned to you": "Assigned to you, nothing new", Invitation: "Invitation", "Your team was mentioned": "Your team was mentioned, not you",
  "New comments": "People talk, not to you", "Now merged": "Merged", "Now closed": "Closed", Updated: "Only an update", "No visible change": "Nothing new to see",
};
function whyHere(item) {
  if (item.off) {
    const [by, alone] = OFF[item.off.what] ?? ["", item.off.what];
    return item.off.who && by ? `${by} ${item.off.who}` : alone;
  }
  if (item.type === "Release") return "A new release";
  if (item.type === "CheckSuite" || item.type === "WorkflowRun") return "A workflow run";
  const end = { "Now merged": "merged it", "Now closed": "closed it" }[item.why];
  const who = end && item.changes.findLast((c) => c.kind === end)?.who;
  if (who) return `${WHY[item.why]} by ${who}`;
  const base = String(item.why ?? "").replace(/ \(kept: .*\)$/, "");
  return WHY[base] ?? base;
}

const CLEAR = "Marks it Done on GitHub. You can bring it back.";
const clearedToday = () => state.log.filter((e) => !e.restored && new Date(e.at).toDateString() === new Date().toDateString());

function drawPiles() {
  const card = (kind, id, picture, name, items, clear) => {
    const whys = [...new Set(items.map(whyHere))];
    return el("div", { className: kind === "pile" && id === "off" ? "card off" : "card" },
      el("button", { className: "open", "data-key": `${kind} ${id}`, onclick: () => show(kind, id) },
        el("span", { className: "name" }, icon(picture), el("span", {}, name), items.length > 1 && el("b", {}, String(items.length))),
        el("span", { className: "soft" }, whys.length > 1 ? `${whys[0]} +${whys.length - 1}` : whys[0])),
      clear && el("button", { className: "clear", "aria-label": `Clear ${name}`, title: CLEAR, onclick: clear }, icon("check"), "Clear"));
  };
  const out = piles(state.rest).map((pile) => {
    const free = pile.items.filter((i) => !i.protected);
    return card("pile", pile.id, pile.icon, pile.name, pile.items, free.length > 0 && (() => skip(free)));
  });
  if (state.hidden.length) out.push(card("hidden", "", "flag", "By your rules", state.hidden, clearHidden));
  return out;
}

// What was cleared stays in reach, and what AI can learn from it.
function drawAfter() {
  const out = [];
  const gone = clearedToday();
  if (gone.length) out.push(el("span", { className: "pile" }, el("button", { "data-key": "cleared", title: "See it, or bring it back", onclick: () => show("cleared", "") }, icon("clock"), "Cleared today", el("b", {}, gone.length >= 60 ? "60+" : String(gone.length)))));
  if (ideas()) out.push(el("button", { className: "spark", onclick: () => show("ideas", "") }, icon("spark"), `${ideas()} idea${ideas() === 1 ? "" : "s"}`));
  if (state.skipped) {
    const busy = state.jobs.active.some((j) => j.kind === "learn");
    out.push(el("button", { className: "spark", disabled: busy, title: "AI looks for patterns in what you cleared, and proposes rules", onclick: learn }, icon("spark"), busy ? "Learning" : `Learn from ${state.skipped}`));
  }
  return out;
}

function clearedRow(e) {
  const by = e.by === "rule" ? e.why || "Your rule" : e.by === "ai" ? "AI" : "You";
  return el("li", {}, icon({ rule: "flag", ai: "spark" }[e.by] ?? "check"),
    el("span", { className: "two" }, web(e.url) ? el("a", { href: e.url, target: "_blank", rel: "noreferrer noopener", title: e.title }, e.title) : el("span", {}, e.title),
      el("span", { className: "soft" }, e.restored ? "Brought back" : `${by}, ${ago(e.at) === "now" ? "just now" : `${ago(e.at)} ago`}`)),
    e.canRestore && el("button", { className: "back", "aria-label": `Bring back ${e.title}`, onclick: () => act(() => command("restore", { id: e.id }), "Back on the board") }, icon("refresh"), "Bring back"));
}

function clearedSheet() {
  const gone = clearedToday();
  if (!gone.length) return null;
  const ids = gone.filter((e) => e.canRestore).map((e) => e.id);
  return [top(icon("clock"), el("strong", {}, "Cleared today")),
    el("ul", { className: "orig" }, ...gone.map(clearedRow)),
    ids.length > 1 && el("div", { className: "buttons" }, el("button", { className: "button", onclick: async () => {
      sheet.close();
      for (let n = 0; n < ids.length; n += 20) await act(() => command("undo", { ids: ids.slice(n, n + 20) }), "Back on the board");
    } }, icon("refresh"), "Bring all back"))];
}

const undoSkip = (result) => act(() => command("undo", { ids: result.ids }));
const skip = (items) => act(() => command("skip", { keys: items.map((i) => i.key) }), items.length > 1 ? `${items.length} cleared` : "Cleared", undoSkip);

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
  const body = open && { item: itemSheet, pile: pileSheet, hidden: hiddenSheet, ideas: ideasSheet, stuck: stuckSheet, landing: landingSheet, settled: settledSheet, updates: updatesSheet, question: questionSheet, branch: branchSheet, cleared: clearedSheet }[open.kind](open.key);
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
      !item.protected && el("button", { className: "button quiet", title: CLEAR, onclick: () => next(item, () => skip([item])) }, icon("x"), "Don't care")),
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

function replyBox(id, text, hint = "") {
  return el("div", { className: "draft" }, el("span", { className: "hint" }, icon(hint ? "bubble" : "copy"), hint || "Draft. You paste it on GitHub, nothing is sent."), el("textarea", { "aria-label": "Your reply", placeholder: "Your reply", value: drafts.get(id) ?? text, oninput: (e) => drafts.set(id, e.target.value) }));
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
    agentPanel(item),
    checking && el("ul", { className: "chips" }, el("li", {}, el("span", { className: "pulse" }), el("span", {}, "AI is checking the remarks"))),
    ...(item.ship?.on ? [] : item.remarks ?? []).map((r) => remarkRow(item, r)),
    el("div", { className: "buttons" },
      canNudge && el("button", { className: "button main", onclick: async () => { await copy(nudge); toast("Nudge copied."); } }, icon("bell"), "Nudge"),
      link(item, item.lane === "ready" ? "Merge" : "Open", !canNudge && !item.remarks?.length),
      shipButton(item, "button"),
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

// One thing in a pile: why it is here, and opened: what happened and what you can do.
function restRow(i) {
  const id = `rest ${i.key}`;
  const isOpen = unfolded.has(id);
  const fold = () => {
    if (isOpen) unfolded.delete(id);
    else unfolded.add(id);
    drawSheet();
    sheet.querySelector(`[data-key="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  };
  const clear = () => (i.protected ? act(() => command("act", { key: i.key, action: "done" }), "Cleared") : skip([i]));
  const kept = /\(kept: (.*)\)$/.exec(i.why ?? "")?.[1] ?? i.protected;
  const seen = i.changes.filter((c) => c.who || c.text).slice(-4).reverse();
  return el("div", { className: "remark rest" },
    el("button", { "aria-expanded": String(isOpen), "data-key": id, onclick: fold },
      avatar(i.author ?? i.repo.split("/")[1], true),
      el("span", { className: "two" }, el("span", {}, i.title), el("span", { className: "soft" }, `${whyHere(i)} · ${ago(i.updatedAt)}`)), icon(isOpen ? "up" : "down")),
    isOpen && el("div", { className: "body" },
      el("ul", { className: "chips why" },
        ROLE[i.reason] && el("li", { title: "Why GitHub told you" }, icon("bell"), el("span", {}, ROLE[i.reason])),
        el("li", { title: "Why nobody waits for you" }, icon("check"), el("span", {}, whyHere(i))),
        kept && el("li", { title: "Rules and AI never clear it" }, icon("lock"), el("span", {}, `Only you can clear it: ${kept}`))),
      seen.length > 0 && el("ul", { className: "log" }, ...seen.map((c) => el("li", {}, c.who ? avatar(c.who, true) : icon("pen"),
        el("span", { className: "two" }, el("span", {}, `${c.who ?? ""} ${c.kind}`.trim()), c.text && el("span", { className: "soft clamp" }, c.text)), c.at && el("span", { className: "age" }, ago(c.at))))),
      el("div", { className: "buttons" }, link(i, "Open", true), (i.hasThread || i.pinned || !i.protected) && el("button", { className: "button", title: CLEAR, onclick: clear }, icon("check"), "Clear")),
      neverRow(i, i.mutes, (work) => work())));
}

function listSheet(items, name, picture) {
  if (!items.length) return null;
  return [top(icon(picture), el("strong", {}, name)), ...items.map(restRow)];
}

function pileSheet(id) {
  const pile = piles(state.rest).find((p) => p.id === id);
  if (!pile) return null;
  const loose = pile.items.filter((i) => !i.protected);
  return [...listSheet(pile.items, pile.name, pile.icon),
    loose.length > 1 && el("div", { className: "buttons" }, el("button", { className: "button main", onclick: () => { sheet.close(); skip(loose); } }, icon("check"), `Clear ${loose.length}`)),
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
    el("ul", { className: "orig" }, ...state.log.map(clearedRow))];
}

const STEPS = [["eye", "Explain"], ["wrench", "Fix"], ["out", "Push, reply"], ["check", "Resolve"], ["question", "Decide"]];
const STEP_HELP = ["Tells you what is meant, and waits", "Puts the fix in a separate copy", "Pushes the fix and replies", "Resolves the thread", "Chooses when there is doubt"];

// Green it does by itself, at yellow it stops and asks, a lock is never.
function drawDials() {
  const box = el("div", { className: "dials" });
  const row = (name, label, picture, max) => {
    const level = state.settings[name];
    return el("div", { className: "dial", role: "group", "aria-label": label }, el("span", { className: "dname" }, icon(picture), label),
      ...STEPS.map(([shape, words], i) => {
        const n = i + 1;
        const kind = n > max ? "locked" : n <= level ? "self" : n === level + 1 ? "asks" : "";
        const tell = { locked: "Never", self: "By itself", asks: "Asks you first" }[kind] ?? "Not yet";
        return el("button", {
          className: `step ${kind}`, "data-step": name + n, disabled: n > max, "aria-pressed": String(n === level), "aria-label": `${n} ${words}: ${tell}`, title: `${STEP_HELP[i]}. ${tell}.`,
          onclick: async () => {
            await act(() => command("settings", { patch: { [name]: n } }));
            const fresh = drawDials();
            box.replaceWith(fresh);
            fresh.querySelector(`[data-step="${name}${n}"]`)?.focus();
          },
        }, icon(kind === "locked" ? "lock" : shape), el("span", {}, words));
      }));
  };
  box.append(row("levelAi", "AI comments", "robot", 5), row("levelPeople", "People's comments", "bubble", 3),
    el("div", { className: "legend" }, el("span", { className: "self" }, "By itself"), el("span", { className: "asks" }, "Asks you"), el("span", {}, icon("lock"), "Never")));
  return box;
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
  return [title("How far the agent goes"), drawDials(),
    title("Settings"),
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
  $("nav").append(el("button", { role: "tab", "aria-controls": "main", "data-view": id, onclick: () => { view = id; if (state) draw(); } }, icon(name), el("span", {}, label)));
}
$("nav").addEventListener("keydown", (event) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  const tabs = [...$("nav").children];
  const at = tabs.indexOf(document.activeElement);
  if (!step || at < 0) return;
  const tab = tabs[(at + step + tabs.length) % tabs.length];
  tab.click();
  tab.focus();
});
$("refresh").append(icon("refresh"), el("span", { id: "next", "aria-hidden": "true" }));
let busy = false;
$("refresh").addEventListener("click", async () => {
  busy = true;
  tick();
  await act(() => command("refresh"));
  busy = false;
  tick();
});

// Counts down to the next refresh.
function tick() {
  const every = state?.refreshEvery ?? 0;
  const left = every ? Math.ceil((state.lastRefresh + every - Date.now()) / 1000) : null;
  // A refresh takes a moment, and the page hears of it a little later.
  const now = busy || (left !== null && left <= 0);
  $("refresh").classList.toggle("turns", now);
  $("next").textContent = now || left === null ? "" : `${left}s`;
  $("refresh").title = left === null || now ? "Refresh" : `Refresh. By itself in ${left} seconds.`;
}
setInterval(tick, 1000);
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
  if (key && state) show(...(key.startsWith("question ") ? ["question", key.slice(9)] : ["item", key]));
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
