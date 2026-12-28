// Quick answers: a teammate ends a question with "[buttons: Yes | No]", and
// the chat shows them as buttons that answer it in one tap. Shared by the
// server (taking them out of the text, asking for them when they're missing)
// and the app (what's been answered).
import { splitDetails } from "./brief.js";

const MARK = /[ \t]*\[(?:quick[ -])?(?:buttons|answers|options|choices)[ \t]*:[ \t]*([^\]\n]+)\][ \t]*/giu;
const MAX_CHOICES = 4;
/** Longer isn't an answer to tap but a text to read. */
const MAX_LABEL = 60;

/** The message without its buttons, and the answers they stand for. */
export function takeChoices(text: string): { text: string; choices: string[] } {
  let choices: string[] = [];
  // Code is somebody showing how it's written, not asking.
  const rest = text
    .split(/(```[\s\S]*?(?:```|$))/u)
    .map((part) =>
      part.startsWith("```")
        ? part
        : part.replace(MARK, (_, list: string) => {
            choices = labels(list); // the last ones count
            return "";
          }),
    )
    .join("");
  if (choices.length === 0 && rest === text) return { text, choices };
  return { text: rest.replace(/\n{3,}/gu, "\n\n").trim(), choices };
}

function labels(list: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  for (const raw of list.split("|")) {
    const label = raw
      .replace(/\*\*|`/gu, "")
      // An "@Name" would send the answer to someone else.
      .replace(/@(?=\p{L})/gu, "")
      .replace(/\s*\((?:my pick|recommended)\)/iu, "")
      .replace(/\s+/gu, " ")
      .trim()
      .replace(/^["“'«](.*)["”'»]$/u, "$1")
      .replace(/(?<!\.)\.$/u, "")
      .trim();
    const key = label.toLowerCase();
    if (!label || label.length > MAX_LABEL || seen.has(key)) continue;
    seen.add(key);
    found.push(label);
  }
  return found.slice(0, MAX_CHOICES);
}

/** Only the user can word an answer to these: a time, a number, a reason. */
const OPEN =
  /^[\s*_¿"“(]*(?:(?:and|so|but|also|y|entonces)\s+)?(?:what|when|where|who|whom|whose|why|how|qué|que|cuándo|cuando|dónde|donde|quién|quien|por qué|cómo|como|cuánto|cuánta)\b/iu;
const EITHER = /\S\s*(?:,\s*)?\b(?:or|o)\b\s*\S/iu;
const PICK =
  /\bmy pick\b|\bI(?:'|’)?d (?:pick|go with|say)\b|\bI recommend\b|\byour (?:yes|ok|okay|call)\b|\byes or no\b|\bsay (?:\*\*)?["“']?yes\b|\bmi elección\b/iu;
const TELL = /\b(?:tell me|choose|pick|let me know|dime|elige)\b[^.?!\n]{0,40}\b(?:which|whether|if|cuál|si)\b/iu;

/** A question the user could answer with a tap, and no buttons to do it with. */
export function wantsChoices(text: string, needsYou: boolean): boolean {
  const { main } = splitDetails(text);
  const said = main
    .replace(/```[\s\S]*?(```|$)/gu, " ")
    .replace(/^\s*>.*$/gmu, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/https?:\/\/\S+/gu, " ");
  if (TELL.test(said)) return true;
  const picked = PICK.test(said);
  for (const line of said.split("\n")) {
    for (const match of line.matchAll(/[^.!?\n]+\?/gu)) {
      // "One question: who…" is as open as "who…".
      const question = match[0].split(/:\**\s+/u).pop()!.trim();
      if (OPEN.test(question) && !EITHER.test(question)) continue;
      // The end of a line or in bold; "Expired? Ask for a new one." isn't asking.
      const after = line.slice(match.index + match[0].length);
      if (needsYou || picked || /^["”'»)]*(?:\s*$|\*\*)/u.test(after)) return true;
    }
  }
  return needsYou && picked;
}

export const choicesPrompt = `[Your last reply isn't posted yet: it asks the user something they could answer with a tap, but has no buttons. Write the same reply again now, without doing anything else, with one more last line, for example [buttons: Yes, include it | No, leave it out]: one to four answers, up to five words each, your pick first, in the message's language, each clear on its own. If only the user can word the answer, or it isn't really a question to them, send the same reply unchanged. Keep [needs you] if it had it. Reply with only the message; don't mention this.]`;

/** What became of a message's buttons: still open, answered with a text, or left behind. */
export type Answer = { state: "open" } | { state: "answered"; text: string } | { state: "passed" };

interface Said {
  id: number;
  author: string;
  channel: string;
  text: string;
  replyTo: number | null;
  choices?: readonly string[];
}

/**
 * For each message with buttons, by id. An answer to it closes it; so does
 * anything else you write in that chat afterwards, since the talk moved on and
 * an old "Yes" could mean something else by then.
 */
export function answersIn(messages: readonly Said[]): Map<number, Answer> {
  const found = new Map<number, Answer>();
  const open = new Map<string, number[]>();
  for (const message of messages) {
    if (message.author === "you") {
      const waiting = open.get(message.channel) ?? [];
      if (message.replyTo !== null) {
        if (found.get(message.replyTo)?.state === "open") {
          found.set(message.replyTo, { state: "answered", text: message.text });
          open.set(message.channel, waiting.filter((id) => id !== message.replyTo));
        }
        continue; // about something else: the others still wait
      }
      for (const id of waiting) found.set(id, { state: "passed" });
      open.delete(message.channel);
    } else if (message.choices?.length) {
      found.set(message.id, { state: "open" });
      open.set(message.channel, [...(open.get(message.channel) ?? []), message.id]);
    }
  }
  return found;
}
