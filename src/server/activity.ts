// What a teammate is doing right now, in plain words: the steps of their
// current turn (commands, tools, progress notes) read from their thread's
// events. Shown under "Responding…" in the chat.

export interface Step {
  id: string;
  kind:
    | "note"
    | "command"
    | "read"
    | "search"
    | "browser"
    | "team"
    | "edit"
    | "image"
    | "web"
    | "tool";
  /** What it is, for people: "Searching for "ámbito de prueba"". */
  text: string;
  /** The raw command or path, for whoever wants to look closer. */
  detail: string | null;
  status: "running" | "done" | "failed";
  at: number;
}

interface Event {
  type: string;
  createdAt: number;
  data?: {
    item?: {
      id?: string;
      type?: string;
      tool?: string;
      text?: string;
      path?: string;
      query?: string;
      status?: string;
      changes?: { path?: string }[];
      presentation?: {
        title?: string;
        label?: { pending?: string; completed?: string };
      };
    };
  };
}

const short = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const base = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** Shell words, quotes removed: `grep -n "a b" f` → ["grep", "-n", "a b", "f"]. */
function words(command: string): string[] {
  const out: string[] = [];
  for (const match of command.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/gu))
    out.push(match[1] ?? match[2] ?? match[3] ?? "");
  return out;
}

/** The command up to the first unquoted `&&`, `;` or `|`. */
function firstSegment(command: string): string {
  let quote: string | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i]!;
    if (quote) {
      if (char === "\\") i += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (
      char === ";" ||
      char === "|" ||
      (char === "&" && command[i + 1] === "&")
    )
      return command.slice(0, i).trim();
  }
  return command.trim();
}

/** The search pattern of a grep-like command: the first non-flag word after `from`. */
function pattern(list: readonly string[], from: number): string | null {
  for (let i = from; i < list.length; i += 1) {
    const word = list[i]!;
    if (word === "-e" || word === "--regexp") return clean(list[i + 1] ?? "");
    if (word.startsWith("-")) continue;
    return clean(word);
  }
  return null;
}

