// Panel UI. Text from GitHub is only ever inserted as text, never as HTML.
const secret = document.querySelector('meta[name="inbox-secret"]').content;
const chat = document.querySelector('meta[name="inbox-chat"]').content === "yes";
const main = document.getElementById("main");
const status = document.getElementById("status");
const banner = document.getElementById("banner");

let state = null;
let view = "inbox";
let shown = "";
let busy = false;
const expanded = new Set();
const teaching = new Set();

const SECTIONS = [
  ["needs", "Needs you", "Nobody is waiting for you."],
  ["mine", "Your open PRs", "No open PRs that wait for others."],
  ["maybe", "Maybe", "Nothing here."],
  ["fyi", "Good to know", "Nothing here."],
  ["hidden", "Matched by your rules", "Nothing here."],
];

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name in node && name !== "list") node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

async function call(path, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "x-inbox-secret": secret, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error);
  return json;
}

const command = (name, input = {}) => call("/command", { name, ...input });

// With a canvas the prompt goes straight into the chat. Otherwise you paste it there.
const PROMPTS = {
  review: ({ key }) => `Use the inbox-review skill for ${key}.`,
  teach: ({ text }) => `Use the inbox-teach skill. I want: ${text.trim()}`,
  sweep: () => "Use the inbox-sweep skill.",
};
const SENT = chat ? "Sent to the chat." : "Prompt copied. Paste it in the chat.";

async function ask(kind, input = {}) {
  if (chat) await command("ask", { kind, ...input });
  else await copy(PROMPTS[kind](input));
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    window.prompt("Copy this text", text);
  }
}

async function run(work, message = "") {
  if (busy) return;
  busy = true;
  status.textContent = "Working...";
  let note = message;
  try {
    const result = await work();
    if (result?.ok === false) note = result.reason;
    else if (result?.warning) note = result.warning;
  } catch (error) {
    note = error.message;
  }
  busy = false;
  await load(true);
  if (note) status.textContent = note;
}

async function load(force = false) {
  try {
    const next = await call("/state");
    const text = JSON.stringify(next);
    state = next;
    if (force || text !== shown) {
      shown = text;
      // Never redraw while something is being typed or filled in.
      const typing = main.contains(document.activeElement) && document.activeElement.matches("input, select, textarea");
      if (force || (!typing && !teaching.size && view !== "settings")) draw();
    }
    if (!busy) status.textContent = state.lastRefresh ? `Updated ${ago(state.lastRefresh)}` : "Loading...";
  } catch (error) {
    status.textContent = error.message;
  }
}

