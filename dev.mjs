// Runs the panel in a normal browser, without the Agents window.
import os from "node:os";
import path from "node:path";
import { Agent } from "./extension/agent.mjs";
import { Engine } from "./extension/engine.mjs";
import { Jobs } from "./extension/jobs.mjs";
import { Notifier } from "./extension/notify.mjs";
import { startServer } from "./extension/server.mjs";
import { dataDir } from "./extension/store.mjs";

const demo = process.argv.includes("--demo");
const engine = new Engine(demo ? path.join(os.tmpdir(), "github-inbox-demo") : dataDir());
const jobs = new Jobs(engine);
const port = Number(process.env.PORT ?? 4173);
const notifier = new Notifier({ url: `http://127.0.0.1:${port}/` });
const agent = new Agent(engine, jobs, { notifier });
const server = await startServer({ engine, jobs, agent, notifier, port });
const after = () => {
  jobs.prepareAll().catch(() => {});
  agent.tick().catch(() => {});
};
await engine.refresh({ force: true });
after();
engine.keepFresh(60, after);
console.log(server.url);
