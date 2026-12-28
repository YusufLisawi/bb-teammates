// Finds the files and images a teammate shares in a message, however they
// wrote it: File() and Image() in a ```ui block, Markdown images and links to
// local paths, or a bare path. The chat draws and opens them itself, since
// neither bb's Markdown nor genUI can open a file outside a thread. Shared by
// the app (drawing) and the server (which paths mean what).

export interface SharedFile {
  /** Absolute, or starting with "~/" (the server knows whose home). */
  path: string;
  name: string;
  /** What the teammate called it, when that says more than the file's name. */
  caption: string | null;
  image: boolean;
  line: number | null;
}

export type MessagePart =
  { kind: "markdown"; text: string } | { kind: "files"; files: SharedFile[] };

/**
 * What a rewritten link to a local file points at; the chat opens it on click.
 * A query, since bb's Markdown keeps those as plain links: it drops "#…", and
 * takes a real path for a file of the thread it's in.
 */
export const FILE_HREF = "?team-file=";

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/iu;
const ROOT =
  "(?:~|/(?:home|Users|tmp|root|mnt|media|var|opt|srv|etc|usr|private|Volumes))/";
const LOCAL = new RegExp(`^(?:file://)?${ROOT}`, "u");
/** "…:12", "…:12:3", "…#L12", "…#L12-L20": the line to show. */
const LINE = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/u;

export function isImage(path: string): boolean {
  return IMAGE.test(path);
}

