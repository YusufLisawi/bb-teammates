// What teammates' threads are waiting on the user for. A provider's ask tool
// (Codex's request_user_input, Claude Code's AskUserQuestion), an approval or
// a plugin's form holds a teammate's turn until someone answers in bb. The
// Team chat shows each one where the user talks to that teammate: a question
// as the teammate's message, and the form to answer it above the composer.
// Answered here, it goes through bb like its own form; answered in the
// thread, the chat catches up within seconds and shows the answer all the same.
import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import type { Ask } from "../contract.js";
import type { Teammate } from "../roster.js";
import type { RoomStore, StoredMessage } from "./store.js";

type Interactions = BbPluginApi["sdk"]["threads"]["interactions"];
export type Interaction = Awaited<ReturnType<Interactions["get"]>>;
type Resolution = Parameters<Interactions["resolve"]>[0]["resolution"];
type Payload = Interaction["payload"];
type QuestionPayload = Extract<Payload, { kind: "user_question" }>;
type ApprovalPayload = Extract<Payload, { kind: "approval" }>;
type Question = QuestionPayload["questions"][number];
type Decision = ApprovalPayload["availableDecisions"][number];
type Answers = Record<string, { selected: string[]; freeText?: string }>;

/** How often open asks are checked for answers given in bb's own thread view. */
const SWEEP_MS = 4_000;

export interface AskDeps {
  bb: BbPluginApi;
  store: RoomStore;
  /** The teammate whose own thread this is. */
  agentForThread(threadId: string): Teammate | null;
  /** The chat a teammate's own thread is talking in. */
  channelOf(member: Teammate): string;
  /** A teammate's work thread, now waiting on the user; null for other threads. */
  waitingWork(
    threadId: string,
  ): { agentId: string; channel: string; title: string } | null;
  /** Threads of work still open, to find asks missed while the plugin was down. */
  openWorkThreads(): string[];
  teammate(agentId: string): Teammate | undefined;
  post(message: {
    channel: string;
    author: string;
    text: string;
    threadId?: string | null;
    replyTo?: number | null;
    weight?: "needs" | "update" | "chatter";
  }): StoredMessage;
  publish(): void;
  /** The question was answered or closed: nothing left to handle about it. */
  settled?(messageId: number): void;
  /**
   * Stops the turn the thread is in, as bb's Cancel does for a provider's
   * question: what the teammate had half-said isn't posted, and a work thread
   * isn't taken for finished.
   */
  stopTurn(threadId: string): Promise<void>;
}

interface Tracked {
  id: string;
  threadId: string;
  agentId: string;
  channel: string;
  messageId: number | null;
  work: string | null;
  provider: string | null;
  createdAt: number;
  interaction: Interaction;
  /** Being answered or closed: the sweep leaves it alone. */
  settling: boolean;
}

interface AskRow {
  id: string;
  thread_id: string;
  agent_id: string;
  channel: string;
  message_id: number | null;
  work: string | null;
  provider: string | null;
  created_at: number;
  interaction: string;
}

const PROVIDERS: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  gemini: "Gemini",
  opencode: "OpenCode",
};

function providerName(interaction: Interaction): string | null {
  if (!("providerId" in interaction) || !interaction.providerId) return null;
  const id = interaction.providerId;
  return (
    PROVIDERS[id] ??
    id.replace(/[-_]+/gu, " ").replace(/\b\w/gu, (c) => c.toUpperCase())
  );
}

const refusal = (
  code: "invalid" | "not_found" | "conflict",
  message: string,
) => new experimental_PluginRpcRefusal({ code, message });

const gone = () =>
  refusal("not_found", "This was already answered or closed.");

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

function permissionsText(
  permissions: {
    fileSystem: { read: string[]; write: string[] } | null;
    network: { enabled: boolean | null } | null;
  } | null,
): string | null {
  if (!permissions) return null;
  const lines: string[] = [];
  for (const path of permissions.fileSystem?.read ?? []) lines.push(`Read ${path}`);
  for (const path of permissions.fileSystem?.write ?? []) lines.push(`Write ${path}`);
  if (permissions.network?.enabled) lines.push("Use the network");
  return lines.length > 0 ? lines.join("\n") : null;
}

