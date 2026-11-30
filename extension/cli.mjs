#!/usr/bin/env node
// Command line for the skills, and the local server for the panel.
// Arguments are deliberately simple codes: text from GitHub must never end up in a shell command.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Agent } from "./agent.mjs";
import { Engine } from "./engine.mjs";
import { Jobs } from "./jobs.mjs";
import { Notifier } from "./notify.mjs";
import { startServer } from "./server.mjs";
import { dataDir } from "./store.mjs";

const PORT = Number(process.env.GH_INBOX_PORT ?? 4174);
const URL_HERE = `http://127.0.0.1:${PORT}/`;
const REFRESH_SECONDS = 60;
export const REASONS = {
  finished: "It is finished and needs nothing from you",
  automated: "It is an automated message",
  "not-relevant": "It does not match what you care about",
  "status-only": "It is only a status update",
};

const HELP = `Usage: cli.mjs <command>
  start                         open the panel server in the background
  serve                         the same, in this terminal
  stop                          stop the panel server
  restart                       stop and start
  list                          refresh and print the ranked inbox as JSON
  decide <key> <action> <why>   action: done, unsubscribe. why: ${Object.keys(REASONS).join(", ")}
  propose <key> <number> <action>   propose rule choice <number> of that item (see "choices" in list)
  draft                         print the path of the rule draft file
  propose-draft                 propose the rule in the draft file
  pull-request <owner/repo#n>   print description and diff as JSON`;

// Returns the page secret when our panel already runs on the port.
async function running() {
  try {
    const page = await (await fetch(URL_HERE, { signal: AbortSignal.timeout(2000) })).text();
    return /name="inbox-secret" content="([\w-]+)"/.exec(page)?.[1] ?? null;
  } catch {
    return null;
  }
}

async function serve(engine) {
  let server;
  const quit = () => setTimeout(async () => {
    await server.close();
    process.exit(0);
  }, 50);
  const jobs = new Jobs(engine);
  const notifier = new Notifier({ url: URL_HERE });
  const agent = new Agent(engine, jobs, { notifier });
  server = await startServer({ engine, jobs, agent, notifier, port: PORT, quit });
  const after = async () => {
    await notifier.announce(await engine.takeFresh().catch(() => []));
    jobs.prepareAll().catch(() => {});
    agent.tick().catch(() => {});
  };
  engine.keepFresh(REFRESH_SECONDS, after);
  engine.refresh().then((result) => result?.skipped || after()).catch(() => {});
  console.log(`The inbox is at ${server.url}`);
}

async function start() {
  if (await running()) return console.log(`The inbox is at ${URL_HERE}`);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "serve"], { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  child.unref();
  for (let i = 0; i < 40; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (await running()) return console.log(`The inbox is at ${URL_HERE}`);
  }
  throw new Error(`The server did not start. Run "serve" to see why. Port ${PORT} may be in use (change GH_INBOX_PORT).`);
}

async function stop() {
  const secret = await running();
  if (!secret) return console.log("It was not running.");
  await fetch(`${URL_HERE}command`, {
    method: "POST",
    headers: { "x-inbox-secret": secret, "content-type": "application/json" },
    body: JSON.stringify({ name: "quit" }),
  });
  // The port must be free before a new one can start.
  for (let i = 0; i < 40; i += 1) {
    if (!(await running())) return console.log("Stopped.");
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("The server did not stop.");
}

const print = (value) => console.log(JSON.stringify(value, null, 1));

async function main([command, ...args]) {
  const root = dataDir();
  const engine = new Engine(root);
  const draft = path.join(root, "rule-draft.json");
  switch (command) {
    case "start": return start();
    case "serve": return serve(engine);
    case "stop": return stop();
    case "restart":
      await stop();
      return start();
    case "list":
      await engine.refresh();
      return print(await engine.forAi());
    case "decide": {
      const [key, action, why] = args;
      if (!Object.hasOwn(REASONS, why ?? "")) throw new Error(`Give one of these reasons: ${Object.keys(REASONS).join(", ")}.`);
      return print(await engine.decide(String(key), action, REASONS[why]));
    }
    case "propose": {
      const [key, number, action] = args;
      const item = Object.values(await engine.snapshot()).filter(Array.isArray).flat().find((i) => i.key === key);
      const choice = item?.candidates[Number(number) - 1];
      if (!choice) throw new Error("No such item or choice. Run list again.");
      return print(await engine.proposeRule({ name: choice.label.slice(0, 120), when: choice.when, action }, "Based on what you asked."));
    }
    case "draft":
      await mkdir(root, { recursive: true });
      await writeFile(draft, '{ "name": "", "action": "done", "when": {} }\n', { flag: "wx" }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
      return console.log(draft);
    case "propose-draft":
      return print(await engine.proposeRule(JSON.parse(await readFile(draft, "utf8")), "Based on what you asked."));
    case "pull-request": return print(await engine.pullRequest(String(args[0])));
    default: return console.log(HELP);
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
