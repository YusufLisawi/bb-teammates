// Shared by the server (provider speech) and the app (the browser's own voice).

import { splitDetails } from "./brief.js";

/** Chat text read aloud: no thread ids, links, code marks or @ signs. */
export function speakable(text: string): string {
  return splitDetails(text)
    .main.replace(/```[\s\S]*?(```|$)/gu, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/^\s*[-*]\s+/gmu, "")
    .replace(/@thread:thr_[a-z0-9]+/gu, "a thread")
    .replace(/https?:\/\/\S+/gu, "a link")
    .replace(/[`*_#>]/gu, "")
    .replace(/@([\p{L}])/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 1_200);
}