/** What an approval is about, in a few words and the detail that matters. */
function approvalOf(payload: ApprovalPayload): NonNullable<Ask["approval"]> {
  const subject = payload.subject;
  const base = {
    subject: subject.kind,
    reason: payload.reason,
    decisions: payload.availableDecisions,
    cwd: null as string | null,
  };
  switch (subject.kind) {
    case "command":
      return { ...base, title: "Run a command", detail: subject.command, cwd: subject.cwd };
    case "file_change":
      return {
        ...base,
        title: "Change files",
        detail: subject.writeScope ? `In ${subject.writeScope}` : null,
      };
    case "permission_grant":
      return {
        ...base,
        title: subject.toolName ? `Give ${subject.toolName} more access` : "Give more access",
        detail: permissionsText(subject.permissions),
      };
    case "plan":
      return { ...base, title: "Approve the plan", detail: subject.plan };
    case "tool_use":
      return {
        ...base,
        title:
          subject.presentation.title ??
          subject.presentation.label.pending ??
          `Use ${subject.tool}`,
        detail: subject.presentation.detail ?? null,
      };
  }
}

/** "to run a command", for the line in the chat. */
function approvalPhrase(payload: ApprovalPayload): string {
  switch (payload.subject.kind) {
    case "command":
      return "to run a command";
    case "file_change":
      return "to change files";
    case "permission_grant":
      return "for more access";
    case "plan":
      return "on a plan";
    case "tool_use":
      return `to use ${payload.subject.tool}`;
  }
}

function questionsOf(payload: QuestionPayload): Ask["questions"] {
  return payload.questions.map((question) => ({
    id: question.id,
    prompt: question.prompt,
    shortLabel: question.shortLabel ?? null,
    options: (question.options ?? []).map((option) => ({
      value: option.value,
      label: option.label,
      description: option.description ?? null,
    })),
    multiSelect: question.multiSelect,
    allowFreeText: question.allowFreeText,
    required: question.required !== false,
  }));
}

/** The question as the teammate's message in the chat. */
function questionText(questions: readonly Question[]): string {
  if (questions.length === 1) return questions[0]!.prompt;
  return questions
    .map((question, index) => `${index + 1}. ${question.prompt}`)
    .join("\n\n");
}

/** An answer as bb would accept it: the same checks as `bb thread interactions answer`. */
export function buildAnswers(
  questions: readonly Question[],
  given: Answers,
): Extract<Resolution, { kind: "user_answer" }> {
  for (const key of Object.keys(given))
    if (!questions.some((question) => question.id === key))
      throw new Error("That answer is for a question that isn't asked here.");
  const answers: Answers = {};
  for (const question of questions) {
    const name = question.shortLabel ?? clip(question.prompt, 60);
    const selected = [...new Set(given[question.id]?.selected ?? [])];
    const values = new Set((question.options ?? []).map((option) => option.value));
    for (const value of selected)
      if (!values.has(value))
        throw new Error(`"${value}" isn't one of the choices for "${name}".`);
    if (!question.multiSelect && selected.length > 1)
      throw new Error(`Pick one answer for "${name}".`);
    const text = given[question.id]?.freeText?.trim() ?? "";
    if (text && !question.allowFreeText)
      throw new Error(`"${name}" takes one of its choices, not text.`);
    if (selected.length === 0 && !text) {
      if (question.required !== false) throw new Error(`Answer "${name}" first.`);
      continue;
    }
    answers[question.id] = text ? { selected, freeText: text } : { selected };
  }
  return { kind: "user_answer", answers };
}

