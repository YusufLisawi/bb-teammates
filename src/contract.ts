// The RPC contract shared by server.ts and the app. The app imports only its
// types, so zod stays out of the frontend bundle.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export { ROOM_CHANGED, ROOM_READ } from "./signals.js";

/**
 * Something a teammate's thread is waiting on you for: a question from the
 * provider's ask tool (Codex, Claude Code), an approval, or a form only bb's
 * thread view draws. The Team chat shows it above the composer to answer.
 */
export const askSchema = z.object({
  /** bb's interaction id. */
  id: z.string(),
  threadId: z.string(),
  /** The teammate asking: their own thread, or one of their work threads. */
  agentId: z.string(),
  /** The chat it shows in. */
  channel: z.string(),
  /** The question in the chat, which the answer replies to. */
  messageId: z.number().int().nullable(),
  /** The work thread's title when it isn't the teammate's own thread. */
  work: z.string().nullable(),
  /** "Codex", "Claude Code"… */
  provider: z.string().nullable(),
  createdAt: z.number(),
  kind: z.enum(["question", "approval", "form"]),
  questions: z.array(
    z.object({
      id: z.string(),
      prompt: z.string(),
      shortLabel: z.string().nullable(),
      options: z.array(
        z.object({
          value: z.string(),
          label: z.string(),
          description: z.string().nullable(),
        }),
      ),
      multiSelect: z.boolean(),
      allowFreeText: z.boolean(),
      required: z.boolean(),
    }),
  ),
  approval: z
    .object({
      subject: z.enum([
        "command",
        "file_change",
        "permission_grant",
        "plan",
        "tool_use",
      ]),
      /** "Run a command", "Edit files"… */
      title: z.string(),
      /** The command, the plan, what's asked for. */
      detail: z.string().nullable(),
      cwd: z.string().nullable(),
      reason: z.string().nullable(),
      decisions: z.array(z.enum(["allow_once", "allow_for_session", "deny"])),
    })
    .nullable(),
  /** A form's title; it's answered in the thread itself. */
  formTitle: z.string().nullable(),
});
export type Ask = z.infer<typeof askSchema>;

const askTarget = {
  threadId: z.string().min(1).max(80),
  id: z.string().min(1).max(200),
};

export const messageSchema = z.object({
  id: z.number().int(),
  createdAt: z.number().int(),
  /** "you", a teammate id, or "system". */
  author: z.string(),
  text: z.string(),
  /** A thread a teammate opened; the app shows it as a live card. */
  threadId: z.string().nullable(),
  /** "room", or "dm:<teammate id>" for a direct chat. */
  channel: z.string(),
  /** Files and images sent with the message. */
  attachments: z.array(
    z.object({
      path: z.string(),
      name: z.string(),
      mimeType: z.string(),
      size: z.number(),
      attachmentPath: z.string().nullable(),
    }),
  ),
  /** The message this one answers. */
  replyTo: z.number().int().nullable(),
  /** A reminder about a message you put off: which one (its `later` id). */
  laterId: z.string().nullable(),
  /** Quick answers to its question, shown as buttons; the teammate's pick first. */
  choices: z.array(z.string()),
  /** Teammates talking to each other; the chat folds it into one line. */
  aside: z.boolean(),
});
export type RoomMessage = z.infer<typeof messageSchema>;

/**
 * A teammate's message you saved to handle later. They remind you at `dueAt`,
 * then again every `everyMinutes` until you mark it done.
 */
export const laterSchema = z.object({
  id: z.string(),
  messageId: z.number().int(),
  /** The chat it's in, where the reminders come. */
  channel: z.string(),
  /** Who reminds you. */
  agentId: z.string(),
  /** What it's about: the message in a line or two. */
  text: z.string(),
  createdAt: z.number(),
  /** The next reminder. */
  dueAt: z.number(),
  everyMinutes: z.number(),
  /** Reminders sent since you last picked a time; above 0 it's waiting for you. */
  reminded: z.number().int(),
  remindedAt: z.number().nullable(),
  /** The newest reminder in the chat; older ones are taken out. */
  reminderId: z.number().int().nullable(),
  /** When you marked it done; it stays listed a week, to undo. */
  doneAt: z.number().nullable(),
  /** The clock of the device you saved it on, in minutes ahead of UTC. */
  utcOffset: z.number().int().nullable(),
});
export type Later = z.infer<typeof laterSchema>;

