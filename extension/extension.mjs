// Entry point for the Agents window. Only wiring lives here.
import { CanvasError, createCanvas, joinSession } from "@github/copilot-sdk/extension";
import { Agent } from "./agent.mjs";
import { Engine } from "./engine.mjs";
import { Jobs } from "./jobs.mjs";
import { startServer } from "./server.mjs";
import { CANVAS_ID, dataDir } from "./store.mjs";

const engine = new Engine(dataDir());
const jobs = new Jobs(engine);
const agent = new Agent(engine, jobs);
const REFRESH_SECONDS = 120;
const panels = new Map(); // instanceId -> Promise<server>
let timer = null;
let session;

// Deterministic refresh while a panel is open. The engine limits how often it really runs.
function keepFresh() {
  timer ??= engine.keepFresh(REFRESH_SECONDS, () => agent.tick().catch(() => {}));
  timer.unref?.();
}

async function ask({ kind, key, text }) {
  if (kind === "review") {
    if (!/^[\w.-]+\/[\w.-]+#\d+$/.test(key)) throw new Error("Not a pull request.");
    await session.send({ prompt: `Use the inbox-review skill for ${key}.` });
  } else if (kind === "teach") {
    if (!text.trim()) throw new Error("Type what you want first.");
    await session.send({ prompt: `Use the inbox-teach skill. I want: ${text.trim()}` });
  } else if (kind === "sweep") {
    await session.send({ prompt: "Use the inbox-sweep skill." });
  } else {
    throw new Error("Unknown request.");
  }
}

function panel(instanceId) {
  if (!panels.has(instanceId)) {
    const starting = startServer({ engine, jobs, agent, ask });
    panels.set(instanceId, starting);
    starting.catch(() => panels.delete(instanceId));
  }
  return panels.get(instanceId);
}

const text = (value) => JSON.stringify(value, null, 1);
const RULE_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", description: "Short plain name" },
    action: { type: "string", enum: ["done", "unsubscribe", "fyi", "important"] },
    when: {
      type: "object",
      description:
        "All conditions must match. Values are text or a list of texts, `*` is a wildcard. Fields: repo (owner/name), type, reason, title, author, label, state, origin (the repo or package an update PR brings in).",
    },
    evenIfHumansComment: { type: "boolean", description: "Also clear when a person commented. Only when the user explicitly asks." },
  },
  required: ["name", "action", "when"],
};

session = await joinSession({
  // The token is only read from the environment, never stored by this extension.
  requestedEnvironmentVariables: [(await engine.settings().catch(() => null))?.tokenVariable].filter(Boolean),
  canvases: [
    createCanvas({
      id: CANVAS_ID,
      displayName: "GitHub inbox",
      description: "Ranked GitHub notifications, review requests and your open pull requests, with teachable rules.",
      open: async (ctx) => {
        try {
          const server = await panel(ctx.instanceId);
          keepFresh();
          engine.refresh().catch(() => {});
          return { url: server.url, title: "GitHub inbox" };
        } catch (error) {
          throw new CanvasError("inbox_unavailable", error.message);
        }
      },
      onClose: async (ctx) => {
        const server = panels.get(ctx.instanceId);
        panels.delete(ctx.instanceId);
        if (!panels.size && timer) {
          clearInterval(timer);
          timer = null;
        }
        await (await server)?.close();
      },
    }),
  ],
  tools: [
    {
      name: "github_inbox_list",
      description: "Refresh and list the user's ranked GitHub inbox, rules and guidance.",
      parameters: { type: "object", properties: {} },
      handler: async () => {
        await engine.refresh();
        return text(await engine.forAi());
      },
    },
    {
      name: "github_inbox_decide",
      description: "Mark one inbox item done or unsubscribe from it. Suggests only, unless the user allowed AI to act. Protected items are refused.",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string" },
          action: { type: "string", enum: ["done", "unsubscribe"] },
          why: { type: "string", description: "One short sentence for the user" },
        },
        required: ["key", "action", "why"],
      },
      handler: async ({ key, action, why }) => text(await engine.decide(String(key), action, why)),
    },
    {
      name: "github_inbox_propose_rule",
      description: "Propose a rule for the GitHub inbox. The user approves it in the panel. Returns what it would match.",
      parameters: { type: "object", properties: { rule: RULE_SCHEMA, why: { type: "string" } }, required: ["rule", "why"] },
      handler: async ({ rule, why }) => text(await engine.proposeRule(rule, why)),
    },
    {
      name: "github_inbox_pull_request",
      description: "Read one pull request (owner/repo#number): description and diff, for a review brief.",
      parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
      handler: async ({ key }) => text(await engine.pullRequest(String(key))),
    },
  ],
});