/** A regex as people would say it: the first alternative, no escapes. */
function clean(regex: string): string | null {
  const first = regex.split(/\\\||\|/u)[0] ?? "";
  const text = first
    .replace(/\\(.)/gu, "$1")
    .replace(/[\^$*+?()[\]{}"'`]/gu, "")
    .trim();
  return text.length >= 2 ? short(text, 40) : null;
}

/** A shell command → what it does, in a few words. */
export function describeCommand(raw: string): {
  kind: Step["kind"];
  text: string;
} {
  // Skip "cd somewhere && " and env assignments in front.
  const command = raw
    .replace(/^\s*(cd\s+\S+\s*(&&|;)\s*)+/u, "")
    .replace(/^(\w+=\S+\s+)+/u, "")
    .trim();
  const first = firstSegment(command);
  const list = words(first);
  const tool = list[0] ?? "";
  const sub = list[1] ?? "";
  switch (tool) {
    case "git":
      if (sub === "grep") {
        const found = pattern(list, 2);
        return {
          kind: "search",
          text: found
            ? `Searching the code for "${found}"`
            : "Searching the code",
        };
      }
      if (sub === "fetch" || sub === "pull")
        return { kind: "command", text: "Fetching the latest code" };
      if (sub === "log" || sub === "show" || sub === "blame")
        return { kind: "read", text: "Reading the Git history" };
      if (sub === "status" || sub === "diff")
        return { kind: "read", text: "Checking what changed" };
      if (sub === "commit") return { kind: "edit", text: "Committing" };
      if (sub === "push") return { kind: "command", text: "Pushing" };
      return { kind: "command", text: `Running git ${sub}` };
    case "grep":
    case "rg":
    case "ag": {
      const found = pattern(list, 1);
      return {
        kind: "search",
        text: found ? `Searching for "${found}"` : "Searching files",
      };
    }
    case "sed":
    case "cat":
    case "head":
    case "tail":
    case "nl":
    case "less":
    case "jq": {
      const file = [...list]
        .reverse()
        .find(
          (word) =>
            /[./]/u.test(word) && !word.startsWith("-") && !/^\d/u.test(word),
        );
      return {
        kind: "read",
        text: file ? `Reading ${base(file)}` : "Reading a file",
      };
    }
    case "ls":
    case "find":
    case "tree":
    case "du":
      return { kind: "read", text: "Looking through files" };
    case "pinchtab":
      return { kind: "browser", text: "Using the browser" };
    case "curl":
    case "wget":
      return { kind: "web", text: "Fetching a web page" };
    case "bb":
      if (sub === "teammates") {
        const action = list[2] ?? "";
        if (action === "ask")
          return { kind: "team", text: `Asking ${list[3] ?? "a teammate"}` };
        if (action === "recall")
          return { kind: "search", text: "Searching old chats" };
        if (action === "context")
          return {
            kind: "read",
            text: `Reading ${list[3] ?? "the project"}'s notes`,
          };
        if (action === "work")
          return {
            kind: "team",
            text:
              list[3] === "start"
                ? "Starting a work thread"
                : list[3] === "continue"
                  ? "Continuing a work thread"
                  : "Checking work",
          };
        return { kind: "team", text: `Using team ${action}`.trim() };
      }
      if (sub === "memory")
        return { kind: "search", text: "Checking bb memory" };
      if (sub === "thread") return { kind: "team", text: "Checking a thread" };
      return { kind: "command", text: `Using bb ${sub}`.trim() };
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
    case "npx":
      return {
        kind: "command",
        text: `Running ${short(list.slice(0, 3).join(" "), 40)}`,
      };
    case "python":
    case "python3":
    case "node":
    case "for":
    case "while":
    case "if":
    case "bash":
    case "sh":
      return { kind: "command", text: "Running a script" };
    default:
      return {
        kind: "command",
        text: tool ? `Running ${tool}` : "Running a command",
      };
  }
}

/** Steps of the latest turn, oldest first, from a thread's events (newest first). */
export function turnSteps(eventsNewestFirst: readonly Event[]): {
  startedAt: number | null;
  steps: Step[];
} {
  const turn: Event[] = [];
  let startedAt: number | null = null;
  for (const event of eventsNewestFirst) {
    if (event.type === "turn/started") {
      startedAt = event.createdAt;
      break;
    }
    turn.push(event);
  }
  turn.reverse();
  const steps = new Map<string, Step>();
  for (const event of turn) {
    if (event.type !== "item/started" && event.type !== "item/completed")
      continue;
    const item = event.data?.item;
    if (!item?.id || !item.type) continue;
    const done = event.type === "item/completed";
    const status: Step["status"] = !done
      ? "running"
      : item.status === "failed" || item.status === "error"
        ? "failed"
        : "done";
    let step: Omit<Step, "id" | "status" | "at"> | null = null;
    switch (item.type) {
      case "agentMessage":
        // Progress notes; empty while they're still being written.
        if (item.text?.trim())
          step = {
            kind: "note",
            text: short(item.text.replace(/\s+/gu, " ").trim(), 240),
            detail: null,
          };
        break;
      case "commandExecution": {
        const raw = item.presentation?.title ?? "";
        if (!raw) break;
        const described = describeCommand(raw);
        // The command itself, without the "cd somewhere &&" in front.
        const command =
          raw.replace(/^\s*(cd\s+\S+\s*(&&|;)\s*)+/u, "").trim() || raw;
        step = { ...described, detail: short(command, 160) };
        break;
      }
      case "toolCall":
        if (item.tool === "report_task_status") break;
        step = {
          kind: "tool",
          text: (
            item.presentation?.label?.[done ? "completed" : "pending"] ??
            `Using ${item.tool ?? "a tool"}`
          ).replace(/_/gu, " "),
          detail: null,
        };
        break;
      case "imageView":
        step = {
          kind: "image",
          text: "Looking at an image",
          detail: item.path ? base(item.path) : null,
        };
        break;
      case "fileChange": {
        const paths = (item.changes ?? [])
          .map((change) => change.path)
          .filter(Boolean) as string[];
        step = {
          kind: "edit",
          text:
            paths.length === 1
              ? `Editing ${base(paths[0]!)}`
              : `Editing ${paths.length || "some"} files`,
          detail: paths.length > 1 ? paths.map(base).join(", ") : null,
        };
        break;
      }
      case "webSearch":
        step = {
          kind: "web",
          text: item.query
            ? `Searching the web for "${short(item.query, 50)}"`
            : "Searching the web",
          detail: null,
        };
        break;
      default:
        break;
    }
    if (!step) {
      // A finished item that turned out empty (a blank note) shouldn't linger.
      if (done) steps.delete(item.id);
      continue;
    }
    const previous = steps.get(item.id);
    steps.set(item.id, {
      id: item.id,
      ...step,
      status,
      at: previous?.at ?? event.createdAt,
    });
  }
  return { startedAt, steps: [...steps.values()].slice(-40) };
}
