// The teammate settings tab in bb's right side panel, scoped to the Team page.
import type {
  ExperimentalTabTargetReference,
  JsonValue,
} from "@get-bb/plugin-sdk/app";

export type TeammateTarget = { agentId: string } & Record<string, JsonValue>;

function isTeammateTarget(value: JsonValue): value is TeammateTarget {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.agentId === "string" &&
    /^[a-z0-9][a-z0-9-]{0,63}$/u.test(value.agentId)
  );
}

export const TEAMMATE_TAB = {
  id: "teammate",
  context: { kind: "nav-panel", panelId: "room" },
  availability: "fixed",
  experimental_target: { validate: isTeammateTarget },
} as const satisfies ExperimentalTabTargetReference<TeammateTarget>;

/** AGENT.md bodies are "## Personality" and "## Instructions"; anything else stays with the instructions. */
export function splitBody(body: string): {
  personality: string;
  instructions: string;
} {
  const personality =
    /^##\s*Personality\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/imu
      .exec(body)?.[1]
      ?.trim() ?? "";
  const rest = body
    .replace(/^##\s*Personality\s*\n[\s\S]*?(?=^##\s|(?![\s\S]))/imu, "")
    .trim();
  const instructions = rest.replace(/^##\s*Instructions\s*\n/imu, "").trim();
  return { personality, instructions };
}

export function joinBody(personality: string, instructions: string): string {
  return [
    "## Personality",
    personality.trim() || "Friendly and to the point.",
    "",
    "## Instructions",
    instructions.trim(),
  ].join("\n");
}
