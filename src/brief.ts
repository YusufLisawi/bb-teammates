// Short messages. A teammate puts the point first and anything else under a
// `---details---` line, which the chat folds. Shared by the server and the app.

// Usually a line of its own; at the end of a sentence it still folds the rest.
const FOLD = /(?:^|[ \t])-{2,}[ \t]*details[ \t]*-{2,}[ \t]*$/imu;

/** What's shown at once, and what's folded under it (null when nothing is). */
export function splitDetails(text: string): {
  main: string;
  details: string | null;
} {
  const fold = FOLD.exec(text);
  if (!fold) return { main: text, details: null };
  const main = text.slice(0, fold.index).trim();
  const details = text.slice(fold.index + fold[0].length).trim();
  // Only details: nothing to fold them under.
  if (!main) return { main: details, details: null };
  return { main, details: details || null };
}

/** What the user has to read at once: not drafts (quotes), code, cards or pictures. */
function prose(text: string): string {
  return splitDetails(text)
    .main.replace(/```[\s\S]*?(```|$)/gu, " ")
    .replace(/^\s*>.*$/gmu, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1");
}

export function wordsShown(text: string): number {
  return prose(text).match(/[\p{L}\p{N}][^\s]*/gu)?.length ?? 0;
}

/** Longer than this goes back once to be shortened. */
const MAX_WORDS = 85;
export const tooLong = (text: string) => wordsShown(text) > MAX_WORDS;

/** Words of the trade that mean nothing outside it. */
const TEAM_WORDS =
  /\b(?:QA|dev|prod|staging|deploy(?:s|ed|ing|ments?)?|back-?fill(?:s|ed|ing)?|repos?|APIs?|endpoints?|schemas?|migrations?|roll-?backs?|regressions?|payloads?|webhooks?|cron|e2e|worktrees?|env|config|header|gates?|workers?|threaded|reconcil(?:e|ed|ing|iation)|provision(?:ed|ing)?|idempotent|edge cases?|smoke tests?)\b/giu;

