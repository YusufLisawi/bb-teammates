// The Team page: the shared room or a direct chat with one teammate, picked by
// the sub-path ("" for the room, "dm/<id>" for a teammate).
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  Markdown,
  experimental_useAppPanel,
  experimental_usePluginId,
  useBbNavigate,
  type PluginNavPanelProps,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { usePointerCoarse } from "@/components/ui/hooks/use-pointer-coarse";
import type { Later, Member, RoomMessage } from "../contract.js";
import {
  Avatar,
  Choices,
  FileCard,
  MentionHighlight,
  MessageText,
  SharedFiles,
  ThreadCard,
  type ThreadCardInfo,
  snippet,
} from "./bits.js";
import { foldAsides, namesLine, talkers } from "../asides.js";
import { splitDetails } from "../brief.js";
import { answersIn, type Answer } from "../choices.js";
import { fileFromHref, localFile, splitFiles } from "../files.js";
import {
  ROOM,
  channelFromSubPath,
  dmChannel,
  markRead,
  newestFor,
  reachMessage,
  subPathFor,
  useCatchUp,
  useRoom,
  useTeamView,
} from "./data.js";
import { registerFileOpener, setUi, useUi } from "./uiState.js";
import { draftFor, saveDraft } from "./drafts.js";
import { ActivityLine } from "./Activity.js";
import { call, useCall, useCallVoice } from "./call.js";
import { filesFrom, useAttachments, type Uploaded } from "./useAttachments.js";
import { Composer } from "./Composer.js";
import { LaterButton, LaterMenus, LaterTag, Reminder } from "./Later.js";
import { LiveVoice, TeamKeyframes } from "./LiveVoice.js";
import { ReplyIcon } from "./glyphs.js";
import { TEAMMATE_TAB } from "./panelTab.js";
import { WithChats } from "./TeamBlock.js";

const GROUP_MS = 5 * 60_000;
/** To tap in a chat that has nothing in it yet. */
const FIRST_WORDS = [
  "What can you do for me?",
  "What do you need to know about me?",
];

/** Your bubbles in the room: readable white-on-indigo in light and dark mode. */
const ROOM_BUBBLE = "#4f46e5";

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** A new date-and-time line after this much quiet. */
const STAMP_GAP_MS = 60 * 60_000;

/** "Today 3:03 PM", "Yesterday 9:12 AM", "Monday 4 Dec 11:00 AM". */
function stampOf(at: number): string {
  return `${dayOf(at)} ${timeOf(at)}`;
}

function dayOf(at: number): string {
  const date = new Date(at);
  if (date.toDateString() === new Date().toDateString()) return "Today";
  if (date.toDateString() === new Date(Date.now() - 86_400_000).toDateString())
    return "Yesterday";
  return date.toLocaleDateString([], {
    weekday: "long",
    day: "numeric",
    month: "short",
  });
}

interface MessageProps {
  message: RoomMessage;
  grouped: boolean;
  /** Show the teammate's name above their bubble (in the room, or a guest in a direct chat). */
  labelled: boolean;
  /** The user's bubble color in this chat. */
  accent: string | null;
  /** Where the teammates' replies come from, so their UI blocks and files resolve. */
  projectId: string | null;
  /** Opens a shared file in bb's preview panel; `fileUrl` downloads it. */
  onOpenFile: (path: string, line?: number | null) => void;
  fileUrl: (path: string) => string;
  /** The threads this message shows: its card's and the ones its text links. */
  threads: Map<string, PluginSidebarThread>;
  /** Its card's thread when the sidebar doesn't list it (archived, deleted…). */
  info: ThreadCardInfo | undefined;
  members: readonly Member[];
  onOpenThread: (threadId: string) => void;
  /** Opens a teammate's profile in bb's side panel. */
  onOpenProfile: (agentId: string) => void;
  /** The message this one replies to, if loaded. */
  quoted: RoomMessage | undefined;
  onReply: (message: RoomMessage) => void;
  onJump: (messageId: number) => void;
  /** You saved it for later, or it's the reminder about one you did. */
  later: Later | undefined;
  /** What became of its quick answers, if it offers any. */
  answer: Answer | undefined;
  /** Sends a quick answer; false when it didn't go. */
  onChoose: (message: RoomMessage, choice: string) => Promise<boolean>;
  /** A phone or tablet: no hover, so its buttons sit under the bubble, always there. */
  touch: boolean;
}