export const channelSchema = z.object({
  /** "ch:<slug>". */
  id: z.string(),
  name: z.string(),
  /** Teammate ids in it; the user is always in. */
  members: z.array(z.string()),
});
export type TeamChannel = z.infer<typeof channelSchema>;

export const memberSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  color: z.string(),
  /** Avatar look: a blob shape and eyes; null picks from the name. */
  shape: z.string().nullable(),
  eyes: z.string().nullable(),
  isDefault: z.boolean(),
  skills: z.array(z.string()),
  /** The teammate's folder, and the AGENT.md in it. */
  dir: z.string(),
  file: z.string(),
  /** The provider, model and reasoning their chat runs on (their own, or the team default). */
  provider: z.string().nullable(),
  model: z.string().nullable(),
  reasoning: z.string().nullable(),
  /** Speed (service tier), like "fast"; null is the provider's default. */
  speed: z.string().nullable(),
  voice: z.string().nullable(),
  /** Permission mode their threads run with (their own, or the team default). */
  access: z.string(),
  /** Personality and instructions: the file's markdown body. */
  body: z.string(),
  /** The teammate's own hidden bb thread, once it has one. */
  threadId: z.string().nullable(),
  /** Its own thread is running a turn: the room shows it typing. */
  busy: z.boolean(),
  /** The group folder they're in (a company or department), or null. */
  folder: z.string().nullable(),
  /** Which of their messages notify you: all, updates (and when they need you), needs (only then), off. */
  notify: z.enum(["all", "updates", "needs", "off"]),
  /** Their own choice; false when it follows the team default. */
  notifyOwn: z.boolean(),
  /** Messages waiting for them to finish what they're doing. */
  queued: z.number(),
  /** Work threads of theirs that are running right now. */
  working: z.number(),
});
export type Member = z.infer<typeof memberSchema>;

export const folderSchema = z.object({
  name: z.string(),
  /** FOLDER.md: instructions everyone in the folder shares. */
  file: z.string(),
  instructions: z.string(),
});
export type AgentFolder = z.infer<typeof folderSchema>;

const folderName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(
    /^[^./\\][^/\\]*$/u,
    "Folder names can't start with a dot or contain slashes.",
  );

export const workItemSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  title: z.string(),
  threadId: z.string().nullable(),
  channel: z.string(),
  requestedBy: z.string(),
  status: z.enum(["running", "waiting", "review", "blocked", "done", "failed"]),
  note: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type WorkItemView = z.infer<typeof workItemSchema>;

export const todoSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  text: z.string(),
  forAgent: z.string().nullable(),
  done: z.boolean(),
  createdAt: z.number(),
  doneAt: z.number().nullable(),
});
export type TodoView = z.infer<typeof todoSchema>;

