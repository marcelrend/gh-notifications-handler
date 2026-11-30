# GitHub inbox for the Agents window

A panel next to your chats in VS Code's Agents window (`code --agents`). It ranks GitHub Enterprise notifications, review
requests and your open PRs across all repos. Plain rules do the routine clearing. AI handles what rules cannot.

No dependencies besides Node 18 or newer. Starts with pretend data.

## Install

On the machine where your Agents sessions run (inside WSL if they run there):

```
node install.mjs
```

1. Start a new session and type `/inbox-open`, or run the `start` command the installer prints.
2. Click the link. Localhost links open in the Agents window's own browser. Add it to that browser's favorites.
3. In the panel, open Settings and enter your host.
4. Log in once with GitHub CLI, on the machine where the server runs: `gh auth login --hostname github.example.com`.
   The server reads the token from that login and never saves it.

To use a token from an environment variable instead, enter its name under "Token variable" in Settings. It must be a classic
token with `repo` and `read:org`. Restart the server after changing it (`stop`, then `start`).

If the Agents window's browser is also turned off, the same link works in any browser.

## How it works

| Step | Who |
|---|---|
| Fetching, ranking, "since you last looked", who a PR waits for | Code, every 2 minutes while the server runs |
| Clearing what your rules match | Code. New rules only sort until you tick "Automatic" |
| Turning your words into a rule | AI proposes, you approve in the panel |
| Items no rule covers | AI suggests. It acts only if you turn on "Let AI clear items itself" |
| Review brief | AI, with your own instructions from Settings |

Buttons that need AI copy a short prompt for you to paste into a chat. The skills run the local command line, so VS Code may
ask you to approve `node .../cli.mjs`. What they propose appears in the panel within seconds.

## Teaching it

- **Teach** on an item: pick how broad, see what it matches, save. No AI involved.
- **Type it**: "Hide deploy PRs from shared-workflows". The chat proposes a rule.
- **Just use it**: after you clear three similar items without opening them, it offers a rule.
- **Judgement**: write what you care about in Settings.

Rules and settings are JSON in `~/.copilot/extension-data/github-inbox-triage`.

## Safety

- Rules and AI never clear: direct review requests, your open PRs, mentions, assignments, deployment approvals, security alerts.
  This is checked in code, not in a prompt.
- A rule keeps an item when a person commented, unless you tick otherwise.
- Before clearing, it checks that nothing new came in. If loading partly fails, nothing is cleared automatically.
- Everything cleared is under Cleared and can be brought back. GitHub cannot undo Done, so it returns to this panel only.
- The server listens on 127.0.0.1 only. Commands take fixed codes, so text from GitHub never needs to be in a shell command.
- An AI session with terminal access could still edit the JSON files, so keep terminal approvals on.

## Optional automation

Create a local automation in the Agents window, for example on weekday mornings, with the prompt "Use the inbox-sweep skill."

## Canvas instead of browser

Where canvases are allowed, `node install.mjs --canvas` also installs it as a canvas. Its buttons then talk to the chat directly.
Turn on `chat.canvases.enabled` first. In VS Code 1.142 that setting also decides whether personal Copilot extensions load at all.

## Known limits

- GitHub's API lists unread items. Something you mark Done on the website stays here as "read on GitHub" until you clear it.
- "Done" needs GitHub Enterprise Server 3.13 or newer.

## Commands

```
npm test        run the tests
npm run demo    panel with pretend data in a browser
node extension/cli.mjs
```
