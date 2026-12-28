// What you were writing in each chat (text, attached files, the message you
// reply to), kept when you open another chat or leave the Team page, and across
// reloads. Files still uploading live only in memory until they're done.
import type { PendingFile } from "./useAttachments.js";

export interface Draft {
  text: string;
  files: PendingFile[];
  replyTo: number | null;
}

const KEY = "teammates:drafts:v1";
const EMPTY: Draft = { text: "", files: [], replyTo: null };

const drafts = new Map<string, Draft>(
  (() => {
    try {
      const raw = window.localStorage.getItem(KEY);
      const saved = raw
        ? (JSON.parse(raw) as Record<string, Partial<Draft>>)
        : {};
      return Object.entries(saved).map(([channel, draft]) => [
        channel,
        {
          text: typeof draft.text === "string" ? draft.text : "",
          // A preview URL doesn't survive a reload; the file itself is uploaded.
          files: Array.isArray(draft.files)
            ? draft.files.map((file) => ({ ...file, preview: null }))
            : [],
          replyTo: typeof draft.replyTo === "number" ? draft.replyTo : null,
        },
      ]);
    } catch {
      return [];
    }
  })(),
);

let timer: number | null = null;
function persist(): void {
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    timer = null;
    const out: Record<string, Draft> = {};
    for (const [channel, draft] of drafts) {
      const files = draft.files.filter((file) => file.status === "ready");
      if (draft.text || files.length || draft.replyTo !== null)
        out[channel] = { ...draft, files };
    }
    try {
      window.localStorage.setItem(KEY, JSON.stringify(out));
    } catch {
      // Only the copy across reloads is lost.
    }
  }, 300);
}

const listeners = new Set<() => void>();
export function onDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** An upload finished (or failed) in whichever chat's draft it's in, even one you've left. */
export function updateDraftFile(key: string, patch: Partial<PendingFile>): void {
  for (const [channel, draft] of drafts)
    if (draft.files.some((file) => file.key === key))
      drafts.set(channel, {
        ...draft,
        files: draft.files.map((file) =>
          file.key === key ? { ...file, ...patch } : file,
        ),
      });
  persist();
  for (const listener of listeners) listener();
}

export function draftFor(channel: string): Draft {
  return drafts.get(channel) ?? EMPTY;
}

export function saveDraft(channel: string, patch: Partial<Draft>): void {
  const next = { ...draftFor(channel), ...patch };
  if (!next.text && next.files.length === 0 && next.replyTo === null)
    drafts.delete(channel);
  else drafts.set(channel, next);
  persist();
}
