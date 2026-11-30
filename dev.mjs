// Runs the panel in a normal browser, without the Agents window.
import os from "node:os";
import path from "node:path";
import { Engine } from "./extension/engine.mjs";
import { startServer } from "./extension/server.mjs";
import { dataDir } from "./extension/store.mjs";

const demo = process.argv.includes("--demo");
const engine = new Engine(demo ? path.join(os.tmpdir(), "github-inbox-demo") : dataDir());
const server = await startServer({ engine, port: Number(process.env.PORT ?? 4173) });
await engine.refresh({ force: true });
console.log(server.url);