/** The team words a message shows, except ones the user just used themselves. */
export function teamWords(text: string, said = ""): string[] {
  const known = said.toLowerCase();
  const shown = prose(text).replace(/`[^`]*`|\bhttps?:\/\/\S+|\S+@\S+/gu, " ");
  const found = new Map<string, string>();
  for (const [word] of shown.matchAll(TEAM_WORDS))
    if (!known.includes(word.toLowerCase())) found.set(word.toLowerCase(), word);
  return [...found.values()];
}

/** How a message reads: simple and clear first, then short. */
export const STYLE = `Use simple English that a 4th grader can read, and be very clear. Write short, full sentences, the way you'd explain it to a friend: who does what, and what happens then. One idea per sentence, everyday words, nothing left to guess. Never cut a sentence down to notes ("No private view yet"), and no arrows or team words (QA, dev, deploy, backfill, pending): say it in normal words. If you can't avoid a hard word, explain it in a few easy ones. In another language, keep it just as simple. Start with the main point or your question. Blank line between parts; bullets only for a real list. **Bold** only the one or two details that matter most (a name, a date, an amount, the choice). Only when a message has separate parts, name them with an UPPERCASE word on its own line (NEED YOU, NEXT), with full sentences under it. No # headings.`;

/** What's worth a message to the user at all. */
export const FOR_THE_USER =
  "Write to the user only what is for them: the answer to what they wrote, something they must decide or do, a result they're waiting for, something they asked to be told, or a problem that touches them, their money or a customer. Everything else stays with you and the team: progress, plans, checks, \"on track\", \"nothing new\", what a teammate is doing. One of you telling them is enough.";

/** They haven't followed the work, so a message explains itself. */
export const ON_ITS_OWN =
  "The user sees only this message, maybe hours later, and hasn't followed your work or your talk with teammates. Say first what it's about in everyday words (which customer, app or thing), then what it means for them. Not \"**Backfill:** nothing saved yet\" but \"We emailed 25 customers to ask for missing details. **3 have answered.** We haven't changed their data yet.\" A question also says in half a line why you ask.";

const UNCLEAR = `**Shared mailbox:** shop may email a confirmation.
WHY
- No private view yet
NEED YOU
- OK for that one email? My pick: **yes**`;

const EXAMPLE = `**Can 5 people see one email from the shop?**

The shop will send an email to check our new address. It will land in the shared mailbox. You can't open that mailbox alone yet, so 5 people would see it: you, 3 admins and 1 manager.

I think that's fine, because the email only says that the address changed. Is it OK for you?

[buttons: Yes, that's fine | No, only me]`;

const indented = (text: string) =>
  text.split("\n").map((line) => (line ? `  ${line}` : ""));

/** Buttons under a question (src/choices.ts reads the line). */
const CHOICES_RULE =
  "When you ask the user something they could answer with a tap (a yes or no, a choice, \"it's done\"), put the answers on the last line: `[buttons: Yes, include it | No, leave it out]`. The chat turns them into buttons and a tap sends you that text. One to four answers, up to five words each, your pick first, in the message's language, each saying what will happen so it's clear on its own. Buttons go with one question. None for a question only they can word an answer to, or when you're answering a teammate.";

/** The whole way of writing, for the instructions. */
export const STYLE_RULES = [
  `- ${FOR_THE_USER} For that, reply NO_REPLY. When the user wrote to you, always answer.`,
  `- ${ON_ITS_OWN}`,
  `- ${STYLE}`,
  "- Not like this, it's short but nobody can follow it:",
  ...indented(UNCLEAR),
  "- Like this:",
  ...indented(EXAMPLE),
  "- Usually 2 to 6 short sentences, under 70 words. A tiny answer is one short sentence: \"Yes, it's been live since **20:15**.\" Being clear matters more than being short: read it once as someone who knows nothing about the job, and fix what they'd have to ask.",
  "- No ids or file names, and say plainly when something failed, is risky or wasn't checked. At most one question, with what you would choose and why.",
  "- Emails and texts for other people keep the tone they need; this is about your messages to the user.",
  "- **Most messages have no hidden part.** Leave extra out instead of hiding it; the user can ask. Only when the topic is truly long (a plan, a comparison, findings they'll want to read) write the simple version first, then a line with only `---details---`, then the detailed version, formatted the same way. The chat folds it behind More. When a teammate asked you, the facts they need to go on also go there.",
  `- ${CHOICES_RULE}`,
  "- What the user needs to act is always visible: the link to open, or a draft to approve as a > quote.",
];

/** With every message, right where the reply is written: once in the instructions wasn't enough. */
export const BRIEF_REMINDER = `[How to write your reply. ${ON_ITS_OWN} ${STYLE} Usually 2 to 6 short sentences, under 70 words; a tiny answer is one short sentence. Leave out how you did it, ids and file names, but never the words that make it clear. At most one question, with what you would choose and why; when a tap could answer it (yes or no, a choice, "done"), end with a last line like [buttons: Yes, include it | No, leave it out], your pick first, up to four, each clear on its own. Usually that's the whole message: leave extra out. Only when the topic is truly long, or a teammate needs the facts, add a line with only ---details--- and the detailed version under it. Always visible: the link to open, a draft to approve as a > quote. ${FOR_THE_USER} If the user didn't write and it isn't for them, reply NO_REPLY.]`;

/**
 * For a message the user didn't write for: a teammate, a finished job or an
 * automation led to it. `told` is what others told them in the meantime.
 */
export const checkPrompt = (told: readonly string[]) =>
  `[Your last reply isn't posted yet: the user didn't just write to you, so it only goes out if it's for them. ${FOR_THE_USER}${
    told.length > 0
      ? ` Teammates just told them this:\n${told.map((line) => `- ${line}`).join("\n")}\nDon't tell or ask the same again, in other words either: only what's new in yours, and nothing new means NO_REPLY.`
      : ""
  } If yours is for them, write it again now in under 70 words. ${ON_ITS_OWN} ${STYLE} Keep the link, file or > quote it had, [needs you] if the user must act, and a last line of [buttons: … | …] when a tap could answer your question. If it isn't for them, reply NO_REPLY. When in doubt about a problem or a risk, send it. Don't do anything else, and don't mention this note.]`;

export const shortenPrompt = (words: number) =>
  `[Your last reply isn't posted yet: it shows ${words} words, too much to read at once. Write it again now, without doing anything else, in under 70 words. ${STYLE} At most one question, with what you would choose and why. Leave out facts the user doesn't need, not the words that make the rest clear. Only if real substance would be lost, add a line with only ---details--- and the rest under it, short. Always visible: the link to open, a draft as a > quote. Keep [needs you] and a last line of [buttons: … | …] if it had them, and add that line if a tap could answer your question (your pick first). Reply with only the new message; don't mention this.]`;

export const plainPrompt = (words: readonly string[]) =>
  `[Your last reply isn't posted yet: the user may not know what ${words.map((word) => `"${word}"`).join(", ")} mean${words.length === 1 ? "s" : ""}. Write the same message again now, without doing anything else, and say that part in everyday words. ${STYLE} Keep it under 70 words, with the same facts, links, cards and > quotes, [needs you] and the last line of [buttons: … | …] if it had them. Reply with only the new message; don't mention this.]`;
