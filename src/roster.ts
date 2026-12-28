// The team: who is in the room and how messages find them. Teammates are
// markdown files (see src/server/agents.ts); this module holds the shapes and
// the pure helpers both the server and the app use.

export interface Teammate {
  /** The file name without `.md`: lowercase letters, digits and dashes. */
  id: string;
  name: string;
  role: string;
  /** Avatar background; the initial is drawn in white. */
  color: string;
  /** Avatar blob shape and eyes (see src/app/Blob.tsx); null picks from the name. */
  shape: string | null;
  eyes: string | null;
  /** Messages that name no one go to the default teammate. */
  isDefault: boolean;
  /** Skills the teammate should reach for, by name. */
  skills: string[];
  /** Overrides for the teammate's own chat thread; null uses the plugin settings. */
  provider: string | null;
  model: string | null;
  reasoning: string | null;
  /** Defaults for the work threads they open (`bb teammates work start`); null uses the project's. */
  workProvider: string | null;
  workModel: string | null;
  workReasoning: string | null;
  /** Speed (service tier) the provider runs them at, like "fast"; null is the default. */
  speed: string | null;
  /** ElevenLabs voice id for spoken replies; null uses the default voice. */
  voice: string | null;
  /** Permission mode for their thread and the threads they open (full | auto | accept-edits); null uses the team default. */
  access: string | null;
  /** Personality and instructions: the file's markdown body. */
  body: string;
  /** The teammate's folder: AGENT.md, their own skills/ and anything else they keep. */
  dir: string;
  /** Absolute path of their AGENT.md. */
  file: string;
  /** The group folder they're in (a company or department), or null at the top. */
  folder: string | null;
}

/** The reply an agent gives when the room needs nothing from it. */
export const NO_REPLY = "NO_REPLY";

/** Avatar colors: the first ten keep their order (new teammates take them in turn). */
export const PALETTE = [
  "#6366f1",
  "#f59e0b",
  "#ec4899",
  "#14b8a6",
  "#8b5cf6",
  "#0ea5e9",
  "#ef4444",
  "#22c55e",
  "#f97316",
  "#64748b",
  "#d946ef",
  "#e11d48",
  "#eab308",
  "#84cc16",
  "#06b6d4",
  "#3b82f6",
  "#b45309",
  "#78716c",
];

export function defaultTeammate(
  team: readonly Teammate[],
): Teammate | undefined {
  return team.find((member) => member.isDefault) ?? team[0];
}

/** `@Kai`, `@kai,` … → the teammates a message names, in order, once each. */
export function mentionedAgents(
  text: string,
  team: readonly Teammate[],
): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/(?:^|[^\w@])@([\p{L}][\p{L}\d-]*)/gu)) {
    const name = match[1]!.toLowerCase();
    const member = team.find(
      (candidate) =>
        candidate.name.toLowerCase() === name || candidate.id === name,
    );
    if (member && !found.includes(member.id)) found.push(member.id);
  }
  return found;
}

export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
}

/** A path the way people write it: their home folder as ~. */
export function tilde(path: string): string {
  return path.replace(/^\/(?:home|Users)\/[^/]+/u, "~");
}
