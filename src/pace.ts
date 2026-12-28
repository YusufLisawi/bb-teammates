// How jobs stay quick: the user's own words go to whoever builds it, an agent
// whose memory filled up makes room for a fresh one, and a second check is only
// for what could really hurt someone.
import type { StoredMessage } from "./server/store.js";

/** The rules every teammate works by, whatever the project. */
export const WORK_RULES = [
  "- The goal is a good result in the user's hands, fast. Do the simplest thing that works. This beats older habits, notes and skills that add steps, but never the safety rules for live systems, money, contracts and customer data.",
  "- One job, one fresh agent, from start to finish: it builds it, uses it like a customer (phone and computer), and fixes what is wrong, ugly or confusing. A new job or a new round of changes gets a new agent; go on with the same one (`bb teammates work continue`) only for a quick fix right after its report.",
  "- The user's own words lead. `bb teammates ask` and `bb teammates work start` pass them on word for word by themselves. Add only what the builder can't find: where it is, the branch, what not to touch. About ten lines: no spec, no list of criteria. When their message holds pay, health, ID or sign-in details the builder doesn't need, add `--private`.",
  "- Small jobs go first. Start a small fix right away in its own agent, also while a big job runs, and never hold it back for a bigger release.",
  "- When a job comes back, look at it yourself the way the user would: open the link or the picture and compare it with their words. Something wrong or ugly: say everything in one message. Good: show the user.",
  "- No second agent to check it, and no repeat checks. Only when a job touches money, contracts, customer data or real messages to people: one check of just that part, once (`--read-only --skill qa-check --risk money`, or contracts, customer-data, real-messages; `asked` when the user asked for a check).",
  "- Show it early. As soon as it runs, the user gets a link or a picture they can open, and says what to change. Don't polish in secret, and don't write plans, reports or proof nobody asked for.",
  "- Two failed tries at the same thing: change the approach or ask. Don't go round in circles.",
];

/** The same in a few lines with every message, since a running session keeps its old rules. */
export const WORK_REMINDER =
  "[How to work, on every project. One job, one fresh agent: it builds it, uses it like a customer on phone and computer, fixes what is wrong or ugly, and you show the user a link or picture as soon as it runs. The user's own words go along by themselves; add only what the builder can't find, no specs. No separate check, except once, of just that part, for money, contracts, customer data or real messages to people (films keep their own review). Small jobs start right away, beside big ones. This beats older notes and habits, never the safety rules or the user's yes to go live.]";

/** How far back the words that led to a job go, and how much of them. */
const WORDS_MS = 60 * 60_000;
const WORDS_MESSAGES = 6;
const WORDS_CHARS = 4_000;

/** Sign-in details, bank and ID numbers stay in the chat they were written in. */
const PRIVATE: readonly [RegExp, string][] = [
  [
    /\b(pass(?:word|code|wd)?|contrase(?:ñ|n)a|clave|token|secret|api[ _-]?key|pin|otp|iban|dni|nie)(\s*(?:is|es|:|=)\s*)\S+/giu,
    "$1$2(left out)",
  ],
  [/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,3})?\b/gu, "(left out)"],
  [/\b(?:[XYZ]\d{7}|\d{8})-?[A-Z]\b/gu, "(left out)"],
  [/\b(?:sk|pk|rk|ghp|gho|github_pat|xox[abp])[-_][\w-]{10,}/gu, "(left out)"],
];

const withoutSecrets = (text: string) =>
  PRIVATE.reduce((out, [what, instead]) => out.replace(what, instead), text);

/**
 * What the user said that led here, oldest first: their latest message and the
 * ones shortly before it, with what each answered and the pictures they sent.
 */
export function theirWords(
  messages: readonly StoredMessage[],
  answered: (message: StoredMessage) => readonly string[],
): string {
  const mine = messages.filter(
    (message) => message.author === "you" && message.laterId === null,
  );
  const latest = mine.at(-1);
  if (!latest) return "";
  const said = mine
    .filter((message) => message.createdAt > latest.createdAt - WORDS_MS)
    .slice(-WORDS_MESSAGES)
    .map((message) =>
      [
        ...answered(message),
        withoutSecrets(message.text.trim()),
        ...message.attachments.map(
          (file) => `(Attached: ${file.name}, saved at ${file.path})`,
        ),
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .filter(Boolean);
  // The newest always goes along; older ones while there's room.
  const kept: string[] = [];
  let room = WORDS_CHARS;
  for (const text of said.reverse()) {
    if (kept.length > 0 && text.length > room) break;
    kept.unshift(text.slice(0, WORDS_CHARS));
    room -= text.length;
  }
  return kept.join("\n\n");
}

/** Those words at the top of a job or an ask. */
export const wordsBlock = (words: string): string =>
  words === ""
    ? ""
    : `What the user said, word for word (older lines may be about something else). This is what counts; what follows only adds facts:\n${words
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}\n\n`;

/** After this many times, an agent has forgotten how the job began. */
export const WORN_AFTER = 3;

export const RISKS = [
  "money",
  "contracts",
  "customer-data",
  "real-messages",
  "asked",
] as const;

/** A job that only checks another agent's work. */
export const isSecondCheck = (title: string, skills = ""): boolean =>
  skills.split(",").some((skill) => skill.trim() === "qa-check") ||
  /^\s*(?:qa\s?\d*\b|re-?(?:test|check)\b|(?:second|final) (?:check|look|review)\b)/iu.test(title);

/** What a fresh agent needs to go on where a worn-out one stopped. */
export const takeOver = (threadId: string, report: string): string =>
  `You take over this job from an earlier agent whose memory was full. You're in the same folder, with its work as it left it: look at \`git status\` and \`git log\` first, and don't redo what is done. Commit your work with clear messages. Don't push, merge or open a pull request unless asked. End by saying which branch the work is on and whether anything is left uncommitted.${
    report === ""
      ? ` \`bb thread output ${threadId}\` shows its last report.`
      : `\n\nIts last report:\n${report
          .slice(0, 4_000)
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n")}`
  }\n\n`;
