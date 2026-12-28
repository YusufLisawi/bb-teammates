// When you've finished talking in a call. A pause alone can't tell: people stop
// to think in the middle of a sentence and pause between sentences. So the wait
// after your last word depends on how your words end. A question or a short
// answer goes out quickly. A finished sentence waits a little longer, in case
// you carry on. Words that trail off ("and", "because", "the", "um", a comma)
// wait longest.
//
// The waits also learn your rhythm. Each time you carry on after a pause, or
// start again right after a send, that pause is noted, and the waits for
// sentences stretch to cover the pauses you usually take.

export type Patience = "quick" | "normal" | "patient";
export type Ending = "question" | "short" | "statement" | "unfinished";

export const PATIENCE: readonly Patience[] = ["quick", "normal", "patient"];

/** Quiet after your last word before what you said is sent, in ms. */
const WAITS: Record<Patience, Record<Ending, number>> = {
  quick: { question: 900, short: 1_000, statement: 1_800, unfinished: 3_000 },
  normal: { question: 1_300, short: 1_400, statement: 2_800, unfinished: 4_500 },
  patient: { question: 1_800, short: 1_900, statement: 4_000, unfinished: 6_500 },
};
/** No wait gets longer than this, however long your usual pauses are. */
const MAX_WAIT_MS = 9_000;

/** Words a finished thought almost never ends on. */
const TRAILING = new Set(
  (
    // English
    "and but or nor because cause cuz although unless until whereas whether if " +
    "the a an to of for from with without into onto at by my your our their its " +
    "these those um uh er erm uhm hmm mm i we they he she i'm we're you're they're " +
    "it's there's that's what's is are was were am be been being have has had " +
    "will would should could can may might must do does did gonna wanna gotta " +
    "going want need also plus than as such very more most some any every each " +
    "which who whom whose where just actually basically literally kind sort " +
    // Spanish
    "y e o u pero porque que de del la el los las un una unos unas en con para " +
    "por mi mis tu tus su sus si cuando aunque eh em " +
    // French
    "et ou mais parce qui du des le les une avec pour par mon ma mes ton ta tes " +
    "son sa ses quand euh"
  ).split(" "),
);
/** "Can you…", "what…": a question even when the transcript has no "?". */
const ASKING =
  /^(?:what|what's|how|why|when|where|who|which|whose|can|could|would|will|should|shall|do|does|did|is|are|was|were|have|has|qué|cómo|por qué|cuándo|dónde|quién|cuál|puedes|podrías)\b/iu;

/** How a stretch of speech ends, judged from its transcript. */
export function endingOf(text: string): Ending {
  const clean = text.trim().replace(/["'”’)\]]+$/u, "");
  if (!clean) return "unfinished";
  if (/[?？؟]$/u.test(clean)) return "question";
  // A comma, dash or ellipsis at the end: more is coming.
  if (/(?:[,;:،\-–—…]|\.\.)$/u.test(clean)) return "unfinished";
  const words = clean
    .toLowerCase()
    .replace(/’/gu, "'")
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/u)
    .filter(Boolean);
  if (TRAILING.has(words.at(-1) ?? "")) return "unfinished";
  if (/[.!。！]$/u.test(clean)) return words.length <= 3 ? "short" : "statement";
  // No final punctuation. A transcriber that punctuates elsewhere stopped
  // mid-sentence; one that never punctuates says nothing either way.
  if (/[.,!?;:]/u.test(clean)) return "unfinished";
  if (ASKING.test(clean)) return "question";
  return words.length <= 3 ? "short" : "statement";
}

/**
 * Joins what was transcribed piece by piece. A piece cut off mid-sentence
 * ("I want to.") loses the full stop the transcriber gave it.
 */
export function joinPieces(pieces: readonly string[]): string {
  let out = "";
  for (const raw of pieces) {
    const piece = raw.trim();
    if (!piece) continue;
    if (out && endingOf(out) === "unfinished" && /[^.]\.$/u.test(out))
      out = out.slice(0, -1);
    out = out ? `${out} ${piece}` : piece;
  }
  return out;
}

/** The pauses you take and then carry on after: your rhythm. */
export class Rhythm {
  private pauses: number[];

  constructor(saved: readonly number[] = []) {
    this.pauses = saved
      .filter((pause) => Number.isFinite(pause) && pause > 300 && pause < 12_000)
      .slice(-40);
  }

  /** You carried on after this much quiet. */
  note(pauseMs: number): void {
    if (!Number.isFinite(pauseMs) || pauseMs <= 300 || pauseMs >= 12_000) return;
    this.pauses.push(Math.round(pauseMs));
    if (this.pauses.length > 40) this.pauses.shift();
  }

  /** A pause you rarely go past (the 85th percentile), once there are enough to tell. */
  usual(): number | null {
    if (this.pauses.length < 5) return null;
    const sorted = [...this.pauses].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.85))]!;
  }

  saved(): number[] {
    return [...this.pauses];
  }
}

