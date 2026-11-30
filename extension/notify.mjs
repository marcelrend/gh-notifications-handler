// Desktop notifications on Linux, through notify-send.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const WAIT_MS = 10 * 60_000;
const MAX_WAITING = 5;
const MAX_SINGLE = 3;

// notify-send reads the body as simple markup and reads backslashes as codes.
const short = (text, limit) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
const plain = (text) => text.replaceAll("\\", "\\\\").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const VERB = { review: "asks for your review", answer: "waits for your answer", approve: "waits for your approval", look: "needs your attention" };

export class Notifier {
  constructor({ url, program = "notify-send", opener = "xdg-open", platform = process.platform }) {
    Object.assign(this, { url, program, opener, platform, waiting: 0, error: null, confirmMs: 3000 });
  }

  // Clicking needs a newer notify-send. Older ones (for example on RHEL 9) still show the message.
  async clickable() {
    this.canClick ??= await run(this.program, ["--help"], { timeout: 5000 }).then(
      ({ stdout }) => ["--action", "--wait", "--print-id"].every((o) => stdout.includes(o)),
      (error) => {
        if (error.code === "ENOENT") throw new Error("notify-send was not found. On RHEL: sudo dnf install libnotify");
        return false;
      },
    );
    return this.canClick;
  }

  async send(title, body, target = "") {
    await this.show(title, body, target);
    this.error = null;
  }

  async show(title, body, target) {
    if (this.platform !== "linux") throw new Error("Desktop notifications work on Linux only.");
    const text = ["--", short(title, 80) || "GitHub inbox", plain(short(body, 160))];
    const look = ["--app-name=GitHub inbox", "--icon=mail-unread"];
    if ((await this.clickable()) && this.waiting < MAX_WAITING) {
      if (await this.showClickable([...look, "--print-id", "--wait", "--action=default=Open", ...text], target)) return;
      // Nobody confirmed it. The simple call below works, or says what is wrong.
      this.canClick = false;
    }
    await run(this.program, [...look, ...text], { timeout: 10_000 }).catch((error) => {
      throw new Error(`Desktop notifications do not work: ${String(error.stderr || error.message).trim().split("\n")[0].slice(0, 140)}`);
    });
  }

  // Resolves true once the desktop confirmed it by giving an id. Keeps waiting for a click after that.
  showClickable(args, target) {
    return new Promise((resolve) => {
      const child = spawn(this.program, args, { stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      this.waiting += 1;
      const unconfirmed = setTimeout(() => child.kill(), this.confirmMs);
      const expired = setTimeout(() => child.kill(), WAIT_MS);
      expired.unref();
      child.stdout.on("data", (d) => {
        out += d;
        if (!/^\d+\n/.test(out)) return;
        clearTimeout(unconfirmed);
        resolve(true);
      });
      child.on("error", () => {});
      child.on("close", () => {
        this.waiting -= 1;
        clearTimeout(unconfirmed);
        clearTimeout(expired);
        resolve(false);
        if (/^default$/m.test(out)) spawn(this.opener, [this.url + target], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
      });
    });
  }

  async quiet(title, body, target) {
    if (this.platform !== "linux") return;
    await this.send(title, body, target).catch((error) => void (this.error = error.message));
  }

  // Never throws: a failing desktop must not stop the inbox.
  async announce(items) {
    try {
      await this.announceNow(items);
    } catch (error) {
      this.error = error.message;
    }
  }

  async announceNow(items) {
    // Elsewhere there is simply nothing to show.
    if (this.platform !== "linux") return;
    if (items.length > MAX_SINGLE) return this.send(`${items.length} things wait for you`, [...new Set(items.map((i) => i.person.name).filter(Boolean))].slice(0, 5).join(", "));
    for (const i of items) {
      await this.send(`${i.person.name ?? "Someone"} ${VERB[i.ask] ?? VERB.look}`, i.card?.headline ?? i.title, `#${encodeURIComponent(i.key)}`);
    }
  }
}
