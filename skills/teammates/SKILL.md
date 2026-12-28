---
name: teammates
description: Read or post to the user's chats with their agent team (the Teammates plugin), add or edit teammates, or see what the team is working on. Use when the user mentions a teammate by name, wants a new teammate or channel, or asks what the team said or is doing.
---

# Teammates

The Teammates plugin runs a small team of agents the user chats with. Each teammate is a folder in `~/.bb/teammates/agents/<id>/` with an `AGENT.md` (frontmatter: name, role, color, skills, optional provider, model, reasoning and access, `default: true` for the lead; body: `## Personality` and `## Instructions`). Each runs in its own hidden bb thread, `Team · <Name> (<role>)`. To add or change one, create or edit that folder's AGENT.md; the team reloads on its own.

- `bb teammates members` lists the teammates and their folders.
- `bb teammates work [--team]`, `bb teammates todo [--team]` and `bb teammates context <project> --as <name>` show what the team, or one teammate, is doing.
- `bb teammates log [--limit n]` prints the latest messages.
- `bb teammates say --to <name|#channel> "<text>"` posts as the user. Only when the user asked you to.
- `bb teammates later [--team]` lists messages the user saved for later. `later done <id>` closes one they've dealt with, `later postpone <id> --in 2h` moves it.

Teammates themselves use `work start|continue|done|block`, `threads --project <p>`, `todo add|done`, `note`, `ask <name>` and `recall`.

Where jobs run: `work start --branch <b>` uses the project's checkout, and its own worktree only when another thread is working there or uncommitted changes block the switch. `work done <id>` closes a job and cleans up its worktree, keeping branches with commits that aren't pushed.

Teammates can sit in group folders (`<Folder>/<id>/AGENT.md`) with shared instructions in `<Folder>/FOLDER.md`.

Settings: `bb plugin config teammates`.
