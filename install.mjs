// Copies the panel and its skills to your personal Copilot folder.
//   node install.mjs            panel in the integrated browser
//   node install.mjs --canvas   also as a canvas, where your organization allows canvases
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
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
if (process.argv.includes("--canvas")) {
  await cp(path.join(here, "extension"), path.join(home, "extensions", "github-inbox"), { recursive: true });
}
console.log(`Installed in ${home}.\nOpen the inbox: node "${cli}" start`);