function ago(value) {
  const minutes = Math.round((Date.now() - new Date(value)) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 48) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 1440)}d ago`;
}

function safeLink(url, label, key) {
  if (!/^https:\/\//.test(url ?? "")) return el("strong", {}, label);
  return el("a", { href: url, target: "_blank", rel: "noreferrer noopener", onclick: () => key && command("open", { key }).catch(() => {}) }, label);
}

function draw() {
  const focused = document.activeElement?.closest?.(".item")?.dataset.key;
  const scroll = window.scrollY;
  banner.hidden = !state.error && !state.demo;
  banner.className = state.error ? "error" : "";
  banner.textContent = state.error ? `${state.error} Nothing was cleared automatically.` : "This is pretend data. Add your host under Settings to connect.";
  main.replaceChildren(...{ inbox: drawInbox, rules: drawRules, log: drawLog, settings: drawSettings }[view]());
  if (focused) main.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  window.scrollTo(0, scroll);
}

// ---- inbox -------------------------------------------------------------

function drawInbox() {
  const out = drawSuggestions();
  for (const [id, title, empty] of SECTIONS) {
    const items = state.sections[id];
    if (id === "hidden" && !items.length) continue;
    const clearAll = id === "hidden" && el("button", {
      onclick: () => run(async () => {
        for (const item of items.filter((i) => i.hasThread)) await command("act", { key: item.key, action: item.rule.action });
      }),
    }, `Clear all ${items.length}`);
    out.push(el("section", { className: id }, el("h2", {}, title, el("span", { className: "count" }, String(items.length)), clearAll),
      ...(items.length ? items.map(drawItem) : [el("p", { className: "empty" }, empty)])));
  }
  return out;
}

function drawSuggestions() {
  const out = [];
  for (const p of state.proposals) {
    out.push(card(`AI proposes: ${p.rule.name}`, `${p.why} It would ${VERBS[p.rule.action]} items when ${describe(p.rule.when)}.`, p.rule.action,
      (accept, auto) => command("proposal", { id: p.id, accept, auto })));
  }
  for (const s of state.suggestions) {
    out.push(card(`You cleared ${s.count} of these by hand: ${s.label}`, `Make it a rule? It would ${VERBS[s.action]} them.`, s.action,
      (accept, auto) => command("suggestion", { id: s.id, accept, auto })));
  }
  return out;
}

function card(title, text, action, answer) {
  const clears = action === "done" || action === "unsubscribe";
  return el("div", { className: "card" }, el("strong", {}, title), el("div", { className: "why" }, text),
    el("div", { className: "row" },
      el("button", { className: "main", onclick: () => run(() => answer(true, false)) }, clears ? "Yes, preview only" : "Yes"),
      clears && el("button", { onclick: () => run(() => answer(true, true)) }, "Yes, clear automatically"),
      el("button", { onclick: () => run(() => answer(false, false)) }, "No")));
}

function drawItem(item) {
  const human = item.changes.filter((c) => c.human && c.text).length;
  const summary = summarize(item, human);
  const isPr = item.type === "PullRequest" && item.number;
  const button = (label, action, title) => el("button", { title, onclick: action }, label);
  return el("article", { className: "item", tabIndex: 0, "data-key": item.key, "aria-label": item.title },
    el("div", { className: "head" },
      el("span", { className: "ref" }, item.number ? `${item.repo}#${item.number}` : item.repo), safeLink(item.url, item.title, item.key)),
    el("div", { className: "why" }, item.why,
      item.author && !item.mine ? ` · by ${item.author}` : "", ` · ${ago(item.updatedAt)}`,
      item.pinned ? " · brought back" : "", item.hasThread && !item.unread ? " · read on GitHub" : ""),
    summary && el("div", { className: "changed" }, el("strong", {}, item.since ? "Since you last looked: " : "Recently: "), summary),
    el("div", { className: "actions" },
      isPr && !item.mine && button("Review brief", () => run(() => ask("review", { key: item.key }), SENT), chat ? "Ask for a brief in the chat" : "Copy a prompt for a brief"),
      item.waiting.length > 0 && button("Copy nudge", () => nudge(item), "Copy a message for the reviewers"),
      (item.hasThread || item.pinned || item.review === "team") && button("Done", () => clear(item, "done"), "Done (e)"),
      item.hasThread && button("Unsubscribe", () => clear(item, "unsubscribe"), "Unsubscribe (u)"),
      button("Teach", () => toggle(teaching, item.key), "Make a rule from this (t)"),
      item.changes.length > 0 && button(expanded.has(item.key) ? "Less" : "Details", () => toggle(expanded, item.key), "Show what changed (Enter)")),
    expanded.has(item.key) && el("ul", { className: "details" }, ...item.changes.map((c) => el("li", {},
      el("strong", {}, c.who ?? ""), ` ${c.kind} `, el("span", { className: "why" }, c.at ? ago(c.at) : ""),
      c.text && el("div", { className: "quote" }, c.text)))),
    item.proposal && el("div", { className: "proposal" }, `AI suggests ${item.proposal.action}: ${item.proposal.why}`,
      el("div", { className: "row" },
        el("button", { className: "main", onclick: () => run(() => command("proposal", { id: item.proposal.id, accept: true })) }, "Accept"),
        el("button", { onclick: () => run(() => command("proposal", { id: item.proposal.id, accept: false })) }, "No"))),
    teaching.has(item.key) && drawTeach(item));
}

function summarize(item, human) {
  const commits = item.changes.filter((c) => c.kind.startsWith("commit:")).length;
  const other = item.changes.filter((c) => !c.kind.startsWith("commit:") && c.kind !== "commented").map((c) => `${c.who ?? "someone"} ${c.kind}`);
  const talk = item.changes.filter((c) => c.kind === "commented");
  const parts = [
    commits && `${commits} commit${commits === 1 ? "" : "s"}`,
    talk.length && `${talk.length} comment${talk.length === 1 ? "" : "s"} by ${[...new Set(talk.map((c) => c.who))].join(", ")}`,
    ...other.slice(0, 3),
  ].filter(Boolean);
  const last = human && item.changes.filter((c) => c.human && c.text).at(-1).text.split("\n")[0].slice(0, 120);
  return parts.length ? parts.join(" · ") + (last ? ` · "${last}"` : "") : "";
}

