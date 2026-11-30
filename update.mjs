// One command to update: gets the newest version of this branch, installs it and restarts the server.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const run = (program, ...args) => {
  const { status, error } = spawnSync(program, args, { cwd: here, stdio: "inherit" });
  if (error) console.error(error.message);
  if (status !== 0) process.exit(status ?? 1);
};
// Own changes are never overwritten: git stops and says why.
run("git", "pull", "--ff-only");
run(process.execPath, "install.mjs", ...process.argv.slice(2));