/** The answer as the user's reply in the chat: the chosen labels, then any note. */
export function answerText(
  questions: readonly Question[],
  answers: Answers,
): string {
  const one = (question: Question): string | null => {
    const answer = answers[question.id];
    if (!answer) return null;
    const labels = answer.selected.map(
      (value) =>
        question.options?.find((option) => option.value === value)?.label ?? value,
    );
    const note = answer.freeText?.trim();
    if (labels.length === 0) return note ?? null;
    return note ? `${labels.join(", ")}\n\n${note}` : labels.join(", ");
  };
  if (questions.length === 1) return one(questions[0]!) ?? "(No answer)";
  return questions
    .map((question, index) => {
      const answer = one(question);
      const label = question.shortLabel ?? clip(question.prompt, 60);
      return `${index + 1}. ${label}: ${answer ?? "(skipped)"}`;
    })
    .join("\n");
}

function decisionText(decision: Decision): string {
  if (decision === "allow_for_session") return "You allowed it for this session.";
  if (decision === "allow_once") return "You allowed it.";
  return "You said no.";
}

/** What allowing grants: as bb's own Approve and Grant buttons do. */
function granted(payload: ApprovalPayload, decision: Decision) {
  const subject = payload.subject;
  if (subject.kind === "permission_grant") return subject.permissions;
  if (decision !== "allow_for_session") return null;
  return subject.kind === "command" || subject.kind === "file_change"
    ? subject.sessionGrant
    : null;
}

