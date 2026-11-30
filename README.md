# GitHub inbox

A calm, visual page for GitHub Enterprise notifications, across all your repos. It runs on your own machine.

- **Waiting for you**: one tile per person who waits. Click it, act, and it moves on to the next one.
- **Your delivery**: your own PRs as a line of four stops. Written, checks, review, merge.
- **The rest**: piles. Click ✕ on what you do not care about, then let AI learn from it.

No dependencies besides Node 18 or newer. It starts with pretend data.

## Install

On the machine where your repos are:

```
node install.mjs
gh auth login --hostname github.example.com
```

Run the `start` command the installer prints and open the link. Then fill in Settings:

| Setting | What |
|---|---|
| GitHub host | For example `github.example.com` |
| AI program | `opencode`, when it is installed and connected. Empty: everything works, without prepared cards |
| Folders with your repos | Where your clones are, so AI can look into remarks on your PRs |

The token comes from the gh login and is never saved. If it lacks access to notifications:
`gh auth refresh --hostname github.example.com --scopes notifications`.

Updating: `git pull`, `node install.mjs`, then `stop` and `start`.

## What AI prepares

AI never waits for you to ask. After each refresh the server asks it for data in a fixed shape, checks it, and cuts it to size.

| For | It prepares |
|---|---|
| Each tile | A short headline, how much work, what behaves differently, where description and diff disagree, a draft answer |
| Remarks on your PR | Per remark: a fix, a reply, or "you decide". It reads your repo in a separate copy |
| Things you clicked away | Rules, when you click Learn. You choose Always, Pile up or ✕ |

**Use fix** puts the change in a separate git worktree. Nothing is committed or pushed. **Copy and open** copies the reply and opens
GitHub. Nothing is ever posted for you.

## Desktop notifications

On Linux, when someone starts waiting for you: a review request, a mention, or a reply to your comment. Your own PRs and the rest
stay silent. The first load is silent, and more than three at once become one.

- It needs `notify-send` (RHEL: `sudo dnf install libnotify`). Settings has a test button.
- Start the server from your desktop session, so it can reach the desktop.
- Clicking one opens the item, if your version of `notify-send` supports that.
- A normal conversation has no threads. There, only the first person who writes after you counts as a reply to you.

## Safety

- Rules and AI never clear: direct review requests, replies to you, your open PRs, mentions, assignments, deployment approvals,
  security alerts. This is checked in code, not in a prompt.
- A rule keeps an item when a person commented. Before clearing, it checks that nothing new came in. If loading partly fails,
  nothing is cleared automatically.
- Done on a personal review request keeps it, faded, because that person still waits.
- Everything cleared is under Cleared and can be brought back. GitHub cannot undo Done, so it returns to this page only.
- AI gets no tools, or only reading tools inside its own copy of the repo. It never gets your GitHub token.
- The server listens on 127.0.0.1 only.

The AI program gets PR descriptions, diffs, comments and, for remarks, your repo. Check that your company allows that.

## Known limits

- GitHub's API lists unread items. Something you mark Done on the website stays here until you clear it.
- "Done" needs GitHub Enterprise Server 3.13 or newer.
- The server must run for notifications to arrive. It looks every minute.

## Inside VS Code

The installer also adds skills for the Agents window: `/inbox-open`, `/inbox-sweep` (also as a local automation), `/inbox-teach` and
`/inbox-review`. Where canvases are allowed, `node install.mjs --canvas` shows the same page as a canvas.

## Commands

```
npm test        run the tests
npm run demo    pretend data on port 4173
node extension/cli.mjs
```

Rules and settings are JSON in `~/.copilot/extension-data/github-inbox-triage`.
