// Copies the panel and its skills to your personal Copilot folder, and (re)starts the server.
//   node install.mjs            panel in the integrated browser
//   node install.mjs --canvas   also as a canvas, where your organization allows canvases
import { spawnSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const home = process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot");
const app = path.join(home, "github-inbox");
const cli = path.join(app, "cli.mjs");

await cp(path.join(here, "extension"), app, { recursive: true });
for (const name of await readdir(path.join(here, "skills"))) {
  const text = await readFile(path.join(here, "skills", name, "SKILL.md"), "utf8");
  const target = path.join(home, "skills", name);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "SKILL.md"), text.replaceAll("__CLI__", () => `node "${cli}"`));
}
const canvas = path.join(home, "extensions", "github-inbox");
if (process.argv.includes("--canvas") || (await stat(canvas).catch(() => null))) await cp(path.join(here, "extension"), canvas, { recursive: true });
console.log(`Installed in ${home}.`);
process.exitCode = spawnSync(process.execPath, [cli, "restart"], { stdio: "inherit" }).status ?? 1;
