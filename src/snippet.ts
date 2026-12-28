// Shared by the server (what a reminder is about) and the app (previews).

import { splitDetails } from "./brief.js";

/** A message as one plain line: markdown marks, code blocks and folded details out. */
export function snippet(text: string): string {
  return splitDetails(text)
    .main
    .replace(/```[\s\S]*?(```|$)/gu, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gmu, "")
    .replace(/(\*\*|__|~~)(.+?)\1/gu, "$2")
    .replace(/(^|[^\w*])[*_](?=\S)(.+?)(?<=\S)[*_](?![\w*])/gu, "$1$2")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}