export const rpcContract = defineRpcContract({
  /** One teammate's work and to-dos, or everyone's (agentId null). */
  work_list: {
    input: z.object({ agentId: z.string().nullable() }).strict(),
    output: z.object({
      work: z.array(workItemSchema),
      todos: z.array(todoSchema),
    }),
  },
  /** A file named in a chat: its real path, and whether it's still there. */
  shared_file: {
    input: z.object({ path: z.string().min(1).max(4_096) }).strict(),
    output: z.object({
      kind: z.enum(["file", "folder", "missing"]),
      path: z.string(),
      hostId: z.string().nullable(),
    }),
  },
  /** Titles and states for thread cards whose threads aren't in the sidebar (archived, deleted, hidden). */
  thread_cards: {
    input: z.object({ threadIds: z.array(z.string()).max(200) }).strict(),
    output: z.object({
      threads: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          project: z.string().nullable(),
          state: z.enum([
            "working",
            "needs-you",
            "failed",
            "done",
            "archived",
            "deleted",
          ]),
        }),
      ),
    }),
  },
  /** What a teammate is doing in their current turn, step by step. */
  agent_activity: {
    input: z.object({ agentId: z.string() }).strict(),
    output: z.object({
      threadId: z.string().nullable(),
      startedAt: z.number().nullable(),
      steps: z.array(
        z.object({
          id: z.string(),
          kind: z.enum([
            "note",
            "command",
            "read",
            "search",
            "browser",
            "team",
            "edit",
            "image",
            "web",
            "tool",
          ]),
          text: z.string(),
          detail: z.string().nullable(),
          status: z.enum(["running", "done", "failed"]),
          at: z.number(),
        }),
      ),
    }),
  },
  /** Clears finished work and ticked to-dos from the work card. */
  work_dismiss: {
    input: z
      .object({
        workIds: z.array(z.string()).max(200),
        todoIds: z.array(z.string()).max(200),
      })
      .strict(),
    output: z.object({ cleared: z.number() }),
  },
  /** A file or image for a message: kept in the team's uploads, and attached to the teammate's prompt. */
  attachment_upload: {
    input: z
      .object({
        name: z.string().min(1).max(200),
        mimeType: z.string().max(120),
        data: z.string().min(1).max(28_000_000),
      })
      .strict(),
    output: z.object({
      path: z.string(),
      name: z.string(),
      mimeType: z.string(),
      size: z.number(),
      attachmentPath: z.string().nullable(),
    }),
  },
  /** Reminders and recurring jobs of one teammate, or of everyone (agentId null). */
  agent_automations: {
    input: z.object({ agentId: z.string().nullable() }).strict(),
    output: z.object({
      automations: z.array(
        z.object({
          id: z.string(),
          agentId: z.string(),
          name: z.string(),
          enabled: z.boolean(),
          kind: z.enum(["once", "schedule", "other"]),
          runAt: z.number().nullable(),
          cron: z.string().nullable(),
          timezone: z.string().nullable(),
          prompt: z.string(),
          nextRunAt: z.number().nullable(),
          lastRunAt: z.number().nullable(),
          runCount: z.number(),
          lastRunStatus: z.string().nullable(),
          lastError: z.string().nullable(),
        }),
      ),
    }),
  },
  automation_action: {
    input: z
      .object({
        id: z.string().regex(/^auto_[a-z0-9_-]+$/u),
        action: z.enum(["pause", "resume", "run", "delete"]),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  automation_update: {
    input: z
      .object({
        id: z.string().regex(/^auto_[a-z0-9_-]+$/u),
        name: z.string().trim().min(1).max(200),
        prompt: z.string().trim().min(1).max(20_000),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  /** The app says which chat is open in a visible window, so its messages don't also notify. */
  viewing: {
    input: z
      .object({ channel: z.string().max(80), open: z.boolean() })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  todo_set: {
    input: z.object({ id: z.string(), done: z.boolean() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  room_list: {
    input: z
      .object({
        channel: z.string().nullable(),
        beforeId: z.number().int().nullable(),
        limit: z.number().int().min(1).max(200),
      })
      .strict(),
    output: z.object({
      messages: z.array(messageSchema),
      hasMore: z.boolean(),
    }),
  },
  room_since: {
    input: z.object({ afterId: z.number().int() }).strict(),
    /** `hasMore`: more new messages than one page; the app reloads instead. */
    output: z.object({
      messages: z.array(messageSchema),
      hasMore: z.boolean(),
    }),
  },
  /** The user read a chat up to `lastId`, so their other devices show it read too. */
  room_read: {
    input: z
      .object({
        channel: z.string().max(80),
        lastId: z.number().int().min(0),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  room_send: {
    input: z
      .object({
        channel: z.string().regex(/^(room|dm:[a-z0-9-]+|ch:[a-z0-9-]+)$/u),
        text: z.string().trim().max(20_000),
        attachments: z
          .array(
            z.object({
              path: z.string(),
              name: z.string(),
              mimeType: z.string(),
              size: z.number(),
              attachmentPath: z.string().nullable(),
            }),
          )
          .max(10)
          .default([]),
        replyTo: z.number().int().nullable().default(null),
        /** A tap on one of the buttons under `replyTo`: only the first one counts. */
        tapped: z.boolean().default(false),
        /** Said aloud in a live call: the teammate answers briefly, and fast. */
        spoken: z.boolean().default(false),
      })
      .strict(),
    output: messageSchema,
  },
  team_state: {
    input: z.null(),
    output: z.object({
      members: z.array(memberSchema),
      folders: z.array(folderSchema),
      agentsDir: z.string(),
      hostId: z.string().nullable(),
      /** The personal project the teammates' threads live in. */
      projectId: z.string().nullable(),
      /** Which sidebar the user picked in bb: "ours", "automatic" or "other". */
      sidebar: z.enum(["ours", "automatic", "other"]),
      /** The provider, model and reasoning a teammate without their own uses. */
      defaults: z.object({
        provider: z.string().nullable(),
        model: z.string().nullable(),
        reasoning: z.string().nullable(),
      }),
      /** The latest message with text in each channel, for previews. */
      latest: z.array(messageSchema),
      /** Group chats the user made, oldest first. */
      channels: z.array(channelSchema),
      /** How far the user has read each chat, on any device. */
      read: z.record(z.string(), z.number().int()),
      /** What teammates' threads are waiting on you for. */
      asks: z.array(askSchema),
      /** Messages you saved for later, by their next reminder, and those done this week. */
      later: z.array(laterSchema),
    }),
  },
  /**
   * Save a teammate's message for later, or move its reminder: `at` is when it
   * comes. Quiet hours go by the device's clock (`utcOffset`), not the server's:
   * that can be in another place, or have old time zone data.
   */
  later_set: {
    input: z
      .object({
        messageId: z.number().int(),
        at: z.number().int(),
        utcOffset: z.number().int().min(-840).max(840).optional(),
      })
      .strict(),
    output: laterSchema,
  },
  /** Handled: no more reminders. `done: false` puts it back on the list. */
  later_done: {
    input: z.object({ id: z.string().max(40), done: z.boolean() }).strict(),
    output: laterSchema,
  },
  /** Answer a teammate's question, as bb's own question form would. */
  ask_answer: {
    input: z
      .object({
        ...askTarget,
        answers: z.record(
          z.string(),
          z.object({
            selected: z.array(z.string().min(1)).max(50),
            freeText: z.string().max(20_000).optional(),
          }),
        ),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  /** Allow or deny what a teammate's thread asked to do. */
  ask_decide: {
    input: z
      .object({
        ...askTarget,
        decision: z.enum(["allow_once", "allow_for_session", "deny"]),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  /** Cancel, as in bb: it ends the request and stops that turn. */
  ask_cancel: {
    input: z.object(askTarget).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  agent_create: {
    input: z
      .object({
        name: z.string().trim().min(1).max(40),
        role: z.string().trim().min(1).max(60),
        personality: z.string().trim().max(4_000),
        instructions: z.string().trim().max(20_000),
        skills: z.array(z.string().trim().min(1).max(80)).max(30),
        model: z.string().trim().max(80).nullable(),
        folder: folderName.nullable().optional(),
        /** Their look; left out, a color is picked and the shape comes from the name. */
        color: z.string().max(20).nullable().optional(),
        shape: z.string().max(20).nullable().optional(),
        eyes: z.string().max(20).nullable().optional(),
        /** Their own provider, reasoning and speed; null follows the team default. */
        provider: z.string().max(80).nullable().optional(),
        reasoning: z.string().max(40).nullable().optional(),
        speed: z.string().max(40).nullable().optional(),
      })
      .strict(),
    output: z.object({ id: z.string(), file: z.string() }),
  },
  folder_create: {
    input: z.object({ name: folderName }).strict(),
    output: folderSchema,
  },
  folder_rename: {
    input: z.object({ from: z.string(), to: folderName }).strict(),
    output: z.object({ ok: z.literal(true) }),
  },
  folder_order: {
    input: z
      .object({ name: z.string(), index: z.number().int().min(0).max(500) })
      .strict(),
    output: z.object({ ok: z.literal(true) }),
  },
  folder_delete: {
    input: z.object({ name: z.string() }).strict(),
    output: z.object({ ok: z.literal(true) }),
  },
  agent_move: {
    input: z
      .object({
        agentId: z.string(),
        folder: z.string().nullable(),
        /** Position in that folder; omitted puts them at the end. */
        index: z.number().int().min(0).max(500).optional(),
      })
      .strict(),
    output: z.object({ ok: z.literal(true) }),
  },
  agent_update: {
    input: z
      .object({
        agentId: z.string(),
        name: z.string().trim().min(1).max(40),
        role: z.string().trim().min(1).max(60),
        color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/u),
        shape: z.string().trim().max(20).nullable(),
        eyes: z.string().trim().max(20).nullable(),
        skills: z.array(z.string().trim().min(1).max(80)).max(30),
        provider: z.string().trim().max(80).nullable(),
        model: z.string().trim().max(80).nullable(),
        reasoning: z.string().trim().max(40).nullable(),
        voice: z.string().trim().max(80).nullable(),
        access: z.enum(["full", "auto", "accept-edits"]).nullable(),
        isDefault: z.boolean(),
        body: z.string().max(40_000),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  agent_set_model: {
    input: z
      .object({
        agentId: z.string(),
        providerId: z.string().min(1),
        model: z.string().min(1),
        reasoningLevel: z.string().min(1),
        serviceTier: z.string().max(40).nullable().optional(),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  /** Creates a channel (no id) or renames it / changes who's in it. */
  channel_save: {
    input: z
      .object({
        id: z.string().nullable(),
        name: z.string().min(1).max(60),
        members: z.array(z.string()).max(50),
      })
      .strict(),
    output: z.object({ id: z.string() }),
  },
  /** Removes a channel from the list; its messages stay, for memory. */
  channel_delete: {
    input: z.object({ id: z.string() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  agent_set_notify: {
    input: z
      .object({
        agentId: z.string(),
        /** null goes back to the team default. */
        level: z.enum(["all", "updates", "needs", "off"]).nullable(),
      })
      .strict(),
    output: z.object({ ok: z.boolean() }),
  },
  agent_delete: {
    input: z.object({ agentId: z.string() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  voice_status: {
    input: z.null(),
    output: z.object({
      ready: z.boolean(),
      /** The listening provider's name. */
      source: z.string().nullable(),
      message: z.string().nullable(),
      listen: z.string().nullable(),
      /** "browser" when the browser speaks with its own voices. */
      speak: z.string(),
      speakLabel: z.string(),
    }),
  },
  voice_transcribe: {
    /** One piece of what you said in a call: a 16 kHz mono WAV, base64 (30 s at most). */
    input: z.object({ audio: z.string().min(1).max(1_400_000) }).strict(),
    output: z.object({ text: z.string() }),
  },
  /** Dictation: one recording, transcribed by the dictation provider (bb's voice service by default). */
  voice_dictate: {
    input: z
      .object({
        audio: z.string().min(1).max(14_000_000),
        mimeType: z.string().max(80),
      })
      .strict(),
    output: z.object({ text: z.string() }),
  },
  agent_context: {
    input: z.object({ agentId: z.string() }).strict(),
    output: z.object({
      context: z
        .object({
          usedTokens: z.number(),
          windowTokens: z.number(),
          autoCompactAtTokens: z.number().nullable(),
          categories: z.array(
            z.object({
              label: z.string(),
              kind: z.string(),
              tokens: z.number(),
            }),
          ),
        })
        .nullable(),
    }),
  },
  agent_compact: {
    input: z.object({ agentId: z.string() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  voice_list: {
    input: z.null(),
    output: z.object({
      voices: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          category: z.string(),
          description: z.string(),
        }),
      ),
      /** The browser speaks: list its own voices instead. */
      local: z.boolean(),
      provider: z.string(),
    }),
  },
  skills_catalog: {
    input: z.null(),
    output: z.object({
      skills: z.array(z.object({ name: z.string(), description: z.string() })),
    }),
  },
  agent_reset: {
    input: z.object({ agentId: z.string() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  /** Stops what a teammate is doing now (their session stays) and drops what's queued for them. */
  agent_stop: {
    input: z.object({ agentId: z.string() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
});
