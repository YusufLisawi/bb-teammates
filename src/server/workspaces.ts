// Where a teammate's job runs. Most work goes in the project's own checkout on
// the branch the user asked for; a job gets its own worktree only when it would
// collide with another thread in the checkout (or the teammate asks for one).
// Worktrees are removed when their job is closed, so none are left behind.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Sdk = BbPluginApi["sdk"];
type Environment = Awaited<ReturnType<Sdk["environments"]["get"]>>;

const exec = promisify(execFile);

export interface GitState {
  branch: string | null;
  /** Changed or untracked files. */
  dirty: number;
  /** Commits on HEAD that neither a remote nor the default branch has. */
  unpushed: number;
}

export async function gitState(path: string | null): Promise<GitState | null> {
  if (!path || !existsSync(path)) return null;
  const git = async (...args: string[]) =>
    (
      await exec("git", ["-C", path, ...args], { timeout: 10_000 })
    ).stdout.trim();
  try {
    const status = await git("status", "--porcelain");
    const branch = await git("rev-parse", "--abbrev-ref", "HEAD").catch(
      () => "",
    );
    // Commits nothing else has: not on a remote, not on the default branch.
    const base = await defaultBranch(path);
    const unpushed = Number(
      await git(
        "rev-list",
        "--count",
        "HEAD",
        "--not",
        "--remotes",
        ...(base && base !== branch ? [`refs/heads/${base}`] : []),
      ).catch(() => "0"),
    );
    return {
      branch: branch && branch !== "HEAD" ? branch : null,
      dirty: status ? status.split("\n").length : 0,
      unpushed: Number.isFinite(unpushed) ? unpushed : 0,
    };
  } catch {
    return null;
  }
}