function Message({
  message,
  grouped,
  labelled,
  accent,
  projectId,
  onOpenFile,
  fileUrl,
  threads,
  info,
  members,
  onOpenThread,
  onOpenProfile,
  quoted,
  onReply,
  onJump,
  later,
  answer,
  onChoose,
  touch,
}: MessageProps) {
  const mine = message.author === "you";
  const member = members.find((candidate) => candidate.id === message.author);
  const text = (
    <MessageText
      text={message.text}
      threads={threads}
      members={members}
      onOpenThread={onOpenThread}
      onAccent={mine}
    />
  );
  // Teammates write Markdown, sometimes with a small ```ui block. Rendered as
  // a message of their own thread, so genUI blocks and file paths resolve.
  const rich = !mine && member !== undefined && message.text !== "";
  const shown = splitDetails(message.text);
  const hasBlock = rich && shown.main.includes("```");
  const body = (markdown: string, prefix: string) =>
    splitFiles(markdown).map((part, index) =>
      part.kind === "files" ? (
        <SharedFiles
          key={index}
          files={part.files}
          fileUrl={fileUrl}
          onOpen={(file) => onOpenFile(file.path, file.line)}
        />
      ) : (
        <MentionHighlight key={index} members={members} onOpen={onOpenProfile}>
          <Markdown
            content={part.text}
            experimental_message={
              member?.threadId
                ? {
                    id: `team-${message.id}-${prefix}${index}`,
                    threadId: member.threadId,
                    turnId: null,
                    projectId,
                  }
                : undefined
            }
          />
        </MentionHighlight>
      ),
    );
  /**
   * Links to files, and the files inside a richer ui block, open in the side
   * panel. Caught on the way down: bb's and genUI's own handlers look for the
   * file in a thread, and there is none on this page.
   */
  const openShared = (event: ReactMouseEvent) => {
    const from = (event.target as Element).closest("a, button");
    if (!from) return;
    const file =
      from.tagName === "A"
        ? fileFromHref(from.getAttribute("href"))
        : localFile(/^Open (.+)$/u.exec(from.getAttribute("title") ?? "")?.[1] ?? "");
    if (!file || from.hasAttribute("download")) return;
    event.preventDefault();
    event.stopPropagation();
    onOpenFile(file.path, file.line);
  };
  const live = message.threadId ? threads.get(message.threadId) : undefined;
  // A deleted thread leaves nothing worth showing.
  const card =
    message.threadId && !(info?.state === "deleted" && !live) ? (
      <ThreadCard
        thread={live}
        info={info}
        owner={labelled && !mine ? member : undefined}
        onOpen={() => onOpenThread(message.threadId!)}
      />
    ) : null;
  // A card on its own: one compact line, close to what's around it.
  if (
    message.threadId &&
    message.text === "" &&
    message.attachments.length === 0
  ) {
    if (!card) return null;
    return (
      <div
        data-message-id={message.id}
        className="mt-1.5 flex flex-col items-start"
      >
        {card}
      </div>
    );
  }
  if (message.author === "system") {
    return (
      <div className="my-2 flex flex-col items-center gap-1 text-center text-xs text-muted-foreground">
        <span>{text}</span>
        {card}
      </div>
    );
  }
  const reminder = message.laterId !== null;
  const saved =
    later && !reminder && later.doneAt === null ? later : undefined;
  // A reminder shows what it's about itself.
  const quotedBy =
    quoted && !reminder
      ? quoted.author === "you"
        ? "You"
        : (members.find((candidate) => candidate.id === quoted.author)?.name ??
          quoted.author)
      : null;
  const images = message.attachments.filter((file) =>
    file.mimeType.startsWith("image/"),
  );
  const others = message.attachments.filter(
    (file) => !file.mimeType.startsWith("image/"),
  );
  // Small actions: reply, dig into the teammate's own thread, handle it later.
  // Beside the bubble on hover; on a touch screen always there, under it.
  const under = touch && !mine;
  const action = cn(
    "grid place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground",
    under ? "h-9 w-10 active:bg-accent active:text-foreground" : "size-7",
  );
  const glyph = under ? "size-[18px]" : "size-3.5";
  const actions = (
    <div
      className={cn(
        "flex shrink-0 items-center",
        under
          ? "-ml-1"
          : "gap-0.5 self-center opacity-0 transition-opacity focus-within:opacity-100 group-hover/message:opacity-100",
        mine && "order-first",
      )}
    >
      <button
        type="button"
        onClick={() => onReply(message)}
        aria-label="Reply"
        title="Reply"
        className={action}
      >
        <ReplyIcon className={glyph} />
      </button>
      {member?.threadId ? (
        <button
          type="button"
          onClick={() => onOpenThread(member.threadId!)}
          aria-label={`Open ${member.name}'s thread`}
          title={`Open ${member.name}'s thread`}
          className={action}
        >
          <Icon name="ExternalLink" className={glyph} />
        </button>
      ) : null}
      {mine || reminder ? null : under && saved ? (
        <LaterTag item={saved} />
      ) : (
        <LaterButton message={message} item={saved} className={action} />
      )}
    </div>
  );
  return (
    <div
      data-message-id={message.id}
      className={cn(
        "group/message flex flex-col",
        mine ? "items-end" : "items-start",
        grouped ? "mt-1" : "mt-4",
      )}
    >
      {labelled && !mine && !grouped ? (
        <button
          type="button"
          onClick={() => member && onOpenProfile(member.id)}
          className="mb-1 flex items-center gap-1.5 rounded-md text-xs text-muted-foreground hover:text-foreground"
        >
          <Avatar member={member} size={16} />
          <span>{member?.name ?? message.author}</span>
        </button>
      ) : null}
      {quoted && !reminder ? (
        <button
          type="button"
          onClick={() => onJump(quoted.id)}
          title="Show the message this replies to"
          className={cn(
            "mb-1 flex max-w-[min(32rem,80%)] items-center gap-1.5 px-1 text-left text-xs text-muted-foreground transition-colors hover:text-foreground",
            mine && "self-end",
          )}
        >
          <ReplyIcon className="size-3 shrink-0" />
          <span className="shrink-0 font-medium">{quotedBy}</span>
          <span className="truncate opacity-80">
            {snippet(quoted.text) || "an attachment"}
          </span>
        </button>
      ) : null}
      {images.length > 0 ? (
        <div
          className={cn(
            "mb-1 flex max-w-[min(30rem,85%)] flex-wrap gap-1.5",
            mine && "justify-end",
          )}
        >
          {images.map((file) => (
            <button
              key={file.path}
              type="button"
              onClick={() => onOpenFile(file.path)}
              className="overflow-hidden rounded-2xl border border-border/60"
              title={file.name}
            >
              <img
                src={`${fileUrl(file.path)}&inline=1`}
                alt={file.name}
                className={cn(
                  "block object-cover",
                  images.length === 1 ? "max-h-72 max-w-full" : "size-32",
                )}
              />
            </button>
          ))}
        </div>
      ) : null}
      {others.length > 0 ? (
        <div className="mb-1 flex w-full max-w-sm flex-col">
          {others.map((file) => (
            <FileCard
              key={file.path}
              path={file.path}
              downloadUrl={fileUrl(file.path)}
              onOpen={() => onOpenFile(file.path)}
            />
          ))}
        </div>
      ) : null}
      <div
        className={cn(
          "flex w-full items-end gap-1",
          mine ? "justify-end" : "justify-start",
        )}
      >
        {reminder ? (
          <Reminder message={message} item={later} onShow={onJump} />
        ) : message.text ? (
          <div
            title={timeOf(message.createdAt)}
            onClickCapture={rich ? openShared : undefined}
            className={cn(
              "min-w-0 break-words rounded-2xl text-[0.9rem] leading-relaxed [overflow-wrap:anywhere]",
              // A ui block takes what's left beside the hover buttons, never more.
              hasBlock ? "max-w-[46rem] flex-1" : "max-w-[min(42rem,85%)]",
              mine
                ? "whitespace-pre-wrap px-3.5 py-2 text-white"
                : "team-markdown bg-muted px-3.5 py-2 text-foreground",
            )}
            style={mine ? { background: accent ?? ROOM_BUBBLE } : undefined}
          >
            {rich ? (
              <>
                {body(shown.main, "")}
                {shown.details ? (
                  <MoreDetails>{body(shown.details, "more-")}</MoreDetails>
                ) : null}
                {/* A chat kept from before buttons existed has none. */}
                {message.choices?.length ? (
                  <Choices
                    choices={message.choices}
                    answer={answer}
                    onChoose={(choice) => onChoose(message, choice)}
                  />
                ) : null}
              </>
            ) : (
              text
            )}
          </div>
        ) : null}
        {under ? null : actions}
      </div>
      {under ? (
        actions
      ) : saved ? (
        <LaterTag item={saved} className="mt-0.5" />
      ) : null}
      {card ? <div className="w-full max-w-sm">{card}</div> : null}
    </div>
  );
}

