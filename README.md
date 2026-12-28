# Teammates

A [bb](https://getbb.app) plugin: chat with a team of agents you make yourself. Each has a name, a job, a personality and a memory. They do the work in ordinary bb threads and come back with the result. The plugin also brings its own sidebar: your team on top, your threads sorted below.

![A chat with Kai, with the team and the threads in the sidebar](screenshots/chat.png)

## Install

```sh
bb plugin install https://github.com/YusufLisawi/bb-teammates
```

## Start

1. Install the plugin. Your team shows up at the top of the sidebar.
2. Say hello to Nora, the manager, or pick Kai (developer) or Ada (research and writing).
3. Press **New teammate** to make your own: a name, what they do, a look, and how they should work.

You need an agent provider set up in bb, such as Claude Code or Codex. Teammates and the jobs they start use your plan or API credit.

## The sidebar

bb uses it by itself once the plugin is installed. From top to bottom:

- **Team**: your teammates, channels and reminders. Click the title to fold it. Hover it for a new folder, teammate or channel.
- **Needs attention**, **In progress** and **Done**: threads that wait for you, run, or finished and aren't read yet.
- **Pinned**: threads you want close by.
- **Projects**: a folder per project, with its threads. Right-click (or hold, on a phone) a project to make folders inside it, and a thread to move, pin, rename or archive it. Drag threads to reorder or move them.

The sliders button at the top picks what shows and in what order. It can also turn bb's own page links into icon tiles.

To go back to bb's own list, open **Settings → Appearance → Sidebar thread list** and pick **Thread list**. To reach your teammates from there, search bb for **Open Teammates**. They sit in a row above their chats.

## Teammates are folders

`~/.bb/teammates/agents/<id>/` holds one teammate (the **Teammates folder** setting moves it):

- `AGENT.md`: who they are. The top holds `name`, `role`, `color`, `skills`, optional `provider`, `model`, `reasoning` and `access`, `work-provider`, `work-model` and `work-reasoning` for the jobs they start, and `default: true` for the one your messages go to when nobody is named. Below it: personality and instructions in plain markdown.
- `skills/`: skills only they use.
- `MEMORY.md` and `projects/`: notes they keep.

Edit the file or use their profile (the gear in the title bar). A change applies from their next message. Removing a teammate moves the folder to `.trash`.

**Folders** group teammates, by department for example: `<Folder>/<id>/AGENT.md`. An optional `FOLDER.md` holds instructions everyone in it shares. Drag teammates to reorder or move them.

**Channels** are chats with a few teammates. Without an `@Name` the lead answers.

Skills for the jobs they open are in `~/.bb/teammates/skills`. Two come with the plugin: `full-stack-dev` and `qa-check`.

## Access

Teammates start with **Auto**: they ask before risky steps, and the question shows in the chat. Agents without that mode start with **Edits**, which asks before commands. **Full** never asks. Set it for everyone in the plugin's settings, or for one teammate in their profile. Automations they create for themselves run in their own thread.

## Work

Teammates keep their own turns short and open bb threads for real work. `bb teammates` is the command they use, and you can too:

- `bb teammates work start --project <p> --title "…" --prompt-stdin` opens a thread, on a branch or in its own worktree when the checkout is busy. `work` lists jobs, `work done` closes one.
- `bb teammates ask <name> --prompt "…"` asks another teammate. The answer comes back to the one who asked.
- `bb teammates todo`, `note` and `context <project>` keep a backlog and notes per project.
- `bb teammates recall "…"` searches every old chat.

A few rules keep jobs quick (`src/pace.ts`):

- **One job, one fresh agent.** It builds the thing, tries it, fixes it and shows it.
- **Your own words go along** with every job, with sign-in details, bank and ID numbers taken out. The filter catches common forms, not every secret, so don't paste passwords into a chat.
- **A worn-out agent** (its context was compacted 3 times or more) makes room for a fresh one with `--fresh`.
- **No second check**, except once for money, contracts, customer data or real messages to people, or when you ask.

## Messages

- Teammates write short, plain messages. One that's too long or full of jargon goes back to its author once before it's posted (`src/brief.ts`).
- A question ends with buttons when a tap can answer it (`src/choices.ts`).
- What agents say to each other is hidden. The two bubbles in the title bar show it.
- The clock on a message saves it for later, and it comes back until you press Done. **Reminders** in the sidebar shows them all.
- Notifications go through bb's own, on web, desktop and phone. Choose how many in the settings or per teammate.

## Voice

The waveform button starts a live call; the mic dictates. By default bb's voice service listens and your browser speaks, with no key. ElevenLabs, OpenAI, Groq and Deepgram are optional: set a key in the plugin's settings. Only what you say is sent; silence isn't.

To add a provider, copy the closest file in `src/server/voice/`, add it to the lists in `index.ts`, and give it a key setting in `server.ts` (`keyFor`).

## What leaves your machine

- Messages go to the agent provider you use in bb.
- Voice goes to the voice services you pick.
- Search in old chats stays on your machine. Set **Long memory** to `openai` to also search by meaning; that sends chat messages to OpenAI.

Chats, jobs and reminders are in the plugin's own database on your bb server.

## Develop

The chats are in `src/app`, the sidebar in `src/sidebar`, and the server half in `server.ts` and `src/server`.

```sh
npm install
npm run typecheck
bb plugin build .
bb plugin install .
```

## License

MIT
