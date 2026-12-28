// Teammates live as folders in the agents folder (~/.bb/teammates/agents by
// default), one per teammate: <id>/AGENT.md holds who they are, <id>/skills/
// their own skills, and the folder is also their working directory, so notes
// and memory they keep stay with them. AGENT.md looks like:
//
//   ---
//   name: Kai
//   role: Developer
//   color: "#ec4899"
//   skills: [full-stack-dev]
//   model: claude-sonnet-5-6        # optional; provider and reasoning too
//   work-model: claude-opus-5-6     # optional: the threads they open; work-provider and work-reasoning too
//   default: false                   # true for the one who gets un-addressed messages
//   ---
//   Personality and instructions in plain markdown.
//
// Teammates can sit in group folders to organize them by company or department:
// <Folder name>/<id>/AGENT.md. A folder's optional FOLDER.md holds instructions
// everyone in it shares (the projects they own, who to ask, tone).
//
// The folder is watched: adding, editing or deleting a teammate updates the team.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { dirname, join } from "node:path";
import { PALETTE, slugify, type Teammate } from "../roster.js";
import { STARTER_SKILLS, STARTER_TEAM } from "./starter.js";

type Frontmatter = Record<string, string | string[]>;

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** A small YAML subset: `key: value`, `key: [a, b]` and `key:` followed by `- item` lines. */
export function parseAgentFile(text: string): {
  meta: Frontmatter;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(text);
  if (!match) return { meta: {}, body: text.trim() };
  const meta: Frontmatter = {};
  let listKey: string | null = null;
  for (const raw of match[1]!.split(/\r?\n/u)) {
    const line = raw.replace(/\s+#.*$/u, "");
    if (!line.trim()) continue;
    const item = /^\s*-\s+(.*)$/u.exec(line);
    if (item && listKey) {
      (meta[listKey] as string[]).push(unquote(item[1]!));
      continue;
    }
    const pair = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/u.exec(line);
    if (!pair) continue;
    const key = pair[1]!.toLowerCase();
    const value = pair[2]!.trim();
    if (value === "") {
      meta[key] = [];
      listKey = key;
    } else if (value.startsWith("[") && value.endsWith("]")) {
      meta[key] = value.slice(1, -1).split(",").map(unquote).filter(Boolean);
      listKey = null;
    } else {
      meta[key] = unquote(value);
      listKey = null;
    }
  }
  return { meta, body: match[2]!.trim() };
}

function text(meta: Frontmatter, key: string): string | null {
  const value = meta[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function list(meta: Frontmatter, key: string): string[] {
  const value = meta[key];
  if (Array.isArray(value)) return value;
  return typeof value === "string"
    ? value
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
    : [];
}

export function toTeammate(
  id: string,
  dir: string,
  file: string,
  source: string,
  index: number,
  folder: string | null = null,
): Teammate {
  const { meta, body } = parseAgentFile(source);
  const name = text(meta, "name") ?? id.charAt(0).toUpperCase() + id.slice(1);
  const color = text(meta, "color");
  return {
    id,
    name,
    role: text(meta, "role") ?? "Teammate",
    color:
      color && /^#[0-9a-f]{3,8}$/iu.test(color)
        ? color
        : PALETTE[index % PALETTE.length]!,
    shape: text(meta, "shape"),
    eyes: text(meta, "eyes"),
    isDefault: /^(true|yes)$/iu.test(text(meta, "default") ?? ""),
    skills: list(meta, "skills"),
    provider: text(meta, "provider"),
    model: text(meta, "model"),
    reasoning: text(meta, "reasoning") ?? text(meta, "reasoninglevel"),
    workProvider: text(meta, "work-provider") ?? text(meta, "workprovider"),
    workModel: text(meta, "work-model") ?? text(meta, "workmodel"),
    workReasoning: text(meta, "work-reasoning") ?? text(meta, "workreasoning"),
    speed: text(meta, "speed"),
    voice: text(meta, "voice"),
    access: text(meta, "access"),
    body,
    dir,
    file,
    folder,
  };
}

/** Folder names: shown as written, so spaces and capitals are fine. */
export function validFolderName(name: string): boolean {
  return (
    /^[^./\\][^/\\]{0,59}$/u.test(name) &&
    name.trim() === name &&
    name !== "skills" &&
    name !== "projects"
  );
}

const ORDER_FILE = ".order.json";

/** Teammate ids per folder ("" is the top) and folder names, in the order you set. */
interface Order {
  teammates: Record<string, string[]>;
  folders: string[];
}

export interface AgentFolder {
  name: string;
  dir: string;
  /** FOLDER.md: shared instructions for everyone in it, comments removed. */
  instructions: string;
  file: string;
}

const FOLDER_TEMPLATE = `<!--
Shared instructions for every teammate in this folder (optional).
For example: the projects this group owns, who leads it, how they work.
-->
`;

function folderInstructions(file: string): string {
  try {
    return readFileSync(file, "utf8")
      .replace(/<!--[\s\S]*?-->/gu, "")
      .trim();
  } catch {
    return "";
  }
}

export function agentFile(fields: {
  name: string;
  role: string;
  color: string;
  shape?: string | null;
  eyes?: string | null;
  skills: string[];
  provider?: string | null;
  model?: string | null;
  reasoning?: string | null;
  workProvider?: string | null;
  workModel?: string | null;
  workReasoning?: string | null;
  speed?: string | null;
  voice?: string | null;
  isDefault?: boolean;
  access?: string | null;
  body: string;
}): string {
  const optional = (
    key: string,
    value: string | null | undefined,
    hint: string,
  ) => (value ? [`${key}: ${value}`] : [`# ${key}: ${hint}`]);
  const lines = [
    "---",
    `name: ${fields.name}`,
    `role: ${fields.role}`,
    `color: "${fields.color}"`,
    ...optional(
      "shape",
      fields.shape,
      "round | squircle | drop | dome | pill | clover | can | oval",
    ),
    ...optional("eyes", fields.eyes, "pills | dots | slant | happy"),
    `skills: [${fields.skills.join(", ")}]`,
    ...optional("provider", fields.provider, "claude-code"),
    ...optional("model", fields.model, "claude-sonnet-5-5"),
    ...optional("reasoning", fields.reasoning, "low"),
    ...optional("work-provider", fields.workProvider, "the threads they open: claude-code"),
    ...optional("work-model", fields.workModel, "claude-opus-5-5"),
    ...optional("work-reasoning", fields.workReasoning, "high"),
    ...optional("speed", fields.speed, "default | fast"),
    ...optional("voice", fields.voice, "<ElevenLabs voice id>"),
    ...optional("access", fields.access, "full | auto | accept-edits"),
    ...(fields.isDefault ? ["default: true"] : []),
    "---",
    "",
    fields.body.trim(),
    "",
  ];
  return lines.join("\n");
}

export class AgentDirectory {
  private team: Teammate[] = [];
  private watcher: FSWatcher | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly dir: string,
    private readonly onChange: () => void,
    private readonly log: (message: string) => void,
  ) {}

  start(): void {
    mkdirSync(this.dir, { recursive: true });
    this.migrateFlatFiles();
    if (this.entries().length === 0 && this.groups().length === 0) {
      for (const { id, fields } of STARTER_TEAM)
        this.writeFolder(id, agentFile(fields));
      this.writeStarterSkills();
    }
    this.load();
    try {
      // Recursive, so edits to <id>/AGENT.md are seen too.
      this.watcher = watch(this.dir, { recursive: true }, (_event, name) => {
        if (typeof name === "string" && name.startsWith(".trash")) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.load();
          this.onChange();
        }, 250);
      });
    } catch (error) {
      this.log(`not watching ${this.dir}: ${String(error)}`);
    }
  }

  stop(): void {
    this.watcher?.close();
    if (this.timer) clearTimeout(this.timer);
  }

  /** Skills for the jobs they open, beside the teammates' folder. */
  private writeStarterSkills(): void {
    for (const [name, text] of Object.entries(STARTER_SKILLS)) {
      const file = join(dirname(this.dir), "skills", name, "SKILL.md");
      if (existsSync(file)) continue;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  }

  /** Teammates from before folders: <id>.md becomes <id>/AGENT.md. */
  private migrateFlatFiles(): void {
    for (const name of readdirSync(this.dir)) {
      const match = /^([a-z0-9][a-z0-9-]*)\.md$/u.exec(name);
      if (!match || existsSync(join(this.dir, match[1]!))) continue;
      this.writeFolder(match[1]!, readFileSync(join(this.dir, name), "utf8"));
      renameSync(
        join(this.dir, name),
        join(this.dir, match[1]!, "AGENT.md.bak"),
      );
    }
  }

  /** `path` is the teammate's id, or "<folder>/<id>" inside a group folder. */
  private writeFolder(path: string, agentMd: string): void {
    const dir = join(this.dir, path);
    mkdirSync(join(dir, "skills"), { recursive: true });
    writeFileSync(join(dir, "AGENT.md"), agentMd);
    const readme = join(dir, "skills", "README.md");
    if (!existsSync(readme)) {
      writeFileSync(
        readme,
        "Skills only this teammate uses: one folder per skill with a SKILL.md, like ~/.claude/skills.\n",
      );
    }
  }

  private isDir(path: string): boolean {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  }

  private isAgent(path: string, name: string): boolean {
    return (
      /^[a-z0-9][a-z0-9-]*$/u.test(name) &&
      this.isDir(path) &&
      existsSync(join(path, "AGENT.md"))
    );
  }

  /** Every teammate folder, at the top level or one group folder down. */
  private entries(): { id: string; dir: string; folder: string | null }[] {
    const found: { id: string; dir: string; folder: string | null }[] = [];
    let names: string[];
    try {
      names = readdirSync(this.dir).sort();
    } catch (error) {
      this.log(`can't read ${this.dir}: ${String(error)}`);
      return [];
    }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const path = join(this.dir, name);
      if (this.isAgent(path, name)) {
        found.push({ id: name, dir: path, folder: null });
        continue;
      }
      if (!this.isDir(path) || !validFolderName(name)) continue;
      for (const child of readdirSync(path).sort()) {
        const childPath = join(path, child);
        if (this.isAgent(childPath, child))
          found.push({ id: child, dir: childPath, folder: name });
      }
    }
    // An id is unique across folders; the first one found wins.
    const seen = new Set<string>();
    return found.filter((entry) => {
      if (seen.has(entry.id)) {
        this.log(`two teammates named ${entry.id}; using the first`);
        return false;
      }
      seen.add(entry.id);
      return true;
    });
  }

  /** Group folders: directories at the top level that aren't teammates. */
  groups(): AgentFolder[] {
    let names: string[];
    try {
      names = readdirSync(this.dir).sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
    return names
      .filter(
        (name) =>
          !name.startsWith(".") &&
          validFolderName(name) &&
          this.isDir(join(this.dir, name)) &&
          !this.isAgent(join(this.dir, name), name),
      )
      .map((name) => {
        const dir = join(this.dir, name);
        const file = join(dir, "FOLDER.md");
        return { name, dir, file, instructions: folderInstructions(file) };
      })
      .sort((a, b) => {
        const order = this.order().folders;
        const rank = (name: string) =>
          order.includes(name) ? order.indexOf(name) : order.length;
        return rank(a.name) - rank(b.name) || a.name.localeCompare(b.name);
      });
  }

  group(name: string | null): AgentFolder | undefined {
    return name
      ? this.groups().find((folder) => folder.name === name)
      : undefined;
  }

  /** The order you dragged things into: .order.json in the agents folder. */
  private order(): Order {
    try {
      const saved = JSON.parse(
        readFileSync(join(this.dir, ORDER_FILE), "utf8"),
      ) as Partial<Order>;
      return {
        teammates:
          saved.teammates && typeof saved.teammates === "object"
            ? saved.teammates
            : {},
        folders: Array.isArray(saved.folders) ? saved.folders : [],
      };
    } catch {
      return { teammates: {}, folders: [] };
    }
  }

  private saveOrder(order: Order): void {
    writeFileSync(
      join(this.dir, ORDER_FILE),
      `${JSON.stringify(order, null, 2)}\n`,
    );
  }

  /** Puts a teammate at `index` in a folder (null: the top), moving it there if needed. */
  place(id: string, folder: string | null, index: number): Teammate {
    let member = this.get(id);
    if (!member) throw new Error(`No teammate ${id}`);
    if (member.folder !== folder) member = this.move(id, folder, false);
    const order = this.order();
    const key = folder ?? "";
    // Everyone in that folder, in the order they show now, without the one moving.
    const current = this.team
      .filter((other) => (other.folder ?? "") === key && other.id !== id)
      .map((other) => other.id);
    current.splice(Math.max(0, Math.min(index, current.length)), 0, id);
    order.teammates[key] = current;
    for (const [other, ids] of Object.entries(order.teammates))
      if (other !== key) order.teammates[other] = ids.filter((x) => x !== id);
    this.saveOrder(order);
    this.load();
    this.onChange();
    return this.get(id)!;
  }

  /** Puts a folder at `index` among the folders. */
  placeGroup(name: string, index: number): void {
    if (!this.group(name)) throw new Error(`No folder "${name}".`);
    const order = this.order();
    const names = this.groups()
      .map((folder) => folder.name)
      .filter((other) => other !== name);
    names.splice(Math.max(0, Math.min(index, names.length)), 0, name);
    order.folders = names;
    this.saveOrder(order);
    this.onChange();
  }

  load(): void {
    const team: Teammate[] = [];
    this.entries().forEach(({ id, dir, folder }, index) => {
      const file = join(dir, "AGENT.md");
      try {
        team.push(
          toTeammate(id, dir, file, readFileSync(file, "utf8"), index, folder),
        );
      } catch (error) {
        this.log(`skipping ${file}: ${String(error)}`);
      }
    });
    // Your dragged order first; teammates it doesn't list yet follow, the lead first.
    const order = this.order();
    const rank = (member: Teammate) => {
      const list = order.teammates[member.folder ?? ""] ?? [];
      const at = list.indexOf(member.id);
      return at === -1 ? list.length + (member.isDefault ? 0 : 1) : at;
    };
    this.team = team.sort(
      (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name),
    );
  }

  all(): Teammate[] {
    return this.team;
  }

  get(id: string): Teammate | undefined {
    return this.team.find((member) => member.id === id);
  }

  /** Rewrites a teammate's AGENT.md from edited fields. Only one teammate can be the default. */
  update(
    id: string,
    fields: Omit<Teammate, "id" | "dir" | "file" | "folder">,
  ): void {
    const member = this.get(id);
    if (!member) throw new Error(`No teammate ${id}`);
    if (fields.isDefault) {
      for (const other of this.team) {
        if (other.id !== id && other.isDefault)
          writeFileSync(other.file, agentFile({ ...other, isDefault: false }));
      }
    }
    writeFileSync(member.file, agentFile(fields));
    this.load();
    this.onChange();
  }

  /** Moves the folder to .trash instead of deleting it: their notes and skills can come back. */
  remove(id: string): void {
    const member = this.get(id);
    if (!member) return;
    mkdirSync(join(this.dir, ".trash"), { recursive: true });
    renameSync(member.dir, join(this.dir, ".trash", `${id}-${Date.now()}`));
    this.load();
    this.onChange();
  }

  create(fields: {
    name: string;
    role: string;
    body: string;
    skills: string[];
    model: string | null;
    folder?: string | null;
    color?: string | null;
    shape?: string | null;
    eyes?: string | null;
    provider?: string | null;
    reasoning?: string | null;
    speed?: string | null;
  }): Teammate {
    const { folder = null, color: chosen = null, ...rest } = fields;
    if (folder && !this.group(folder))
      throw new Error(`No folder "${folder}".`);
    const base = slugify(fields.name) || "teammate";
    const taken = (id: string) =>
      this.team.some((member) => member.id === id) ||
      existsSync(join(this.dir, id)) ||
      (folder !== null && existsSync(join(this.dir, folder, id)));
    let id = base;
    for (let n = 2; taken(id); n += 1) id = `${base}-${n}`;
    const color = chosen ?? PALETTE[this.team.length % PALETTE.length]!;
    this.writeFolder(
      folder ? join(folder, id) : id,
      agentFile({ ...rest, color }),
    );
    this.load();
    this.onChange();
    return this.get(id)!;
  }

  createGroup(name: string): AgentFolder {
    if (!validFolderName(name))
      throw new Error(`"${name}" can't be a folder name.`);
    const dir = join(this.dir, name);
    if (existsSync(dir)) throw new Error(`There's already a "${name}".`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "FOLDER.md"), FOLDER_TEMPLATE);
    this.load();
    this.onChange();
    return this.group(name)!;
  }

  renameGroup(from: string, to: string): void {
    if (!this.group(from)) throw new Error(`No folder "${from}".`);
    if (!validFolderName(to))
      throw new Error(`"${to}" can't be a folder name.`);
    if (from === to) return;
    if (existsSync(join(this.dir, to)))
      throw new Error(`There's already a "${to}".`);
    renameSync(join(this.dir, from), join(this.dir, to));
    const order = this.order();
    order.folders = order.folders.map((name) => (name === from ? to : name));
    if (order.teammates[from]) {
      order.teammates[to] = order.teammates[from];
      delete order.teammates[from];
    }
    this.saveOrder(order);
    this.load();
    this.onChange();
  }

  /** Teammates inside move back to the top; the folder (with FOLDER.md) goes to .trash. */
  removeGroup(name: string): void {
    const folder = this.group(name);
    if (!folder) return;
    for (const member of this.team.filter((member) => member.folder === name))
      renameSync(member.dir, join(this.dir, member.id));
    mkdirSync(join(this.dir, ".trash"), { recursive: true });
    renameSync(folder.dir, join(this.dir, ".trash", `folder-${Date.now()}`));
    this.load();
    this.onChange();
  }

  /** Moves a teammate into a folder, or back to the top with null. */
  move(id: string, folder: string | null, notify = true): Teammate {
    const member = this.get(id);
    if (!member) throw new Error(`No teammate ${id}`);
    if (member.folder === folder) return member;
    if (folder && !this.group(folder))
      throw new Error(`No folder "${folder}".`);
    const target = folder ? join(this.dir, folder, id) : join(this.dir, id);
    if (existsSync(target)) throw new Error(`${target} already exists.`);
    renameSync(member.dir, target);
    this.load();
    if (notify) this.onChange();
    return this.get(id)!;
  }
}
