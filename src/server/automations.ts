// A teammate's reminders and recurring jobs are bb automations aimed at their
// own thread. The Automations plugin has no RPC, so this drives its CLI
// through the server's own plugin-CLI route, exactly like `bb automation …`.
import { z } from "zod";

export const automationSchema = z.object({
  id: z.string(),
  name: z.string(),
  projectId: z.string(),
  enabled: z.boolean(),
  trigger: z.union([
    z.object({ triggerType: z.literal("once"), runAt: z.number() }),
    z.object({
      triggerType: z.literal("schedule"),
      cron: z.string(),
      timezone: z.string(),
    }),
    z.object({ triggerType: z.string() }).passthrough(),
  ]),
  execution: z
    .object({
      prompt: z.string().optional(),
      targetThreadId: z.string().nullable().optional(),
    })
    .passthrough(),
  nextRunAt: z.number().nullable(),
  lastRunAt: z.number().nullable(),
  runCount: z.number(),
  lastRunStatus: z.string().nullable(),
  lastError: z.string().nullable(),
});
export type Automation = z.infer<typeof automationSchema>;

export class Automations {
  constructor(private readonly baseUrl: string) {}

  private async run(argv: string[]): Promise<string> {
    const response = await fetch(
      `${this.baseUrl}/api/v1/plugins/automations/cli`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ argv }),
      },
    );
    const text = await response.text();
    // The route may send keepalive whitespace before the JSON result.
    const body = JSON.parse(text.trim()) as {
      exitCode?: number;
      stdout?: string;
      stderr?: string;
    };
    if (body.exitCode !== 0)
      throw new Error(
        (body.stderr || body.stdout || "automation command failed").split(
          "\n",
        )[0]!,
      );
    return body.stdout ?? "";
  }

  private async list(filter: readonly string[]): Promise<Automation[]> {
    const parsed = z
      .array(automationSchema)
      .safeParse(JSON.parse(await this.run(["list", ...filter, "--json"])));
    return parsed.success ? parsed.data : [];
  }

  forProject(projectId: string): Promise<Automation[]> {
    return this.list(["--project", projectId]);
  }

  /** Automations aimed at any of these threads (a teammate's current and earlier sessions). */
  async forThreads(threadIds: readonly string[]): Promise<Automation[]> {
    const all: Automation[] = [];
    for (const threadId of new Set(threadIds))
      all.push(...(await this.list(["--target-thread", threadId])));
    return all.sort(
      (a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity),
    );
  }

  async act(
    id: string,
    action: "pause" | "resume" | "run" | "delete",
    projectId: string,
  ): Promise<void> {
    // Deleting through the CLI route needs an explicit confirmation flag; the
    // profile already asked ("Delete?").
    const argv = [action, id, "--project", projectId];
    await this.run(action === "delete" ? [...argv, "--yes"] : argv);
  }

  /** A new name or prompt; what's left out stays. */
  async update(
    id: string,
    projectId: string,
    fields: { name?: string; prompt?: string },
  ): Promise<void> {
    await this.run([
      "update",
      id,
      "--project",
      projectId,
      ...(fields.name ? ["--name", fields.name] : []),
      ...(fields.prompt ? ["--prompt", fields.prompt] : []),
    ]);
  }

  async retarget(
    id: string,
    threadId: string,
    projectId: string,
  ): Promise<void> {
    await this.run([
      "update",
      id,
      "--project",
      projectId,
      "--target-thread",
      threadId,
    ]);
  }
}
