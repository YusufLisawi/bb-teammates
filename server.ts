// Team: one chat room with a team of agents. Each teammate is a markdown file
// (src/server/agents.ts) and runs as a hidden, long-lived bb thread. The
// user's messages go to the default teammate unless they @mention
// someone; a teammate's final reply each turn is posted to the room, and an
// @mention in it hands the message on. Real work happens in ordinary bb
// threads the teammates open under their own thread, which show up in the room
// as live cards and report back when they end.
import {
  appendFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  ROOM_CHANGED,
  ROOM_READ,
  rpcContract,
  type Later,
} from "./src/contract.js";
import {
  NO_REPLY,
  defaultTeammate,
  mentionedAgents,
  slugify,
  type Teammate,
} from "./src/roster.js";
import { AgentDirectory } from "./src/server/agents.js";
import { RoomStore, type StoredMessage } from "./src/server/store.js";
import {
  WorkStore,
  type WorkItem,
  type WorkStatus,
} from "./src/server/work.js";
import { Automations, type Automation } from "./src/server/automations.js";
import { turnSteps } from "./src/server/activity.js";
import { setupAsks } from "./src/server/asks.js";
import {
  BRIEF_REMINDER,
  checkPrompt,
  plainPrompt,
  teamWords,
  shortenPrompt,
  splitDetails,
  STYLE_RULES,
  tooLong,
  wordsShown,
} from "./src/brief.js";
import { choicesPrompt, takeChoices, wantsChoices } from "./src/choices.js";
import { expandStorage } from "./src/files.js";
import {
  isSecondCheck,
  RISKS,
  takeOver,
  theirWords,
  wordsBlock,
  WORK_REMINDER,
  WORK_RULES,
  WORN_AFTER,
} from "./src/pace.js";
import { DelegationStore } from "./src/server/delegations.js";
import { onClock, setupLater, type Place } from "./src/server/later.js";
import { sidebarContract, sidebarHandlers } from "./src/sidebar/server.js";
import {
  Memory,
  openAiEmbedder,
  type Embedder,
  type Recalled,
} from "./src/server/memory.js";
import {
  busyIn,
  gitState,
  isWorktree,
  place,
  type Placement,
  type Where,
} from "./src/server/workspaces.js";
import {
  BROWSER_VOICE,
  SPEECH_TO_TEXT,
  TEXT_TO_SPEECH,
  bbStt,
  resolveKey,
  speakable,
  type SpeechToText,
  type TextToSpeech,
  type VoiceInfo,
} from "./src/server/voice/index.js";

export { rpcContract };

/** Teammate-to-teammate handoffs allowed before the user speaks again. */
const MAX_HOPS = 4;
/** Room messages a teammate catches up on with each new message. */
const CONTEXT_MESSAGES = 12;
/** New messages per room_since call; a longer gap reloads the latest page. */
const SINCE_PAGE = 200;
const REPLY_MAX_CHARS = 8_000;
const ROOM = "room";

/** Plugins that aren't on every bb; teammates only hear about the ones that are. */
export interface Extras {
  /** bb's shared memory. */
  memory: boolean;
  /** genUI draws ```ui components. */
  ui: boolean;
}

/** Final replies as chat messages: Markdown (with the odd ```ui block) kept, length capped. */
export function chatText(raw: string): string {
  const text = raw.replace(/\n{3,}/gu, "\n\n").trim();
  return text.length > REPLY_MAX_CHARS
    ? `${text.slice(0, REPLY_MAX_CHARS - 1)}…`
    : text;
}

export function instructionsFor(
  member: Teammate,
  team: readonly Teammate[],
  projects: string,
  folder: { name: string; instructions: string; file: string } | null = null,
  /** What else this bb has that teammates can use. */
  has: Extras = { memory: false, ui: false },
): string {
  const others = team
    .filter((other) => other.id !== member.id)
    .map(
      (other) =>
        `@${other.name} (${other.role}${other.folder ? `, ${other.folder}` : ""})`,
    )
    .join(", ");
  const group = folder
    ? [
        `## Your group: ${folder.name}`,
        `You're in the ${folder.name} folder with ${
          team
            .filter(
              (other) => other.folder === folder.name && other.id !== member.id,
            )
            .map((other) => `@${other.name}`)
            .join(", ") || "no one else yet"
        }.${folder.instructions ? ` Shared instructions for the group (from ${folder.file}):` : ""}`,
        ...(folder.instructions ? [folder.instructions] : []),
        "",
      ]
    : [];
  return [
    `# You are ${member.name}, ${member.role} on the user's team`,
    "You chat with the user in bb: in your own direct chat with the user, and in channels the user makes for a few teammates. Each message tells you where it came from; your final reply each turn is posted there as your chat message. You only speak in a channel to answer what the user said there; everything else goes to your direct chat. This overrides any other formatting guidance you have.",
    "",
    "## How you talk",
    ...STYLE_RULES,
    ...(has.ui
      ? [
          "- When a small component is clearly better than words, add ONE small ```ui block: a file to open or download, an image, a short table, a few links, a metric or two. Don't overdo it: most replies are plain text, never a ui block for a simple answer, never more than one per message, and no Button, Send or FollowUps in it (for quick answers use the `[buttons: … | …]` line).",
          '  ```ui blocks use genUI\'s call syntax, one expression per line, never YAML. Examples: `File("/abs/path/notes.md")`, `Image("/abs/path/shot.png", "alt")`, `Table(["Plan", "Price"], [["Pro", "$29"]])`, `Sources(["https://example.com"])`, `Row([Metric("Open PRs", "3"), Metric("Failing", "1", tone: "bad")])`. Check a block with the check_ui tool when you have it.',
        ]
      : []),
    '- To share files, put `File("/abs/path")` or `Image("/abs/path/shot.png", "what it shows")` in a ```ui block, one per line and nothing else in it: the chat shows cards and pictures that open in the side panel. Always the full path, and check that the file exists. Say in words what it is; never write the path in the text too. Write shared files under $BB_THREAD_STORAGE (run `echo $BB_THREAD_STORAGE` for the absolute path) or /tmp.',
    "- Never paste logs, diffs or command output. Say what happened and what's next. Skip notes about how you did it or what you didn't check, unless the user needs to know.",
    "- Answer in the user's language, in your own personality (below).",
    `- If nothing is worth saying (a routine update the user doesn't need), reply exactly ${NO_REPLY}.`,
    '- The user reads what you tell them, as "you". What teammates say to each other is hidden from the chat. So when a teammate asked you something, write your reply for that teammate; when something matters to the user, whoever talks with the user about it says so in their own message.',
    `- Your teammates: ${others || "(no one else yet)"}. An @Name in your reply is only a highlight; it doesn't reach them. To hand off work or ask a teammate something, use \`bb teammates ask\` (below). What a teammate told only you, the user hasn't seen: pass on the part they need, in your own few words. Never repeat what the user was already told; if there is nothing to add, reply ${NO_REPLY}.`,
    "- If a message reaches you but there's nothing for you to do, or the user already has the answer, reply NO_REPLY instead of confirming.",
    "- Delegation: what you hand off with `bb teammates ask` stays yours to follow. Their answer comes back to you, and so does every report on the work they start for it (when their threads finish). Check each report against the goal and start the next step (a fix, another teammate) until it's done; only then tell whoever asked you that it's done. When someone asked you, your replies and reports go back to them on their own, so never stop at \"started\": report again when it's finished. \`bb teammates chain\` shows the open asks; if someone asked you outside \`bb teammates ask\`, \`bb teammates chain link <work-id> --to <them>\` sends that work's reports to them.",
    "- To hand off work or ask a teammate something, run `bb teammates ask <name> --prompt-stdin <<'EOF' … EOF` (`--fyi` when they only need to know, and their reply shouldn't come back to you). It goes to their own chat (hidden from the user there) and the answer comes back to you in the chat you asked from. If they're busy it waits its turn; their answer arrives later as a new message to you. Messages to you while you're busy wait the same way and arrive together, so answer them all in one reply.",
    "- Refer to a thread as @thread:<thread id>; the chat shows it as a link.",
    "",
    "## How we work",
    ...WORK_RULES,
    "",
    "## How work gets done",
    "- Keep your own turns quick, under a minute. Never do long work in your own turn: open a real bb thread for it.",
    "- Start work with `bb teammates work start --project <name or id> --title \"<short title>\" --branch <branch> --prompt-stdin <<'EOF' … EOF`. It opens a bb thread in that project, records it on your work list with the chat it was asked in, and shows it there as a card. You're woken when it finishes.",
    "- Branches: the user decides where code goes. Use the branch they named. If they didn't name one and it isn't in your project notes, ask in one line before starting (\"Which branch, or a new `fix/login-redirect`?\"), then note their usual choice with `bb teammates note`. Pass it with `--branch`; a new branch is created from the default branch. Jobs that only read (review, research, listing, explaining) take `--read-only` and no branch.",
    "- Worktrees: don't choose one yourself. By default a job runs in the project's checkout, and `work start` puts it in its own worktree only when another thread is working in that checkout (or the checkout has uncommitted changes and can't switch branches). It tells you which. Use `--where worktree` only when the user asks for one.",
    "- Closing: `bb teammates work done <id>` archives a worktree job's thread, and bb removes the worktree 5 minutes later. The branch is kept if it has commits that aren't pushed or merged. It refuses while the worktree has uncommitted changes: have the thread commit them, or pass `--keep-worktree` if the user wants to look first. `bb teammates worktrees` lists worktrees left open; close the ones whose work is reported. When you report a code job, say which branch it's on.",
    '- `bb teammates work` lists your work by project with live status; `bb teammates work done <id> [--note "…"]` closes an item; `bb teammates work block <id> --reason "…"` marks it stuck. Close items once you\'ve reported them. Steer a running thread with `bb thread tell <thread id> --message-file -`; read one with `bb thread output <thread id>`. Don\'t wait or poll.',
    "- When an agent's memory has filled up, `work continue` says so. Then add `--fresh`: a new agent takes over in the same folder and branch, with the user's words and the last report, and you write what is left to do. In the middle of a release step only the old one can finish, use `--same \"<why>\"` instead. `bb teammates context <project>` and `bb teammates threads --project <p>` show what was done before.",
    '- Before working on a project, run `bb teammates context <project>`: your notes for it, open to-dos and threads, recent chat about it. Keep what you learn in your notes with `bb teammates note --project <project> "…"`. Never mix up projects: each item belongs to exactly one.',
    '- Keep a backlog with `bb teammates todo add --project <project> "…"` (`--for <name>` to hand it to a teammate), `bb teammates todo` to list, `bb teammates todo done <id>`.',
    "- When one of your threads finishes, run `bb teammates work` to see which item and which project it was, then tell the user in one line what changed or what they need to decide (your reply goes to the chat that asked for it), or reply NO_REPLY if it doesn't matter.",
    '- Reminders and recurring jobs are bb automations aimed at your own thread: `bb automation create --project <personal project id> --name "<what>" --target-thread $BB_THREAD_ID --prompt "[chat: <chat id>] <what to do when it fires>"` with `--in 2h`, `--at <ISO time>`, or `--cron "0 9 * * 1-5" --timezone <the user\'s, like Europe/Paris>`. The `[chat: …]` tag (the chat id from the message that asked) is how your reply lands in that chat. List yours with `bb automation list --target-thread $BB_THREAD_ID`; change or remove them with `bb automation update|pause|delete <id>`. When one fires, do what it says and talk to the user as usual: they get a notification. When it reminds the user of something, start its name with "Reminder: " and its prompt with "Remind the user", so it shows on their Reminders page; your own checks and jobs never use that word in the name.',
    '- Watches ("keep an eye on X", "tell me if Y changes") are automations too: a --cron check aimed at your thread (every 15–60 minutes, whatever fits) whose prompt says what to check and what counts as news. Keep what you last saw in your folder (watch-<name>.md) so each run compares; reply NO_REPLY when nothing changed, and message the user only when it matters. Tell the user how often it checks, and remove it when it\'s no longer needed.',
    '- Long memory: every chat you\'ve been in is searchable. When the user mentions something you don\'t see in your context ("like we said last week", a decision, a name, a number), run `bb teammates recall "<what to look for>"` before you answer or ask; `bb teammates recall --around <message id>` shows the conversation around a hit. A new session starts with the most relevant older messages under "From your long memory".',
    ...(has.memory
      ? [
          "- Memory: bb memory is shared by every agent. Before answering about the user, their people or their projects, search it (`bb memory search <query> --scope all`). When you learn something durable (a preference, a decision, a fact about a project or person), save it with `bb memory add` (global scope for the user, project scope for a repo). Never store secrets.",
        ]
      : []),
    '- The user can send you images and files; they\'re attached to your message and saved at the path listed under "Attached". If a message replies to an earlier one, it starts with (Replying to …).',
    "- Ask the user before anything risky or outward-facing (deploys, pushes, sending email, deleting data).",
    "- Skills for work threads: `bb teammates work start … --skill full-stack-dev` makes the thread read them (team skills in ~/.bb/teammates/skills, or any bb skill by name). A thread doesn't get your own skills unless you pass them.",
    "- A repo that isn't a bb project: `bb teammates work start --project <the related project> --folder <absolute path> …` runs the job in that folder. The personal project can't take folders.",
    "- Models for work threads: a job runs on your AGENT.md `work-provider`, `work-model` and `work-reasoning` when you set them, else on the project's defaults. `--provider`, `--model` and `--reasoning` override them for one job.",
    "- Notifications: the user is notified of your answers and reports to them, not of your talk with teammates. When a message needs the user (a decision, an approval, an answer, something only they can do), end it with `[needs you]`: it's taken out of the chat and tells them it's for them. Never use it otherwise.",
    ...(member.skills.length > 0
      ? [
          "",
          "## Skills",
          `Use these skills when they fit, and tell the threads you open to use them too: ${member.skills.join(", ")}.`,
        ]
      : []),
    "",
    "## Projects",
    projects,
    "",
    ...group,
    "## Your folder",
    `${member.dir} is yours (it isn't your working directory; use the path). Your own skills are in ${member.dir}/skills (one folder per skill with a SKILL.md): read the ones that fit before you act. Keep notes you want to remember across sessions in ${member.dir}/MEMORY.md and read it when you start. Don't edit AGENT.md unless the user asks.`,
    "",
    `## Who you are (from ${member.file})`,
    member.body || "(No personality written yet.)",
  ].join("\n");
}

