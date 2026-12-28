// What teammates say to each other, folded into one line until you open it.
// The server marks those messages (`aside`); the chat groups them here.

interface Aside {
  id: number;
  author: string;
  aside?: boolean;
}

export type Folded<T> =
  | { kind: "message"; message: T }
  | { kind: "aside"; id: number; messages: T[]; open: boolean };

/**
 * A chat with each run of messages between teammates as one item. `opened`
 * holds any message of a run you opened, so it stays open while the run grows
 * at either end; its `id` is its last message's.
 */
export function foldAsides<T extends Aside>(
  messages: readonly T[],
  opened: ReadonlySet<number>,
): Folded<T>[] {
  const items: Folded<T>[] = [];
  for (const message of messages) {
    if (!message.aside) {
      items.push({ kind: "message", message });
      continue;
    }
    const last = items.at(-1);
    if (last?.kind === "aside") {
      last.messages.push(message);
      last.id = message.id;
      last.open ||= opened.has(message.id);
    } else
      items.push({
        kind: "aside",
        id: message.id,
        messages: [message],
        open: opened.has(message.id),
      });
  }
  return items;
}

const ASKED = /^(.+) asked (.+) in .+'s chat\.$/u;

/** Who talks in a run, in the order they first come up: ids, or the name of someone who left. */
export function talkers(
  messages: readonly (Aside & { text: string })[],
  members: readonly { id: string; name: string }[],
): string[] {
  const idOf = (name: string) =>
    members.find((member) => member.name === name)?.id ?? name;
  const found = new Set<string>();
  for (const { author, text } of messages) {
    if (author !== "system") found.add(author);
    else for (const name of ASKED.exec(text)?.slice(1) ?? []) found.add(idOf(name));
  }
  return [...found];
}

/** "Zoe & Nora", "Zoe, Nora & Max", "Zoe, Nora & 3 more". */
export function namesLine(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? "";
  const shown = names.length > 3 ? names.slice(0, 2) : names.slice(0, -1);
  const rest =
    names.length > 3 ? `${names.length - 2} more` : names[names.length - 1];
  return `${shown.join(", ")} & ${rest}`;
}