/** A link's target as a local file, or null when it's anything else. */
export function localFile(
  target: string,
  caption: string | null = null,
): SharedFile | null {
  let path = target.trim();
  if (!LOCAL.test(path)) return null;
  if (path.startsWith("file://")) path = path.slice("file://".length);
  const at = LINE.exec(path);
  const line = at ? Number(at[1] ?? at[2]) : null;
  if (at) path = path.slice(0, at.index);
  if (/%[0-9a-f]{2}/iu.test(path)) {
    try {
      path = decodeURIComponent(path);
    } catch {
      // A real "%" in the name.
    }
  }
  path = path.replace(/\/+$/u, "");
  const name = path.split("/").pop() ?? path;
  const said = caption?.replace(/[`*_]{1,2}/gu, "").trim() ?? "";
  return {
    path,
    name,
    caption: said && said !== name && !LOCAL.test(said) ? said : null,
    image: isImage(path),
    line,
  };
}

export function fileHref(file: Pick<SharedFile, "path" | "line">): string {
  // encodeURIComponent leaves ( and ) alone, and they'd end a Markdown link.
  const path = encodeURIComponent(file.path)
    .replace(/\(/gu, "%28")
    .replace(/\)/gu, "%29");
  return `${FILE_HREF}${path}${file.line === null ? "" : `:${file.line}`}`;
}

/** The file a clicked link means: one we rewrote, or a local path left as it was. */
export function fileFromHref(href: string | null): SharedFile | null {
  if (!href) return null;
  const at = href.indexOf(FILE_HREF);
  if (at < 0) return localFile(href);
  return localFile(
    href
      .slice(at + FILE_HREF.length)
      .replace(/^%7E/iu, "~")
      .replace(/%2F/giu, "/"),
  );
}

/** "$BB_THREAD_STORAGE/x" means the writer's own folder, which only they know. */
export function expandStorage(text: string, storage: string): string {
  return text.replace(/\$(?:BB_THREAD_STORAGE\b|\{BB_THREAD_STORAGE\})(?=\/)/gu, () => storage);
}

// ---------------------------------------------------------------- ui blocks

type Expr =
  | { kind: "call"; name: string; args: Expr[] }
  | { kind: "list"; items: Expr[] }
  | { kind: "text"; value: string }
  | { kind: "number"; value: number };

/** The few ui expressions that only lay out files; null for anything richer. */
function parseUi(source: string): Expr | null {
  let at = 0;
  const space = () => {
    while (at < source.length && /\s/u.test(source[at]!)) at += 1;
  };
  const take = (pattern: RegExp): string | null => {
    space();
    pattern.lastIndex = at;
    const match = pattern.exec(source);
    if (!match) return null;
    at += match[0].length;
    return match[0];
  };
  const until = (close: RegExp): Expr[] | null => {
    const items: Expr[] = [];
    while (!take(close)) {
      take(/[A-Za-z_]\w*\s*:/uy); // a named argument: its value is what counts
      const item = one();
      if (!item) return null;
      items.push(item);
      if (!take(/,/uy)) {
        if (!take(close)) return null;
        break;
      }
    }
    return items;
  };
  const one = (): Expr | null => {
    const quoted = take(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/uy);
    if (quoted !== null) {
      const inner = quoted.slice(1, -1);
      return {
        kind: "text",
        value: inner.replace(/\\(.)/gu, (_, c: string) => (c === "n" ? "\n" : c)),
      };
    }
    const number = take(/-?\d+(?:\.\d+)?/uy);
    if (number !== null) return { kind: "number", value: Number(number) };
    if (take(/\[/uy)) {
      const items = until(/\]/uy);
      return items && { kind: "list", items };
    }
    const call = take(/[A-Za-z_]\w*\s*\(/uy);
    if (!call) return null;
    const args = until(/\)/uy);
    return args && { kind: "call", name: call.slice(0, -1).trim(), args };
  };
  const whole = one();
  take(/;/uy);
  space();
  return whole && at === source.length ? whole : null;
}

/** The parts an expression made only of files (and their headings) stands for. */
function filesIn(expr: Expr): MessagePart[] | null {
  if (expr.kind === "list") return each(expr.items);
  if (expr.kind !== "call") return null;
  const [first, second] = expr.args;
  const words = (arg: Expr | undefined) =>
    arg?.kind === "text" ? arg.value : null;
  switch (expr.name) {
    case "File": {
      const file = localFile(words(first) ?? "");
      if (file && second?.kind === "number") file.line = second.value;
      // A picture shared as a file is still nicer to see.
      return file && [{ kind: "files", files: [file] }];
    }
    case "Image": {
      const file = localFile(words(first) ?? "", words(second));
      return file && [{ kind: "files", files: [file] }];
    }
    case "Text":
      return first?.kind === "text"
        ? [{ kind: "markdown", text: first.value }]
        : null;
    case "Stack":
    case "Row":
    case "Grid":
    case "Carousel":
      return first ? filesIn(first) : [];
    case "Card": {
      const inside = second ? filesIn(second) : [];
      const title = words(first);
      if (!inside || title === null) return null;
      return title
        ? [{ kind: "markdown", text: `**${title}**` }, ...inside]
        : inside;
    }
    case "Gallery": {
      if (first?.kind !== "list") return null;
      const files = first.items.map((item) => localFile(words(item) ?? ""));
      return files.every((file) => file !== null)
        ? [{ kind: "files", files: files as SharedFile[] }]
        : null;
    }
    default:
      return null;
  }
}

function each(items: readonly Expr[]): MessagePart[] | null {
  const parts: MessagePart[] = [];
  for (const item of items) {
    const inside = filesIn(item);
    if (!inside) return null;
    parts.push(...inside);
  }
  return parts;
}

/** A ui block's statements, one per line except inside brackets and strings. */
function statements(code: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let from = 0;
  let quote = "";
  for (let at = 0; at < code.length; at += 1) {
    const char = code[at]!;
    if (quote) {
      if (char === "\\") at += 1;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'" || char === "`") quote = char;
    else if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    else if (char === "\n" && depth <= 0) {
      found.push(code.slice(from, at));
      from = at + 1;
    }
  }
  found.push(code.slice(from));
  return found.filter((line) => line.trim() !== "");
}

const hasFiles = (parts: readonly MessagePart[]) =>
  parts.some((part) => part.kind === "files");

/** A ui block: its files as the chat's own, anything else left for genUI. */
function fromUi(code: string, fence: string): MessagePart[] {
  if (!/\b(?:File|Image|Gallery)\s*\(/u.test(code))
    return [{ kind: "markdown", text: fence }];
  const parts: MessagePart[] = [];
  let left: string[] = [];
  let pulled = false;
  const flush = () => {
    if (left.length > 0)
      parts.push({ kind: "markdown", text: `\`\`\`ui\n${left.join("\n")}\n\`\`\`` });
    left = [];
  };
  const all = statements(code);
  // A block that names values is one program: its lines stay together.
  const program = all.some((line) => /^\s*\$?[A-Za-z_]\w*\s*=/u.test(line));
  for (const line of all) {
    const expr = parseUi(line);
    const files = expr && filesIn(expr);
    if (files && hasFiles(files)) {
      if (!program) flush();
      parts.push(...files);
      pulled = true;
    } else left.push(line);
  }
  if (!pulled) return [{ kind: "markdown", text: fence }];
  flush();
  return parts;
}

// ----------------------------------------------------------------- Markdown

/** A link or image: the label, then a target in <> or with balanced (). */
const LINK =
  /(!?)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\(\s*(?:<([^<>\n]*)>|((?:[^()\n"]|\([^()\n]*\))*?))(?:\s+"[^"\n]*")?\s*\)/gu;
const BARE = new RegExp(
  `(?<![\\w/:.~@#%=&?-])(?:file://)?${ROOT}[^\\s<>"'\`()\\[\\]{}|*]*\\.[A-Za-z0-9]{1,8}(?::\\d+(?::\\d+)?|#L\\d+(?:-L?\\d+)?)?(?![\\w/])`,
  "gu",
);
/** What may surround a link that has a line to itself. */
const ALONE = /^\s*(?:[-*+]\s+|\d+[.)]\s+|>\s*)*[*_]*\0(\d+)\0[*_]*[.,;:]?\s*$/u;

/** One stretch of Markdown outside code fences. */
function fromText(text: string): MessagePart[] {
  const kept: string[] = [];
  const files: SharedFile[] = [];
  const keep = (value: string) => `\0${kept.push(value) - 1}\0`;
  const share = (file: SharedFile, value: string) => {
    files[kept.length] = file;
    return keep(value);
  };
  const link = (file: SharedFile, label: string) =>
    `[${label.replace(/([[\]])/gu, "\\$1")}](${fileHref(file)})`;
  // Take links and code out first, so a path inside one is never touched twice.
  let marked = text.replace(/\0/gu, "").replace(
    new RegExp(`(\`+)([^\`]|[^\`][\\s\\S]*?[^\`])\\1(?!\`)|${LINK.source}`, "gu"),
    (
      whole: string,
      _ticks: string | undefined,
      code: string | undefined,
      bang: string,
      label: string,
      angled: string | undefined,
      plain: string | undefined,
    ) => {
      if (code !== undefined) {
        const inner = code.trim();
        const file = /\s/u.test(inner) || !/\.\w{1,8}(?:[:#][\w:-]+)?$/u.test(inner)
          ? null
          : localFile(inner);
        return file ? share(file, link(file, file.name)) : keep(whole);
      }
      const file = localFile(angled ?? plain ?? "", label);
      if (!file) return keep(whole);
      // An image's words are its caption; a picture that's only linked stays a link.
      return share(
        bang ? file : { ...file, image: false },
        link(file, file.caption ?? file.name),
      ) + (bang ? "\x01" : "");
    },
  );
  marked = marked.replace(BARE, (path) => {
    const file = localFile(path);
    return file ? share(file, link(file, file.name)) : path;
  });

  const parts: MessagePart[] = [];
  let lines: string[] = [];
  const back = (line: string) => line.replace(/\0(\d+)\0/gu, (_, at: string) => kept[Number(at)]!);
  const flush = () => {
    const said = lines.join("\n");
    if (said.trim()) parts.push({ kind: "markdown", text: said.trim() });
    lines = [];
  };
  const add = (shared: SharedFile[]) => {
    flush();
    parts.push({ kind: "files", files: shared });
  };
  for (const line of marked.split("\n")) {
    const table = /^\s*\|.*\|\s*$/u.test(line);
    const alone = ALONE.exec(line.replace(/\x01/gu, ""));
    const only = alone ? files[Number(alone[1])] : undefined;
    if (only) {
      add([only]);
      continue;
    }
    if (table || !line.includes("\x01")) {
      lines.push(back(line.replace(/\x01/gu, "")));
      continue;
    }
    // Pictures among words: the words, then the pictures.
    const shown: SharedFile[] = [];
    const words = line.replace(/\0(\d+)\0\x01/gu, (_, at: string) => {
      shown.push(files[Number(at)]!);
      return "";
    });
    if (words.replace(/^\s*(?:[-*+]|\d+[.)]|>)?\s*/u, "").trim())
      lines.push(back(words).trimEnd());
    add(shown);
  }
  flush();
  return parts;
}

/** A teammate's message as words and the files it shares, in order. */
export function splitFiles(said: string): MessagePart[] {
  // A block glued to the end of a sentence is still a block.
  const text = said.replace(/([^\s`])[ \t]*(```(?:ui|app)[ \t]*\n)/gu, "$1\n\n$2");
  const parts: MessagePart[] = [];
  const push = (more: readonly MessagePart[]) => {
    for (const part of more) {
      const last = parts.at(-1);
      if (part.kind === "files" && last?.kind === "files")
        last.files = [...last.files, ...part.files];
      else if (part.kind === "markdown" && last?.kind === "markdown")
        last.text = `${last.text}\n\n${part.text}`;
      else parts.push({ ...part });
    }
  };
  let last = 0;
  for (const match of text.matchAll(
    /^([ \t]*)(`{3,}|~{3,})([^\n`]*)\n([\s\S]*?)(?:^[ \t]*\2[`~]*[ \t]*$|(?![\s\S]))/gmu,
  )) {
    push(fromText(text.slice(last, match.index)));
    const fence = match[0].trimEnd();
    push(
      match[3]!.trim() === "ui"
        ? fromUi(match[4]!, fence)
        : [{ kind: "markdown", text: match[1] ? `${match[1]}${fence.trimStart()}` : fence }],
    );
    last = (match.index ?? 0) + match[0].length;
  }
  push(fromText(text.slice(last)));
  return parts;
}