/** The rest of a short message, folded until you want it. */
function MoreDetails({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Opened at the bottom of the chat, it would unfold out of sight.
    if (open) content.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  return (
    <div data-more>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        className="-mx-1.5 mt-1 inline-flex min-h-7 items-center gap-1 rounded-md px-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-10"
      >
        {open ? "Less" : "More"}
        <Icon
          name="ChevronDown"
          className={cn(
            "size-3.5 transition-transform motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </button>
      {open ? (
        <div
          ref={content}
          id={id}
          className="mt-1 scroll-my-3 border-t border-border/60 pt-2 text-foreground/85"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A message drawn again only when what it shows changes. The chat page redraws
 * on every change in the store (a teammate starting or finishing, any thread in
 * the sidebar, a new message elsewhere); redrawing every row each time cost
 * ~45 ms with a few hundred messages, far more on a phone, and typing waited.
 */
const MessageRow = memo(Message);

const NO_THREADS = new Map<string, PluginSidebarThread>();
const THREAD_LINK = /@thread:(thr_[a-z0-9]+)/gu;
const linkedThreads = new WeakMap<RoomMessage, string[]>();

/** The threads a message shows: its card's and the ones its text links. */
function threadIdsOf(message: RoomMessage): string[] {
  let ids = linkedThreads.get(message);
  if (!ids) {
    ids = message.threadId ? [message.threadId] : [];
    for (const match of message.text.matchAll(THREAD_LINK)) ids.push(match[1]!);
    linkedThreads.set(message, ids);
  }
  return ids;
}

/** What a row draws of a thread: its title and state (ThreadCard, MessageText). */
function threadLook(thread: PluginSidebarThread | undefined): string {
  return thread
    ? [
        thread.displayTitle,
        thread.status,
        thread.indicator,
        thread.queuedWork,
        thread.isUnread,
        thread.hasPendingInteraction,
      ].join("|")
    : "";
}

/** How a message sits among the ones around it. */
interface RowLook {
  grouped: boolean;
  stamped: boolean;
  isNew: boolean;
  afterTeammate: boolean;
  previousId: number | undefined;
}

/** What teammates said to each other between two messages for you: one quiet line, opened on demand. */
function Asides({
  messages,
  open,
  members,
  onToggle,
  children,
}: {
  messages: readonly RoomMessage[];
  open: boolean;
  members: readonly Member[];
  onToggle: (ids: readonly number[], open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    // Opened at the bottom it would unfold out of sight; closed from far down
    // it would leave you somewhere else.
    box.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const who = talkers(messages, members).map((author) => ({
    id: author,
    member: members.find((member) => member.id === author),
  }));
  const said = messages.filter((message) => message.text !== "").length;
  const count = said || messages.length;
  const what = said ? "message" : "job";
  return (
    <div ref={box} data-more className="my-2 scroll-my-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={open ? "Fold what they said" : "Show what they said"}
        onClick={() =>
          onToggle(
            messages.map((message) => message.id),
            !open,
          )
        }
        className={cn(
          "mx-auto flex min-h-7 max-w-full items-center gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-10 pointer-coarse:px-3.5",
          // Always at hand to fold a long run again.
          open && "sticky top-2 z-10 bg-background shadow-sm ring-1 ring-border/60",
        )}
      >
        <span className="flex shrink-0 -space-x-1">
          {who.slice(0, 3).map(({ id: author, member }) => (
            <Avatar key={author} member={member} size={16} />
          ))}
        </span>
        <span className="truncate">
          {namesLine(who.map(({ id: author, member }) => member?.name ?? author))}
        </span>
        <span className="shrink-0 opacity-70">
          {count} {what}
          {count === 1 ? "" : "s"}
        </span>
        <Icon
          name="ChevronDown"
          className={cn(
            "size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </button>
      {open ? (
        <div
          id={id}
          className="mt-2 rounded-2xl border border-border/60 px-3 pb-3 text-foreground/85"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** A chat, with the one reminder menu its messages share. */
export function ChatPage(props: PluginNavPanelProps) {
  return (
    <WithChats>
      <LaterMenus chat={props.subPath}>
        <Chat {...props} />
      </LaterMenus>
    </WithChats>
  );
}

function Chat({ subPath }: PluginNavPanelProps) {
  const {
    messages,
    loaded,
    hasMore,
    older,
    add,
    rpc,
    error,
    members,
    hostId,
    latest,
    projectId,
    read,
    channels,
    later,
  } = useRoom();
  const touch = usePointerCoarse();
  const channel = channelFromSubPath(subPath);
  const agent = members.find((member) => dmChannel(member.id) === channel);
  const group = channels.find((candidate) => candidate.id === channel);
  const groupMembers = group
    ? members.filter((member) => group.members.includes(member.id))
    : [];
  const view = useTeamView(members);

  // Cards whose thread the sidebar doesn't list: ask the server once, and
  // again for all of them after the app was away.
  const [cardInfo, setCardInfo] = useState<Map<string, ThreadCardInfo>>(
    () => new Map(),
  );
  const [cardsAge, setCardsAge] = useState(0);
  const recheckCards = useRef(false);
  useCatchUp(() => {
    recheckCards.current = true;
    setCardsAge((age) => age + 1);
  });
  const missing = useMemo(
    () =>
      [
        ...new Set(
          messages.flatMap((message) =>
            message.threadId && !view.threads.has(message.threadId)
              ? [message.threadId]
              : [],
          ),
        ),
      ]
        .sort()
        .join(","),
    [messages, view.threads],
  );
  useEffect(() => {
    const ids = missing ? missing.split(",") : [];
    const all = recheckCards.current;
    recheckCards.current = false;
    const wanted = (all ? ids : ids.filter((id) => !cardInfo.has(id))).slice(
      0,
      200,
    );
    if (wanted.length === 0) return;
    let alive = true;
    rpc.call("thread_cards", { threadIds: wanted }).then(
      ({ threads }) => {
        if (!alive) return;
        setCardInfo((current) => {
          const next = new Map(current);
          for (const thread of threads) next.set(thread.id, thread);
          return next;
        });
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
    // cardInfo is read to skip known ids, not to refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing, rpc, cardsAge]);
  const navigate = useBbNavigate();
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const openThread = (threadId: string) => navigate.toThread(threadId);
  const panel = experimental_useAppPanel();
  const openProfile = (agentId: string) =>
    panel.openTab({ tab: TEAMMATE_TAB, target: { agentId } });
  const pluginId = experimental_usePluginId();
  const fileUrl = useCallback(
    (path: string) =>
      `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/file?${new URLSearchParams({ path }).toString()}`,
    [pluginId],
  );
  /** Any file a teammate named, in bb's side panel. */
  const openFile = async (path: string, line: number | null = null) => {
    const name = path.split("/").pop() ?? path;
    // The server knows whose "~" it is, and whether the file is still there.
    const found = await rpc.call("shared_file", { path }).catch(() => null);
    if (found && found.kind !== "file") {
      toast.error(
        found.kind === "folder"
          ? `${name} is a folder`
          : `${name} isn't there anymore`,
      );
      return;
    }
    const host = found?.hostId ?? hostId;
    const opened =
      host !== null &&
      navigate.experimental_openFilePreview({
        target: { kind: "host", hostId: host, path: found?.path ?? path },
        location: line === null ? null : { kind: "line", line, column: null },
      });
    if (!opened) toast.error(`Couldn't open ${name}. Try again in a moment.`);
  };
  useEffect(() => {
    if (!hostId) return;
    registerFileOpener((path) =>
      navigate.experimental_openFilePreview({
        target: { kind: "host", hostId, path },
        location: null,
      }),
    );
    return () => registerFileOpener(null);
  }, [hostId, navigate]);

  const inChat = useMemo(
    () => messages.filter((message) => message.channel === channel),
    [messages, channel],
  );
  const responding = agent
    ? agent.busy
      ? [agent]
      : []
    : groupMembers.filter((member) => member.busy);

  // The Team page with no chat picked (the old room) opens the lead's chat.
  const homeId = (members.find((member) => member.isDefault) ?? members[0])
    ?.id;
  useEffect(() => {
    if (channel === ROOM && homeId)
      navigate.toPluginPanel("room", { subPath: subPathFor(dmChannel(homeId)) });
  }, [channel, homeId, navigate]);

  // The sidebar highlights the open chat.
  useEffect(() => {
    setUi({ channel });
    return () => setUi({ channel: null });
  }, [channel]);

  // Tell the server which chat you're looking at, so its messages don't also
  // notify you. Stops when the window is hidden or you leave the chat.
  useEffect(() => {
    const report = () =>
      void rpc
        .call("viewing", { channel, open: !document.hidden })
        .catch(() => undefined);
    report();
    const timer = window.setInterval(
      () => !document.hidden && report(),
      10_000,
    );
    document.addEventListener("visibilitychange", report);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", report);
      void rpc.call("viewing", { channel, open: false }).catch(() => undefined);
    };
  }, [rpc, channel]);

  // An open profile follows you from one direct chat to the next.
  useEffect(() => {
    if (!agent) return;
    const tabs = panel.getTabs();
    const selected = tabs.tabs.find((tab) => tab.key === tabs.selectedKey);
    if (tabs.open && selected?.title === "Teammate")
      panel.openTab({ tab: TEAMMATE_TAB, target: { agentId: agent.id } });
    // Only on switching chats.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent?.id]);

  // Where you'd read up to when you opened this chat: the "NEW" line goes there.
  const readAtOpen = useRef<{ channel: string; id: number | null } | null>(
    null,
  );
  if (readAtOpen.current?.channel !== channel)
    readAtOpen.current = { channel, id: read[channel] ?? null };

  // Reading a chat marks it read, now and as new messages arrive; only while
  // the page is showing, since every device takes the mark.
  const latestId = Math.max(
    latest[channel]?.id ?? 0,
    newestFor(messages, channel),
  );
  const [shown, setShown] = useState(() => !document.hidden);
  useEffect(() => {
    const follow = () => setShown(!document.hidden);
    document.addEventListener("visibilitychange", follow);
    return () => document.removeEventListener("visibilitychange", follow);
  }, []);
  useEffect(() => {
    if (shown) markRead(channel);
  }, [channel, latestId, shown]);

  useEffect(() => {
    pinned.current = true;
  }, [channel]);

  // Talk between teammates stays out of the chat unless you ask for it (the
  // button in the title bar); then it's one line per run, opened on demand. A
  // run also shows when you go to a message in it.
  const { teamTalk } = useUi();
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    if (!teamTalk) setOpened(new Set());
  }, [teamTalk]);
  const items = useMemo(
    () =>
      foldAsides(inChat, opened).filter(
        (item) => item.kind === "message" || item.open || teamTalk,
      ),
    [inChat, opened, teamTalk],
  );
  const toggleAsides = useCallback((ids: readonly number[], open: boolean) => {
    setOpened((current) => {
      const next = new Set(current);
      for (const id of ids) next.delete(id);
      if (open) next.add(ids.at(-1)!);
      return next;
    });
  }, []);

  const rows = useMemo(() => {
    const readUpTo = readAtOpen.current?.id ?? null;
    const firstNew =
      readUpTo === null
        ? undefined
        : inChat.find(
            (message) =>
              message.id > readUpTo &&
              message.author !== "you" &&
              message.author !== "system" &&
              !message.aside,
          )?.id;
    const laidOut = (list: readonly RoomMessage[]) =>
      list.map((message, index): [number, RowLook] => {
        const previous = list[index - 1];
        // WhatsApp-style: a date-and-time line on a new day or after an hour's quiet.
        const stamped =
          !previous ||
          new Date(previous.createdAt).toDateString() !==
            new Date(message.createdAt).toDateString() ||
          message.createdAt - previous.createdAt > STAMP_GAP_MS;
        // One header per run of messages from the same sender; a small system
        // line in between ("Nora asked Max…") doesn't break the run.
        let speaker: RoomMessage | undefined;
        for (let back = index - 1; back >= 0; back -= 1) {
          const earlier = list[back]!;
          if (earlier.author === "system") continue;
          speaker = earlier;
          break;
        }
        const isNew = message.id === firstNew;
        const grouped =
          !stamped &&
          !isNew &&
          speaker !== undefined &&
          speaker.author === message.author &&
          message.author !== "system" &&
          message.createdAt - speaker.createdAt < GROUP_MS;
        // In a direct chat the teammate's own replies need no header, unless
        // they come right after another teammate's message.
        const afterTeammate =
          speaker !== undefined &&
          speaker.author !== "you" &&
          speaker.author !== message.author;
        return [
          message.id,
          { grouped, stamped, isNew, afterTeammate, previousId: previous?.id },
        ];
      });
    // A folded run leaves no trace in how the messages around it look.
    return new Map([
      ...laidOut(inChat.filter((message) => !message.aside)),
      ...items.flatMap((item) =>
        item.kind === "aside" && item.open ? laidOut(item.messages) : [],
      ),
    ]);
  }, [inChat, items]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [rows, responding.length, channel]);

  // Cards and fonts settle after the first paint; follow them down. Opened
  // without a chat, the page has nothing to follow until one is picked.
  const hasChat = Boolean(agent || group || !loaded);
  useEffect(() => {
    const element = scroller.current;
    const content = element?.firstElementChild;
    if (!element || !content) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(content);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasChat]);

  /** Scrolled well up from the latest: show the jump-down button. */
  const [away, setAway] = useState(false);
  useEffect(() => setAway(false), [channel]);

  /** Unfolding a message mustn't pull the chat down past what you opened. */
  const unfollow = (event: ReactMouseEvent) => {
    const target = event.target as Element;
    if (!target.closest("[data-more] > button")) return;
    pinned.current = false;
    setTimeout(() => {
      const element = scroller.current;
      if (!element) return;
      pinned.current =
        element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    }, 100);
  };

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    // Only you scrolling up lets go of the end; a picture loading above it,
    // which makes the chat longer, doesn't.
    if (distance < 80) pinned.current = true;
    else if (element.scrollTop < lastTop.current - 1) pinned.current = false;
    lastTop.current = element.scrollTop;
    setAway(!pinned.current && distance > 320);
    void fill.current();
  };

  // Older messages come in while you're at the top: by scrolling there, or
  // because what's loaded doesn't fill the page (or was all folded away).
  const shownChannel = useRef(channel);
  shownChannel.current = channel;
  const filling = useRef(false);
  const fill = useRef(async () => {});
  fill.current = async () => {
    const element = scroller.current;
    if (!element || filling.current || !hasMore[channel]) return;
    filling.current = true;
    try {
      for (let page = 0; page < 12; page += 1) {
        // A page that isn't showing has no height to fill.
        if (element.clientHeight === 0 || element.scrollTop >= 40) return;
        const fromEnd = element.scrollHeight - element.scrollTop;
        // Mostly folded talk so far: take bigger steps.
        const more = await older(channel, page === 0 ? 60 : 150);
        if (!more || shownChannel.current !== channel) return;
        await new Promise((done) => setTimeout(done, 30));
        element.scrollTop = element.scrollHeight - fromEnd;
      }
    } finally {
      filling.current = false;
      // You went to another chat meanwhile: that one's turn.
      if (shownChannel.current !== channel) void fill.current();
    }
  };
  useEffect(() => {
    if (loaded) void fill.current();
  }, [loaded, channel, rows, hasMore]);

  const attachments = useAttachments(rpc, channel);
  // The message you're replying to is part of the chat's draft.
  const [replyTo, setReplyToState] = useState<RoomMessage | null>(null);
  const setReplyTo = (message: RoomMessage | null) => {
    setReplyToState(message);
    saveDraft(channel, { replyTo: message?.id ?? null });
  };
  const [dropping, setDropping] = useState(false);
  const draftReply = draftFor(channel).replyTo;
  const draftReplyMessage =
    draftReply === null
      ? null
      : (messages.find((message) => message.id === draftReply) ?? null);
  useEffect(() => setReplyToState(draftReplyMessage), [channel, draftReplyMessage]);

  const send = async (text: string, files: Uploaded[] = []) => {
    pinned.current = true;
    add(
      await rpc.call("room_send", {
        channel,
        text,
        attachments: files,
        replyTo: replyTo?.id ?? null,
      }),
    );
    setReplyTo(null);
  };

  /** A tap on a quick answer: a reply to that message, whatever you're writing stays. */
  const choose = async (message: RoomMessage, choice: string) => {
    pinned.current = true;
    try {
      add(
        await rpc.call("room_send", {
          channel: message.channel,
          text: choice,
          attachments: [],
          replyTo: message.id,
          tapped: true,
        }),
      );
      return true;
    } catch {
      toast.error("That didn't send. Try again.");
      return false;
    }
  };
  const answers = useMemo(() => answersIn(inChat), [inChat]);

  const byId = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const tapped = (message: RoomMessage) =>
    byId.get(message.replyTo!)?.choices?.includes(message.text) ?? false;
  const jump = async (messageId: number, atOnce = false) => {
    const find = () =>
      scroller.current?.querySelector(`[data-message-id="${messageId}"]`);
    const far = !find();
    if (far) {
      // Further back than what's loaded: bring it in first.
      if (!(await reachMessage(channel, messageId))) {
        toast("That message isn't in this chat anymore.");
        return;
      }
      await new Promise((done) => setTimeout(done, 30));
    }
    if (!find()) {
      // Folded with what teammates said to each other.
      toggleAsides([messageId], true);
      await new Promise((done) => setTimeout(done, 30));
    }
    // Or the chat would go on following its latest message, back down.
    if (far || atOnce) pinned.current = false;
    const element = find();
    element?.scrollIntoView({
      behavior: far || atOnce ? "auto" : "smooth",
      block: "center",
    });
    element?.animate?.(
      [
        {
          backgroundColor:
            "color-mix(in srgb, var(--primary) 12%, transparent)",
        },
        { backgroundColor: "transparent" },
      ],
      { duration: 1200 },
    );
  };

  // Opened from the Reminders page: go to the message it's about.
  const { showMessage } = useUi();
  const ready = loaded && messages.length > 0;
  useEffect(() => {
    if (!ready || showMessage?.channel !== channel) return;
    // Once the chat has settled at its end, or it would scroll back down.
    const timer = setTimeout(() => {
      setUi({ showMessage: null });
      void act.current.jump(showMessage.id, true);
    }, 120);
    return () => clearTimeout(timer);
  }, [ready, showMessage, channel]);

  // What the rows get stays the same from one redraw to the next unless what
  // they show changed, so MessageRow can skip them: the same functions every
  // time, teammates' looks without their busy flags and queues, and only the
  // threads a message shows.
  const act = useRef({ openFile, openThread, openProfile, setReplyTo, jump, choose });
  act.current = { openFile, openThread, openProfile, setReplyTo, jump, choose };
  const rowActions = useMemo(
    () => ({
      onOpenFile: (path: string, line?: number | null) =>
        void act.current.openFile(path, line),
      onChoose: (message: RoomMessage, choice: string) =>
        act.current.choose(message, choice),
      onOpenThread: (threadId: string) => act.current.openThread(threadId),
      onOpenProfile: (agentId: string) => act.current.openProfile(agentId),
      onReply: (message: RoomMessage) => act.current.setReplyTo(message),
      onJump: (messageId: number) => void act.current.jump(messageId),
    }),
    [],
  );
  const saved = useMemo(
    () => ({
      byMessage: new Map(later.map((item) => [item.messageId, item])),
      byId: new Map(later.map((item) => [item.id, item])),
    }),
    [later],
  );
  const looksKey = members
    .map((member) =>
      [
        member.id,
        member.name,
        member.color,
        member.shape ?? "",
        member.eyes ?? "",
        member.threadId ?? "",
      ].join("|"),
    )
    .join("\n");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const memberLooks = useMemo(() => members, [looksKey]);
  const rowThreads = useRef(
    new Map<number, { look: string; threads: Map<string, PluginSidebarThread> }>(),
  );
  const threadsOf = (message: RoomMessage) => {
    const ids = threadIdsOf(message);
    if (ids.length === 0) return NO_THREADS;
    const look = ids
      .map((id) => `${id}:${threadLook(view.threads.get(id))}`)
      .join(",");
    const kept = rowThreads.current.get(message.id);
    if (kept?.look === look) return kept.threads;
    const threads = new Map<string, PluginSidebarThread>();
    for (const id of ids) {
      const thread = view.threads.get(id);
      if (thread) threads.set(id, thread);
    }
    rowThreads.current.set(message.id, { look, threads });
    return threads;
  };

  // The call runs app-wide (call.ts); this chat shows it full screen when it's ours.
  const callState = useCall();
  const callVoice = useCallVoice();
  const showCall =
    callState.channel === channel && !callState.minimized && callVoice !== null;

  if (!agent && !group && loaded) {
    const home = members.find((member) => member.isDefault) ?? members[0];
    return (
      <div className="grid h-full place-items-center text-sm text-muted-foreground">
        <div className="text-center">
          {channel === ROOM
            ? "Pick a chat."
            : channel.startsWith("ch:")
              ? "This channel was deleted."
              : "That teammate isn't on the team anymore."}
          {home ? (
            <button
              type="button"
              className="ml-1 underline"
              onClick={() =>
                navigate.toPluginPanel("room", {
                  subPath: subPathFor(dmChannel(home.id)),
                })
              }
            >
              Open {home.name}'s chat
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const lead =
    groupMembers.find((member) => member.isDefault) ?? groupMembers[0];

  const row = (
    message: RoomMessage,
    { afterFold = false, inFold = false } = {},
  ) => {
    const { grouped, stamped, isNew, afterTeammate, previousId } = rows.get(
      message.id,
    )!;
    return (
      <div key={message.id}>
        {isNew ? (
          <div className="my-4 flex items-center gap-3 text-[11px] font-semibold tracking-wide text-sky-500">
            <span className="h-px flex-1 bg-sky-500/40" />
            NEW
            <span className="h-px flex-1 bg-sky-500/40" />
          </div>
        ) : null}
        {stamped ? (
          <div className="my-4 text-center text-[11px] text-muted-foreground">
            {stampOf(message.createdAt)}
          </div>
        ) : null}
        <MessageRow
          message={message}
          grouped={grouped && !afterFold}
          labelled={
            !agent || message.author !== agent.id || afterTeammate || inFold
          }
          accent={agent?.color ?? null}
          projectId={projectId}
          fileUrl={fileUrl}
          threads={threadsOf(message)}
          info={message.threadId ? cardInfo.get(message.threadId) : undefined}
          members={memberLooks}
          quoted={
            // A tap right under its question needs no quote.
            message.replyTo !== null &&
            !(previousId === message.replyTo && tapped(message))
              ? byId.get(message.replyTo)
              : undefined
          }
          answer={answers.get(message.id)}
          later={
            message.laterId
              ? saved.byId.get(message.laterId)
              : saved.byMessage.get(message.id)
          }
          touch={touch}
          {...rowActions}
        />
      </div>
    );
  };

  return (
    <div
      className="relative flex h-full min-h-0 flex-1"
      onDragOver={(event) => {
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDropping(false);
      }}
      onDrop={(event) => {
        const files = filesFrom(event.dataTransfer);
        setDropping(false);
        if (files.length === 0) return;
        event.preventDefault();
        attachments.add(files);
      }}
    >
      {dropping ? (
        <div className="pointer-events-none absolute inset-3 z-30 grid place-items-center rounded-3xl border-2 border-dashed border-primary/50 bg-background/80 backdrop-blur-sm">
          <div className="text-center">
            <Icon
              name="Plus"
              className="mx-auto size-6 text-muted-foreground"
            />
            <div className="mt-2 text-sm font-medium">Drop to attach</div>
            <div className="text-xs text-muted-foreground">
              Images and files, up to 20 MB each
            </div>
          </div>
        </div>
      ) : null}
      <TeamKeyframes />
      {showCall ? (
        <LiveVoice
          voice={callVoice}
          onMinimize={() => call.minimize(true)}
          agent={agent}
          members={members}
          messages={messages}
          channel={channel}
        />
      ) : null}
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scroller}
            onScroll={onScroll}
            onClickCapture={unfollow}
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4"
          >
            <div className="mx-auto flex min-h-full w-full max-w-[54rem] flex-col justify-end pb-3">
              {!loaded ? (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  {error ?? "Loading…"}
                </div>
              ) : items.length === 0 ? (
                <div className="mx-auto max-w-sm py-16 text-center text-sm text-muted-foreground">
                  {agent ? (
                    <>
                      <div className="mb-3 flex justify-center">
                        <Avatar member={agent} size={56} />
                      </div>
                      <div className="font-medium text-foreground">
                        {agent.name}
                      </div>
                      <div>{agent.role}</div>
                      <div className="mt-5 flex flex-wrap justify-center gap-2">
                        {FIRST_WORDS.map((text) => (
                          <button
                            key={text}
                            type="button"
                            onClick={() => void send(text)}
                            className="rounded-full border border-border bg-background px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-muted pointer-coarse:py-2.5"
                          >
                            {text}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="mb-3 flex justify-center -space-x-2">
                        {groupMembers.map((member) => (
                          <Avatar key={member.id} member={member} size={40} />
                        ))}
                      </div>
                      <div className="font-medium text-foreground">
                        #{group?.name}
                      </div>
                      {lead
                        ? `${lead.name} answers unless you @mention someone. They only talk here when you do.`
                        : ""}
                    </>
                  )}
                </div>
              ) : (
                items.map((item, index) =>
                  item.kind === "message" ? (
                    row(item.message, {
                      afterFold: items[index - 1]?.kind === "aside",
                    })
                  ) : (
                    <Asides
                      key={`asides-${item.messages[0]!.id}`}
                      messages={item.messages}
                      open={item.open}
                      members={memberLooks}
                      onToggle={toggleAsides}
                    >
                      {item.open
                        ? item.messages.map((message) =>
                            row(message, { inFold: true }),
                          )
                        : null}
                    </Asides>
                  ),
                )
              )}
              {responding.map((member) => (
                <ActivityLine
                  key={member.id}
                  member={member}
                  rpc={rpc}
                  showName={!agent}
                  onOpenThread={openThread}
                />
              ))}
              {error && loaded ? (
                <div className="mt-2 text-xs text-destructive">{error}</div>
              ) : null}
            </div>
          </div>
          {away ? (
            <button
              type="button"
              onClick={() => {
                const element = scroller.current;
                pinned.current = true;
                element?.scrollTo({
                  top: element.scrollHeight,
                  behavior: "smooth",
                });
              }}
              aria-label="Jump to the latest messages"
              title="Jump to the latest messages"
              className="absolute bottom-3 left-1/2 z-10 grid size-9 -translate-x-1/2 place-items-center rounded-full border border-border/70 bg-background/95 text-muted-foreground shadow-md backdrop-blur transition-[color,transform] duration-150 hover:text-foreground active:scale-95"
              style={{ animation: "team-pop 140ms ease-out" }}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
                className="size-4"
              >
                <path d="M8 3v10M3.5 8.5 8 13l4.5-4.5" />
              </svg>
            </button>
          ) : null}
        </div>

        <Composer
          key={channel}
          channel={channel}
          rpc={rpc}
          members={members}
          accent={agent?.color ?? ROOM_BUBBLE}
          scope={group?.members}
          agent={agent}
          voiceReady={callState.ready}
          onLive={() => call.start(channel)}
          onOpenThread={openThread}
          onShowMessage={rowActions.onJump}
          placeholder={agent ? `Ask ${agent.name}` : `Message #${group?.name ?? ""}`}
          onSend={send}
          attachments={attachments}
          replyTo={
            replyTo
              ? {
                  author:
                    replyTo.author === "you"
                      ? "yourself"
                      : (members.find((member) => member.id === replyTo.author)
                          ?.name ?? replyTo.author),
                  text: replyTo.text.replace(/\s+/gu, " ").slice(0, 140),
                }
              : null
          }
          onCancelReply={() => setReplyTo(null)}
        />
      </div>
    </div>
  );
}
