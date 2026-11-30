# GitHub inbox for the Agents window

A panel inside VS Code's Agents window (`code --agents`) that ranks GitHub Enterprise notifications, review requests and
your open PRs across all repos. Plain rules do the routine clearing. AI handles what rules cannot.

No dependencies. Starts with pretend data.

## Install

On the machine where the Agents window runs its sessions (inside WSL if your sessions run there):

```bash
./install.sh
```

On Windows without WSL, copy `extension` to `%USERPROFILE%\.copilot\extensions\github-inbox` and the folders in `skills` to
`%USERPROFILE%\.copilot\skills`.

1. Turn on `chat.canvases.enabled`. For sessions on a remote host, also `workbench.browser.enableRemoteProxy`.
2. Start a **new** Copilot session, send a first message, then ask: "Open my GitHub inbox".
3. In the panel, open Settings and enter your host.
4. Token: a classic personal access token with `repo` and `read:org`, in the environment variable `GH_INBOX_TOKEN`.
   Without it, the `gh` login for that host is used. The token is never saved.

To look at it in a browser without VS Code: `npm run demo`.

## What decides what

| Step | Who |
|---|---|
| Fetching, ranking, "since you last looked", who a PR waits for | Code, every 2 minutes while the panel is open |
| Clearing what your rules match | Code. New rules only sort until you tick "Automatic" |
| Turning your words into a rule | AI proposes, you approve in the panel |
| Items no rule covers | AI suggests. It acts only if you turn on "Let AI clear items itself" |
| Review brief | AI, with your own instructions from Settings |

## Teaching it

- **Teach** on an item: pick how broad, see what it matches, save. No AI involved.
- **Type it**: "Hide deploy PRs unless they fail". The chat proposes a rule.
- **Just use it**: after you clear three similar items without opening them, it offers a rule.
- **Judgement**: write what you care about in Settings.

Rules and settings are JSON in `~/.copilot/extension-data/github-inbox-triage`.

## Safety

- Rules and AI never clear: direct review requests, your open PRs, mentions, assignments, deployment approvals, security alerts.
  This is checked in code, not in a prompt.
- A rule keeps an item when a person commented, unless you tick otherwise.
- Before clearing, it checks that nothing new came in. If loading partly fails, nothing is cleared automatically.
- Everything cleared is under Cleared and can be brought back. GitHub cannot undo Done, so it returns to this panel only.
- The panel listens on 127.0.0.1 only. An AI session with terminal access could still edit the JSON files, so keep terminal
  approvals on.

## Optional automation

Create a local automation in the Agents window with this prompt, for example on weekday mornings:

> Use the inbox-sweep skill.

It must run with the Copilot harness, on this machine, so it can use these tools.

## Known limits

- Canvases are a VS Code preview and can be disabled by your organization.
- GitHub's API lists unread items. Something you mark Done on the website stays here as "read on GitHub" until you clear it.
- "Done" needs GitHub Enterprise Server 3.13 or newer.

## Test

```bash
npm test
```