/** The branch new work starts from: origin's HEAD, else main or master. */
export async function defaultBranch(
  path: string | null,
): Promise<string | null> {
  if (!path || !existsSync(path)) return null;
  const git = async (...args: string[]) =>
    (
      await exec("git", ["-C", path, ...args], { timeout: 10_000 })
    ).stdout.trim();
  const remote = await git(
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ).catch(() => "");
  if (remote) return remote.replace(/^origin\//u, "");
  for (const name of ["main", "master"])
    if (await branchExists(path, name)) return name;
  return null;
}

export async function branchExists(
  path: string | null,
  branch: string,
): Promise<boolean> {
  if (!path || !existsSync(path)) return false;
  try {
    await exec(
      "git",
      ["-C", path, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
      {
        timeout: 10_000,
      },
    );
    return true;
  } catch {
    return false;
  }
}

/** A worktree bb made for a thread, as opposed to the project's own checkout. */
export function isWorktree(environment: Environment): boolean {
  return (
    environment.isWorktree &&
    environment.environmentProviderId !== "project-checkout" &&
    environment.lifecycle.phase !== "destroyed"
  );
}

/** The project's own checkout: its default source folder. */
export interface Checkout {
  path: string;
  hostId: string | null;
  /** The bb environment for that folder, once a thread has run there. */
  environmentId: string | null;
}

/**
 * Finds the checkout. Note bb's "project-default" isn't always the checkout:
 * a project can default to new worktrees, so jobs target the folder itself.
 */
export async function checkoutOf(
  sdk: Sdk,
  projectId: string,
): Promise<Checkout | null> {
  const [projects, environments] = await Promise.all([
    sdk.projects.list({ includePersonal: false }).catch(() => []),
    sdk.environments
      .list({ projectId, limit: 200 })
      .catch(() => [] as Environment[]),
  ]);
  const project = projects.find((candidate) => candidate.id === projectId) as
    | { sources?: { path?: string; hostId?: string; isDefault?: boolean }[] }
    | undefined;
  const source =
    project?.sources?.find((candidate) => candidate.isDefault) ??
    project?.sources?.[0];
  if (!source?.path) return null;
  const environment = environments.find(
    (candidate) =>
      candidate.path === source.path &&
      candidate.lifecycle.phase !== "destroyed" &&
      candidate.status === "ready",
  );
  return {
    path: source.path,
    hostId: source.hostId ?? null,
    environmentId: environment?.id ?? null,
  };
}

/** The spawn target for a job: the checkout folder, or a new worktree. */
export type SpawnEnvironment =
  | { type: "reuse"; environmentId: string }
  | {
      type: "host";
      hostId?: string;
      workspace:
        | { type: "unmanaged"; path: string }
        | {
            type: "managed-worktree";
            baseBranch: { kind: "named"; name: string } | { kind: "default" };
          };
    };

/** Threads working in an environment right now (idle ones don't count). */
export async function busyIn(
  sdk: Sdk,
  projectId: string,
  environmentId: string,
): Promise<{ id: string; title: string }[]> {
  const threads = await sdk.threads
    .list({
      projectId,
      environmentId,
      archived: false,
      includeHidden: true,
      limit: 200,
    })
    .catch(() => []);
  return threads
    .filter(
      (thread) =>
        !thread.archivedAt &&
        (["active", "starting", "pending", "stopping"].includes(
          thread.status,
        ) ||
          // An idle thread can still have commands or agents running in the background.
          thread.activity.activeBackgroundCommandCount > 0 ||
          thread.activity.activeBackgroundAgentCount > 0),
    )
    .map((thread) => ({ id: thread.id, title: thread.title ?? thread.id }));
}

export type Where = "auto" | "checkout" | "worktree";

export interface Placement {
  kind: "checkout" | "worktree" | "folder";
  /** Why it ended up there, one short clause for the teammate. */
  reason: string;
  /** The branch the job works on, when one was asked for. */
  branch: string | null;
  /** Start the worktree from this existing branch instead of the default one. */
  baseBranch: string | null;
  /** Prepended to the job's prompt: where it is and what to do about branches. */
  preamble: string;
  environment: SpawnEnvironment;
}

/** Decides checkout or worktree for a job, and writes the branch instructions. */
export async function place(
  sdk: Sdk,
  projectId: string,
  options: { where: Where; branch: string | null; readOnly: boolean },
): Promise<Placement> {
  const { branch, readOnly } = options;
  const checkout = await checkoutOf(sdk, projectId);
  const inCheckout: SpawnEnvironment | null = !checkout
    ? null
    : checkout.environmentId
      ? { type: "reuse", environmentId: checkout.environmentId }
      : {
          type: "host",
          ...(checkout.hostId ? { hostId: checkout.hostId } : {}),
          workspace: { type: "unmanaged", path: checkout.path },
        };
  const worktree = (baseBranch: string | null): SpawnEnvironment => ({
    type: "host",
    ...(checkout?.hostId ? { hostId: checkout.hostId } : {}),
    workspace: {
      type: "managed-worktree",
      baseBranch: baseBranch
        ? { kind: "named", name: baseBranch }
        : { kind: "default" },
    },
  });
  if (readOnly && inCheckout)
    return {
      environment: inCheckout,
      kind: "checkout",
      reason: "read-only job",
      branch: null,
      baseBranch: null,
      preamble:
        "This is a read-only job in the project's checkout: don't edit, create or delete files in the repo, don't commit, and don't switch branches. Write anything you produce under $BB_THREAD_STORAGE or /tmp.",
    };

  const git = checkout ? await gitState(checkout.path) : null;
  let kind: Placement["kind"] =
    options.where === "worktree" || !inCheckout ? "worktree" : "checkout";
  let reason = !inCheckout
    ? "the project has no local checkout"
    : options.where === "auto"
      ? "the checkout is free"
      : `asked for the ${kind}`;
  if (
    options.where === "auto" &&
    checkout?.environmentId &&
    kind === "checkout"
  ) {
    const busy = await busyIn(sdk, projectId, checkout.environmentId);
    if (busy.length > 0) {
      kind = "worktree";
      reason = `"${busy[0]!.title}" is already working in the checkout`;
    } else if (branch && git && git.branch !== branch && git.dirty > 0) {
      kind = "worktree";
      reason = `the checkout has ${git.dirty} uncommitted change${git.dirty === 1 ? "" : "s"} on ${git.branch ?? "a detached HEAD"}, so it can't switch to ${branch}`;
    }
  }

  const rules =
    "Commit your work with clear messages. Don't push, merge or open a pull request unless asked. End by saying which branch the work is on and whether anything is left uncommitted.";
  if (kind === "checkout" && inCheckout) {
    const current = git?.branch ?? null;
    const branchLine = !branch
      ? `Work on the branch that's checked out${current ? ` (\`${current}\`)` : ""}.`
      : current === branch
        ? `Work on \`${branch}\`; it's already checked out.`
        : (await branchExists(checkout?.path ?? null, branch))
          ? `Before anything else, switch the checkout to \`${branch}\`: \`git switch ${branch}\`. If git refuses because of uncommitted changes, stop and say so; never stash, reset or discard changes you didn't make.`
          : `Before anything else, create \`${branch}\` from the default branch and switch to it: \`git switch -c ${branch} ${(await defaultBranch(checkout?.path ?? null)) ?? "<default branch>"}\`. If git refuses because of uncommitted changes, stop and say so; never stash, reset or discard changes you didn't make.`;
    return {
      environment: inCheckout,
      kind,
      reason,
      branch,
      baseBranch: null,
      preamble: `You're in the project's main checkout. ${branchLine} ${rules}`,
    };
  }

  const exists =
    branch && checkout ? await branchExists(checkout.path, branch) : false;
  const branchLine = !branch
    ? "This is a fresh worktree on its own branch, started from the default branch."
    : exists
      ? `This worktree starts from \`${branch}\` on a branch of its own (git won't check out one branch in two places). Commit here; when you're done, say the branch name so it can be merged into \`${branch}\`.`
      : `This is a fresh worktree. First rename its branch: \`git branch -m ${branch}\`.`;
  return {
    environment: worktree(exists ? branch : null),
    kind: "worktree",
    reason,
    branch,
    baseBranch: exists ? branch : null,
    preamble: `You're in a separate git worktree because ${reason}. ${branchLine} ${rules} The worktree is removed when this job is closed; committed branches are kept.`,
  };
}

export type { Environment };