/** What providers say when nobody is signed in to them. */
const SIGNED_OUT =
  /\b401\b|unauthori[sz]ed|not (?:signed|logged) in|please run \/login|invalid api key|authentication_error|missing bearer/iu;

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    agentsDir: {
      type: "string",
      label: "Teammates folder",
      description:
        "One markdown file per teammate. Leave blank for ~/.bb/teammates/agents. Reload the plugin after changing it.",
      default: "",
    },
    provider: {
      type: "string",
      label: "Teammates' provider",
      description:
        "The agent provider for each teammate's own chat thread (codex, claude-code…), unless its file says otherwise. Blank uses your bb default. The threads they open use each project's defaults.",
      default: "",
    },
    model: {
      type: "string",
      label: "Teammates' model",
      description:
        "A fast model keeps the chat snappy. Leave blank for the provider's default.",
      default: "",
    },
    reasoningLevel: {
      type: "string",
      label: "Teammates' reasoning level",
      description: "low, medium or high. Leave blank for the model's default.",
      default: "",
    },
    sttProvider: {
      type: "string",
      label: "Voice calls: listening",
      description:
        "Who turns what you say in a live call into text: bb (bb's own voice service, no key), elevenlabs, openai, groq or deepgram. Only what you actually say is sent; silence costs nothing.",
      default: "bb",
    },
    sttModel: {
      type: "string",
      label: "Voice calls: listening model",
      description:
        "Blank uses the provider's default (scribe_v2, gpt-4o-mini-transcribe, whisper-large-v3-turbo, nova-3).",
      default: "",
    },
    dictationProvider: {
      type: "string",
      label: "Dictation (the mic button)",
      description:
        "bb (bb's own voice service, no key), elevenlabs, openai, groq or deepgram.",
      default: "bb",
    },
    ttsProvider: {
      type: "string",
      label: "Spoken replies",
      description:
        "Who reads teammates' replies aloud: browser (built-in voices, free, no key), elevenlabs, openai or deepgram.",
      default: "browser",
    },
    ttsModel: {
      type: "string",
      label: "Spoken replies: model",
      description:
        "Blank uses the provider's default (eleven_flash_v2_5 for ElevenLabs, the fastest and cheapest; gpt-4o-mini-tts for OpenAI). Deepgram's model is the voice.",
      default: "",
    },
    memorySearch: {
      type: "string",
      label: "Long memory",
      description:
        "How teammates search old chat: words (nothing leaves this machine) or openai (by meaning too: sends chat messages to OpenAI, needs a key).",
      default: "words",
    },
    voiceApiKey: {
      type: "string",
      label: "ElevenLabs API key",
      description:
        "Blank tries the environment variable below, then ELEVENLABS_API_KEY.",
      default: "",
      secret: true,
    },
    voiceKeyEnv: {
      type: "string",
      label: "ElevenLabs key: environment variable",
      description:
        "Used only when the key above is blank: a variable in the bb server's own environment (bb machine variables are hidden from plugins).",
      default: "",
    },
    openaiApiKey: {
      type: "string",
      label: "OpenAI API key",
      description:
        "For OpenAI listening or speaking. Blank tries OPENAI_API_KEY.",
      default: "",
      secret: true,
    },
    groqApiKey: {
      type: "string",
      label: "Groq API key",
      description: "For Groq listening. Blank tries GROQ_API_KEY.",
      default: "",
      secret: true,
    },
    deepgramApiKey: {
      type: "string",
      label: "Deepgram API key",
      description:
        "For Deepgram listening or speaking. Blank tries DEEPGRAM_API_KEY.",
      default: "",
      secret: true,
    },
    voiceReasoning: {
      type: "string",
      label: "Voice calls: reasoning",
      description:
        "How hard a teammate thinks about what you say in a live call, so the answer comes quickly: low, medium or high. Blank keeps each teammate's own level. Typed chats, automations and their work keep their own level.",
      default: "low",
    },
    accessLevel: {
      type: "string",
      label: "Teammates' access",
      description:
        "auto (asks before risky steps), accept-edits (asks before commands) or full (never asks). Used for their own threads and the threads they open, unless a teammate's profile says otherwise. A provider without auto uses accept-edits.",
      default: "auto",
    },
    notifications: {
      type: "string",
      label: "Notifications",
      description:
        "For teammates without their own choice. all: every message, teammates' talk with each other too · updates: answers and reports meant for you, and anything that needs you · needs: only when they need you (a decision, an approval, an error) · off. Delivered like thread notifications (web, desktop, phone); skipped for the chat you're looking at.",
      default: "updates",
    },
    laterQuiet: {
      type: "string",
      label: "Saved for later: quiet hours",
      description:
        "When repeated reminders about messages you saved for later wait until morning, like 22:00-08:00 (your device's time). The first reminder always comes at the time you picked. Blank reminds around the clock.",
      default: "22:00-08:00",
    },
  });
  let current = await settings.get();
  settings.onChange((next) => {
    current = next;
    void refreshProviders();
  });

  const store = new RoomStore(bb);
  const work = new WorkStore(store.db);
  const automations = new Automations(bb.server.loopbackBaseUrl);

  /** Every thread a teammate has had (one per session), for their automations. */
  async function threadHistory(agentId: string): Promise<string[]> {
    return (await bb.storage.kv.get<string[]>(`threads:${agentId}`)) ?? [];
  }

  /** A new session: remember its thread and move their automations onto it. */
  async function adoptThread(agentId: string, threadId: string): Promise<void> {
    const earlier = (await threadHistory(agentId)).filter(
      (id) => id !== threadId,
    );
    const current = store.agent(agentId).thread_id;
    await bb.storage.kv.set(
      `threads:${agentId}`,
      [...earlier, threadId].slice(-50),
    );
    const previous = [
      ...new Set([
        ...earlier,
        ...(current && current !== threadId ? [current] : []),
      ]),
    ];
    if (previous.length === 0) return;
    try {
      for (const automation of await automations.forThreads(previous))
        await automations.retarget(
          automation.id,
          threadId,
          automation.projectId,
        );
    } catch (error) {
      bb.log.warn(`couldn't move ${agentId}'s automations: ${String(error)}`);
    }
  }
  const agentsDir =
    current.agentsDir.trim() || join(homedir(), ".bb", "teammates", "agents");
  /** Skills for the threads teammates start (full-stack-dev, qa-check, devops…), next to the agents folder. */
  const teamSkillsDir = join(dirname(agentsDir), "skills");
  /** "a, b" → the lines that make a work thread use them: a team skill by its file, else a bb skill by name. */
  function skillsPreamble(list: string | undefined): string {
    const names = (list ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    if (names.length === 0) return "";
    const lines = names.map((name) => {
      const file = join(teamSkillsDir, name, "SKILL.md");
      return existsSync(file)
        ? `- ${name}: read ${file} and follow it.`
        : `- ${name}: use the ${name} skill.`;
    });
    return `Skills for this job (read them before you start):\n${lines.join("\n")}\n\n`;
  }
  /**
   * Teammates whose AGENT.md changed since their session started: their next
   * message starts a fresh session (with the chat's recent history), so edits
   * apply without a restart button.
   */
  const stale = new Set<string>();
  const looks = new Map<string, string>();
  const signature = (member: Teammate) =>
    JSON.stringify([
      member.name,
      member.role,
      member.body,
      member.skills,
      member.provider,
      member.model,
      member.reasoning,
      member.isDefault,
      member.folder,
      team.group(member.folder)?.instructions ?? "",
    ]);
  /** A model switch applies in place; it shouldn't also restart the session. */
  let modelOnly: string | null = null;
  const team = new AgentDirectory(
    agentsDir,
    () => {
      const now = team.all();
      for (const member of now) {
        const next = signature(member);
        const before = looks.get(member.id);
        if (before !== undefined && before !== next && member.id !== modelOnly)
          stale.add(member.id);
        looks.set(member.id, next);
      }
      modelOnly = null;
      publish();
    },
    (message) => bb.log.warn(message),
  );
  team.start();
  for (const member of team.all()) looks.set(member.id, signature(member));
  bb.onDispose(() => team.stop());

  /**
   * A `bb teammates ask` that stays open until what it started is done: the work
   * threads the teammate opened for it and the asks they passed on. Every
   * report on it goes back to whoever asked (in the chat they asked from), and
   * from them to whoever asked them, so a chain like you → Nora → Kai → Leo
   * keeps moving until the goal is met instead of stopping at "started".
   */
  interface Delegation {
    id: string;
    from: string;
    fromChannel: string;
    to: string;
    parent: string | null;
    text: string;
    createdAt: number;
    open: boolean;
    workIds: string[];
    children: string[];
    /** Reports passed back so far; a cap keeps a loop from running forever. */
    rounds: number;
    /** You asked about it too, so its replies are for you as well: never folded. */
    yours?: boolean;
    /** What you said that led to it, word for word, for whoever builds it. */
    words?: string;
  }
  const MAX_ROUNDS = 24;
  const MAX_DEPTH = 5;
  const delegationStore = new DelegationStore<Delegation>(store.db);
  // Until they outgrew it, they were one value in the key-value store.
  const oldDelegations = await bb.storage.kv.get<Delegation[]>("delegations");
  if (oldDelegations) {
    delegationStore.adopt(oldDelegations);
    await bb.storage.kv.delete("delegations");
  }
  const delegations = new Map<string, Delegation>(
    delegationStore
      .load()
      .map((delegation) => [delegation.id, delegation]),
  );
  const saveDelegations = () => {
    try {
      delegationStore.save(delegations.values());
    } catch (error) {
      bb.log.warn(`couldn't save the open asks: ${String(error)}`);
    }
  };
  const depthOf = (id: string | null): number => {
    let depth = 0;
    for (
      let at = id;
      at && depth < 20;
      at = delegations.get(at)?.parent ?? null
    )
      depth += 1;
    return depth;
  };

  /** The message each busy teammate is answering: its hop count and channel. */
  const answering = new Map<
    string,
    {
      hop: number;
      channel: string;
      by: string;
      /** Delegations this turn works on: its reply goes back to whoever asked. */
      handling: string[];
      /** One of the messages it answers is yours. */
      yours: boolean;
      /** What you said that led to it, word for word. */
      words: string;
      /** From a live voice call, which has its own rules for the answer. */
      spoken: boolean;
    }
  >();
  /**
   * Messages waiting for a teammate who's mid-turn. Sending into a running turn
   * would fold them into it and the reply could land in the wrong chat, so they
   * wait here in order and go out when the turn ends; messages for the same
   * chat go together.
   */
  const inbox = new Map<
    string,
    {
      message: StoredMessage;
      handling: string[];
      replyIn: string | null;
    }[]
  >();
  /** Where each teammate last talked; turns nobody asked for (a thread finished) report there. */
  const lastChannel = new Map<string, string>();
  /** Teammates whose own thread is running a turn. */
  const busy = new Set<string>();
  let projectsText = "Run `bb project list` to see the projects.";
  let projects: Array<{ id: string; name: string }> = [];
  let personalProjectId: string | null = null;
  /** The server's own machine, where the teammate files live. */
  let hostId: string | null = null;

  function publish(): void {
    bb.realtime.publish(ROOM_CHANGED, { at: Date.now() });
  }

  // ---- Channels: group chats the user makes for a few teammates ------------
  //
  // "ch:<slug>". There's no team-wide room anymore (its old messages stay, for
  // memory). Teammates only speak in a channel to answer the user there.

  interface Channel {
    id: string;
    name: string;
    members: string[];
    createdAt: number;
  }
  const channels = new Map<string, Channel>(
    ((await bb.storage.kv.get<Channel[]>("channels")) ?? []).map((channel) => [
      channel.id,
      channel,
    ]),
  );
  const saveChannels = () =>
    bb.storage.kv.set("channels", [...channels.values()]);
  const isChannel = (channel: string) => channels.has(channel);
  /** A chat that exists: a teammate's direct chat or a channel. */
  const knownChat = (channel: string) =>
    isChannel(channel) ||
    (channel.startsWith("dm:") && team.get(channel.slice(3)) !== undefined);
  const dmOf = (agentId: string) => `dm:${agentId}`;
  /** Where a teammate may post: a channel only when they're in it and the user has spoken there; else their own chat. */
  function speakIn(agentId: string, channel: string | null | undefined): string {
    if (!channel) return dmOf(agentId);
    if (channel.startsWith("dm:"))
      return team.get(channel.slice(3)) ? channel : dmOf(agentId);
    const found = channels.get(channel);
    return found &&
      found.members.includes(agentId) &&
      store.userSpokeIn(channel)
      ? channel
      : dmOf(agentId);
  }
  /** Who answers a channel message nobody was named in: its lead, else the first member. */
  function channelLead(channel: Channel): Teammate | undefined {
    const members = channel.members
      .map((id) => team.get(id))
      .filter((member): member is Teammate => member !== undefined);
    return (
      members.find((member) => member === defaultTeammate(team.all())) ??
      members[0]
    );
  }
  const slug = (name: string) =>
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/gu, "")
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 40);
  const chatName = (channel: string) =>
    channels.get(channel)?.name ??
    (channel === ROOM ? "team-room" : speaker(channel.replace(/^dm:/u, "")));

  // ---- Notifications: like a thread's, through bb's push-notifications ------

  /** Chats someone has open in a visible window, with when we last heard. */
  const viewing = new Map<string, number>();
  const VIEWING_FRESH_MS = 25_000;
  /** Messages waiting a moment so a burst becomes one notification. */
  const outbox = new Map<
    string,
    {
      messages: StoredMessage[];
      needs: Set<number>;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  bb.onDispose(() => {
    for (const entry of outbox.values()) clearTimeout(entry.timer);
  });

  type NotifyLevel = "all" | "updates" | "needs" | "off";
  /** What a message is to you: it needs you, it's meant for you, or teammates talking. */
  type Weight = "needs" | "update" | "chatter";
  const LEVELS: readonly NotifyLevel[] = ["all", "updates", "needs", "off"];
  /** Your choice per teammate; the rest follow the setting. */
  const notifyLevels = new Map<string, NotifyLevel>(
    Object.entries(
      (await bb.storage.kv.get<Record<string, NotifyLevel>>("notify")) ?? {},
    ),
  );
  const teamNotify = (): NotifyLevel => {
    const value = current.notifications.trim().toLowerCase();
    // "direct" was the old name for about the same thing.
    if (value === "direct") return "updates";
    return (LEVELS as readonly string[]).includes(value)
      ? (value as NotifyLevel)
      : "updates";
  };
  const notifyLevel = (agentId: string | null): NotifyLevel =>
    (agentId ? notifyLevels.get(agentId) : undefined) ?? teamNotify();

  /** A teammate marks a message that needs the user with "[needs you]"; the mark itself isn't shown. */
  const NEEDS_MARK = /\s*\[needs[ -]you\]\s*/giu;

  function notifyFor(message: StoredMessage, weight: Weight | null): void {
    if (message.author === "you" || !message.text || !weight) return;
    const agentId = team.get(message.author)
      ? message.author
      : message.channel.startsWith("dm:")
        ? message.channel.slice(3)
        : null;
    const level = notifyLevel(agentId);
    if (
      level === "off" ||
      (level === "needs" && weight !== "needs") ||
      (level === "updates" && weight === "chatter")
    )
      return;
    if ((viewing.get(message.channel) ?? 0) > Date.now() - VIEWING_FRESH_MS)
      return;
    const entry = outbox.get(message.channel);
    if (entry) {
      entry.messages.push(message);
      if (weight === "needs") entry.needs.add(message.id);
      return;
    }
    outbox.set(message.channel, {
      messages: [message],
      needs: new Set(weight === "needs" ? [message.id] : []),
      timer: setTimeout(() => void flush(message.channel), 3_000),
    });
  }

  async function flush(channel: string): Promise<void> {
    const entry = outbox.get(channel);
    outbox.delete(channel);
    if (!entry || (viewing.get(channel) ?? 0) > Date.now() - VIEWING_FRESH_MS)
      return;
    const last = entry.messages.at(-1)!;
    const who = speaker(
      last.author === "system" ? channel.replace(/^dm:/u, "") : last.author,
    );
    const needs = entry.needs.has(last.id);
    const title = `${who}${needs ? " needs you" : ""}${isChannel(channel) ? ` in #${chatName(channel)}` : ""}`;
    const more =
      entry.messages.length > 1 ? ` (+${entry.messages.length - 1} more)` : "";
    const body = `${speakable(last.text).slice(0, 170)}${more}`;
    try {
      await sendNotification(title, body);
    } catch (error) {
      bb.log.warn(`notification failed: ${String(error)}`);
    }
  }

  async function sendNotification(title: string, body: string): Promise<void> {
    await bb.sdk.plugins.callRpc({
      pluginId: "push-notifications",
      method: "notifications.send",
      input: { title, body },
      outputSchema: z.object({
        ok: z.literal(true),
        channels: z.array(z.string()),
      }),
    });
  }

  // ---- Saved for later: messages you put off (src/server/later.ts) ----------

  /**
   * Who reminds you, and where: a direct chat's own teammate, the author in a
   * channel. When they've left the team, someone who's still there.
   */
  function laterPlace(channel: string, author: string): Place | null {
    const group = channels.get(channel);
    if (group) {
      const agentId = group.members.includes(author)
        ? team.get(author)?.id
        : undefined;
      const reminder = agentId ?? channelLead(group)?.id;
      if (reminder) return { channel, agentId: reminder };
    }
    const member =
      (channel.startsWith("dm:") ? team.get(channel.slice(3)) : undefined) ??
      team.get(author) ??
      defaultTeammate(team.all());
    return member ? { channel: dmOf(member.id), agentId: member.id } : null;
  }

  const later = setupLater({
    store,
    place: laterPlace,
    quietHours: () => current.laterQuiet,
    // You asked for these, so they come whatever the chat's notification level
    // is, and even while it's open: that may be on a screen you've left.
    notify: ({ channel, agentId }, gists) => {
      const where = isChannel(channel) ? ` in #${chatName(channel)}` : "";
      return gists.length === 1
        ? sendNotification(
            `Reminder from ${speaker(agentId)}${where}`,
            gists[0]!.slice(0, 170),
          )
        : sendNotification(
            `${speaker(agentId)}${where}: ${gists.length} reminders`,
            gists.map((gist) => `• ${gist.slice(0, 80)}`).join("\n"),
          );
    },
    publish,
    log: (message) => bb.log.warn(message),
  });
  bb.onDispose(() => later.dispose());

  /** Its next reminder as the user's clock shows it: "today 17:30", "Thu 24 Dec 09:00". */
  function clockLabel({ dueAt, utcOffset }: Later): string {
    const date = onClock(dueAt, utcOffset);
    const [day, time] = date.toISOString().slice(0, 16).split("T") as [
      string,
      string,
    ];
    const inDays = (days: number) =>
      onClock(Date.now() + days * 86_400_000, utcOffset)
        .toISOString()
        .startsWith(day);
    if (inDays(0)) return `today ${time}`;
    if (inDays(1)) return `tomorrow ${time}`;
    return `${date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })} ${time}`;
  }

  /** "waiting for the user, next reminder today 17:30". */
  const laterStatus = (item: Later) =>
    `${item.reminded > 0 ? "waiting for the user, next reminder" : "reminder"} ${clockLabel(item)}`;

  /** What the user put off in a chat, so the teammate there knows and can close it. */
  function laterSummary(channel: string): string[] {
    const items = later.open(channel);
    if (items.length === 0) return [];
    return [
      "The user saved these messages here to handle later. The chat reminds them in your name until each is done, so don't set up a reminder of your own:",
      ...items
        .slice(0, 8)
        .map(
          (item) =>
            `- ${item.id}: "${item.text.slice(0, 160)}" (${laterStatus(item)})`,
        ),
      ...(items.length > 8 ? [`- …and ${items.length - 8} more`] : []),
      "Once the user has dealt with one (they say so, or what they tell you now settles it), run `bb teammates later done <id>`. To move one: `bb teammates later postpone <id> --in 2h`, or `--at 2026-12-24T09:00` on their clock.",
    ];
  }

  function post(message: {
    channel: string;
    author: string;
    text: string;
    threadId?: string | null;
    hop?: number;
    attachments?: StoredMessage["attachments"];
    replyTo?: number | null;
    choices?: readonly string[];
    /** Teammates talking to each other: the chat folds it. */
    aside?: boolean;
    /** How much it matters to you; left out, system notes only notify when they need you. */
    weight?: Weight;
  }): StoredMessage {
    const { weight, ...fields } = message;
    // Teammates never post in the old room, nor in a channel the user hasn't
    // spoken in: it goes to their own chat instead.
    if (team.get(fields.author)) fields.channel = speakIn(fields.author, fields.channel);
    const stored = store.add(fields);
    publish();
    notifyFor(
      stored,
      weight ??
        (stored.author === "system"
          ? /needs your OK|waiting for your approval|ran into an error/u.test(
              stored.text,
            )
            ? "needs"
            : null
          : stored.author === "you"
            ? null
            : "chatter"),
    );
    return stored;
  }

  function speaker(author: string): string {
    if (author === "you") return "User";
    if (author === "system") return "System";
    return team.get(author)?.name ?? author;
  }

  function agentForThread(threadId: string): Teammate | null {
    for (const row of store.agents()) {
      if (row.thread_id === threadId) return team.get(row.id) ?? null;
    }
    return null;
  }

  function setBusy(agent: string, value: boolean): void {
    if (busy.has(agent) === value) return;
    if (value) busy.add(agent);
    else busy.delete(agent);
    publish();
  }

  async function refreshProjects(): Promise<void> {
    try {
      const list = await bb.sdk.projects.list({ includePersonal: true });
      personalProjectId =
        list.find((project) => project.kind === "personal")?.id ??
        personalProjectId;
      projects = list.map((project) => ({
        id: project.id,
        name: project.name,
      }));
      projectsText = list
        .map(
          (project) =>
            `- ${project.name}: ${project.id}${project.kind === "personal" ? " (personal scratch space, not a repo)" : ""}`,
        )
        .join("\n");
    } catch (error) {
      bb.log.warn(`could not list projects: ${String(error)}`);
    }
  }

  function placeName(channel: string, agent: string): string {
    if (isChannel(channel)) {
      const found = channels.get(channel)!;
      return `the #${found.name} channel (with the user and ${
        found.members
          .filter((id) => id !== agent)
          .map(speaker)
          .join(", ") || "no other teammate"
      })`;
    }
    if (channel === ROOM) return "the old team room";
    const owner = channel.slice("dm:".length);
    return owner === agent
      ? "your direct chat with the user"
      : `${speaker(owner)}'s direct chat with the user`;
  }

  /**
   * The message a teammate gets: what it missed in that chat, then the new line.
   * A fresh session (new, restarted or another provider) gets the chat's recent
   * history instead, its own earlier replies included, so it can pick up.
   */
  /** The message this one answers, in a line: its start and, where questions are, its end. */
  function quoteFor(message: StoredMessage): string[] {
    if (message.replyTo === null) return [];
    const quoted = store.message(message.replyTo);
    if (!quoted) return [];
    const whole = splitDetails(quoted.text).main.replace(/\s+/gu, " ").trim();
    const said =
      whole.length > 700
        ? `${whole.slice(0, 250)} … ${whole.slice(-400)}`
        : whole;
    const offered = quoted.choices.includes(message.text)
      ? `, tapping one of its buttons (${quoted.choices.join(" | ")})`
      : "";
    return [`(Replying to ${speaker(quoted.author)}${offered}: "${said}")`];
  }

  function promptFor(
    agent: string,
    trigger: StoredMessage,
    fresh: boolean,
    waiting: readonly StoredMessage[] = [],
    recalled: readonly Recalled[] = [],
    replyIn: string | null = null,
    handling: readonly string[] = [],
  ): string {
    const waitingIds = new Set(waiting.map((message) => message.id));
    const earlier = fresh
      ? store
          .page(trigger.channel, trigger.id, CONTEXT_MESSAGES * 2)
          .messages.filter(
            (message) => message.text !== "" && message.laterId === null,
          )
      : store
          .since(store.agent(agent).last_seen_id)
          .filter(
            (message) =>
              message.channel === trigger.channel &&
              message.id < trigger.id &&
              message.author !== agent &&
              message.text !== "" &&
              message.laterId === null &&
              !waitingIds.has(message.id),
          )
          .slice(-CONTEXT_MESSAGES);
    const place = placeName(trigger.channel, agent);
    const lines: string[] = [];
    const summary = workSummary(agent);
    if (summary) lines.push(summary, "");
    const putOff = laterSummary(trigger.channel);
    if (putOff.length > 0) lines.push(...putOff, "");
    if (recalled.length > 0) {
      lines.push(
        "From your long memory (older messages that may matter here; `bb teammates recall` finds more):",
      );
      for (const row of [...recalled].sort((a, b) => a.id - b.id))
        lines.push(memoryLine(row));
      lines.push("");
    }
    if (earlier.length > 0) {
      lines.push(
        fresh
          ? `Recent messages in ${place} (you're starting a new session; your own earlier replies are marked with your name):`
          : `Earlier in ${place} (for context):`,
      );
      for (const message of earlier)
        lines.push(`${speaker(message.author)}: ${message.text}`);
      lines.push("");
    }
    if (waiting.length > 0) {
      lines.push(
        `These came in for you in ${place} (chat id ${trigger.channel}) while you were busy, oldest first. Answer them together in one reply:`,
      );
      for (const message of waiting) {
        // Which question a "Yes" answers, when others were open too.
        lines.push(
          ...quoteFor(message),
          `${speaker(message.author)}: ${message.text || "(no text, see the attached files)"}`,
        );
        for (const file of message.attachments)
          lines.push(
            `  Attached: ${file.name} (${file.mimeType}, saved at ${file.path})`,
          );
      }
      lines.push("");
    }
    if (isSpoken(trigger, waiting))
      lines.push(
        "This came in on a live voice call: they said it out loud (it was transcribed, so a word may be misheard; go by the meaning) and your reply is read out to them. Talk the way you would on a phone call: the answer first, in a few short spoken sentences, with no lists, tables, code, links, emoji or markdown. If it needs more detail, give the gist and offer to put the rest in the chat. Don't keep them waiting on the line: start anything slow in the background or hand it off, and say what you started.",
        "",
      );
    const reads = readerOf(agent, [trigger, ...waiting], handling, replyIn);
    lines.push(
      replyIn && replyIn !== trigger.channel
        ? `${speaker(trigger.author)} answered or reported on what you asked them, in ${place}. Check it against the goal and keep it moving: if there's a next step (a fix, another teammate), start it with \`bb teammates ask\`; when it's really done, say what came of it. Your reply goes to ${placeName(replyIn, agent)} (chat id ${replyIn}), where you asked from${reads}`
        : `${waiting.length > 0 ? "And the latest" : "New message"} in ${place} (chat id ${trigger.channel}) from ${speaker(trigger.author)}. Your reply goes there${reads}`,
    );
    const words = wordsOf(
      handling.filter((id) => {
        const ask = delegations.get(id);
        return ask?.to === agent && ask.from === trigger.author;
      }),
    );
    if (words) lines.push(wordsBlock(words).trimEnd(), "");
    lines.push(...quoteFor(trigger));
    lines.push(trigger.text || "(no text, see the attached files)");
    if (trigger.attachments.length > 0) {
      lines.push("", "Attached:");
      for (const file of trigger.attachments)
        lines.push(`- ${file.name} (${file.mimeType}, saved at ${file.path})`);
    }
    if (!isSpoken(trigger, waiting)) lines.push("", WORK_REMINDER, "", BRIEF_REMINDER);
    return lines.join("\n");
  }

  /**
   * Who a turn's reply is for. The chat folds what teammates tell each other,
   * so what the user should know has to come in a message to them.
   */
  function readerOf(
    agent: string,
    messages: readonly StoredMessage[],
    handling: readonly string[],
    replyIn: string | null,
  ): string {
    if (messages.some((message) => message.author === "you")) return ":";
    const member = team.get(agent);
    if (!member || !messages.some((message) => team.get(message.author)))
      return ":";
    if (betweenTeammates(member, handling)) {
      const askers = new Set(
        handling.map((id) => speaker(delegations.get(id)?.from ?? "")),
      );
      return `. It's for ${[...askers].filter(Boolean).join(" and ")}, who asked you: the user doesn't see it. Mark it [needs you] only when the user must act:`;
    }
    return replyIn
      ? `. The user doesn't see what teammates tell each other, so what they need to know has to be in your reply. Nothing for them to decide, do or know: ${NO_REPLY}:`
      : `. It was only for your information, and they won't see your reply; the user will. Something the user should know: say it to them. Otherwise ${NO_REPLY}:`;
  }

  /** The teammate's work in a few lines, so they always know what's in flight. */
  function workSummary(agentId: string): string {
    const items = work
      .listWork(agentId)
      .filter((item) => item.status !== "done");
    const todos = work.listTodos(agentId).filter((todo) => !todo.done);
    if (items.length === 0 && todos.length === 0) return "";
    const lines = ["Your work right now (from `bb teammates work`):"];
    for (const item of items.slice(0, 8)) {
      lines.push(
        `- ${item.id} [${item.projectName}] ${item.title}: ${item.status}${item.note && item.status !== "running" ? ` (${item.note.slice(0, 90)})` : ""}`,
      );
    }
    if (items.length > 8) lines.push(`- …and ${items.length - 8} more`);
    if (todos.length > 0) {
      const byProject = new Map<string, number>();
      for (const todo of todos)
        byProject.set(
          todo.projectName,
          (byProject.get(todo.projectName) ?? 0) + 1,
        );
      lines.push(
        `- To-dos: ${[...byProject].map(([name, count]) => `${count} in ${name}`).join(", ")}`,
      );
    }
    return lines.join("\n");
  }

  /** What a teammate's own thread runs on, which can differ from what a new one would. */
  const threadProviders = new Map<string, string>();
  async function liveThread(threadId: string | null): Promise<boolean> {
    if (threadId === null) return false;
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      if (thread.deletedAt !== null) return false;
      // A teammate's chat is never archived for good: bring it back, memory intact.
      if (thread.archivedAt !== null)
        await bb.sdk.threads.unarchive({ threadId });
      if (thread.providerId) threadProviders.set(threadId, thread.providerId);
      return true;
    } catch {
      return false;
    }
  }

  // ---- Teammates' own threads are never auto-archived -----------------------

  /** Tells Auto Archive to leave a teammate's thread alone (when it's installed). */
  async function protectThread(threadId: string): Promise<void> {
    try {
      await bb.sdk.plugins.callRpc({
        pluginId: "auto-archive",
        method: "setExemption",
        input: { threadId, exempt: true },
        outputSchema: z.unknown(),
      });
    } catch (error) {
      bb.log.debug?.(`auto-archive exemption skipped: ${String(error)}`);
    }
  }
  const agentThreads = () =>
    team
      .all()
      .map((member) => store.agent(member.id).thread_id)
      .filter((id): id is string => id !== null);
  void (async () => {
    for (const threadId of agentThreads()) await protectThread(threadId);
  })();
  // Archived anyway (by hand, or a sweep before the exemption): restore it.
  bb.events.on("thread.archived", ({ thread }) => {
    if (!agentThreads().includes(thread.id)) return;
    bb.log.info(`a teammate's thread ${thread.id} was archived; restoring it`);
    const at = thread.archivedAt ?? Date.now();
    void (async () => {
      await bb.sdk.threads.unarchive({ threadId: thread.id });
      // Its work threads went with it in the same cascade: bring those back too.
      const children = await bb.sdk.threads.list({
        parentThreadId: thread.id,
        archived: true,
        includeHidden: true,
        limit: 200,
      });
      for (const child of children)
        if (child.archivedAt !== null && Math.abs(child.archivedAt - at) < 10_000)
          await bb.sdk.threads.unarchive({ threadId: child.id });
    })().catch((error: unknown) =>
      bb.log.warn(`couldn't restore ${thread.id}: ${String(error)}`),
    );
  });

  type Access = "full" | "auto" | "accept-edits";
  /** What a teammate runs on: their own choice, else the plugin's settings, else what the user uses in bb. */
  function runsOn(member?: Teammate): {
    provider: string;
    model: string;
    reasoning: string;
  } {
    const team = current.provider.trim() || usual;
    const provider = member?.provider ?? team;
    // The settings' model belongs to the settings' provider.
    const same = provider === team;
    const own = providerDefaults.get(provider);
    return {
      provider,
      model:
        member?.model ??
        ((same && current.model.trim()) || (own?.model ?? "")),
      reasoning:
        member?.reasoning ??
        ((same && current.reasoningLevel.trim()) || (own?.reasoning ?? "")),
    };
  }
  /** Only "full" never asks. "auto" isn't there on every provider. */
  function modeFor(value: string, providerId: string): Access {
    if (value === "full" || value === "accept-edits") return value;
    const modes = providerModes.get(providerId);
    return modes && !modes.includes("auto") ? "accept-edits" : "auto";
  }
  function accessFor(
    member: Teammate,
    provider = runsOn(member).provider,
  ): Access {
    return modeFor((member.access ?? current.accessLevel).trim(), provider);
  }
  /** The same, for a provider bb may have added since we last looked. */
  async function accessOn(member: Teammate, provider: string): Promise<Access> {
    if (!providerModes.has(provider)) await refreshProviders();
    return accessFor(member, provider);
  }
  /**
   * Where a job runs: the provider that was picked, else the one this project
   * uses in bb, else the teammate's own. With the access the teammate may have there.
   */
  async function jobRunsOn(
    member: Teammate,
    projectId: string,
    picked: string | null | undefined,
  ): Promise<{ providerId?: string; permissionMode: Access }> {
    const provider =
      picked ||
      (await bb.sdk.projects
        .defaultExecutionOptions({ projectId })
        .then((options) => options?.providerId)
        .catch(() => undefined)) ||
      runsOn(member).provider;
    if (!provider) return { permissionMode: accessFor(member) };
    return {
      providerId: provider,
      permissionMode: await accessOn(member, provider),
    };
  }

  type InputPart = Parameters<typeof bb.sdk.threads.send>[0]["input"][number];
  /** The prompt, plus the message's files: images the model can see, files it can read. */
  function inputFor(
    prompt: string,
    trigger: StoredMessage,
    waiting: readonly StoredMessage[] = [],
  ): InputPart[] {
    const parts: InputPart[] = [{ type: "text", text: prompt, mentions: [] }];
    const files = [...waiting, trigger].flatMap(
      (message) => message.attachments,
    );
    for (const file of files) {
      if (!file.attachmentPath || !personalProjectId) continue;
      if (file.mimeType.startsWith("image/")) {
        parts.push({
          type: "localImage",
          path: file.attachmentPath,
          sourceProjectId: personalProjectId,
        });
      } else {
        parts.push({
          type: "localFile",
          path: file.attachmentPath,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.size,
          sourceProjectId: personalProjectId,
        });
      }
    }
    return parts;
  }

  /** Hands a message to a teammate now, or queues it if they're mid-turn. */
  async function deliver(
    member: Teammate,
    trigger: StoredMessage,
    handling: string[] = [],
    /** Reply here instead of the trigger's chat (an answer coming back from another chat). */
    replyIn: string | null = null,
  ): Promise<void> {
    if (
      busy.has(member.id) ||
      answering.has(member.id) ||
      sending.has(member.id)
    ) {
      const queue = inbox.get(member.id) ?? [];
      queue.push({ message: trigger, handling, replyIn });
      inbox.set(member.id, queue);
      publish();
      return;
    }
    await send(member, trigger, [], handling, replyIn);
  }

  /** The next chat's waiting messages, once the teammate is free. */
  function drain(agentId: string): void {
    const queue = inbox.get(agentId);
    const member = team.get(agentId);
    if (!queue || queue.length === 0 || !member) return;
    if (busy.has(agentId) || answering.has(agentId) || sending.has(agentId))
      return;
    // Messages answered in the same chat go together.
    const target = (item: (typeof queue)[number]) =>
      item.replyIn ?? item.message.channel;
    const channel = target(queue[0]!);
    const batch = queue.filter((item) => target(item) === channel);
    const rest = queue.filter((item) => target(item) !== channel);
    if (rest.length > 0) inbox.set(agentId, rest);
    else inbox.delete(agentId);
    const trigger = batch[batch.length - 1]!.message;
    const handling = [...new Set(batch.flatMap((item) => item.handling))];
    const replyIn = batch[batch.length - 1]!.replyIn;
    send(
      member,
      trigger,
      batch.slice(0, -1).map((item) => item.message),
      handling,
      replyIn,
    ).catch((error: unknown) => {
      setBusy(agentId, false);
      answering.delete(agentId);
      bb.log.error(`delivery to ${agentId} failed: ${String(error)}`);
      post({
        channel,
        author: "system",
        text: `Couldn't reach ${member.name}: ${String(error)}`,
      });
      drain(agentId);
    });
    publish();
  }

  /** Teammates you just stopped: the turn's end posts no half-written reply. */
  const stopped = new Set<string>();

  /** Messages you said aloud in a live call; only the next prompt needs to know. */
  const spokenIds = new Set<number>();
  const markSpoken = (id: number) => {
    spokenIds.add(id);
    if (spokenIds.size > 500) spokenIds.delete(spokenIds.values().next().value!);
  };
  const isSpoken = (
    trigger: StoredMessage,
    waiting: readonly StoredMessage[] = [],
  ) =>
    spokenIds.has(trigger.id) ||
    waiting.some((message) => spokenIds.has(message.id));
  /** Teammates whose thread is on the quicker voice-call reasoning level, with the level to go back to. */
  const lowered = new Map<string, string>();
  function restoreReasoning(agentId: string, threadId: string): void {
    const usual = lowered.get(agentId);
    if (usual === undefined) return;
    lowered.delete(agentId);
    void bb.sdk.threads
      .update({ threadId, reasoningLevel: usual })
      .catch(() => undefined);
  }

  /** Teammates whose message is on its way (a new session can take a few seconds). */
  const sending = new Set<string>();

  async function send(
    member: Teammate,
    trigger: StoredMessage,
    waiting: readonly StoredMessage[],
    handling: string[],
    replyIn: string | null = null,
  ): Promise<void> {
    sending.add(member.id);
    stopped.delete(member.id);
    try {
      await sendNow(member, trigger, waiting, handling, replyIn);
    } finally {
      sending.delete(member.id);
    }
  }

  async function sendNow(
    member: Teammate,
    trigger: StoredMessage,
    waiting: readonly StoredMessage[],
    handling: string[],
    replyIn: string | null,
  ): Promise<void> {
    let existing = store.agent(member.id).thread_id;
    if (existing !== null && stale.has(member.id)) {
      // Their AGENT.md changed: start a fresh session that reads it.
      await bb.sdk.threads.stop({ threadId: existing }).catch(() => undefined);
      store.setAgentThread(member.id, null);
      existing = null;
    }
    stale.delete(member.id);
    const live = await liveThread(existing);
    // A new session only sees the recent chat: bring back what matters from before.
    let recalled: Recalled[] = [];
    if (!live) {
      const recent = store.page(
        trigger.channel,
        trigger.id,
        CONTEXT_MESSAGES * 2,
      ).messages;
      const shown = new Set([
        trigger.id,
        ...waiting.map((message) => message.id),
        ...recent.map((message) => message.id),
      ]);
      const query = [
        trigger.text,
        ...waiting.map((message) => message.text),
      ].join(" ");
      recalled = await memory
        .recall(member.id, query, { limit: 8, exclude: shown })
        .catch(() => []);
    }
    const prompt = promptFor(
      member.id,
      trigger,
      !live,
      waiting,
      recalled,
      replyIn,
      handling,
    );
    const input = inputFor(prompt, trigger, waiting);
    if (!live && !providerDefaults.has(runsOn(member).provider))
      await refreshProviders();
    const { provider, model, reasoning } = runsOn(member);
    const permissionMode = await accessOn(
      member,
      (live && existing && threadProviders.get(existing)) || provider,
    );
    store.setLastSeen(member.id, trigger.id);
    const replyChannel = replyIn ?? trigger.channel;
    const yours = [trigger, ...waiting].some(
      (message) => message.author === "you",
    );
    if (yours) shareWithYou(handling);
    answering.set(member.id, {
      hop: trigger.hop,
      channel: replyChannel,
      by: trigger.author,
      handling,
      yours,
      words: yours ? wordsIn(trigger) : wordsOf(handling),
      spoken: isSpoken(trigger, waiting),
    });
    lastChannel.set(member.id, replyChannel);
    setBusy(member.id, true);
    if (live) {
      // A turn from a live call thinks less so the answer comes quickly; the
      // next other turn goes back to the teammate's own level.
      const usual = runsOn(member).reasoning || null;
      const quick = (current.voiceReasoning ?? "").trim().toLowerCase();
      const lower =
        isSpoken(trigger, waiting) && quick && usual && quick !== usual
          ? quick
          : null;
      const back = lower ? null : (lowered.get(member.id) ?? null);
      if (lower && usual) lowered.set(member.id, usual);
      else lowered.delete(member.id);
      await bb.sdk.threads.send({
        threadId: existing!,
        mode: "auto",
        input,
        permissionMode,
        ...(lower
          ? { reasoningLevel: lower }
          : back
            ? { reasoningLevel: back }
            : {}),
        ...(member.speed ? { serviceTier: member.speed } : {}),
      });
      return;
    }
    if (personalProjectId === null) await refreshProjects();
    if (personalProjectId === null)
      throw new Error("No personal project to run the team in.");
    const thread = await bb.sdk.threads.spawn({
      projectId: personalProjectId,
      environment: { type: "project-default" },
      input,
      title: `Team · ${member.name} (${member.role})`,
      visibility: "hidden",
      permissionMode,
      ...(provider ? { providerId: provider } : {}),
      ...(model ? { model } : {}),
      ...(reasoning ? { reasoningLevel: reasoning } : {}),
      ...(member.speed ? { serviceTier: member.speed } : {}),
      pluginMetadata: { teamAgent: member.id },
    });
    void adoptThread(member.id, thread.id);
    void protectThread(thread.id);
    store.setAgentThread(member.id, thread.id);
    publish();
  }

  /**
   * Sends a message on to whoever it names, in the same chat. The user's
   * messages with no @name go to the chat's owner: the default teammate in the
   * room, the teammate in a direct chat.
   */
  function route(message: StoredMessage): void {
    // Only your @mentions hand a message on. Teammates hand off explicitly with
    // `bb teammates ask`; an @Name in their reply is just a highlight, so naming
    // three people doesn't wake three people.
    if (message.author !== "you") return;
    const members = team.all();
    let targets = mentionedAgents(message.text, members).filter(
      (id) => id !== message.author,
    );
    const inChannel = channels.get(message.channel);
    // A tap on a teammate's button in a channel answers whoever asked.
    const asked =
      message.replyTo === null ? undefined : store.message(message.replyTo);
    if (
      asked?.choices.includes(message.text) &&
      inChannel?.members.includes(asked.author) &&
      team.get(asked.author)
    )
      targets = [asked.author];
    if (message.author === "you" && targets.length === 0) {
      const owner = inChannel
        ? channelLead(inChannel)
        : team.get(message.channel.slice("dm:".length));
      targets = owner ? [owner.id] : [];
    }
    if (targets.length === 0 && message.author === "you") {
      post({
        channel: message.channel,
        author: "system",
        text: `No one is here to answer. Add a teammate file to ${agentsDir}.`,
      });
    }
    for (const id of targets) {
      const member = team.get(id)!;
      // @someone in another teammate's direct chat goes to their own chat, so
      // the conversation (and what they do) lives where you'd look for it.
      let trigger = message;
      const theirs = `dm:${member.id}`;
      if (
        !(inChannel && inChannel.members.includes(member.id)) &&
        message.channel !== theirs
      ) {
        trigger = post({
          channel: theirs,
          author: "you",
          text: message.text,
          attachments: message.attachments,
          hop: message.hop,
        });
        post({
          channel: message.channel,
          author: "system",
          text: `Sent to ${member.name}'s chat.`,
        });
      }
      deliver(member, trigger).catch((error: unknown) => {
        setBusy(member.id, false);
        bb.log.error(`delivery to ${member.id} failed: ${String(error)}`);
        post({
          channel: message.channel,
          author: "system",
          text: `Couldn't reach ${member.name}: ${String(error)}`,
        });
      });
    }
  }

  const channelOf = (member: Teammate) =>
    speakIn(
      member.id,
      answering.get(member.id)?.channel ?? lastChannel.get(member.id),
    );

  /**
   * Chats waiting for a teammate's report: when one of their work threads
   * finishes, bb wakes them, and that turn's reply belongs in the chat the work
   * was asked from, not wherever they talked last.
   */
  const reports = new Map<string, { channel: string; workId: string }[]>();
  function expectReport(
    agentId: string,
    channel: string,
    workId: string,
  ): void {
    const queue = reports.get(agentId) ?? [];
    queue.push({ channel, workId });
    reports.set(agentId, queue.slice(-10));
  }

  /** Open delegations a work item was started for. */
  const delegationsForWork = (workId: string) =>
    [...delegations.values()]
      .filter(
        (delegation) => delegation.open && delegation.workIds.includes(workId),
      )
      .map((delegation) => delegation.id);

  /** What a teammate is working on right now: the turn's delegations, or the report it's about to give. */
  function currentHandling(agentId: string): string[] {
    const asked = answering.get(agentId);
    if (asked) return asked.handling;
    const next = reports.get(agentId)?.[0];
    return next ? delegationsForWork(next.workId) : [];
  }

  /** What you said up to and with this message, for whoever does the work. */
  const wordsIn = (message: StoredMessage) =>
    theirWords(store.page(message.channel, message.id + 1, 40).messages, quoteFor);
  const wordsOf = (ids: readonly string[]) =>
    ids.map((id) => delegations.get(id)?.words ?? "").find(Boolean) ?? "";
  /** Your words behind what a teammate is doing now: this turn's, or the job's whose report woke them. */
  function wordsFor(agentId: string): string {
    const asked = answering.get(agentId);
    if (asked) return asked.words;
    const next = reports.get(agentId)?.[0];
    return next
      ? work.words(next.workId) || wordsOf(delegationsForWork(next.workId))
      : "";
  }

  /** You're in on these asks: from now on their replies stay in view. */
  function shareWithYou(ids: readonly string[]): void {
    for (const id of ids) {
      const delegation = delegations.get(id);
      if (delegation) delegation.yours = true;
    }
    if (ids.length > 0) saveDelegations();
  }

  /** Records work a teammate opened for the delegations they're handling. */
  function linkWork(agentId: string, workId: string): void {
    // You asked for more on a job another teammate is waiting for.
    if (answering.get(agentId)?.yours) shareWithYou(delegationsForWork(workId));
    for (const id of currentHandling(agentId)) {
      const delegation = delegations.get(id);
      if (delegation && !delegation.workIds.includes(workId))
        delegation.workIds.push(workId);
    }
    saveDelegations();
  }

  /** Still open while its work runs or an ask it passed on is open. */
  function refreshOpen(delegation: Delegation): void {
    const running = delegation.workIds.some((id) => {
      const item = work.work(id);
      return (
        item !== undefined &&
        ["running", "waiting", "blocked"].includes(item.status)
      );
    });
    const waitingOnChild = delegation.children.some(
      (id) => delegations.get(id)?.open,
    );
    delegation.open = running || waitingOnChild;
  }

  /** After a turn on some delegations: pass the reply back up, then see what's still open. */
  function settle(
    member: Teammate,
    handling: readonly string[],
    reply: StoredMessage | null,
  ): void {
    for (const id of handling) {
      const delegation = delegations.get(id);
      if (!delegation) continue;
      const asker = team.get(delegation.from);
      if (
        reply &&
        asker &&
        delegation.from !== member.id &&
        delegation.rounds < MAX_ROUNDS
      ) {
        delegation.rounds += 1;
        deliver(
          asker,
          reply,
          delegation.parent ? [delegation.parent] : [],
          delegation.fromChannel,
        ).catch((error: unknown) =>
          bb.log.error(`report to ${delegation.from} failed: ${String(error)}`),
        );
      }
      refreshOpen(delegation);
    }
    saveDelegations();
  }

  /** The chat named in the prompt that last woke a teammate's thread, from a scheduled automation. */
  async function scheduledChat(threadId: string): Promise<string | null> {
    try {
      const history = await bb.sdk.threads.promptHistory({ threadId });
      const latest = history[0];
      const prompt = (latest?.input ?? [])
        .map((part) =>
          "text" in part && typeof part.text === "string" ? part.text : "",
        )
        .join(" ");
      const chat =
        /\[chat:\s*(room|dm:[a-z0-9-]+|ch:[a-z0-9-]+)\]/iu
          .exec(prompt)?.[1]
          ?.toLowerCase() ??
        null;
      if (chat && !knownChat(chat)) return null;
      return chat;
    } catch {
      return null;
    }
  }

  /** Which optional plugins are on, asked now and then: people add them later. */
  let extras: Extras = { memory: false, ui: false };
  /** The permission modes each provider has, and those every one of them has. */
  const providerModes = new Map<string, readonly string[]>();
  const providerNames = new Map<string, string>();
  /** The provider the user has in bb, for when neither the settings nor the teammate name one. */
  let usual = "";
  /** What each provider runs when nobody picks a model. */
  const providerDefaults = new Map<
    string,
    { model: string; reasoning: string }
  >();
  async function findUsual(available: readonly string[]): Promise<void> {
    const has = (id: string | null | undefined) =>
      id && available.includes(id) ? id : null;
    const [config, kept, recent, installed] = await Promise.all([
      bb.sdk.system.config().catch(() => null),
      bb.storage.kv.get<string>("usual-provider").catch(() => undefined),
      bb.sdk.threads.list({ limit: 1 }).catch(() => []),
      hostId
        ? bb.sdk.hosts.providerCliStatus({ hostId }).catch(() => null)
        : null,
    ]);
    const used = has(kept) ?? has(recent[0]?.providerId);
    // Kept, so the team doesn't switch each time the user tries another agent.
    if (used && used !== kept) await bb.storage.kv.set("usual-provider", used);
    usual =
      has(config?.generalSettings.defaultProviderId) ??
      used ??
      available.find((id) => installed?.[id]?.installed) ??
      available[0] ??
      "";
  }
  async function learnDefaults(): Promise<void> {
    const wanted = new Set(
      [undefined, ...team.all()].map((member) => runsOn(member).provider),
    );
    for (const provider of wanted) {
      if (!provider) continue;
      try {
        const { models } = await bb.sdk.providers.models(
          hostId ? { providerId: provider, hostId } : { providerId: provider },
        );
        const model = models.find((one) => one.isDefault) ?? models[0];
        if (model)
          providerDefaults.set(provider, {
            model: model.model,
            reasoning: model.defaultReasoningEffort,
          });
      } catch (error) {
        bb.log.debug?.(`no models for ${provider}: ${String(error)}`);
      }
    }
  }
  async function refreshProviders(): Promise<void> {
    try {
      const all = (await bb.sdk.providers.list()).filter(
        (provider) => provider.available,
      );
      for (const provider of all) {
        providerModes.set(provider.id, provider.capabilities.permissionModes);
        providerNames.set(provider.id, provider.displayName);
      }
      const before = JSON.stringify([usual, ...providerDefaults]);
      await findUsual(all.map((provider) => provider.id));
      await learnDefaults();
      if (JSON.stringify([usual, ...providerDefaults]) !== before) publish();
    } catch (error) {
      bb.log.debug?.(`couldn't list providers: ${String(error)}`);
    }
  }
  async function refreshExtras(): Promise<void> {
    try {
      const { plugins } = await bb.sdk.plugins.list();
      const on = (id: string) =>
        plugins.some((other) => other.id === id && other.status === "running");
      extras = { memory: on("memory"), ui: on("genui") };
    } catch (error) {
      bb.log.debug?.(`couldn't list plugins: ${String(error)}`);
    }
  }

  bb.agents.configure((context) => {
    const id = context.pluginMetadata.teamAgent;
    const member = typeof id === "string" ? team.get(id) : undefined;
    if (!member) return { tools: [], skills: [] };
    return {
      tools: [],
      skills: [],
      instructions: instructionsFor(
        member,
        team.all(),
        projectsText,
        team.group(member.folder) ?? null,
        extras,
      ),
    };
  });

  // Work threads: their status follows bb's events.
  function onWorkThread(
    threadId: string,
    patch: { status: WorkStatus; note?: string },
  ): WorkItem | undefined {
    const item = work.workForThread(threadId);
    if (!item || item.status === "done") return undefined;
    // "Blocked" is the teammate's call; only a new turn clears it.
    if (item.status === "blocked" && patch.status !== "running")
      return undefined;
    const updated = work.update(item.id, patch);
    publish();
    return updated;
  }

  // Questions, approvals and forms teammates' threads wait on: shown and
  // answered in the chat (src/server/asks.ts).
  const asks = setupAsks({
    bb,
    store,
    agentForThread,
    channelOf,
    waitingWork: (threadId) => {
      const item = onWorkThread(threadId, { status: "waiting" });
      return item
        ? { agentId: item.agentId, channel: item.channel, title: item.title }
        : null;
    },
    openWorkThreads: () =>
      work
        .listWork(null)
        .filter(
          (item) =>
            item.threadId !== null &&
            (item.status === "running" || item.status === "waiting"),
        )
        .map((item) => item.threadId!),
    teammate: (agentId) => team.get(agentId),
    post,
    publish,
    settled: (messageId) => later.handled(messageId),
    stopTurn: async (threadId) => {
      const member = agentForThread(threadId);
      // Its idle event then neither posts the half-said reply nor counts as one.
      const marked =
        member !== null && (busy.has(member.id) || answering.has(member.id));
      if (marked) stopped.add(member.id);
      // A stopped work thread isn't a result to review: it stays put until
      // its next turn, like work a teammate says is stuck.
      const item = member ? undefined : work.workForThread(threadId);
      const open = item && item.status !== "done" ? item : undefined;
      if (open) {
        work.update(open.id, {
          status: "blocked",
          note: "You cancelled its question, which stopped it.",
        });
        publish();
      }
      try {
        await bb.sdk.threads.stop({ threadId });
      } catch (error) {
        if (marked) stopped.delete(member.id);
        if (open) {
          work.update(open.id, { status: open.status, note: open.note });
          publish();
        }
        throw error;
      }
    },
  });
  bb.onDispose(() => asks.dispose());

  /** Every thread's own files, one folder each. */
  const threadStorage = join(bb.server.experimental_dataDir, "thread-storage");

  /** A finished reply, on its way to a chat. */
  type Reply = {
    channel: string;
    text: string;
    hop: number;
    needsYou: boolean;
    /** Quick answers to its question, for buttons under it. */
    choices: string[];
    handling: string[];
    /** You didn't write for it: a teammate, a finished job or an automation did. */
    unasked?: boolean;
    /** It went back to see if it's for you at all; NO_REPLY then drops it. */
    mayDrop?: boolean;
    /** What teammates had told you when it went back; more since then means one more look. */
    told?: string[];
  };
  /** Replies held back: their author is writing them again, shorter or with an email as a card. */
  const shortening = new Map<string, Reply>();

  function readReply(
    said: string | null | undefined,
  ): Pick<Reply, "text" | "needsYou" | "choices"> {
    const { text: raw, choices } = takeChoices(chatText(said ?? ""));
    // A mark at the end of a paragraph mustn't join it to what follows.
    const text = raw
      .replace(NEEDS_MARK, (mark) => (mark.includes("\n") ? "\n\n" : " "))
      .trim();
    return { text, needsYou: text !== raw, choices };
  }

  /** Posts a reply and hands it to whoever asked for it. */
  function publishReply(
    member: Teammate,
    full: Reply,
    shorter: Pick<Reply, "text" | "needsYou" | "choices"> | null = null,
  ): void {
    const { channel, hop, handling } = full;
    // Whoever reads it doesn't share the author's folder: name it in full.
    const thread = store.agent(member.id).thread_id;
    const named = (text: string) =>
      thread ? expandStorage(text, join(threadStorage, thread)) : text;
    const said = named(full.text);
    const short =
      shorter && shorter.text !== "" && !shorter.text.endsWith(NO_REPLY)
        ? named(shorter.text)
        : null;
    const offered = shorter?.choices.length ? shorter.choices : full.choices;
    // A question for the teammate who asked isn't yours to tap an answer to.
    const upward = passesUp(member, handling);
    const needsYou = full.needsYou || shorter?.needsYou === true;
    const reply = post({
      channel,
      author: member.id,
      text: short ?? said,
      hop,
      choices: upward ? [] : offered,
      aside: !needsYou && betweenTeammates(member, handling),
      weight:
        needsYou || (!upward && offered.length > 0)
          ? "needs"
          : upward // to whoever asked, not to you
            ? "chatter"
            : "update",
    });
    // Whoever asked gets the answer (or the report) back, in the chat they
    // asked from, and passes it on up their own chain. They get all of it.
    settle(member, handling, {
      ...reply,
      text:
        upward && offered.length > 0
          ? `${said}\n\n(Answers they offered: ${offered.join(" | ")})`
          : said,
    });
    drain(member.id);
  }

  /** Whether a reply goes to the teammate who asked for it, and only then to you. */
  const passesUp = (member: Teammate, handling: readonly string[]) =>
    handling.some((id) => {
      const delegation = delegations.get(id);
      return (
        delegation !== undefined &&
        delegation.from !== member.id &&
        team.get(delegation.from) !== undefined &&
        delegation.rounds < MAX_ROUNDS
      );
    });

  /** Whether it's only for the teammate who asked: the chat folds it. */
  const betweenTeammates = (member: Teammate, handling: readonly string[]) =>
    passesUp(member, handling) &&
    !handling.some((id) => delegations.get(id)?.yours);

  /**
   * The same for the card of a job a teammate starts or continues now. Going on
   * with a job whose card you have isn't news either, unless you asked for it.
   */
  function foldsCard(
    member: Teammate,
    job: { id: string; threadId: string | null },
  ): boolean {
    const asked = answering.get(member.id);
    if (asked?.yours) return false;
    return (
      (job.threadId !== null && store.hasThreadCard(job.threadId)) ||
      betweenTeammates(member, asked?.handling ?? delegationsForWork(job.id))
    );
  }

  /** What the other teammates told you in the last half hour, a line each. */
  function toldByOthers(member: Teammate): string[] {
    return store
      .toldSince(Date.now() - 30 * 60_000, 12)
      .filter((message) => message.author !== member.id)
      .slice(-6)
      .map(
        (message) =>
          `${speaker(message.author)}: ${splitDetails(message.text).main.replace(/\s+/gu, " ").slice(0, 280)}`,
      );
  }

  /**
   * Why a reply should go back to its author before it's posted, or null.
   * `mayDrop`: it might not be for you at all, and NO_REPLY then keeps it out.
   */
  function rewriteFor(
    member: Teammate,
    reply: Reply,
  ): { prompt: string; mayDrop: boolean; told?: string[] } | null {
    const toYou = !passesUp(member, reply.handling);
    // You didn't write for it: is it for you, clear on its own, and new?
    if (toYou && reply.unasked) {
      const told = toldByOthers(member);
      const news =
        !reply.needsYou &&
        reply.choices.length === 0 &&
        !wantsChoices(reply.text, false);
      if (news || told.length > 0)
        return { prompt: checkPrompt(told), mayDrop: true, told };
    }
    if (tooLong(reply.text))
      return { prompt: shortenPrompt(wordsShown(reply.text)), mayDrop: false };
    if (!toYou) return null;
    if (
      reply.choices.length === 0 &&
      wantsChoices(reply.text, reply.needsYou)
    )
      return { prompt: choicesPrompt, mayDrop: false };
    const words = teamWords(reply.text, store.lastFromYou(reply.channel));
    return words.length > 0
      ? { prompt: plainPrompt(words), mayDrop: false }
      : null;
  }

  /** Sends a reply back to its author once; it's posted as it was if that fails. */
  function askAgain(
    member: Teammate,
    threadId: string,
    reply: Reply,
    prompt: string,
  ): void {
    shortening.set(member.id, reply);
    setBusy(member.id, true);
    sending.add(member.id);
    void bb.sdk.threads
      .send({
        threadId,
        mode: "auto",
        input: [
          {
            type: "text",
            // The chat's tag, so a restart meanwhile still finds the way back.
            text: `[chat: ${reply.channel}] ${prompt}`,
            mentions: [],
          },
        ],
        permissionMode: accessFor(member, threadProviders.get(threadId)),
      })
      .catch((error: unknown) => {
        bb.log.warn(`couldn't send ${member.id}'s reply back: ${String(error)}`);
        sending.delete(member.id);
        postHeld(member);
      })
      .finally(() => sending.delete(member.id));
  }

  /** The long version after all: the shorter one isn't coming. */
  function postHeld(member: Teammate): boolean {
    const held = shortening.get(member.id);
    if (!held) return false;
    shortening.delete(member.id);
    setBusy(member.id, false);
    publishReply(member, held);
    return true;
  }

  bb.events.on("thread.active", ({ thread }) => {
    asks.touched(thread.id);
    const member = agentForThread(thread.id);
    if (member) setBusy(member.id, true);
    else onWorkThread(thread.id, { status: "running" });
  });

  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    asks.touched(thread.id);
    const member = agentForThread(thread.id);
    if (member === null) {
      const item = onWorkThread(thread.id, {
        status: "review",
        note: chatText(lastAssistantText ?? "").slice(0, 300),
      });
      if (item) expectReport(item.agentId, item.channel, item.id);
      return;
    }
    const held = shortening.get(member.id);
    if (held) {
      // The second version of a reply that went back (one try, whatever it says).
      shortening.delete(member.id);
      sending.delete(member.id);
      setBusy(member.id, false);
      const second = readReply(lastAssistantText);
      if (stopped.delete(member.id)) drain(member.id);
      else if (held.mayDrop && second.text.endsWith(NO_REPLY)) {
        settle(member, held.handling, null);
        drain(member.id);
      } else {
        // A teammate may have told you the same while this one was rewritten.
        const told = held.told ? toldByOthers(member) : [];
        if (second.text !== "" && told.some((line) => !held.told!.includes(line)))
          askAgain(
            member,
            thread.id,
            {
              ...held,
              text: second.text,
              needsYou: held.needsYou || second.needsYou,
              choices: second.choices.length > 0 ? second.choices : held.choices,
              told: undefined,
            },
            checkPrompt(told),
          );
        else publishReply(member, held, second);
      }
      return;
    }
    setBusy(member.id, false);
    restoreReasoning(member.id, thread.id);
    if (stopped.delete(member.id)) {
      answering.delete(member.id);
      drain(member.id);
      return;
    }
    const asked = answering.get(member.id);
    const report = asked ? undefined : reports.get(member.id)?.shift();
    // The delegations this turn was about: what it was asked, or the work it reports on.
    const handling =
      asked?.handling ?? (report ? delegationsForWork(report.workId) : []);
    const hop = (asked?.hop ?? 0) + 1;
    answering.delete(member.id);
    const { text, needsYou, choices } = readReply(lastAssistantText);
    if (text === "" || text.endsWith(NO_REPLY)) {
      settle(member, handling, null);
      drain(member.id);
      return;
    }
    const finish = (scheduled: string | null): void => {
      const reply: Reply = {
        // Nobody asked and no work came back: a scheduled automation woke them,
        // and its prompt names the chat it belongs to: "[chat: dm:mia] …".
        channel:
          asked?.channel ??
          report?.channel ??
          scheduled ??
          lastChannel.get(member.id) ??
          dmOf(member.id),
        text,
        hop,
        needsYou,
        choices,
        handling,
        unasked: !asked?.yours,
      };
      const again = asked?.spoken ? null : rewriteFor(member, reply);
      if (again) {
        reply.mayDrop = again.mayDrop;
        reply.told = again.told;
        askAgain(member, thread.id, reply, again.prompt);
      }
      else publishReply(member, reply);
    };
    if (asked || report) {
      finish(null);
      return;
    }
    void scheduledChat(thread.id).then(finish);
  });

  bb.events.on("thread.failed", ({ thread, error }) => {
    asks.touched(thread.id);
    const member = agentForThread(thread.id);
    if (member === null) {
      const item = onWorkThread(thread.id, {
        status: "failed",
        note: error ?? "Failed.",
      });
      if (item) expectReport(item.agentId, item.channel, item.id);
      return;
    }
    if (shortening.has(member.id)) {
      if (stopped.delete(member.id)) shortening.delete(member.id);
      else if (postHeld(member)) return;
    }
    setBusy(member.id, false);
    restoreReasoning(member.id, thread.id);
    const channel = channelOf(member);
    answering.delete(member.id);
    if (stopped.delete(member.id)) return;
    // bb can report the same failure again, for example after a restart.
    const latest = store.lastPerChannel().find((one) => one.channel === channel);
    if (
      latest?.author === "system" &&
      latest.text.startsWith(`${member.name} ran into an error`)
    )
      return;
    post({
      channel,
      author: "system",
      text: SIGNED_OUT.test(error ?? "")
        ? `${member.name} ran into an error: ${providerNames.get(thread.providerId) ?? "the agent"} isn't signed in. Sign in to it in bb's settings, or pick another model for ${member.name} at the top of this chat, then send your message again.`
        : `${member.name} ran into an error${error ? `: ${error}` : "."}`,
    });
    drain(member.id);
  });

  // A safety net: if a turn's end was missed, a teammate with waiting messages
  // whose thread is idle gets them anyway.
  const sweep = setInterval(() => {
    for (const agentId of new Set([...inbox.keys(), ...shortening.keys()])) {
      const member = team.get(agentId);
      const waits =
        (inbox.get(agentId)?.length ?? 0) > 0 || shortening.has(agentId);
      if (!waits || sending.has(agentId)) continue;
      const threadId = store.agent(agentId).thread_id;
      if (!threadId) {
        busy.delete(agentId);
        answering.delete(agentId);
        drain(agentId);
        continue;
      }
      void bb.sdk.threads
        .get({ threadId })
        .then((thread) => {
          const working =
            ["active", "starting", "pending", "stopping"].includes(
              thread.status,
            ) || thread.activeBackgroundAgentCount > 0;
          if (working) return;
          if (member && postHeld(member)) return;
          if (busy.has(agentId) || answering.has(agentId))
            bb.log.warn(
              `${agentId} looked busy but its thread is idle; sending what's waiting`,
            );
          busy.delete(agentId);
          answering.delete(agentId);
          drain(agentId);
        })
        .catch(() => undefined);
    }
  }, 30_000);
  bb.onDispose(() => clearInterval(sweep));

  bb.events.on("interaction.pending", ({ thread, interaction }) => {
    asks.pending(thread.id, interaction);
  });
  bb.events.on("thread.deleted", ({ thread }) => asks.touched(thread.id));
  // Asks from before a restart, and any that came while the plugin was down.
  void asks
    .start()
    .catch((error: unknown) => bb.log.warn(`asks: ${String(error)}`));
  // A restart forgets who was mid-turn: ask bb, so the chat shows them working
  // and stopping one (or cancelling its question) keeps the half-said reply out.
  void (async () => {
    for (const row of store.agents()) {
      if (row.thread_id === null || !team.get(row.id)) continue;
      try {
        const thread = await bb.sdk.threads.get({ threadId: row.thread_id });
        if (["active", "starting", "pending"].includes(thread.status))
          setBusy(row.id, true);
      } catch {
        // A thread that's gone isn't working.
      }
    }
  })();

  // Every thread a teammate opens is on their work list, and becomes a card in
  // the chat it was asked from. `bb teammates work start` records it first; a raw
  // `bb thread spawn --parent-self` is picked up here.
  bb.events.on("thread.created", ({ thread }) => {
    if (thread.parentThreadId === null) return;
    const member = agentForThread(thread.parentThreadId);
    if (member === null) return;
    let item = work.workForThread(thread.id);
    if (!item) {
      const project = projects.find(
        (candidate) => candidate.id === thread.projectId,
      );
      item = work.addWork({
        agentId: member.id,
        projectId: thread.projectId,
        projectName: project?.name ?? thread.projectId,
        title: thread.title ?? "A thread",
        threadId: thread.id,
        channel: channelOf(member),
        requestedBy: answering.get(member.id)?.by ?? "you",
        status: "running",
      });
      linkWork(item.agentId, item.id);
      publish();
    }
    if (!store.hasThreadCard(thread.id))
      post({
        channel: item.channel,
        author: member.id,
        text: "",
        threadId: thread.id,
        aside: foldsCard(member, item),
      });
  });

  // Voice. Providers are adapters (src/server/voice/); the settings pick one
  // for call listening, one for dictation and one for spoken replies.
  // Teammates without a voice of their own get one picked by their place on
  // the team, the same one every time.
  const listenProviders: SpeechToText[] = [
    bbStt(async (file, prompt, signal) => {
      const result = await bb.sdk.system.transcribeVoice({
        file,
        prompt,
        signal,
      });
      return result.text.trim();
    }),
    ...SPEECH_TO_TEXT,
  ];

  function keyFor(provider: string) {
    switch (provider) {
      case "elevenlabs":
        return resolveKey(provider, current.voiceApiKey, current.voiceKeyEnv);
      case "openai":
        return resolveKey(provider, current.openaiApiKey);
      case "groq":
        return resolveKey(provider, current.groqApiKey);
      case "deepgram":
        return resolveKey(provider, current.deepgramApiKey);
      default:
        return null;
    }
  }

  // Long memory (src/server/memory.ts): words always, meaning when possible.
  let embedderCache: { key: string; embedder: Embedder } | null = null;
  const embedder = (): Embedder => {
    const mode = current.memorySearch.trim().toLowerCase();
    if (mode !== "openai" && mode !== "auto") return null;
    const key = keyFor("openai");
    if (!key) return null;
    if (embedderCache?.key !== key.key)
      embedderCache = { key: key.key, embedder: openAiEmbedder(key.key) };
    return embedderCache.embedder;
  };
  const memory = new Memory(
    store.db,
    embedder,
    (message) => bb.log.warn(message),
    (agentId) =>
      [...channels.values()]
        .filter((channel) => channel.members.includes(agentId))
        .map((channel) => channel.id),
  );
  // Older messages get their vectors a batch at a time, newest first.
  let indexing = false;
  const indexer = setInterval(() => {
    if (indexing) return;
    indexing = true;
    memory
      .indexSome()
      .catch((error: unknown) => bb.log.warn(`memory index: ${String(error)}`))
      .finally(() => {
        indexing = false;
      });
  }, 20_000);
  bb.onDispose(() => clearInterval(indexer));

  const memoryLine = (row: Recalled) =>
    `[${new Date(row.createdAt).toISOString().slice(0, 10)} · ${row.channel === ROOM ? "old team room" : row.channel.startsWith("dm:") ? `dm with ${team.get(row.channel.slice(3))?.name ?? row.channel.slice(3)}` : `#${chatName(row.channel)}`} · ${speaker(row.author)}] ${row.text.replace(/\s+/gu, " ").slice(0, 320)}`;

  const unknownProvider = (kind: string, id: string, known: string[]) =>
    `Unknown ${kind} provider "${id}". Use one of: ${known.join(", ")}.`;

  function listenProvider(use: "call" | "dictation"): SpeechToText {
    const id =
      (use === "call" ? current.sttProvider : current.dictationProvider)
        .trim()
        .toLowerCase() || "bb";
    const found = listenProviders.find((provider) => provider.id === id);
    if (!found)
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: unknownProvider(
          "listening",
          id,
          listenProviders.map((provider) => provider.id),
        ),
      });
    return found;
  }

  /** null: the browser speaks with its own voices. */
  function speechProvider(): TextToSpeech | null {
    const id = current.ttsProvider.trim().toLowerCase() || BROWSER_VOICE;
    if (id === BROWSER_VOICE) return null;
    const found = TEXT_TO_SPEECH.find((provider) => provider.id === id);
    if (!found)
      throw new Error(
        unknownProvider("speaking", id, [
          BROWSER_VOICE,
          ...TEXT_TO_SPEECH.map((provider) => provider.id),
        ]),
      );
    return found;
  }

  /** A model setting only applies to the provider it's written for. */
  function speakModel(provider: TextToSpeech): string | null {
    const model = current.ttsModel.trim();
    if (!model) return null;
    if (provider.id === "elevenlabs")
      return model.startsWith("eleven_") ? model : null;
    if (provider.id === "openai") return model.includes("tts") ? model : null;
    return null;
  }

  function keyOrRefuse(provider: {
    id: string;
    label: string;
    needsKey: boolean;
  }) {
    if (!provider.needsKey) return null;
    const key = keyFor(provider.id);
    if (!key)
      throw new experimental_PluginRpcRefusal({
        code: "invalid",
        message: `No ${provider.label} API key: add it in the Team plugin settings.`,
      });
    return key.key;
  }

  async function transcribeWith(
    use: "call" | "dictation",
    audio: Uint8Array,
    mimeType: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const provider = listenProvider(use);
    const model =
      use === "call" || provider.id === current.sttProvider.trim().toLowerCase()
        ? current.sttModel.trim() || null
        : null;
    return provider.transcribe(
      audio,
      mimeType,
      { key: keyOrRefuse(provider), model, signal },
      team
        .all()
        .map((member) => member.name)
        .join(", "),
    );
  }

  let voiceCache: { provider: string; at: number; voices: VoiceInfo[] } | null =
    null;
  async function voices(provider: TextToSpeech): Promise<VoiceInfo[]> {
    if (
      voiceCache &&
      voiceCache.provider === provider.id &&
      Date.now() - voiceCache.at < 10 * 60_000
    )
      return voiceCache.voices;
    const list = await provider.voices({
      key: keyOrRefuse(provider),
      model: speakModel(provider),
    });
    voiceCache = { provider: provider.id, at: Date.now(), voices: list };
    return list;
  }

  async function voiceFor(
    provider: TextToSpeech,
    member: Teammate,
  ): Promise<string> {
    const all = await voices(provider);
    // A voice from another provider (after switching) falls back to a pick.
    if (member.voice && all.some((voice) => voice.id === member.voice))
      return member.voice;
    const premade = all.filter((voice) => voice.category === "premade");
    const choices = premade.length > 0 ? premade : all;
    if (choices.length === 0)
      throw new Error(`${provider.label} has no voices on this account.`);
    const index = team
      .all()
      .findIndex((candidate) => candidate.id === member.id);
    return choices[Math.max(0, index) % choices.length]!.id;
  }

  // Files teammates share in the chat: only from thread storage, the teammates'
  // folders or /tmp, never anywhere else on the machine.
  const IMAGE_TYPES: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
  };

  /** A path as teammates write it: "~/…" is the user's home. */
  const fromHome = (path: string) =>
    path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;

  /** Files you drop or paste into a chat. */
  const uploadsDir = join(dirname(agentsDir), "uploads");
  const shareRoots = [
    uploadsDir,
    threadStorage,
    agentsDir,
    "/tmp",
  ];
  bb.http.route("GET", "/file", (context) => {
    // ?inline=1 shows an image in the chat instead of downloading it.
    const inline = context.req.query("inline") === "1";
    let path: string;
    try {
      path = realpathSync(fromHome(context.req.query("path") ?? ""));
    } catch {
      return new Response("Not found.", { status: 404 });
    }
    const image = IMAGE_TYPES[extname(path).toLowerCase()];
    // A picture may come from anywhere of yours (a project's screenshots);
    // other files only from where teammates put what they share.
    const roots = inline && image ? [...shareRoots, homedir()] : shareRoots;
    const allowed = roots.some((root) => {
      try {
        const real = realpathSync(root);
        return path === real || path.startsWith(real + sep);
      } catch {
        return false;
      }
    });
    const stat = allowed ? statSync(path) : null;
    if (!stat?.isFile()) return new Response("Not available.", { status: 404 });
    const name = basename(path).replace(/["\\\r\n]/gu, "_");
    return new Response(
      Readable.toWeb(createReadStream(path)) as ReadableStream,
      {
        headers: {
          "content-type":
            inline && image ? image : "application/octet-stream",
          "x-content-type-options": "nosniff",
          // An SVG opened on its own mustn't run anything.
          "content-security-policy":
            "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          "content-length": String(stat.size),
          "content-disposition": `${inline ? "inline" : "attachment"}; filename="${name}"`,
        },
      },
    );
  });

  bb.http.route("GET", "/tts", async (context) => {
    const member = team.get(context.req.query("agent") ?? "");
    const text = speakable(context.req.query("text") ?? "");
    if (!member || !text)
      return new Response("Missing agent or text.", { status: 400 });
    try {
      const provider = speechProvider();
      if (!provider)
        return new Response("Replies are spoken by the browser.", {
          status: 409,
        });
      const key = provider.needsKey ? keyFor(provider.id) : null;
      if (provider.needsKey && !key)
        return new Response(`No ${provider.label} API key.`, { status: 503 });
      // A preview can try another voice before it's saved.
      const override = (context.req.query("voice") ?? "").trim();
      const voice = /^[\w.-]{2,80}$/u.test(override)
        ? override
        : await voiceFor(provider, member);
      const upstream = await provider.speak(text, voice, {
        key: key?.key ?? null,
        model: speakModel(provider),
        signal: context.req.raw.signal,
      });
      return new Response(upstream.body, {
        headers: {
          "content-type": upstream.headers.get("content-type") ?? "audio/mpeg",
          "cache-control": "private, max-age=86400",
        },
      });
    } catch (error) {
      bb.log.warn(`speech failed: ${String(error)}`);
      return new Response(String(error), { status: 502 });
    }
  });

  const refuse = (error: unknown) =>
    new experimental_PluginRpcRefusal({
      code: "conflict",
      message: error instanceof Error ? error.message : String(error),
    });

  /** Whose sidebar bb shows, as the user set it. */
  async function sidebarPick(): Promise<"ours" | "automatic" | "other"> {
    try {
      const pick = (await bb.sdk.system.uiPreferences.list()).preferences[
        "sidebar.threadListProvider"
      ]?.value;
      if (!pick || pick === "__automatic__") return "automatic";
      return pick.startsWith("teammates/") ? "ours" : "other";
    } catch {
      return "automatic";
    }
  }

  bb.rpc.register({ ...rpcContract, ...sidebarContract }, {
    ...sidebarHandlers(bb),
    viewing: ({ channel, open }) => {
      if (open) viewing.set(channel, Date.now());
      else viewing.delete(channel);
      return { ok: true };
    },
    work_list: ({ agentId }) => ({
      work: work.listWork(agentId),
      todos: work.listTodos(agentId),
    }),
    shared_file: ({ path }) => {
      const full = fromHome(path);
      let kind: "file" | "folder" | "missing" = "missing";
      try {
        kind = statSync(full).isDirectory() ? "folder" : "file";
      } catch {
        // Moved or deleted since.
      }
      return { kind, path: full, hostId };
    },
    thread_cards: async ({ threadIds }) => {
      const threads = await Promise.all(
        [...new Set(threadIds)].map(async (id) => {
          const item = work.workForThread(id);
          const fromWork = item
            ? item.status === "running"
              ? ("working" as const)
              : item.status === "waiting" || item.status === "blocked"
                ? ("needs-you" as const)
                : item.status === "failed"
                  ? ("failed" as const)
                  : ("done" as const)
            : null;
          try {
            const thread = await bb.sdk.threads.get({ threadId: id });
            const project =
              item?.projectName ??
              projects.find((candidate) => candidate.id === thread.projectId)
                ?.name ??
              null;
            return {
              id,
              title: item?.title ?? thread.title ?? "A thread",
              project,
              state: thread.deletedAt
                ? ("deleted" as const)
                : thread.archivedAt
                  ? ("archived" as const)
                  : (fromWork ?? ("done" as const)),
            };
          } catch {
            return {
              id,
              title: item?.title ?? "A thread",
              project: item?.projectName ?? null,
              state: "deleted" as const,
            };
          }
        }),
      );
      return { threads };
    },
    agent_activity: async ({ agentId }) => {
      const threadId = store.agent(agentId).thread_id;
      if (!threadId) return { threadId: null, startedAt: null, steps: [] };
      // Newest first, only what describes steps, back to the turn's start.
      const events: { type: string; seq: number }[] = [];
      let beforeSeq: string | undefined;
      for (let page = 0; page < 5; page += 1) {
        const batch = (await bb.sdk.threads.events
          .list({
            threadId,
            order: "desc",
            limit: "100",
            types: ["turn/started", "item/started", "item/completed"],
            ...(beforeSeq ? { beforeSeq } : {}),
          })
          .catch((error: unknown) => {
            bb.log.warn(`activity events failed: ${String(error)}`);
            return [];
          })) as unknown as { type: string; seq: number }[];
        events.push(...batch);
        if (
          batch.length < 100 ||
          batch.some((event) => event.type === "turn/started")
        )
          break;
        beforeSeq = String(batch[batch.length - 1]!.seq);
      }
      const { startedAt, steps } = turnSteps(
        events as unknown as Parameters<typeof turnSteps>[0],
      );
      return { threadId, startedAt, steps };
    },
    work_dismiss: async ({ workIds, todoIds }) => {
      const hidden = work.dismissWork(workIds);
      const todos = work.dismissTodos(todoIds);
      // A cleared worktree job leaves no worktree behind, unless it has
      // uncommitted changes (`bb teammates worktrees` keeps listing those).
      for (const item of hidden) {
        if (!item.threadId) continue;
        const tree = await worktreeOf(item.threadId);
        if (
          !tree ||
          ["active", "starting", "pending"].includes(tree.thread.status)
        )
          continue;
        const git = await gitState(tree.environment.path);
        if (git && git.dirty > 0) continue;
        await bb.sdk.threads
          .archive({ threadId: tree.thread.id })
          .catch(() => undefined);
      }
      publish();
      return { cleared: hidden.length + todos };
    },
    todo_set: ({ id, done }) => {
      const ok = work.setTodo(id, done) !== undefined;
      publish();
      return { ok };
    },
    voice_status: () => {
      const problems: string[] = [];
      let listen: SpeechToText | null = null;
      try {
        listen = listenProvider("call");
        if (listen.needsKey && !keyFor(listen.id))
          problems.push(`No ${listen.label} API key for listening.`);
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
      }
      let speak: TextToSpeech | null = null;
      try {
        speak = speechProvider();
        if (speak?.needsKey && !keyFor(speak.id))
          problems.push(`No ${speak.label} API key for spoken replies.`);
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
      }
      return {
        ready: problems.length === 0,
        source: listen ? listen.label : null,
        message: problems.length
          ? `${problems.join(" ")} Set it in the Team plugin settings.`
          : null,
        listen: listen?.id ?? null,
        speak: speak ? speak.id : BROWSER_VOICE,
        speakLabel: speak ? speak.label : "Browser voice",
      };
    },
    voice_transcribe: async ({ audio }, { experimental_signal: signal }) => ({
      text: await transcribeWith(
        "call",
        Buffer.from(audio, "base64"),
        "audio/wav",
        signal,
      ),
    }),
    voice_dictate: async (
      { audio, mimeType },
      { experimental_signal: signal },
    ) => ({
      text: await transcribeWith(
        "dictation",
        Buffer.from(audio, "base64"),
        mimeType || "audio/webm",
        signal,
      ),
    }),
    agent_context: async ({ agentId }) => {
      const threadId = store.agent(agentId).thread_id;
      if (!threadId) return { context: null };
      const { usage } = await bb.sdk.threads
        .context({ threadId })
        .catch(() => ({ usage: null }));
      if (!usage) return { context: null };
      const snapshot = usage.snapshot;
      return {
        context: {
          usedTokens: snapshot?.usedTokens ?? usage.usedTokens,
          windowTokens:
            snapshot?.contextWindowTokens ?? usage.modelContextWindow,
          autoCompactAtTokens: snapshot?.autoCompactAtTokens ?? null,
          categories: (snapshot?.categories ?? []).map((category) => ({
            label: category.label,
            kind: category.kind,
            tokens: category.tokens,
          })),
        },
      };
    },
    agent_compact: async ({ agentId }) => {
      const threadId = store.agent(agentId).thread_id;
      if (!threadId) return { ok: false };
      await bb.sdk.threads.compact({ threadId });
      return { ok: true };
    },
    voice_list: async () => {
      const provider = speechProvider();
      if (!provider)
        return { voices: [], local: true, provider: BROWSER_VOICE };
      return {
        voices: await voices(provider),
        local: false,
        provider: provider.id,
      };
    },
    skills_catalog: async () => {
      if (personalProjectId === null) await refreshProjects();
      if (personalProjectId === null) return { skills: [] };
      const { skills } = await bb.sdk.skills.list({
        projectId: personalProjectId,
        environmentId: null,
      });
      const seen = new Set<string>();
      return {
        skills: skills
          .map((skill) => ({
            name: skill.name.replace(/^[\w-]+:/u, ""),
            description: (skill.description ?? "").slice(0, 200),
          }))
          .filter((skill) =>
            seen.has(skill.name) ? false : (seen.add(skill.name), true),
          )
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
    room_list: ({ channel, beforeId, limit }) =>
      store.page(channel, beforeId, limit),
    room_since: ({ afterId }) => {
      const messages = store.since(afterId, SINCE_PAGE + 1);
      return {
        messages: messages.slice(0, SINCE_PAGE),
        hasMore: messages.length > SINCE_PAGE,
      };
    },
    ask_answer: (input) => asks.answer(input),
    ask_decide: (input) => asks.decide(input),
    ask_cancel: (input) => asks.cancel(input),
    later_set: (input) => later.set(input),
    later_done: (input) => later.finish(input),
    room_read: ({ channel, lastId }) => {
      if (!/^(room|dm:[a-z0-9-]+|ch:[a-z0-9-]+)$/u.test(channel))
        return { ok: false };
      const mark = store.markRead(channel, lastId);
      // Other devices drop their unread badges at once.
      if (mark.moved)
        bb.realtime.publish(ROOM_READ, { channel, lastId: mark.lastId });
      return { ok: true };
    },
    room_send: ({ channel, text, attachments, replyTo, spoken, tapped }) => {
      if (!text && attachments.length === 0) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Write something or attach a file.",
        });
      }
      if (!knownChat(channel)) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: channel.startsWith("dm:")
            ? "That teammate isn't on the team anymore."
            : "That channel was deleted.",
        });
      }
      // An answer to a reminder answers the message it's about; the reminder
      // itself goes when the next one comes.
      const target = replyTo === null ? undefined : store.message(replyTo);
      // A question takes one tap, also when two devices show its buttons. Typing
      // still works to change your mind.
      if (tapped && target) {
        const already = store
          .answersTo(target.id)
          .find((answer) => target.choices.includes(answer.text));
        if (already) return already;
      }
      const message = post({
        channel,
        author: "you",
        text,
        hop: 0,
        attachments,
        replyTo: target?.laterId ? target.replyTo : replyTo,
      });
      if (spoken) markSpoken(message.id);
      // Tapping an answer is handling it: no more reminders about it.
      if (target?.choices.includes(text)) later.handled(message.replyTo!);
      route(message);
      return message;
    },
    team_state: async () => ({
      agentsDir,
      sidebar: await sidebarPick(),
      hostId,
      projectId: personalProjectId,
      defaults: {
        provider: runsOn().provider || null,
        model: runsOn().model || null,
        reasoning: runsOn().reasoning || null,
      },
      latest: store
        .lastPerChannel()
        .filter((message) => message.channel !== ROOM),
      read: store.reads(),
      asks: asks.list(),
      later: later.list(),
      channels: [...channels.values()]
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((channel) => ({
          id: channel.id,
          name: channel.name,
          members: channel.members.filter((agentId) => team.get(agentId)),
        })),
      members: team.all().map((member) => ({
        id: member.id,
        name: member.name,
        role: member.role,
        color: member.color,
        shape: member.shape,
        eyes: member.eyes,
        isDefault: member === defaultTeammate(team.all()),
        skills: member.skills,
        dir: member.dir,
        file: member.file,
        provider: runsOn(member).provider || null,
        model: runsOn(member).model || null,
        reasoning: runsOn(member).reasoning || null,
        speed: member.speed,
        voice: member.voice,
        access: accessFor(member),
        body: member.body,
        threadId: store.agent(member.id).thread_id,
        busy: busy.has(member.id),
        folder: member.folder,
        notify: notifyLevel(member.id),
        notifyOwn: notifyLevels.has(member.id),
        queued: inbox.get(member.id)?.length ?? 0,
        working: work
          .listWork(member.id)
          .filter((item) => item.status === "running").length,
      })),
      folders: team.groups().map(({ name, file, instructions }) => ({
        name,
        file,
        instructions,
      })),
    }),
    folder_create: ({ name }) => {
      try {
        const folder = team.createGroup(name);
        return {
          name: folder.name,
          file: folder.file,
          instructions: folder.instructions,
        };
      } catch (error) {
        throw refuse(error);
      }
    },
    folder_rename: ({ from, to }) => {
      try {
        team.renameGroup(from, to);
        return { ok: true as const };
      } catch (error) {
        throw refuse(error);
      }
    },
    folder_order: ({ name, index }) => {
      try {
        team.placeGroup(name, index);
        return { ok: true as const };
      } catch (error) {
        throw refuse(error);
      }
    },
    folder_delete: ({ name }) => {
      team.removeGroup(name);
      return { ok: true as const };
    },
    agent_move: ({ agentId, folder, index }) => {
      try {
        team.place(agentId, folder, index ?? Number.MAX_SAFE_INTEGER);
        return { ok: true as const };
      } catch (error) {
        throw refuse(error);
      }
    },
    agent_create: ({
      name,
      role,
      personality,
      instructions,
      skills,
      model,
      folder,
      color,
      shape,
      eyes,
      provider,
      reasoning,
      speed,
    }) => {
      if (
        team
          .all()
          .some((member) => member.name.toLowerCase() === name.toLowerCase())
      ) {
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: `There's already a teammate called ${name}.`,
        });
      }
      const body = [
        "## Personality",
        personality || "Friendly and to the point.",
        "",
        "## Instructions",
        instructions ||
          `You are the team's ${role}. Do the work in real bb threads in the right project and keep an eye on them until they're done.`,
      ].join("\n");
      let member: Teammate;
      try {
        member = team.create({
          name,
          role,
          body,
          skills,
          model,
          folder: folder ?? null,
          color: color && /^#[0-9a-f]{3,8}$/iu.test(color) ? color : null,
          shape: shape || null,
          eyes: eyes || null,
          provider: provider || null,
          reasoning: reasoning || null,
          speed: speed && speed !== "default" ? speed : null,
        });
      } catch (error) {
        throw refuse(error);
      }
      return { id: member.id, file: member.file };
    },
    agent_update: ({ agentId, ...fields }) => {
      const now = team.get(agentId);
      if (!now)
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "No such teammate.",
        });
      if (
        team
          .all()
          .some(
            (member) =>
              member.id !== agentId &&
              member.name.toLowerCase() === fields.name.toLowerCase(),
          )
      ) {
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: `There's already a teammate called ${fields.name}.`,
        });
      }
      const blank = (value: string | null) =>
        value && value.trim() ? value.trim() : null;
      const shown = runsOn(now);
      const own = (value: string | null, mine: string | null, seen: string) =>
        mine === null && (value ?? "").trim() === seen ? null : blank(value);
      team.update(agentId, {
        ...fields,
        // Speed is set from the model picker; editing the profile keeps it, and the work-thread defaults too.
        speed: team.get(agentId)?.speed ?? null,
        workProvider: team.get(agentId)?.workProvider ?? null,
        workModel: team.get(agentId)?.workModel ?? null,
        workReasoning: team.get(agentId)?.workReasoning ?? null,
        // The profile shows the team's default when they have none of their own: saving it back isn't a choice.
        provider: own(fields.provider, now.provider, shown.provider),
        model: own(fields.model, now.model, shown.model),
        reasoning: own(fields.reasoning, now.reasoning, shown.reasoning),
        access:
          now.access === null && fields.access === accessFor(now)
            ? null
            : (fields.access ?? now.access),
        voice: blank(fields.voice),
        shape: blank(fields.shape),
        eyes: blank(fields.eyes),
      });
      return { ok: true };
    },
    attachment_upload: async ({ name, mimeType, data }) => {
      const bytes = Buffer.from(data, "base64");
      if (bytes.length > 20 * 1024 * 1024)
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Files can be up to 20 MB.",
        });
      const month = new Date().toISOString().slice(0, 7);
      const safe =
        basename(name)
          .replace(/[^\w.\- ]+/gu, "_")
          .slice(0, 120) || "file";
      const dir = join(uploadsDir, month);
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `${Date.now().toString(36)}-${safe}`);
      writeFileSync(path, bytes);
      // Also a prompt attachment of the personal project, so the teammate's model gets the image or file itself.
      if (personalProjectId === null) await refreshProjects();
      let attachmentPath: string | null = null;
      if (personalProjectId) {
        try {
          const uploaded = await bb.sdk.projects.attachments.upload({
            projectId: personalProjectId,
            clientFile: new Uint8Array(bytes),
            filename: safe,
            mimeType: mimeType || undefined,
          });
          attachmentPath = uploaded.path;
        } catch (error) {
          bb.log.warn(`attachment upload failed: ${String(error)}`);
        }
      }
      return {
        path,
        name: safe,
        mimeType: mimeType || "application/octet-stream",
        size: bytes.length,
        attachmentPath,
      };
    },
    agent_automations: async ({ agentId }) => {
      /** Every session a teammate had: its thread, and whose it is. */
      const owner = new Map<string, string>();
      const currentThreads: string[] = [];
      for (const id of agentId ? [agentId] : team.all().map(({ id }) => id)) {
        const now = store.agent(id).thread_id;
        for (const thread of await threadHistory(id)) owner.set(thread, id);
        if (now) {
          owner.set(now, id);
          currentThreads.push(now);
        }
      }
      if (owner.size === 0) return { automations: [] };
      let list: Automation[];
      if (agentId) list = await automations.forThreads([...owner.keys()]);
      else {
        // One look at the project they're made in, and at each current session
        // for any made elsewhere.
        if (personalProjectId === null) await refreshProjects();
        const found = await Promise.all([
          personalProjectId ? automations.forProject(personalProjectId) : [],
          automations.forThreads(currentThreads),
        ]);
        list = [
          ...new Map(found.flat().map((item) => [item.id, item])).values(),
        ];
      }
      return {
        automations: list.flatMap((automation) => {
          const whose =
            agentId ?? owner.get(automation.execution.targetThreadId ?? "");
          if (!whose) return [];
          const trigger = automation.trigger as {
            triggerType: string;
            runAt?: number;
            cron?: string;
            timezone?: string;
          };
          return [
            {
              id: automation.id,
              agentId: whose,
              name: automation.name,
              enabled: automation.enabled,
              kind:
                trigger.triggerType === "once"
                  ? ("once" as const)
                  : trigger.triggerType === "schedule"
                    ? ("schedule" as const)
                    : ("other" as const),
              runAt: trigger.runAt ?? null,
              cron: trigger.cron ?? null,
              timezone: trigger.timezone ?? null,
              // With its [chat: …] tag: the app hides it, and an edit keeps it.
              prompt: automation.execution.prompt ?? "",
              nextRunAt: automation.nextRunAt,
              lastRunAt: automation.lastRunAt,
              runCount: automation.runCount,
              lastRunStatus: automation.lastRunStatus,
              lastError: automation.lastError,
            },
          ];
        }),
      };
    },
    automation_action: async ({ id, action }) => {
      if (personalProjectId === null) await refreshProjects();
      await automations.act(id, action, personalProjectId ?? "");
      return { ok: true };
    },
    automation_update: async ({ id, name, prompt }) => {
      if (personalProjectId === null) await refreshProjects();
      await automations.update(id, personalProjectId ?? "", { name, prompt });
      return { ok: true };
    },
    channel_save: async ({ id, name, members }) => {
      const clean = name.trim().replace(/^#+/u, "").trim();
      const key = slug(clean);
      if (!key)
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Give the channel a name with letters or numbers.",
        });
      const valid = [...new Set(members)].filter((agentId) => team.get(agentId));
      if (valid.length === 0)
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Pick at least one teammate.",
        });
      const clash = [...channels.values()].find(
        (channel) =>
          channel.id !== id &&
          (channel.id === `ch:${key}` ||
            channel.name.toLowerCase() === clean.toLowerCase()),
      );
      if (clash)
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: `There's already a #${clash.name}.`,
        });
      const existing = id ? channels.get(id) : undefined;
      if (id && !existing)
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "That channel was deleted.",
        });
      const channel: Channel = existing
        ? { ...existing, name: clean, members: valid }
        : { id: `ch:${key}`, name: clean, members: valid, createdAt: Date.now() };
      channels.set(channel.id, channel);
      await saveChannels();
      publish();
      return { id: channel.id };
    },
    channel_delete: async ({ id }) => {
      channels.delete(id);
      await saveChannels();
      publish();
      return { ok: true };
    },
    agent_set_notify: async ({ agentId, level }) => {
      if (!team.get(agentId))
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "No such teammate.",
        });
      if (level === null) notifyLevels.delete(agentId);
      else notifyLevels.set(agentId, level);
      await bb.storage.kv.set("notify", Object.fromEntries(notifyLevels));
      publish();
      return { ok: true };
    },
    agent_set_model: async ({
      agentId,
      providerId,
      model,
      reasoningLevel,
      serviceTier,
    }) => {
      const member = team.get(agentId);
      if (!member)
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "No such teammate.",
        });
      const before = runsOn(member).provider;
      const now = runsOn(member);
      // The picker can report what it already shows; that isn't a choice.
      if (
        now.provider === providerId &&
        now.model === model &&
        (now.reasoning || reasoningLevel) === reasoningLevel &&
        (serviceTier === undefined ||
          (serviceTier === "default" ? null : serviceTier) === member.speed)
      )
        return { ok: true };
      modelOnly = agentId;
      team.update(agentId, {
        ...member,
        provider: providerId,
        model,
        reasoning: reasoningLevel,
        // A provider without tiers reports "default": nothing to store.
        speed:
          serviceTier === undefined
            ? member.speed
            : serviceTier && serviceTier !== "default"
              ? serviceTier
              : null,
      });
      const threadId = store.agent(agentId).thread_id;
      if (threadId === null) return { ok: true };
      if (before === providerId) {
        // Same provider: switch the running chat in place, memory intact.
        await bb.sdk.threads.update({ threadId, model, reasoningLevel });
      } else {
        // Another provider needs a new session.
        store.setAgentThread(agentId, null);
        answering.delete(agentId);
        setBusy(agentId, false);
        const member = team.get(agentId);
        if (member) postHeld(member);
        await bb.sdk.threads.stop({ threadId }).catch(() => undefined);
      }
      return { ok: true };
    },
    agent_delete: async ({ agentId }) => {
      const threadId = store.agent(agentId).thread_id;
      shortening.delete(agentId);
      team.remove(agentId);
      store.setAgentThread(agentId, null);
      if (threadId !== null)
        await bb.sdk.threads.stop({ threadId }).catch(() => undefined);
      return { ok: true };
    },
    agent_stop: async ({ agentId }) => {
      const member = team.get(agentId);
      const threadId = store.agent(agentId).thread_id;
      if (!member || threadId === null) return { ok: false };
      const channel = channelOf(member);
      if (busy.has(agentId) || answering.has(agentId)) stopped.add(agentId);
      shortening.delete(agentId);
      inbox.delete(agentId);
      answering.delete(agentId);
      await bb.sdk.threads.stop({ threadId }).catch(() => undefined);
      setBusy(agentId, false);
      post({ channel, author: "system", text: `You stopped ${member.name}.` });
      return { ok: true };
    },
    agent_reset: async ({ agentId }) => {
      const member = team.get(agentId);
      if (!member)
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "No such teammate.",
        });
      const threadId = store.agent(agentId).thread_id;
      store.setAgentThread(agentId, null);
      shortening.delete(agentId);
      answering.delete(agentId);
      setBusy(agentId, false);
      // Stop only: archiving would also archive every thread it opened.
      if (threadId !== null)
        await bb.sdk.threads.stop({ threadId }).catch(() => undefined);
      post({
        channel: `dm:${member.id}`,
        author: "system",
        text: `${member.name} starts fresh from the next message.`,
      });
      return { ok: true };
    },
  });

  // ---- bb teammates: the CLI teammates (and you) use ----------------------------

  /** Who's calling: the teammate whose thread runs the command, or `--as`. */
  function caller(
    threadId: string | undefined,
    as: string | undefined,
  ): Teammate {
    if (as) {
      const member = team
        .all()
        .find(
          (candidate) =>
            candidate.id === as.toLowerCase() ||
            candidate.name.toLowerCase() === as.toLowerCase(),
        );
      if (!member)
        throw new PluginCliError(`No teammate called ${as}.`, {
          code: "not_found",
          hint: "Run `bb teammates members`.",
        });
      return member;
    }
    const member = threadId ? agentForThread(threadId) : null;
    if (!member)
      throw new PluginCliError(
        "Run this from a teammate's thread, or pass --as <name>.",
        { code: "no_teammate" },
      );
    return member;
  }

  async function projectFor(
    query: string,
  ): Promise<{ id: string; name: string }> {
    if (projects.length === 0) await refreshProjects();
    const needle = query.trim().toLowerCase();
    const find = () =>
      projects.find((project) => project.id === query.trim()) ??
      projects.find((project) => project.name.toLowerCase() === needle) ??
      projects.find((project) => project.name.toLowerCase().includes(needle));
    let match = find();
    // A project added since the last refresh.
    if (!match) {
      await refreshProjects();
      match = find();
    }
    if (!match)
      throw new PluginCliError(`No project matches "${query}".`, {
        code: "not_found",
        hint: `Projects: ${projects.map((project) => project.name).join(", ")}`,
      });
    return match;
  }

  /** The machine a thread runs on (its environment's host). */
  async function hostOfThread(threadId: string | null | undefined): Promise<string | null> {
    if (!threadId) return null;
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      if (!thread.environmentId) return null;
      const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId });
      return (environment as { hostId?: string | null }).hostId ?? null;
    } catch {
      return null;
    }
  }

  /** The worktree a work thread runs in, if it has one (not the project's checkout). */
  async function worktreeOf(threadId: string) {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      if (!thread.environmentId || thread.archivedAt) return null;
      const environment = await bb.sdk.environments.get({
        environmentId: thread.environmentId,
      });
      return isWorktree(environment) ? { thread, environment } : null;
    } catch {
      return null;
    }
  }

  const projectNotes = (member: Teammate, projectName: string) =>
    join(member.dir, "projects", `${slugify(projectName) || "project"}.md`);

  const STATUS_MARK: Record<WorkStatus, string> = {
    running: "▶",
    waiting: "⏸ needs the user",
    review: "✓ turn ended",
    blocked: "⛔ blocked",
    done: "✔ done",
    failed: "✖ failed",
  };

  function workLines(items: WorkItem[], withOwner: boolean): string[] {
    const lines: string[] = [];
    let project = "";
    for (const item of items) {
      if (item.projectName !== project) {
        project = item.projectName;
        lines.push(`${project}:`);
      }
      const owner = withOwner
        ? `${team.get(item.agentId)?.name ?? item.agentId} · `
        : "";
      lines.push(
        `  ${item.id}  ${STATUS_MARK[item.status]}  ${owner}${item.title}${item.threadId ? `  [${item.threadId}]` : ""}${item.note ? `\n        ${item.note.replace(/\s+/gu, " ").slice(0, 160)}` : ""}`,
      );
    }
    return lines;
  }

  /** A project's recent visible threads, newest first, marked with whose work they are. */
  async function recentThreads(
    projectId: string,
    limit = 8,
  ): Promise<string[]> {
    const threads = await bb.sdk.threads
      .list({ projectId, limit: 40 })
      .catch(() => []);
    const ago = (at: number) => {
      const minutes = Math.round((Date.now() - at) / 60_000);
      return minutes < 60
        ? `${minutes}m ago`
        : minutes < 48 * 60
          ? `${Math.round(minutes / 60)}h ago`
          : `${Math.round(minutes / 1440)}d ago`;
    };
    return threads
      .filter(
        (thread) =>
          thread.visibility !== "hidden" && thread.archivedAt === null,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((thread) => {
        const item = work.workForThread(thread.id);
        const whose = item ? ` · ${speaker(item.agentId)}'s ${item.id}` : "";
        return `  ${thread.id}  ${thread.status === "active" ? "working" : "idle"} · ${ago(thread.updatedAt)}${whose}  ${thread.title ?? "(untitled)"}`;
      });
  }

  /** One the user still has to handle, by its id. */
  function openLater(id: string): Later {
    const item = later.get(id.trim());
    if (!item || item.doneAt !== null)
      throw new PluginCliError(
        item ? `${id} is already done.` : `Nothing saved for later as ${id}.`,
        { code: "not_found", hint: "Run `bb teammates later`." },
      );
    return item;
  }

  /** `--in 2h`, or `--at 2026-12-24T09:00` on the user's clock, as a time. */
  function reminderTime(item: Later, after?: string, at?: string): number {
    const hint = "Use --in 30m, --in 2h, --in 1d or --at 2026-12-24T09:00.";
    if ((after === undefined) === (at === undefined))
      throw new PluginCliError("Say when: --in or --at.", { hint });
    if (at !== undefined) {
      const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/iu.test(at.trim());
      const time =
        zoned || item.utcOffset === null
          ? Date.parse(at)
          : Date.parse(`${at.trim()}Z`) - item.utcOffset * 60_000;
      if (Number.isNaN(time) || time < Date.now())
        throw new PluginCliError(
          Number.isNaN(time)
            ? `"${at}" isn't a time.`
            : `${at} has already passed.`,
          { hint },
        );
      return time;
    }
    const match = /^(\d+(?:\.\d+)?)\s*(m|h|d)[a-z]*$/iu.exec(after!.trim());
    const minutes = match
      ? Number(match[1]) * { m: 1, h: 60, d: 1_440 }[match[2]!.toLowerCase()]!
      : 0;
    if (minutes < 1)
      throw new PluginCliError(`"${after}" isn't a length of time.`, { hint });
    return Date.now() + minutes * 60_000;
  }

  const json = { type: "boolean" as const, description: "Emit JSON" };
  const as = {
    type: "string" as const,
    description: "Act as this teammate (when not run from their thread)",
  };
  const RISK_OPTION = {
    type: "string" as const,
    description: `Only for a separate check of finished work: what makes it worth one (${RISKS.join(", ")})`,
  };
  const PRIVATE_OPTION = {
    type: "boolean" as const,
    description:
      "Don't pass on the user's own words (they hold pay, health, ID or sign-in details this job doesn't need)",
  };

  /** Whoever builds it tests it: a second agent only looks at what could really hurt someone. */
  function onlyRisky(
    title: string,
    skills: string | undefined,
    risk: string | undefined,
  ): void {
    const named = risk?.trim().toLowerCase();
    if (named && !(RISKS as readonly string[]).includes(named))
      throw new PluginCliError(`--risk must be one of: ${RISKS.join(", ")}.`);
    if (named || !isSecondCheck(title, skills)) return;
    throw new PluginCliError(
      "No separate check for this one: the agent who built it tests it.",
      {
        code: "no_second_check",
        hint: "Open the result yourself, compare it with the user's words, and show it to them. Only when it touches money, contracts, customer data or real messages to people, add --risk money (or contracts, customer-data, real-messages; asked when the user asked for a check) and have just that part checked, once.",
      },
    );
  }

  /** How often a thread's memory filled up and was cut down to a summary. */
  const FULL_LIMIT = 20;
  async function timesFull(threadId: string): Promise<number> {
    const events = await bb.sdk.threads.events
      .list({
        threadId,
        types: ["thread/compacted"],
        order: "desc",
        limit: String(FULL_LIMIT),
      })
      .catch(() => []);
    return events.length;
  }

  /** A new agent goes on in the old one's folder; the job stays the same item on the list. */
  async function freshStart(
    member: Teammate,
    old: Awaited<ReturnType<typeof bb.sdk.threads.get>>,
    known: WorkItem | undefined,
    options: { prompt: string; title?: string; skill?: string },
  ): Promise<{ exitCode: number; stdout: string }> {
    const asked = answering.get(member.id);
    const parent = store.agent(member.id).thread_id;
    const title = known?.title ?? options.title ?? old.title ?? "A job";
    const words = (known && work.words(known.id)) || wordsFor(member.id);
    const now = known && asked?.yours ? asked.words : "";
    const report = await bb.sdk.threads
      .output({ threadId: old.id })
      .then(({ output }) => output?.trim() ?? "")
      .catch(() => "");
    const thread = await bb.sdk.threads.spawn({
      projectId: old.projectId,
      environment: { type: "reuse", environmentId: old.environmentId! },
      prompt: `${takeOver(old.id, report)}${skillsPreamble(options.skill)}${wordsBlock(
        [words, now].filter((text, at, all) => text && all.indexOf(text) === at).join("\n\n"),
      )}What is left to do:\n${options.prompt}`,
      title,
      visibility: "hidden",
      ...(await jobRunsOn(member, old.projectId, member.workProvider)),
      ...(parent ? { parentThreadId: parent } : {}),
      ...(member.workModel ? { model: member.workModel } : {}),
      ...(member.workReasoning
        ? { reasoningLevel: member.workReasoning }
        : {}),
    });
    // Before bb hands us the new thread's created event, which makes its card.
    let item = known;
    if (item) {
      if (item.agentId !== member.id) work.reassign(item.id, member.id);
      item = work.update(item.id, {
        status: "running",
        note: "",
        threadId: thread.id,
      })!;
    } else {
      item = work.addWork({
        agentId: member.id,
        projectId: old.projectId,
        projectName:
          projects.find((candidate) => candidate.id === old.projectId)?.name ??
          old.projectId,
        title,
        threadId: thread.id,
        channel: speakIn(
          member.id,
          asked?.channel ?? lastChannel.get(member.id),
        ),
        requestedBy: asked?.by ?? "you",
        status: "running",
      });
      work.setWords(item.id, words);
    }
    linkWork(member.id, item.id);
    // The folder stays: the new thread is in it now. One with something still
    // running in the background (a preview, say) isn't put away.
    if (known && old.archivedAt === null)
      await bb.sdk.threads.experimental_backgroundTasks
        .list({ threadId: old.id })
        .then(async ({ backgroundTasks }) => {
          if (backgroundTasks.length === 0)
            await bb.sdk.threads.archive({ threadId: old.id });
        })
        .catch((error: unknown) =>
          bb.log.warn(`couldn't put ${old.id} away: ${String(error)}`),
        );
    publish();
    return {
      exitCode: 0,
      stdout: `A fresh agent took over ${item.id} in the same folder: thread ${thread.id}. It has the last report${words ? " and the user's own words" : ""}. You'll be woken when it finishes.`,
    };
  }

  bb.cli.register(
    defineCli({
      name: "teammates",
      summary:
        "Your teammates: chats, and each teammate's work, to-dos and project notes",
      commands: {
        recall: cliCommand({
          summary:
            "Search your old chats (the team room, your direct chat, what you wrote) by words and meaning",
          positionals: [
            {
              name: "query",
              description: "What to look for",
              required: false,
              variadic: true,
            },
          ],
          options: {
            limit: {
              type: "string",
              description: "How many results (default 8, at most 30)",
            },
            around: {
              type: "string",
              description: "A message id: show the conversation around it",
            },
            as,
          },
          async run({ positionals, options }, ctx) {
            const member = caller(ctx.threadId, options.as);
            if (options.around) {
              const rows = memory.around(Number(options.around));
              if (rows.length === 0)
                return { exitCode: 0, stdout: "No such message." };
              return {
                exitCode: 0,
                stdout: rows
                  .map((row) => `#${row.id} ${memoryLine(row)}`)
                  .join("\n"),
              };
            }
            const query = ((positionals.query as string[] | undefined) ?? [])
              .join(" ")
              .trim();
            if (!query)
              throw new PluginCliError(
                'Say what to look for: bb teammates recall "the database we picked".',
              );
            const limit = Math.min(30, Math.max(1, Number(options.limit) || 8));
            const rows = await memory.recall(member.id, query, { limit });
            if (rows.length === 0)
              return {
                exitCode: 0,
                stdout: "Nothing found in your chats for that.",
              };
            return {
              exitCode: 0,
              stdout: rows
                .map((row) => `#${row.id} ${memoryLine(row)}`)
                .join("\n"),
            };
          },
        }),
        ask: cliCommand({
          summary:
            "Ask or tell a teammate something from your turn; it shows in the chat you're in, waits if they're busy, and their answer comes back to you",
          positionals: [
            {
              name: "teammate",
              description: "Their name or id",
              required: true,
            },
          ],
          options: {
            prompt: {
              type: "string",
              required: true,
              stdin: true,
              description: "The message (use --prompt-stdin for long text)",
            },
            fyi: {
              type: "boolean",
              description:
                "Just let them know; don't send their reply back to you",
            },
            private: PRIVATE_OPTION,
            as,
          },
          run({ positionals, options }, ctx) {
            const asker = caller(ctx.threadId, options.as);
            const query = (positionals.teammate as string)
              .replace(/^@/u, "")
              .toLowerCase();
            const target = team
              .all()
              .find(
                (member) =>
                  member.id === query || member.name.toLowerCase() === query,
              );
            if (!target)
              throw new PluginCliError(
                `No teammate "${positionals.teammate}".`,
                {
                  code: "not_found",
                  hint: `Teammates: ${team
                    .all()
                    .map((member) => member.name)
                    .join(", ")}`,
                },
              );
            if (target.id === asker.id) throw new PluginCliError("That's you.");
            const current = answering.get(asker.id);
            const hop = (current?.hop ?? 0) + 1;
            // Asked while working on someone else's ask: this one is part of it.
            const parent = currentHandling(asker.id)[0] ?? null;
            if (!options.fyi && depthOf(parent) >= MAX_DEPTH)
              throw new PluginCliError(
                "This has been passed down too many teammates already; do it yourself or report back.",
              );
            const origin =
              speakIn(
                asker.id,
                current?.channel ?? lastChannel.get(asker.id),
              );
            // From a direct chat it happens in the other teammate's own chat,
            // so you can watch them work there; the room keeps everyone together.
            const channel = dmOf(target.id);
            const message = post({
              channel,
              author: asker.id,
              text: `@${target.name} ${options.prompt.trim()}`,
              hop,
              aside: true,
            });
            if (channel !== origin)
              post({
                channel: origin,
                author: "system",
                text: `${asker.name} asked ${target.name} in ${target.name}'s chat.`,
                aside: true,
              });
            const ahead =
              (inbox.get(target.id)?.length ?? 0) +
              (busy.has(target.id) || answering.has(target.id) ? 1 : 0);
            let handling: string[] = [];
            if (!options.fyi) {
              const delegation: Delegation = {
                id: `d-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
                from: asker.id,
                fromChannel: origin,
                to: target.id,
                parent,
                text: options.prompt.trim().slice(0, 500),
                createdAt: Date.now(),
                open: true,
                workIds: [],
                children: [],
                rounds: 0,
                words: options.private ? "" : wordsFor(asker.id),
              };
              delegations.set(delegation.id, delegation);
              if (parent) delegations.get(parent)?.children.push(delegation.id);
              saveDelegations();
              handling = [delegation.id];
            }
            deliver(target, message, handling).catch((error: unknown) => {
              bb.log.error(`ask ${target.id} failed: ${String(error)}`);
              post({
                channel,
                author: "system",
                text: `Couldn't reach ${target.name}: ${String(error)}`,
              });
            });
            const wait =
              ahead > 0
                ? ` ${target.name} is busy; it's queued behind ${ahead} thing${ahead === 1 ? "" : "s"}.`
                : "";
            const back = options.fyi
              ? ""
              : " Their answer comes back to you as a new message, and so do their reports until the work they start for it is done. If you have nothing else for the user now, reply NO_REPLY.";
            return {
              exitCode: 0,
              stdout: `Sent to ${target.name} in ${target.name}'s chat.${wait}${back}`,
            };
          },
        }),
        say: cliCommand({
          summary:
            "Post as the user, in a teammate's direct chat or a #channel",
          options: {
            to: {
              type: "string",
              required: true,
              description: "A teammate's name, or #channel",
            },
          },
          positionals: [
            {
              name: "text",
              description: "The message",
              required: true,
              variadic: true,
            },
          ],
          run({ options, positionals }) {
            const to = options.to.trim().toLowerCase();
            let channel: string;
            if (to.startsWith("#")) {
              const found = [...channels.values()].find(
                (candidate) =>
                  candidate.id === `ch:${slug(to.slice(1))}` ||
                  candidate.name.toLowerCase() === to.slice(1),
              );
              if (!found)
                throw new PluginCliError(`No channel called ${options.to}.`, {
                  code: "not_found",
                });
              channel = found.id;
            } else {
              const member = team
                .all()
                .find(
                  (candidate) =>
                    candidate.id === to || candidate.name.toLowerCase() === to,
                );
              if (!member)
                throw new PluginCliError(`No teammate called ${options.to}.`, {
                  code: "not_found",
                });
              channel = `dm:${member.id}`;
            }
            route(
              post({
                channel,
                author: "you",
                text: (positionals.text as string[]).join(" "),
                hop: 0,
              }),
            );
            return { exitCode: 0, stdout: "Posted." };
          },
        }),
        log: cliCommand({
          summary: "The latest messages from every chat",
          options: {
            limit: {
              type: "integer",
              min: 1,
              max: 100,
              default: 20,
              description: "How many",
            },
          },
          run({ options }) {
            const { messages } = store.page(null, null, options.limit);
            const lines = messages.map(
              (message) =>
                `${new Date(message.createdAt).toISOString().slice(11, 16)} [${message.channel.startsWith("dm:") ? `dm ${speaker(message.channel.slice(3))}` : `#${chatName(message.channel)}`}] ${speaker(message.author)}: ${message.text || `[thread ${message.threadId}]`}`,
            );
            return { exitCode: 0, stdout: lines.join("\n") || "Nothing yet." };
          },
        }),
        members: cliCommand({
          summary: "The teammates and their folders",
          run() {
            const lines = team
              .all()
              .map(
                (member) =>
                  `${member.name} (${member.role})${member === defaultTeammate(team.all()) ? " [lead]" : ""}  ${member.dir}`,
              );
            return {
              exitCode: 0,
              stdout: [`Folder: ${agentsDir}`, ...lines].join("\n"),
            };
          },
        }),
        chain: cliCommand({
          summary:
            "Open asks between teammates: who is waiting on whom, and the work each one is running",
          options: {
            all: {
              type: "boolean",
              description: "Include asks answered in the last week",
            },
          },
          run({ options }) {
            for (const delegation of delegations.values())
              refreshOpen(delegation);
            const shown = [...delegations.values()].filter(
              (delegation) => options.all || delegation.open,
            );
            const ids = new Set(shown.map((delegation) => delegation.id));
            const lines: string[] = [];
            const walk = (delegation: Delegation, depth: number) => {
              const jobs = delegation.workIds
                .map((id) => {
                  const item = work.work(id);
                  return item ? `${id} ${item.status}` : id;
                })
                .join(", ");
              lines.push(
                `${"  ".repeat(depth)}${delegation.open ? "▶" : "✔"} ${speaker(delegation.from)} → ${speaker(delegation.to)}  ${new Date(delegation.createdAt).toISOString().slice(5, 16).replace("T", " ")}  ${delegation.rounds} report${delegation.rounds === 1 ? "" : "s"}${jobs ? `  [${jobs}]` : ""}`,
                `${"  ".repeat(depth)}  ${delegation.text.replace(/\s+/gu, " ").slice(0, 140)}`,
              );
              for (const child of delegation.children) {
                const next = delegations.get(child);
                if (next && ids.has(child)) walk(next, depth + 1);
              }
            };
            for (const delegation of shown)
              if (!delegation.parent || !ids.has(delegation.parent))
                walk(delegation, 0);
            saveDelegations();
            return {
              exitCode: 0,
              stdout: lines.join("\n") || "No open asks.",
            };
          },
        }),
        "chain link": cliCommand({
          summary:
            "Send a work item's reports to the teammate who asked for it, when the ask wasn't made with bb teammates ask",
          positionals: [
            { name: "work", description: "The work id (w-…)", required: true },
          ],
          options: {
            to: {
              type: "string",
              required: true,
              description: "The teammate who asked for it",
            },
            as,
          },
          run({ positionals, options }, ctx) {
            const member = caller(ctx.threadId, options.as);
            const item = work.work(positionals.work as string);
            if (!item)
              return { exitCode: 1, stderr: `No work item ${positionals.work}.` };
            const query = options.to.replace(/^@/u, "").toLowerCase();
            const asker = team
              .all()
              .find(
                (other) =>
                  other.id === query || other.name.toLowerCase() === query,
              );
            if (!asker || asker.id === member.id)
              return { exitCode: 1, stderr: `No other teammate "${options.to}".` };
            const existing = [...delegations.values()].find(
              (delegation) =>
                delegation.open &&
                delegation.from === asker.id &&
                delegation.to === member.id &&
                delegation.workIds.includes(item.id),
            );
            if (existing)
              return { exitCode: 0, stdout: `Already reporting to ${asker.name}.` };
            const delegation: Delegation = {
              id: `d-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
              from: asker.id,
              fromChannel: `dm:${asker.id}`,
              to: member.id,
              parent: null,
              text: item.title,
              createdAt: Date.now(),
              open: true,
              workIds: [item.id],
              children: [],
              rounds: 0,
            };
            delegations.set(delegation.id, delegation);
            saveDelegations();
            return {
              exitCode: 0,
              stdout: `${item.id}'s reports now go to ${asker.name} until it's done.`,
            };
          },
        }),
        work: cliCommand({
          summary:
            "Your work by project: threads you started, with live status",
          options: {
            project: { type: "string", description: "Only this project" },
            all: {
              type: "boolean",
              description: "Include older finished work",
            },
            team: {
              type: "boolean",
              description: "Everyone's work, not just yours",
            },
            as,
            json,
          },
          async run({ options }, ctx) {
            const member = options.team
              ? null
              : caller(ctx.threadId, options.as);
            const project = options.project
              ? await projectFor(options.project)
              : undefined;
            const items = work.listWork(member?.id ?? null, {
              all: options.all,
              projectId: project?.id,
            });
            if (options.json)
              return {
                exitCode: 0,
                stdout: JSON.stringify({ work: items }, null, 2),
              };
            if (items.length === 0)
              return { exitCode: 0, stdout: "No work in flight." };
            return {
              exitCode: 0,
              stdout: workLines(items, member === null).join("\n"),
            };
          },
        }),
        "work start": cliCommand({
          summary:
            "Start a job: opens a bb thread in the project and puts it on your work list",
          options: {
            project: {
              type: "string",
              required: true,
              description: "Project name or id",
            },
            title: {
              type: "string",
              required: true,
              description: "Short title for the job",
            },
            prompt: {
              type: "string",
              required: true,
              stdin: true,
              description:
                "What the thread should do (use --prompt-stdin for long text)",
            },
            branch: {
              type: "string",
              description:
                "Branch to work on: switched to (or created) in the checkout, or the name of the worktree's branch",
            },
            where: {
              type: "string",
              description:
                "auto (default): the project's checkout, or a worktree when another thread is working there; checkout or worktree to force one",
            },
            worktree: {
              type: "boolean",
              description: "Same as --where worktree",
            },
            folder: {
              type: "string",
              description:
                "Run in this absolute folder instead of the project's checkout (a repo that isn't a bb project, like ~/code/website), filed under --project (the related project; the personal project only takes its own folders)",
            },
            "read-only": {
              type: "boolean",
              description:
                "The job only reads (review, research, listing): runs in the checkout and changes nothing",
            },
            skill: {
              type: "string",
              description:
                "Skills the thread should use, comma-separated (team skills like full-stack-dev, qa-check, devops, or any bb skill)",
            },
            provider: {
              type: "string",
              description:
                "Provider for the thread (default: your work-provider, else the project's)",
            },
            model: {
              type: "string",
              description:
                "Model for the thread (default: your work-model, else the project's)",
            },
            reasoning: {
              type: "string",
              description:
                "Reasoning level for the thread: low, medium, high, xhigh, max (default: your work-reasoning, else the project's)",
            },
            risk: RISK_OPTION,
            private: PRIVATE_OPTION,
            as,
            json,
          },
          async run({ options }, ctx) {
            const member = caller(ctx.threadId, options.as);
            onlyRisky(options.title, options.skill, options.risk);
            const words = options.private ? "" : wordsFor(member.id);
            // The teammate's own defaults for the threads it opens (AGENT.md work-provider / work-model /
            // work-reasoning); a different --provider drops them, since a model id belongs to its provider.
            const workProvider = options.provider?.trim() || member.workProvider || null;
            const sameProvider = !options.provider?.trim() || options.provider.trim() === member.workProvider;
            const workModel = options.model?.trim() || (sameProvider ? member.workModel : null) || null;
            const workReasoning = options.reasoning?.trim() || (sameProvider ? member.workReasoning : null) || null;
            const parent = store.agent(member.id).thread_id;
            const project = await projectFor(options.project);
            const asked = answering.get(member.id);
            const where = (
              options.worktree ? "worktree" : (options.where ?? "auto")
            ) as Where;
            if (!["auto", "checkout", "worktree"].includes(where))
              throw new PluginCliError(
                "--where must be auto, checkout or worktree.",
              );
            const branch = options.branch?.trim() || null;
            if (
              branch &&
              !/^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,100}$/u.test(branch)
            )
              throw new PluginCliError(
                `"${branch}" isn't a usable branch name.`,
              );
            const folder = options.folder?.trim()
              ? resolve(options.folder.trim().replace(/^~(?=\/|$)/u, homedir()))
              : null;
            if (folder && !(existsSync(folder) && statSync(folder).isDirectory()))
              throw new PluginCliError(`--folder: no folder at ${folder}.`);
            // The folder is on the machine the teammate runs on: the host of its own thread's environment.
            const folderHost = folder ? await hostOfThread(parent ?? ctx.threadId) : null;
            if (folder && !folderHost)
              throw new PluginCliError("--folder: couldn't tell which machine that folder is on.");
            const placement: Placement = folder
              ? {
                  environment: { type: "host", hostId: folderHost!, workspace: { type: "unmanaged", path: folder } },
                  kind: "folder",
                  reason: "the folder you chose",
                  branch,
                  baseBranch: null,
                  preamble: options["read-only"]
                    ? `This is a read-only job in ${folder}: don't edit, create or delete files there, don't commit, and don't switch branches. Write anything you produce under $BB_THREAD_STORAGE or /tmp.`
                    : `This job runs in ${folder}, a folder outside the project's checkout. Work there${branch ? `; switch to (or create) the branch ${branch} first` : " on its current branch"}, commit your changes when they're done, and never push.`,
                }
              : await place(bb.sdk, project.id, {
                  where,
                  branch,
                  readOnly: Boolean(options["read-only"]),
                });
            const thread = await bb.sdk.threads.spawn({
              projectId: project.id,
              environment: placement.environment,
              prompt: `${placement.preamble}\n\n${skillsPreamble(options.skill)}${wordsBlock(words)}${options.prompt}`,
              title: options.title,
              // The Team chat and work card show it; the bb sidebar doesn't
              // list it a second time under the project.
              visibility: "hidden",
              ...(await jobRunsOn(member, project.id, workProvider)),
              ...(parent ? { parentThreadId: parent } : {}),
              ...(workModel ? { model: workModel } : {}),
              ...(workReasoning ? { reasoningLevel: workReasoning } : {}),
            });
            // Recorded before bb hands us the thread's created event, so the card lands in the right chat.
            const item = work.addWork({
              agentId: member.id,
              projectId: project.id,
              projectName: project.name,
              title: options.title,
              threadId: thread.id,
              channel: speakIn(
                member.id,
                asked?.channel ?? lastChannel.get(member.id),
              ),
              requestedBy: asked?.by ?? "you",
              status: "running",
            });
            work.setWords(item.id, words);
            linkWork(item.agentId, item.id);
            publish();
            const at =
              placement.kind === "worktree"
                ? `in its own worktree (${placement.reason})`
                : placement.kind === "folder"
                  ? `in ${folder}`
                  : `in the checkout (${placement.reason})`;
            const onBranch = placement.branch ? ` on ${placement.branch}` : "";
            if (options.json)
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  {
                    work: item,
                    placement: {
                      kind: placement.kind,
                      reason: placement.reason,
                      branch: placement.branch,
                    },
                  },
                  null,
                  2,
                ),
              };
            return {
              exitCode: 0,
              stdout: `Started ${item.id} in ${project.name} ${at}${onBranch}: thread ${thread.id}.${words ? " It has the user's own words." : ""} You'll be woken when it finishes.`,
            };
          },
        }),
        "work continue": cliCommand({
          summary:
            "Continue an existing thread that already has the right context, instead of starting a new one",
          positionals: [
            {
              name: "target",
              description: "A thread id (thr_…) or one of your work ids (w-…)",
              required: true,
            },
          ],
          options: {
            prompt: {
              type: "string",
              required: true,
              stdin: true,
              description: "What to do next (use --prompt-stdin for long text)",
            },
            title: {
              type: "string",
              description:
                "Title for the work item, when the thread isn't on your list yet",
            },
            skill: {
              type: "string",
              description: "Skills to use for this step, comma-separated",
            },
            fresh: {
              type: "boolean",
              description:
                "A new agent takes over in the same folder and branch, with the user's words and the last report. Write what is left to do",
            },
            same: {
              type: "string",
              description:
                "Why it has to be the old agent although its memory filled up (it's in the middle of a release step, say)",
            },
            risk: RISK_OPTION,
            as,
          },
          async run({ positionals, options }, ctx) {
            const member = caller(ctx.threadId, options.as);
            const target = positionals.target as string;
            const known = target.startsWith("w-")
              ? work.work(target)
              : work.workForThread(target);
            const threadId =
              known?.threadId ?? (target.startsWith("thr_") ? target : null);
            if (!threadId)
              throw new PluginCliError(`No thread for ${target}.`, {
                code: "not_found",
                hint: "Pass a thread id, or a work id from `bb teammates work`.",
              });
            const thread = await bb.sdk.threads
              .get({ threadId })
              .catch(() => null);
            if (!thread || thread.deletedAt !== null)
              throw new PluginCliError(`Thread ${threadId} doesn't exist.`, {
                code: "not_found",
              });
            const running = ["active", "starting", "pending"].includes(
              thread.status,
            );
            onlyRisky(
              known?.title ?? options.title ?? thread.title ?? "",
              options.skill,
              // Something to add for one that's still at it isn't another check.
              running ? "asked" : options.risk,
            );
            if (!running && !options.same?.trim() && !options.fresh) {
              const times = await timesFull(threadId);
              if (times >= WORN_AFTER)
                throw new PluginCliError(
                  `This agent's memory has filled up ${times === FULL_LIMIT ? `${times} times or more` : `${times} times`}, so it has forgotten how the job began and gets slow and sloppy.`,
                  {
                    code: "worn_out",
                    hint: `Add --fresh: a new agent takes over in the same folder and branch, with the user's words and the last report; write what is left to do. Only when it's in the middle of a release step nobody else can finish: --same "<why>".`,
                  },
                );
            }
            if (options.fresh && running)
              throw new PluginCliError(
                `${known?.id ?? threadId} is still working. Let it finish, or stop it first (\`bb thread stop ${threadId}\`).`,
              );
            if (options.fresh && !thread.environmentId)
              throw new PluginCliError(
                "Its folder is gone, so nobody can take over there.",
                { hint: "Start a new job with `bb teammates work start`." },
              );
            if (options.fresh)
              return await freshStart(member, thread, known, options);
            if (thread.archivedAt !== null)
              await bb.sdk.threads.unarchive({ threadId });
            // A team job someone else started (a retired teammate, another
            // teammate) becomes the caller's: their thread is woken by it.
            const mine = store.agent(member.id).thread_id;
            if (known && mine && thread.parentThreadId !== mine) {
              await bb.sdk.threads.update({ threadId, parentThreadId: mine });
              work.reassign(known.id, member.id);
              thread.parentThreadId = mine;
            }
            const asked = answering.get(member.id);
            const channel =
              speakIn(member.id, asked?.channel ?? lastChannel.get(member.id));
            let item = known;
            if (item)
              item = work.update(item.id, { status: "running", note: "" });
            if (item) linkWork(member.id, item.id);
            else {
              const project = projects.find(
                (candidate) => candidate.id === thread.projectId,
              );
              item = work.addWork({
                agentId: member.id,
                projectId: thread.projectId,
                projectName: project?.name ?? thread.projectId,
                title: options.title ?? thread.title ?? "A thread",
                threadId,
                channel,
                requestedBy: asked?.by ?? "you",
                status: "running",
              });
              linkWork(item.agentId, item.id);
            }
            await bb.sdk.threads.send({
              threadId,
              mode: "auto",
              input: [
                {
                  type: "text",
                  text: `${skillsPreamble(options.skill)}${options.prompt}`,
                  mentions: [],
                },
              ],
            });
            post({
              channel,
              author: member.id,
              text: "",
              threadId,
              aside: foldsCard(member, item!),
            });
            publish();
            const yours =
              thread.parentThreadId === store.agent(member.id).thread_id;
            return {
              exitCode: 0,
              stdout: `Continued ${threadId} as ${item!.id}.${yours ? " You'll be woken when it finishes." : " It isn't one you opened, so you won't be woken: check it with `bb thread output " + threadId + "`."}`,
            };
          },
        }),
        threads: cliCommand({
          summary:
            "A project's recent threads, to find one with the right context to continue",
          options: {
            project: {
              type: "string",
              required: true,
              description: "Project name or id",
            },
          },
          async run({ options }) {
            const project = await projectFor(options.project);
            const lines = await recentThreads(project.id, 15);
            return {
              exitCode: 0,
              stdout: lines.length
                ? [`${project.name}:`, ...lines].join("\n")
                : `No threads in ${project.name} yet.`,
            };
          },
        }),
        "work hand": cliCommand({
          summary:
            "Hand a work item to another teammate: it moves to their list and its thread wakes them from now on",
          positionals: [
            { name: "work", description: "The work id (w-…)", required: true },
          ],
          options: {
            to: {
              type: "string",
              required: true,
              description: "The teammate who takes it over",
            },
          },
          async run({ positionals, options }) {
            const item = work.work(positionals.work as string);
            if (!item)
              throw new PluginCliError(`No work item ${positionals.work}.`, {
                code: "not_found",
              });
            const query = options.to.replace(/^@/u, "").toLowerCase();
            const target = team
              .all()
              .find(
                (member) =>
                  member.id === query || member.name.toLowerCase() === query,
              );
            if (!target)
              throw new PluginCliError(`No teammate called ${options.to}.`, {
                code: "not_found",
              });
            const parent = store.agent(target.id).thread_id;
            if (item.threadId && parent)
              await bb.sdk.threads.update({
                threadId: item.threadId,
                parentThreadId: parent,
              });
            const from = item.agentId;
            work.reassign(item.id, target.id);
            // Open asks waiting on it now wait on the new owner.
            for (const delegation of delegations.values())
              if (delegation.open && delegation.workIds.includes(item.id))
                if (delegation.to === from) delegation.to = target.id;
            saveDelegations();
            publish();
            return {
              exitCode: 0,
              stdout: `${item.id} (${item.title}) is ${target.name}'s now${item.threadId && parent ? "; its thread wakes them when it finishes" : ""}.`,
            };
          },
        }),
        "work done": cliCommand({
          summary: "Close a work item once you've reported it",
          positionals: [
            {
              name: "id",
              description: "Work id from `bb teammates work`",
              required: true,
            },
          ],
          options: {
            note: { type: "string", description: "What came of it, one line" },
            "keep-worktree": {
              type: "boolean",
              description:
                "Close the item but keep its worktree and thread (the user wants to look at it first)",
            },
            discard: {
              type: "boolean",
              description:
                "Remove the worktree even though it has uncommitted changes (only when the user said so)",
            },
          },
          async run({ positionals, options }) {
            const existing = work.work(positionals.id as string);
            if (!existing)
              throw new PluginCliError(`No work item ${positionals.id}.`, {
                code: "not_found",
                hint: "Run `bb teammates work`.",
              });
            // A job that ran in a worktree is cleaned up with it: the thread is
            // archived and bb removes the worktree five minutes later.
            let cleanup = "";
            const tree =
              existing.threadId && !options["keep-worktree"]
                ? await worktreeOf(existing.threadId)
                : null;
            if (tree) {
              if (
                ["active", "starting", "pending"].includes(tree.thread.status)
              )
                throw new PluginCliError(
                  `${existing.id}'s thread is still running. Let it finish (or stop it) before closing the item.`,
                );
              const git = await gitState(tree.environment.path);
              if (git && git.dirty > 0 && !options.discard)
                throw new PluginCliError(
                  `${existing.id}'s worktree has ${git.dirty} uncommitted change${git.dirty === 1 ? "" : "s"} on ${git.branch ?? "its branch"}.`,
                  {
                    code: "dirty_worktree",
                    hint: "Have the thread commit them (`bb teammates work continue`), pass --keep-worktree to keep it for now, or --discard if the user said to throw them away.",
                  },
                );
              await bb.sdk.threads.archive({ threadId: tree.thread.id });
              const branch =
                git?.branch ?? tree.environment.branchName ?? "its branch";
              cleanup =
                git && git.unpushed > 0
                  ? ` Its worktree is removed in 5 minutes; branch ${branch} is kept (${git.unpushed} commit${git.unpushed === 1 ? "" : "s"} not pushed).`
                  : ` Its worktree is removed in 5 minutes, and branch ${branch} with it (nothing on it that isn't pushed or merged).`;
            }
            const item = work.update(existing.id, {
              status: "done",
              ...(options.note ? { note: options.note } : {}),
            });
            publish();
            return {
              exitCode: 0,
              stdout: `Closed ${existing.id}: ${(item ?? existing).title}.${cleanup}`,
            };
          },
        }),
        worktrees: cliCommand({
          summary:
            "Worktrees the team's jobs are using or left behind, with branch and uncommitted changes",
          options: {
            project: { type: "string", description: "Only this project" },
            json,
          },
          async run({ options }) {
            const project = options.project
              ? await projectFor(options.project)
              : undefined;
            const items = work
              .listWork(null, { all: true, projectId: project?.id })
              .filter((item) => item.threadId);
            const rows = [];
            for (const item of items) {
              const tree = await worktreeOf(item.threadId!);
              if (!tree) continue;
              const git = await gitState(tree.environment.path);
              const live = await busyIn(
                bb.sdk,
                item.projectId,
                tree.environment.id,
              );
              rows.push({
                work: item.id,
                owner: team.get(item.agentId)?.name ?? item.agentId,
                project: item.projectName,
                title: item.title,
                status: item.status,
                threadId: item.threadId,
                running: live.length > 0,
                branch: git?.branch ?? tree.environment.branchName,
                uncommitted: git?.dirty ?? null,
                unpushed: git?.unpushed ?? null,
                path: tree.environment.path,
              });
            }
            if (options.json)
              return {
                exitCode: 0,
                stdout: JSON.stringify({ worktrees: rows }, null, 2),
              };
            if (rows.length === 0)
              return { exitCode: 0, stdout: "No worktrees from team jobs." };
            const lines = rows.map((row) => {
              const state = row.running
                ? "running"
                : row.status === "done"
                  ? "LEFT OVER (item closed)"
                  : row.status;
              const git =
                [
                  row.uncommitted ? `${row.uncommitted} uncommitted` : null,
                  row.unpushed ? `${row.unpushed} unpushed` : null,
                ]
                  .filter(Boolean)
                  .join(", ") || "clean";
              return `${row.work} · ${row.owner} · ${row.project} · ${row.title}\n  ${row.branch ?? "?"} · ${git} · ${state} · thread ${row.threadId}`;
            });
            return {
              exitCode: 0,
              stdout: `${lines.join("\n")}\n\nClose finished ones with \`bb teammates work done <id>\` (it removes the worktree).`,
            };
          },
        }),
        "work block": cliCommand({
          summary: "Mark a work item stuck, with the reason",
          positionals: [
            {
              name: "id",
              description: "Work id from `bb teammates work`",
              required: true,
            },
          ],
          options: {
            reason: {
              type: "string",
              required: true,
              description: "What it's waiting on",
            },
          },
          run({ positionals, options }) {
            const item = work.update(positionals.id as string, {
              status: "blocked",
              note: options.reason,
            });
            if (!item)
              throw new PluginCliError(`No work item ${positionals.id}.`, {
                code: "not_found",
                hint: "Run `bb teammates work`.",
              });
            publish();
            return {
              exitCode: 0,
              stdout: `${item.id} is blocked: ${options.reason}`,
            };
          },
        }),
        todo: cliCommand({
          summary: "Your to-dos (and ones handed to you), by project",
          options: {
            project: { type: "string", description: "Only this project" },
            all: { type: "boolean", description: "Include older done ones" },
            team: { type: "boolean", description: "Everyone's" },
            as,
            json,
          },
          async run({ options }, ctx) {
            const member = options.team
              ? null
              : caller(ctx.threadId, options.as);
            const project = options.project
              ? await projectFor(options.project)
              : undefined;
            const todos = work.listTodos(member?.id ?? null, {
              all: options.all,
              projectId: project?.id,
            });
            if (options.json)
              return {
                exitCode: 0,
                stdout: JSON.stringify({ todos }, null, 2),
              };
            if (todos.length === 0)
              return { exitCode: 0, stdout: "No to-dos." };
            let current = "";
            const lines: string[] = [];
            for (const todo of todos) {
              if (todo.projectName !== current) {
                current = todo.projectName;
                lines.push(`${current}:`);
              }
              const who =
                todo.forAgent && todo.forAgent !== member?.id
                  ? ` (for ${speaker(todo.forAgent)})`
                  : todo.agentId !== member?.id
                    ? ` (from ${speaker(todo.agentId)})`
                    : "";
              lines.push(
                `  ${todo.id}  [${todo.done ? "x" : " "}] ${todo.text}${who}`,
              );
            }
            return { exitCode: 0, stdout: lines.join("\n") };
          },
        }),
        "todo add": cliCommand({
          summary: "Add a to-do to a project's backlog",
          options: {
            project: {
              type: "string",
              required: true,
              description: "Project name or id",
            },
            for: { type: "string", description: "Hand it to another teammate" },
            as,
          },
          positionals: [
            {
              name: "text",
              description: "The to-do",
              required: true,
              variadic: true,
            },
          ],
          async run({ options, positionals }, ctx) {
            const member = caller(ctx.threadId, options.as);
            const project = await projectFor(options.project);
            const forAgent = options.for
              ? caller(undefined, options.for).id
              : null;
            const todo = work.addTodo({
              agentId: member.id,
              projectId: project.id,
              projectName: project.name,
              text: (positionals.text as string[]).join(" "),
              forAgent,
            });
            publish();
            return {
              exitCode: 0,
              stdout: `Added ${todo.id} to ${project.name}.`,
            };
          },
        }),
        "todo done": cliCommand({
          summary: "Tick a to-do",
          positionals: [
            { name: "id", description: "To-do id", required: true },
          ],
          run({ positionals }) {
            const todo = work.setTodo(positionals.id as string, true);
            if (!todo)
              throw new PluginCliError(`No to-do ${positionals.id}.`, {
                code: "not_found",
                hint: "Run `bb teammates todo`.",
              });
            publish();
            return { exitCode: 0, stdout: `Done: ${todo.text}` };
          },
        }),
        later: cliCommand({
          summary:
            "Messages the user saved to handle later in your chats, with their next reminder",
          options: {
            team: { type: "boolean", description: "In everyone's chats" },
            as,
            json,
          },
          run({ options }, ctx) {
            // The user, in a terminal, sees everyone's.
            const all = options.team || (!ctx.threadId && !options.as);
            const member = all ? null : caller(ctx.threadId, options.as);
            const items = later
              .open()
              .filter((item) => member === null || item.agentId === member.id);
            if (options.json)
              return {
                exitCode: 0,
                stdout: JSON.stringify({ later: items }, null, 2),
              };
            return {
              exitCode: 0,
              stdout:
                items
                  .map(
                    (item) =>
                      `${item.id}  ${laterStatus(item)}  ${member ? "" : `${speaker(item.agentId)} · `}${item.text.slice(0, 160)}`,
                  )
                  .join("\n") || "Nothing saved for later.",
            };
          },
        }),
        "later done": cliCommand({
          summary: "The user handled it: no more reminders",
          positionals: [
            {
              name: "id",
              description: "Its id from `bb teammates later` (l-…)",
              required: true,
            },
          ],
          run({ positionals }, ctx) {
            const item = openLater(positionals.id as string);
            later.finish({ id: item.id, done: true });
            // Said in the chat, so nothing leaves the user's list unnoticed.
            const member = ctx.threadId ? agentForThread(ctx.threadId) : null;
            if (member)
              post({
                channel: item.channel,
                author: "system",
                text: `${member.name} marked this as done: “${item.text.slice(0, 100)}${item.text.length > 100 ? "…" : ""}”`,
                weight: "chatter",
              });
            return { exitCode: 0, stdout: `Done: ${item.text.slice(0, 160)}` };
          },
        }),
        "later postpone": cliCommand({
          summary: "Move the reminder of a message the user saved for later",
          positionals: [
            {
              name: "id",
              description: "Its id from `bb teammates later` (l-…)",
              required: true,
            },
          ],
          options: {
            in: { type: "string", description: "From now: 30m, 2h or 1d" },
            at: {
              type: "string",
              description: "At a time on the user's clock: 2026-12-24T09:00",
            },
          },
          run({ positionals, options }) {
            const item = openLater(positionals.id as string);
            const at = reminderTime(item, options.in, options.at);
            const moved = later.set({ messageId: item.messageId, at });
            return {
              exitCode: 0,
              stdout: `The reminder comes ${clockLabel(moved)}, then every ${moved.everyMinutes === 60 ? "hour" : `${moved.everyMinutes} minutes`} until it's done.`,
            };
          },
        }),
        context: cliCommand({
          summary:
            "Everything about one project before you touch it: your notes, open work and to-dos, recent chat",
          positionals: [
            {
              name: "project",
              description: "Project name or id",
              required: true,
            },
          ],
          options: { as },
          async run({ positionals, options }, ctx) {
            const member = caller(ctx.threadId, options.as);
            const project = await projectFor(positionals.project as string);
            const notesPath = projectNotes(member, project.name);
            let notes = "";
            try {
              notes = readFileSync(notesPath, "utf8").trim();
            } catch {
              // No notes yet.
            }
            const items = work.listWork(null, { projectId: project.id });
            const recent = await recentThreads(project.id);
            const todos = work
              .listTodos(null, { projectId: project.id })
              .filter((todo) => !todo.done);
            const needle = project.name.toLowerCase();
            const chat = store
              .page(null, null, 200)
              .messages.filter((message) =>
                message.text.toLowerCase().includes(needle),
              )
              .slice(-8);
            const out = [
              `# ${project.name} (${project.id})`,
              "",
              `## Your notes (${notesPath})`,
              notes
                ? notes.length > 4000
                  ? `${notes.slice(0, 4000)}\n…[truncated]`
                  : notes
                : "None yet. Add with `bb teammates note --project " +
                  project.name +
                  ' "…"`.',
              "",
              "## Recent threads here (continue one with `bb teammates work continue <thread id>` when it has the right context)",
              ...(recent.length ? recent : ["None."]),
              "",
              "## Work in flight (everyone)",
              ...(items.length ? workLines(items, true) : ["None."]),
              "",
              "## Open to-dos",
              ...(todos.length
                ? todos.map(
                    (todo) =>
                      `- ${todo.id} ${todo.text} (${speaker(todo.forAgent ?? todo.agentId)})`,
                  )
                : ["None."]),
              "",
              "## Recent chat about it",
              ...(chat.length
                ? chat.map(
                    (message) =>
                      `- ${speaker(message.author)}: ${message.text.replace(/\s+/gu, " ").slice(0, 200)}`,
                  )
                : ["Nothing recent."]),
            ];
            return { exitCode: 0, stdout: out.join("\n") };
          },
        }),
        note: cliCommand({
          summary: "Add a dated line to your notes for a project",
          options: {
            project: {
              type: "string",
              required: true,
              description: "Project name or id",
            },
            as,
          },
          positionals: [
            {
              name: "text",
              description: "The note",
              required: true,
              variadic: true,
            },
          ],
          async run({ options, positionals }, ctx) {
            const member = caller(ctx.threadId, options.as);
            const project = await projectFor(options.project);
            const path = projectNotes(member, project.name);
            mkdirSync(dirname(path), { recursive: true });
            if (!existsSync(path))
              writeFileSync(
                path,
                `# ${project.name}\n\nNotes ${member.name} keeps about this project.\n\n`,
              );
            appendFileSync(
              path,
              `- ${new Date().toISOString().slice(0, 10)}: ${(positionals.text as string[]).join(" ")}\n`,
            );
            return { exitCode: 0, stdout: `Noted in ${path}.` };
          },
        }),
      },
    }),
  );

  await refreshProjects();
  hostId = await bb.sdk.system
    .config()
    .then((config) => config.primaryHostId ?? null)
    .catch(() => null);
  await refreshExtras();
  // A bb that just started can take half a minute to answer this.
  void refreshProviders();
  const timer = setInterval(() => {
    void refreshProjects();
    void refreshExtras();
    void refreshProviders();
  }, 10 * 60_000);
  bb.onDispose(() => clearInterval(timer));
  later.start();
}