export function setupAsks(deps: AskDeps) {
  const { bb, store } = deps;
  const interactions = bb.sdk.threads.interactions;
  const tracked = new Map<string, Tracked>();
  const checks = new Map<string, ReturnType<typeof setTimeout>>();
  let sweeping = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  function save(ask: Tracked): void {
    store.db
      .prepare(
        `INSERT OR REPLACE INTO asks (id, thread_id, agent_id, channel, message_id, work, provider, created_at, interaction)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ask.id,
        ask.threadId,
        ask.agentId,
        ask.channel,
        ask.messageId,
        ask.work,
        ask.provider,
        ask.createdAt,
        JSON.stringify(ask.interaction),
      );
  }

  function forget(ask: Tracked): void {
    tracked.delete(ask.id);
    store.db.prepare(`DELETE FROM asks WHERE id = ?`).run(ask.id);
    if (ask.messageId !== null) deps.settled?.(ask.messageId);
  }

  function view(ask: Tracked): Ask {
    const payload = ask.interaction.payload;
    const base = {
      id: ask.id,
      threadId: ask.threadId,
      agentId: ask.agentId,
      channel: ask.channel,
      messageId: ask.messageId,
      work: ask.work,
      provider: ask.provider,
      createdAt: ask.createdAt,
      questions: [] as Ask["questions"],
      approval: null,
      formTitle: null,
    };
    if (payload.kind === "user_question")
      return { ...base, kind: "question", questions: questionsOf(payload) };
    if (payload.kind === "approval")
      return { ...base, kind: "approval", approval: approvalOf(payload) };
    return {
      ...base,
      kind: "form",
      formTitle: "title" in payload ? payload.title : "A form",
    };
  }

  /** A thread started waiting on the user: put it in the chat. */
  function pending(threadId: string, interaction: Interaction): void {
    if (tracked.has(interaction.id) || interaction.status !== "pending") return;
    const member = deps.agentForThread(threadId);
    const work = member ? null : deps.waitingWork(threadId);
    if (!member && !work) return;
    const agentId = member?.id ?? work!.agentId;
    const who = work ? `"${work.title}"` : (member?.name ?? agentId);
    const channel = member ? deps.channelOf(member) : work!.channel;
    // A work thread's card goes with it, so it's clear where it comes from.
    const card = work ? threadId : null;
    const payload = interaction.payload;
    const message =
      payload.kind === "user_question"
        ? deps.post({
            channel,
            author: agentId,
            text: questionText(payload.questions),
            threadId: card,
            weight: "needs",
          })
        : payload.kind === "approval"
          ? deps.post({
              channel,
              author: "system",
              text: `${who} is waiting for your approval ${approvalPhrase(payload)}.`,
              threadId: card,
              weight: "needs",
            })
          : deps.post({
              channel,
              author: "system",
              text: `${who} is waiting for you in the thread: ${"title" in payload ? payload.title : "a form"}.`,
              threadId: card,
              weight: "needs",
            });
    const ask: Tracked = {
      id: interaction.id,
      threadId,
      agentId,
      channel: message.channel,
      messageId: message.id,
      work: work?.title ?? null,
      provider: providerName(interaction),
      createdAt: interaction.createdAt,
      interaction,
      settling: false,
    };
    tracked.set(ask.id, ask);
    save(ask);
    deps.publish();
    ensureSweep();
  }

  /** Done: say how it ended in the chat, and drop it. */
  function finish(ask: Tracked, resolution: Resolution | null): void {
    forget(ask);
    const payload = ask.interaction.payload;
    if (resolution && "answers" in resolution && payload.kind === "user_question") {
      deps.post({
        channel: ask.channel,
        author: "you",
        text: answerText(payload.questions, resolution.answers),
        replyTo: ask.messageId,
      });
    } else if (resolution && "decision" in resolution) {
      deps.post({
        channel: ask.channel,
        author: "system",
        text: decisionText(resolution.decision),
      });
    } else if (resolution) {
      deps.post({ channel: ask.channel, author: "system", text: "Answered in the thread." });
    } else {
      deps.post({
        channel: ask.channel,
        author: "system",
        text:
          payload.kind === "user_question"
            ? "The question was closed without an answer."
            : "The request was closed.",
      });
    }
    deps.publish();
  }

  /** Asks of this thread that bb no longer has open were answered or closed elsewhere. */
  async function reconcile(threadId: string): Promise<void> {
    const mine = () =>
      [...tracked.values()].filter(
        (ask) => ask.threadId === threadId && !ask.settling,
      );
    if (mine().length === 0) return;
    let open: Interaction[];
    try {
      open = await interactions.list({ threadId });
    } catch (error) {
      // A thread that's gone takes its asks with it.
      if (/not.?found|404/iu.test(messageOf(error)))
        for (const ask of mine()) finish(ask, null);
      return;
    }
    const still = new Set(
      open
        .filter((item) => item.status === "pending" || item.status === "resolving")
        .map((item) => item.id),
    );
    for (const ask of mine()) {
      if (still.has(ask.id)) continue;
      ask.settling = true;
      let final: Interaction | null = null;
      try {
        final = await interactions.get({ threadId, interactionId: ask.id });
      } catch {
        // Gone with its thread.
      }
      finish(ask, final?.resolution ?? null);
    }
  }

  async function sweep(): Promise<void> {
    if (sweeping) return;
    sweeping = true;
    try {
      const threads = new Set(
        [...tracked.values()].filter((ask) => !ask.settling).map((ask) => ask.threadId),
      );
      for (const threadId of threads) await reconcile(threadId);
    } finally {
      sweeping = false;
      if (tracked.size === 0 && timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    }
  }

  function ensureSweep(): void {
    if (timer === null) timer = setInterval(() => void sweep(), SWEEP_MS);
  }

  function find(threadId: string, id: string): Tracked {
    const ask = tracked.get(id);
    if (!ask || ask.threadId !== threadId || ask.settling) throw gone();
    return ask;
  }

  /** Sends a resolution through bb; on failure the ask stays, unless it was settled elsewhere. */
  async function resolve(ask: Tracked, resolution: Resolution): Promise<void> {
    ask.settling = true;
    try {
      await interactions.resolve({
        threadId: ask.threadId,
        interactionId: ask.id,
        resolution,
      });
    } catch (error) {
      ask.settling = false;
      void reconcile(ask.threadId);
      throw refusal("conflict", `bb didn't take the answer: ${messageOf(error)}`);
    }
    finish(ask, resolution);
  }

  return {
    pending,

    /** Something happened in a thread: check its asks soon. */
    touched(threadId: string): void {
      if (![...tracked.values()].some((ask) => ask.threadId === threadId)) return;
      clearTimeout(checks.get(threadId));
      checks.set(
        threadId,
        setTimeout(() => {
          checks.delete(threadId);
          void reconcile(threadId);
        }, 300),
      );
    },

    list(): Ask[] {
      return [...tracked.values()]
        .filter((ask) => !ask.settling)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map(view);
    },

    async answer(input: { threadId: string; id: string; answers: Answers }) {
      const ask = find(input.threadId, input.id);
      const payload = ask.interaction.payload;
      if (payload.kind !== "user_question")
        throw refusal("invalid", "That isn't a question.");
      let resolution: Resolution;
      try {
        resolution = buildAnswers(payload.questions, input.answers);
      } catch (error) {
        throw refusal("invalid", messageOf(error));
      }
      await resolve(ask, resolution);
      return { ok: true };
    },

    async decide(input: { threadId: string; id: string; decision: Decision }) {
      const ask = find(input.threadId, input.id);
      const payload = ask.interaction.payload;
      if (payload.kind !== "approval")
        throw refusal("invalid", "That isn't waiting for an approval.");
      if (!payload.availableDecisions.includes(input.decision))
        throw refusal("invalid", "That choice isn't offered here.");
      await resolve(
        ask,
        input.decision === "deny"
          ? { decision: "deny" }
          : { decision: input.decision, grantedPermissions: granted(payload, input.decision) },
      );
      return { ok: true };
    },

    async cancel(input: { threadId: string; id: string }) {
      const ask = find(input.threadId, input.id);
      // An approval has Deny; a form is cancelled in its thread.
      if (ask.interaction.payload.kind !== "user_question")
        throw refusal("invalid", "Only a question can be cancelled here.");
      ask.settling = true;
      try {
        // bb cancels only plugin forms itself; its Cancel on a provider's
        // question stops the thread's turn, so this does the same.
        await deps.stopTurn(ask.threadId);
      } catch (error) {
        ask.settling = false;
        void reconcile(ask.threadId);
        throw refusal("conflict", `bb couldn't stop it: ${messageOf(error)}`);
      }
      forget(ask);
      const name = deps.teammate(ask.agentId)?.name ?? ask.agentId;
      deps.post({
        channel: ask.channel,
        author: "system",
        text: ask.work
          ? `You cancelled it, which stopped "${ask.work}".`
          : `You cancelled it, which stopped ${name}.`,
      });
      deps.publish();
      return { ok: true };
    },

    /**
     * After a restart: the asks from before, settled if they were answered
     * meanwhile, and any bb has that weren't seen (the plugin was down).
     */
    async start(): Promise<void> {
      const rows = store.db.prepare(`SELECT * FROM asks`).all() as AskRow[];
      for (const row of rows) {
        try {
          tracked.set(row.id, {
            id: row.id,
            threadId: row.thread_id,
            agentId: row.agent_id,
            channel: row.channel,
            messageId: row.message_id,
            work: row.work,
            provider: row.provider,
            createdAt: row.created_at,
            interaction: JSON.parse(row.interaction) as Interaction,
            settling: false,
          });
        } catch {
          store.db.prepare(`DELETE FROM asks WHERE id = ?`).run(row.id);
        }
      }
      const threads = new Set<string>(deps.openWorkThreads());
      for (const row of store.agents()) if (row.thread_id) threads.add(row.thread_id);
      for (const threadId of threads) {
        try {
          for (const interaction of await interactions.list({ threadId }))
            pending(threadId, interaction);
        } catch {
          // A thread that's gone has nothing waiting.
        }
      }
      if (tracked.size > 0) {
        await sweep();
        if (tracked.size > 0) ensureSweep();
        deps.publish();
      }
    },

    dispose(): void {
      if (timer !== null) clearInterval(timer);
      for (const check of checks.values()) clearTimeout(check);
    },
  };
}
