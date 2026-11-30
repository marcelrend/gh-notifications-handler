// Serves the panel on 127.0.0.1 only. Other websites cannot read or call it:
// the Host header is checked, there is no CORS, and changes need a secret header.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";

const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.mjs": ["app.mjs", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/favicon.svg": ["favicon.svg", "image/svg+xml"],
};
const MAX_BODY = 20_000;

export async function startServer({ engine, jobs = null, agent = null, notifier = null, ask = null, quit = null, port = 0 }) {
  const secret = randomBytes(24).toString("base64url");
  let origin = "";

  const commands = {
    refresh: async () => {
      const result = await engine.refresh({ force: true });
      // You are looking at the page, so you already see what is new.
      await engine.takeFresh();
      jobs?.prepareAll().catch(() => {});
      agent?.tick().catch(() => {});
      return result;
    },
    skip: ({ keys, quiet }) => engine.skip((Array.isArray(keys) ? keys : []).map(String), { quiet: quiet === true }),
    here: () => engine.here(),
    away: ({ since }) => engine.away(String(since)),
    back: () => engine.back(),
    hideLanding: ({ key }) => engine.hideLanding(String(key)),
    mute: ({ key, id }) => engine.mute(String(key), String(id)),
    unmute: ({ ruleId, ids }) => engine.unmute(String(ruleId), (Array.isArray(ids) ? ids : []).slice(0, 100).map(String)),
    ignoreStuck: ({ keys }) => engine.ignoreStuck((Array.isArray(keys) ? keys : []).map(String)),
    undo: async ({ ids }) => {
      for (const id of (Array.isArray(ids) ? ids : []).slice(0, 100)) await engine.restore(String(id));
    },
    ship: ({ key }) => needAgent().ship(String(key)),
    stopShip: ({ key }) => needAgent().stop(String(key)),
    answer: ({ key, task, choice, text }) => needAgent().answer(String(key), String(task), String(choice), String(text ?? "").slice(0, 4000)),
    openBranch: ({ key, title }) => needAgent().open(String(key), String(title ?? "")),
    hideBranch: ({ key }) => needAgent().hideBranch(String(key)),
    learn: () => needJobs().learn(),
    useFix: ({ key, id }) => needJobs().useFix(String(key), String(id)),
    act: ({ key, action }) => engine.act(String(key), String(action), { by: "you" }),
    open: ({ key }) => engine.opened(String(key)),
    restore: ({ id }) => engine.restore(String(id)),
    preview: ({ rule }) => engine.preview(rule),
    addRule: ({ rule }) => engine.addRule(rule),
    updateRule: ({ id, patch }) => engine.updateRule(String(id), patch ?? {}),
    removeRule: ({ id }) => engine.removeRule(String(id)),
    proposal: ({ id, accept, auto }) => engine.answerProposal(String(id), accept === true, { auto: auto === true }),
    suggestion: ({ id, accept, auto }) => engine.answerSuggestion(String(id), accept === true, { auto: auto === true }),
    testNotification: () => {
      if (!notifier) throw new Error("Notifications come from the server that \"start\" runs.");
      return notifier.send("GitHub inbox", "Notifications work.");
    },
    settings: ({ patch }) => engine.saveSettings(patch ?? {}),
    quit: () => {
      if (!quit) throw new Error("This panel cannot be stopped from here.");
      quit();
    },
    ask: async ({ kind, key, text }) => {
      if (!ask) throw new Error("Chat is only available inside the Agents window.");
      await ask({ kind: String(kind), key: String(key ?? ""), text: String(text ?? "").slice(0, 2000) });
    },
  };

  function needJobs() {
    if (!jobs) throw new Error("AI is not available here.");
    return jobs;
  }

  function needAgent() {
    if (!agent) throw new Error("The agent is not available here.");
    return agent;
  }

  const server = http.createServer(async (request, response) => {
    const reply = (status, type, body) => {
      response.writeHead(status, {
        "content-type": type,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy":
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'",
      });
      response.end(body);
    };
    const json = (status, value) => reply(status, "application/json", JSON.stringify(value ?? {}));
    try {
      if (`http://${request.headers.host}` !== origin) return json(403, { error: "Host not allowed." });
      const { pathname } = new URL(request.url, origin);

      if (request.method === "GET" && FILES[pathname]) {
        const [name, type] = FILES[pathname];
        let body = await readFile(new URL(`./ui/${name}`, import.meta.url), "utf8");
        if (name === "index.html") body = body.replace("__SECRET__", secret);
        return reply(200, type, body);
      }

      const given = Buffer.from(String(request.headers["x-inbox-secret"] ?? ""));
      const wanted = Buffer.from(secret);
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return json(403, { error: "Reload the panel." });
      if (request.headers.origin && request.headers.origin !== origin) return json(403, { error: "Origin not allowed." });

      if (request.method === "GET" && pathname === "/state") return json(200, { ...(await engine.snapshot()), wsl: process.env.WSL_DISTRO_NAME ?? null, jobs: jobs?.status() ?? { active: [], failed: [] }, notifyError: notifier?.error ?? null });
      if (request.method === "POST" && pathname === "/command") {
        if (request.headers["content-type"] !== "application/json") return json(415, { error: "JSON only." });
        const chunks = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > MAX_BODY) return json(413, { error: "Too large." });
          chunks.push(chunk);
        }
        const { name, ...input } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!Object.hasOwn(commands, name)) return json(400, { error: "Unknown command." });
        return json(200, (await commands[name](input)) ?? { ok: true });
      }
      return json(404, { error: "Not found." });
    } catch (error) {
      return json(500, { error: error.message });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    url: `${origin}/`,
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}