function toggle(set, key) {
  if (set.has(key)) set.delete(key);
  else set.add(key);
  draw();
}

const clear = (item, action) => run(() => command("act", { key: item.key, action }));

async function nudge(item) {
  const names = item.waiting.map((w) => `@${w.name}`).join(" ");
  const text = `Hi ${names}, could you take a look at "${item.title}"? ${item.url}`;
  await copy(text);
  status.textContent = "Nudge copied.";
}

function drawTeach(item) {
  const name = `scope-${item.key}`;
  const result = el("p", { className: "result", role: "status" });
  const action = el("select", { "aria-label": "What to do" },
    ...[["done", "Mark done"], ["unsubscribe", "Unsubscribe"], ["fyi", "Move to Good to know"], ["important", "Move to Needs you"]]
      .map(([value, label]) => el("option", { value }, label)));
  const auto = el("input", { type: "checkbox" });
  const humans = el("input", { type: "checkbox" });
  const scopes = item.candidates.map((c, i) => [c, el("input", { type: "radio", name, checked: i === 0 })]);
  const chosen = () => scopes.find(([, input]) => input.checked)[0];
  const rule = () => ({ name: chosen().label, when: chosen().when, action: action.value, auto: auto.checked, evenIfHumansComment: humans.checked });
  const preview = async () => {
    try {
      const p = await command("preview", { rule: rule() });
      const kept = p.now.filter((n) => n.kept).length;
      result.textContent = `Matches ${p.now.length} now${kept ? `, ${kept} kept safe` : ""}. Matched ${p.past} you cleared before` +
        (p.pastOpened ? `, ${p.pastOpened} of which you opened or brought back.` : ".");
    } catch (error) {
      result.textContent = error.message;
    }
  };
  for (const input of [action, humans, ...scopes.map(([, i]) => i)]) input.addEventListener("change", preview);
  preview();
  return el("div", { className: "teach" }, el("strong", {}, "For which ones?"),
    ...scopes.map(([c, input]) => el("label", {}, input, el("span", {}, c.label))),
    el("div", { className: "row" }, "Then", action),
    el("label", {}, auto, el("span", {}, "Do it automatically (otherwise it only moves to a list you clear yourself)")),
    el("label", {}, humans, el("span", {}, "Even when a person commented")),
    result,
    el("div", { className: "row" },
      el("button", {
        className: "main",
        onclick: () => run(async () => {
          await command("addRule", { rule: rule() });
          teaching.delete(item.key);
        }, "Rule saved."),
      }, "Save rule"),
      el("button", { onclick: () => toggle(teaching, item.key) }, "Cancel")));
}

// ---- other views -------------------------------------------------------

const VERBS = { done: "mark as done", unsubscribe: "unsubscribe from", fyi: "move to Good to know", important: "move to Needs you" };
const describe = (when) => Object.entries(when).map(([k, v]) => `${k} is ${Array.isArray(v) ? v.join(" or ") : v}`).join(", ");

function drawRules() {
  const out = [el("h2", {}, "Rules", el("span", { className: "count" }, String(state.rules.length)))];
  if (!state.rules.length) out.push(el("p", { className: "empty" }, "No rules yet. Press Teach on an item, or type what you want above."));
  for (const r of state.rules) {
    const clears = r.action === "done" || r.action === "unsubscribe";
    const box = (label, field) => el("label", {}, el("input", {
      type: "checkbox", checked: r[field], onchange: (e) => run(() => command("updateRule", { id: r.id, patch: { [field]: e.target.checked } })),
    }), ` ${label}`);
    out.push(el("div", { className: "card" }, el("strong", {}, r.name),
      el("div", { className: "why" }, `Action: ${VERBS[r.action]} when ${describe(r.when)}`),
      el("div", { className: "why" }, `Matches ${r.now} now, cleared ${r.past} automatically. Added by ${r.createdBy}.`),
      el("div", { className: "row" }, clears && box("Automatic", "auto"), clears && box("Even when a person commented", "evenIfHumansComment"),
        el("button", { onclick: () => run(() => command("removeRule", { id: r.id })) }, "Delete"))));
  }
  return out;
}

