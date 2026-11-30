# GitHub inbox

A calm, visual page for GitHub Enterprise notifications, across all your repos. It runs on your own machine.

- **Waiting for you**: one tile per person who waits. Click it, act, and it moves on to the next one.
- **Your delivery**: your own PRs as a line of stops. Checks, AI review (if you use one), review, merge. One phrase says where it is.
- **Where it landed**: your merged PRs, with a square per repo that gets them.
- **Stuck updates**: open PRs of your update bot that do not get in by themselves.
- **No action needed**: nobody waits for you here. Each pile says why, and Clear can always be brought back.

No dependencies besides Node 18 or newer. It starts with pretend data.

## Install

On the machine where your repos are:

```
node install.mjs
gh auth login --hostname github.example.com
```

Open the link the installer prints. Then fill in Settings:

| Setting | What |
|---|---|
| GitHub host | For example `github.example.com` |
| AI program | `opencode`, when it is installed and connected. Empty: everything works, without prepared cards |
| Folders with your repos | Where your clones are, so AI can look into remarks on your PRs |
| AI reviewer on PRs | Login of the bot that comments on PRs |
| Update bot | Login of the bot that opens update PRs, for example Renovate |
| Repos to watch for it | `owner/repo, owner/repo`. Empty: the repos you cloned (at most 100) |

The token comes from the gh login and is never saved. If it lacks access to notifications:
`gh auth refresh --hostname github.example.com --scopes notifications`.

Updating is one command: `node update.mjs`. It gets the newest version, installs it and restarts the server. An open page reloads itself.

## What AI prepares

AI never waits for you to ask. After each refresh the server asks it for data in a fixed shape, checks it, and cuts it to size.

| For | It prepares |
|---|---|
| Each tile | A short headline, how much work, what behaves differently, where description and diff disagree, a draft answer |
| Remarks on your PR | Per remark: a fix, a reply, or "you decide". It reads your repo in a separate copy |
| Things you clicked away | Rules, when you click Learn. You choose Always, Pile up or ✕ |

**Use fix** puts the change in a separate git worktree. Nothing is committed or pushed. **Copy and open** copies the reply and opens
GitHub. Only Ship sends something to GitHub.

## Ship

Click **Ship** on a row of Your delivery. The agent opens the PR if there is none, reviews it once, and then handles failed checks,
conflicts and comments until it is merged. **You merge.** It needs an AI program and a clone of the repo.

- **Questions** are tiles in Waiting for you, with two or three answers, or your own words. The agent goes on with the rest meanwhile.
- **Stop** stops it right away. What was pushed stays.

Two dials in Settings say how far it goes alone, one for AI comments, checks and conflicts, one for people's comments. One step further, it asks.

| | Step | AI (starts at 3) | People (starts at 1) |
|---|---|---|---|
| 1 | Explain what it means | ✓ | ✓ |
| 2 | Fix it in a separate copy | ✓ | ✓ |
| 3 | Push and reply | ✓ | ✓ |
| 4 | Resolve the thread | ✓ | never |
| 5 | Decide when in doubt | ✓ | never |

At every level:

- It never merges, never force pushes, and only works on your own open PRs.
- A question or doubt by a person, or a comment by someone outside the repo, always comes to you.
- Changes to dot files (so also `.github`), scripts, `package.json`, Makefile, Dockerfile and CODEOWNERS always ask.
- After two failed tries it asks, and after ten pushes in a day too. A PR that changed meanwhile is looked at again first.
- It only changes existing files. Pull before you go on in your own clone.
- A reply you did not read first says "Written by an AI agent". It mentions nobody and closes no issues.
- Git hooks do not run for its commits, your checks on GitHub do. When it opens a PR it pushes your commits, so there your hooks run.
- On a fork, or without a clone, it only replies.

## Not interested in

An open update PR has buttons to stop it. **ui-kit updates** clears the updates that come from ui-kit, in every repo, now and later.
**all of shop** does it for one repo. Only buttons that can work are shown, and Undo brings everything back.