/** How long to wait after your last word before sending, in ms. */
export function waitFor(
  ending: Ending,
  patience: Patience,
  usualPause: number | null,
): number {
  const base = WAITS[patience][ending];
  // A question or a short answer wants a reply; only sentences stretch.
  if (usualPause === null || ending === "question" || ending === "short") return base;
  const learned = usualPause + (ending === "unfinished" ? 1_200 : 500);
  return Math.min(MAX_WAIT_MS, Math.max(base, learned));
}

/** Time, so the turn logic can be tested without waiting. */
export interface Clock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface TurnHooks {
  /** What you've said so far, transcribed ("" when nothing is waiting). */
  text(text: string): void;
  /** The wait before sending while it runs (its length and what's left, in ms), else null. */
  waiting(wait: { total: number; left: number } | null): void;
  /** Replies wait while this is on: what you said hasn't gone yet. */
  hold(on: boolean): void;
  /** You've finished: send this. */
  send(text: string): void;
  /** Your pauses, worth remembering for the next call. */
  learned(pauses: number[]): void;
}

/** A piece of what you said; its text arrives once it's transcribed. */
export interface Piece {
  text: string | null;
}

/** Talking again this soon after a send, before any reply, means it went too early. */
const TOO_SOON_MS = 3_000;

/**
 * Collects what you say into one turn and sends it once you've finished.
 * Nothing goes while you're talking or while a piece is still being
 * transcribed; then it waits as long as `waitFor` says, counted from your
 * last word.
 */
export class TurnTaker {
  private pieces: Piece[] = [];
  private talking = false;
  private lastVoiceAt = 0;
  private sendWhenReady = false;
  private timer: unknown = null;
  private lastSend: { at: number; lastVoiceAt: number } | null = null;
  /** The pause before the take you're in, if you carried on after one. */
  private resumed: number | null = null;

  constructor(
    private readonly hooks: TurnHooks,
    private readonly clock: Clock,
    private readonly rhythm: Rhythm,
    public patience: Patience = "normal",
  ) {}

  /** Something you said is waiting to be sent. */
  get pending(): boolean {
    return this.pieces.length > 0;
  }

  /** You started talking. */
  speechStart(): void {
    this.talking = true;
    this.stopTimer();
    const now = this.clock.now();
    this.resumed =
      this.pieces.length > 0
        ? now - this.lastVoiceAt
        : this.lastSend && now - this.lastSend.at < TOO_SOON_MS
          ? now - this.lastSend.lastVoiceAt
          : null;
  }

  /**
   * A take ended. `endedAt` is when your last word ended, null when the take
   * was only noise. Returns the piece to fill in once it's transcribed.
   */
  speechEnd(endedAt: number | null, continuing: boolean): Piece | null {
    this.talking = continuing;
    if (endedAt === null) {
      this.schedule();
      return null;
    }
    if (this.resumed !== null) {
      // You carried on after that pause: it's part of your rhythm.
      this.rhythm.note(this.resumed);
      this.hooks.learned(this.rhythm.saved());
      this.resumed = null;
    }
    this.lastVoiceAt = endedAt;
    const piece: Piece = { text: null };
    this.pieces.push(piece);
    this.hooks.hold(true);
    this.schedule();
    return piece;
  }

  /** A piece's transcript came back: "" when it failed or held no words. */
  heard(piece: Piece, text: string): void {
    piece.text = text;
    // Cleared or sent in the meantime: nothing to do.
    if (this.pieces.includes(piece)) this.schedule();
  }

  /** A teammate answered: talking now starts a new turn. */
  answered(): void {
    this.lastSend = null;
  }

  /** Send what you said without waiting (the take you're in should be closed first). */
  sendNow(): void {
    if (this.pieces.length === 0) return;
    this.sendWhenReady = true;
    this.schedule();
  }

  /** Throws away what's waiting. */
  clear(): void {
    this.stopTimer();
    this.pieces = [];
    this.sendWhenReady = false;
    this.show();
  }

  dispose(): void {
    this.stopTimer();
    this.pieces = [];
  }

  private stopTimer(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.hooks.waiting(null);
  }

  private show(): string {
    const text = joinPieces(this.pieces.map((piece) => piece.text ?? ""));
    this.hooks.text(text);
    this.hooks.hold(this.pieces.length > 0);
    return text;
  }

  /** Starts (or restarts) the wait before sending, once you're done talking. */
  private schedule(): void {
    this.stopTimer();
    const text = this.show();
    if (this.talking || this.pieces.length === 0) return;
    if (this.pieces.some((piece) => piece.text === null)) return;
    if (!text) {
      // Only noise or fillers: nothing to send.
      this.clear();
      return;
    }
    if (this.sendWhenReady) {
      this.commit();
      return;
    }
    const wait = waitFor(endingOf(text), this.patience, this.rhythm.usual());
    const left = this.lastVoiceAt + wait - this.clock.now();
    if (left <= 0) {
      this.commit();
      return;
    }
    this.hooks.waiting({ total: wait, left });
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.commit();
    }, left);
  }

  private commit(): void {
    this.stopTimer();
    const said = joinPieces(this.pieces.map((piece) => piece.text ?? ""));
    this.pieces = [];
    this.sendWhenReady = false;
    this.show();
    if (!said) return;
    this.lastSend = { at: this.clock.now(), lastVoiceAt: this.lastVoiceAt };
    this.hooks.send(said);
  }
}