function drawLog() {
  const out = [el("h2", {}, "Cleared", el("span", { className: "count" }, "latest 60"))];
  if (!state.log.length) out.push(el("p", { className: "empty" }, "Nothing was cleared yet."));
  for (const e of state.log) {
    out.push(el("article", { className: "item" },
      el("div", { className: "head" }, safeLink(e.url, e.title, null)),
      el("div", { className: "why" }, `${e.action} by ${e.by} · ${ago(e.at)}${e.why ? ` · ${e.why}` : ""}${e.restored ? " · brought back" : ""}`),
      el("div", { className: "actions" }, e.canRestore && el("button", { onclick: () => run(() => command("restore", { id: e.id }), "Brought back.") }, "Bring back"))));
  }
  return out;
}

function drawSettings() {
  const s = state.settings;
  const inputs = {
    host: el("input", { type: "text", value: s.host, placeholder: "github.example.com" }),
    tokenVariable: el("input", { type: "text", value: s.tokenVariable, placeholder: "empty: use the gh login" }),
    guidance: el("textarea", { value: s.guidance, placeholder: "I follow the reliability roadmap. Design releases rarely matter to me." }),
    reviewPrompt: el("textarea", { value: s.reviewPrompt }),
    maxAutoPerRefresh: el("input", { type: "number", min: 0, max: 200, value: s.maxAutoPerRefresh }),
    rulesPaused: el("input", { type: "checkbox", checked: s.rulesPaused }),
    aiActs: el("input", { type: "checkbox", checked: s.aiActs }),
  };
  const field = (label, name, help) => el("label", { className: "field" }, el("span", {}, label), inputs[name], help && el("small", {}, help));
  const save = () => run(() => command("settings", {
    patch: Object.fromEntries(Object.entries(inputs).map(([name, i]) =>
      [name, i.type === "checkbox" ? i.checked : i.type === "number" ? Number(i.value) : i.value.trim()])),
  }), "Saved. Press Refresh to apply.");
  return [el("h2", {}, "Settings"),
    field("GitHub host", "host", "Leave empty for pretend data."),
    field("Token variable", "tokenVariable", "Leave empty to use your gh login. Otherwise the name of an environment variable with a token."),
    field("What you care about", "guidance", "Plain words. The AI reads this when it sorts."),
    field("Review brief instructions", "reviewPrompt", "Paste your own review prompt here."),
    field("Let AI clear items itself", "aiActs", "Off: it only suggests. Review requests, mentions, assignments and your own PRs are always kept."),
    field("Pause automatic rules", "rulesPaused", "Rules still sort, but nothing is cleared by itself."),
    field("Most items cleared per refresh", "maxAutoPerRefresh"),
    el("button", { className: "main", onclick: save }, "Save")];
}

// ---- events ------------------------------------------------------------

for (const button of document.querySelectorAll("[data-view]")) {
  button.addEventListener("click", () => {
    view = button.dataset.view;
    teaching.clear();
    document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
    document.getElementById("teach").hidden = view === "settings" || view === "log";
    if (state) draw();
  });
}
document.getElementById("refresh").addEventListener("click", () => run(() => command("refresh")));
document.getElementById("teach").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.getElementById("teach-text");
  if (!input.value.trim()) return;
  run(async () => {
    await ask("teach", { text: input.value });
    input.value = "";
  }, `${SENT} The proposed rule appears here for your approval.`);
});
document.getElementById("sweep").addEventListener("click", () => run(() => ask("sweep"), SENT));

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest("input, select, textarea, button, a")) return;
  const items = [...main.querySelectorAll(".item[data-key]")];
  const at = items.indexOf(document.activeElement);
  if (event.key === "j" || event.key === "k") {
    items[Math.min(items.length - 1, Math.max(0, at + (event.key === "j" ? 1 : -1)))]?.focus();
    event.preventDefault();
    return;
  }
  const key = items[at]?.dataset.key;
  const item = key && Object.values(state.sections).flat().find((i) => i.key === key);
  if (!item) return;
  const next = items[at + 1]?.dataset.key ?? items[at - 1]?.dataset.key;
  const focusNext = () => next && main.querySelector(`[data-key="${CSS.escape(next)}"]`)?.focus();
  if (event.key === "e" && (item.hasThread || item.pinned || item.review === "team")) clear(item, "done").then(focusNext);
  else if (event.key === "u" && item.hasThread) clear(item, "unsubscribe").then(focusNext);
  else if (event.key === "o") items[at].querySelector(".head a")?.click();
  else if (event.key === "t") toggle(teaching, key);
  else if (event.key === "Enter" && item.changes.length) toggle(expanded, key);
});

await load(true);
setInterval(() => !busy && load(), 4000);