The origin comes from the title, the branch and the links in the PR. A PR that updates several things has none. If the author is not
a bot, only updates by that same author are cleared.

The draft answer on a tile is only text to copy. The page sends nothing and learns nothing from it.

## Your bots

With the logins in Settings, with or without `[bot]`:

- **AI reviewer**: each PR shows if it ran and how many of its inline comments are not resolved. For more than 50 threads it
  does not claim that all are resolved.
- **Update bot**: checked every 10 minutes. Stuck means checks failed, a merge conflict, changes requested, checks that hang for a day,
  or open for 3 days. ✕ hides one until it is stuck for another reason. Drafts are skipped.

## What sorts itself out

| What | How it works |
|---|---|
| **Off the hook** | Your team was asked to review, and a colleague did it, or the PR is merged or closed. It moves to one pile. A PR you were asked for by name, were mentioned in, or reviewed yourself never goes there |
| **Since your last look** | A PR you reviewed shows how many files changed since, and your remarks: green is resolved, blue has new code, an open square is untouched. **What's new** opens only those changes, also after a force push |
| **Where it landed** | After you merge: a square per repo with an update PR that brings it in. Green is in, blue is open, orange is stuck. Looks back 14 days, checks every 10 minutes, and goes away a day after it is in everywhere |
| **Back from holiday** | After 4 days without a click on the page, it opens with a few big cards instead of the board. Settled and Only updates go in one click, with Undo. In Settings you can start it yourself |

- Files are compared with what they were in the commit you reviewed, so a merge of the main branch counts too if it touches files of the PR.
- Where it landed knows an update PR by a link to your PR, or by the repo name in its title if it was opened after you merged.
  Such a PR may bring in an older version, and an update without either is missed. Repos you cannot read are not shown.
- Clearing from these lists is not a lesson for AI. Protected items, and items whose details could not be loaded, stay.

## Desktop notifications

On Linux, when someone starts waiting for you: a review request, a mention, or a reply to your comment. Also for a question by the
agent. Everything else stays silent. The first load is silent, and more than three at once become one.

- It needs `notify-send` (RHEL: `sudo dnf install libnotify`). Settings has a test button.
- Start the server from your desktop session, so it can reach the desktop.
- Clicking one opens the item, if your version of `notify-send` supports that.
- A normal conversation has no threads. There, only the first person who writes after you counts as a reply to you.

## Safety

- Rules and AI never clear: direct review requests, replies to you, your open PRs, mentions, assignments, deployment approvals,
  security alerts. This is checked in code, not in a prompt.
- A bot's update PR that only names you in its text is not a mention by a person. Not interested in an origin also clears review
  requests that a bot made on a bot's PR. A review request or mention by a person stays.
- A rule keeps an item when a person commented. Before clearing, it checks that nothing new came in. If loading partly fails,
  nothing is cleared automatically.
- Done on a personal review request keeps it, faded, because that person still waits.
- Everything cleared is under Cleared, with Bring back. GitHub cannot undo Done, so it returns to this page only.
- AI gets no tools, or only reading tools inside its own copy of the repo. It never gets your GitHub token. It answers with data, and
  code decides with your dials what happens, so a comment cannot talk it into more.
- The server listens on 127.0.0.1 only.

The AI program gets PR descriptions, diffs, comments and, for remarks and Ship, your repo and the logs of failed checks. Check that your company allows that.

## Known limits

- GitHub's API lists unread items. Something you mark Done on the website stays here until you clear it.
- "Done" needs GitHub Enterprise Server 3.13 or newer.
- The server must run for notifications to arrive. It looks every minute.

## Inside VS Code

The installer also adds skills for the Agents window: `/inbox-open`, `/inbox-sweep` (also as a local automation), `/inbox-teach` and
`/inbox-review`. Where canvases are allowed, `node install.mjs --canvas` shows the same page as a canvas.

## Commands

```
node update.mjs update and restart
npm test        run the tests
npm run demo    pretend data on port 4173
node extension/cli.mjs
```

Rules and settings are JSON in `~/.copilot/extension-data/github-inbox-triage`.
