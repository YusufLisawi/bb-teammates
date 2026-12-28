// Messages you put off to handle later: the clock on a teammate's message, the
// menu that says when they remind you, the reminder with its buttons, and the
// list above the message box. The server reminds you (src/server/later.ts);
// this shows it and changes it.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { Icon } from "@/components/ui/icon";
import { isLastInputKeyboard } from "@/components/ui/overlay-trigger";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { Later, RoomMessage } from "../contract.js";
import { finishLater, saveForLater, useRoomSnapshot } from "./data.js";
import { LaterIcon } from "./glyphs.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// ---- When ----------------------------------------------------------------------

function daysFromToday(at: number): number {
  const start = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  return Math.round((start(at) - start(Date.now())) / (24 * HOUR));
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** "at 5:30 PM", "tomorrow at 9:00 AM", "Thu at 9:00 AM", "4 Jan at 9:00 AM". */
function when(at: number): string {
  const days = daysFromToday(at);
  if (days === 0) return `at ${clock(at)}`;
  if (days === 1) return `tomorrow at ${clock(at)}`;
  const date = new Date(at);
  const day =
    days > 1 && days < 7
      ? date.toLocaleDateString([], { weekday: "short" })
      : date.toLocaleDateString([], { day: "numeric", month: "short" });
  return `${day} at ${clock(at)}`;
}

function choices(now: number): { label: string; at: number }[] {
  const morning = new Date(now);
  // In the small hours the next morning is still today's.
  const today = morning.getHours() < 6;
  if (!today) morning.setDate(morning.getDate() + 1);
  morning.setHours(9, 0, 0, 0);
  return [
    { label: "In 30 minutes", at: now + 30 * MINUTE },
    { label: "In 1 hour", at: now + HOUR },
    { label: "In 3 hours", at: now + 3 * HOUR },
    {
      label: today ? "This morning" : "Tomorrow morning",
      at: morning.getTime(),
    },
  ];
}

/** A time as a date-and-time field takes it: local, to the minute. */
function fieldValue(at: number): string {
  const local = new Date(at - new Date(at).getTimezoneOffset() * MINUTE);
  return local.toISOString().slice(0, 16);
}

// ---- Doing it ------------------------------------------------------------------

const failed = (error: unknown) =>
  void toast.error(error instanceof Error ? error.message : String(error));

const remindAt = (messageId: number, at: number) =>
  void saveForLater(messageId, at).catch(failed);

const undo = (item: Later) => void finishLater(item, false).catch(failed);

/** Done from a place it disappears from: an Undo stays a moment. */
function finish(item: Later): void {
  finishLater(item, true).then(
    () =>
      toast("Done, no more reminders.", {
        action: { label: "Undo", onClick: () => undo(item) },
      }),
    failed,
  );
}

// ---- The menu --------------------------------------------------------------------
// One per chat page, opened from any clock in it, so a long chat isn't full of
// menus nobody opened.

interface OpenMenu {
  messageId: number;
  anchor: HTMLElement;
  /** Opened by saving it just now. */
  fresh: boolean;
  openedAt: number;
}

type OpenFrom = (
  messageId: number,
  anchor: HTMLElement,
  item: Later | undefined,
) => void;

const MenuContext = createContext<OpenFrom>(() => undefined);

/** Around a chat page: its clocks all open the one menu drawn here. */
export function LaterMenus({
  chat,
  children,
}: {
  /** Another chat closes it. */
  chat: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const closed = useRef<{ anchor: HTMLElement; at: number } | null>(null);
  const openFrom = useCallback<OpenFrom>((messageId, anchor, item) => {
    // The click that just closed it, on the clock it hangs from, isn't one to open it.
    const last = closed.current;
    if (last?.anchor === anchor && performance.now() - last.at < 300) return;
    const fresh = !item || item.doneAt !== null;
    // Saved for an hour from now at once; the menu offers other times.
    if (fresh) remindAt(messageId, Date.now() + HOUR);
    setOpen({ messageId, anchor, fresh, openedAt: performance.now() });
  }, []);
  const close = useCallback(() => {
    setOpen((now) => {
      if (now) closed.current = { anchor: now.anchor, at: performance.now() };
      return null;
    });
  }, []);
  useEffect(() => setOpen(null), [chat]);
  return (
    <MenuContext.Provider value={openFrom}>
      {children}
      <LaterMenu open={open} onClose={close} />
    </MenuContext.Provider>
  );
}

/** When the reminder comes, and other times to pick. */
function LaterMenu({
  open,
  onClose,
}: {
  open: OpenMenu | null;
  onClose: () => void;
}) {
  const { later, members } = useRoomSnapshot();
  const item = later.find(
    (candidate) =>
      candidate.messageId === open?.messageId && candidate.doneAt === null,
  );
  // Not saved after all, or finished elsewhere: nothing to pick a time for.
  const gone = open !== null && item === undefined;
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  // Kept while the menu closes, so it doesn't empty or jump on its way out.
  const last = useRef<(OpenMenu & { item: Later }) | null>(null);
  if (open && item) last.current = { ...open, item };
  const shown = last.current;
  const body = useRef<HTMLDivElement>(null);
  const anchor = shown?.anchor;
  const virtualRef = useMemo(() => {
    let rect = new DOMRect();
    return {
      current: {
        contextElement: anchor,
        getBoundingClientRect: () => {
          // A clock that went away (its message changed) leaves the menu in place.
          if (anchor?.isConnected) rect = anchor.getBoundingClientRect();
          return rect;
        },
      },
    };
  }, [anchor]);
  const name = members.find((member) => member.id === shown?.item.agentId)?.name;

  return (
    <Popover
      open={open !== null && !gone}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <PopoverAnchor virtualRef={virtualRef} />
      <PopoverContent
        align="start"
        side="bottom"
        collisionPadding={12}
        mobileTitle="Handle later"
        className="w-72 rounded-xl p-1.5 max-md:w-auto max-md:px-3 max-md:pb-5"
        onOpenAutoFocus={(event) => {
          // Not on "In 30 minutes": Enter would change what you just saved.
          event.preventDefault();
          body.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (isLastInputKeyboard()) anchor?.focus({ preventScroll: true });
        }}
      >
        <div ref={body} tabIndex={-1} className="outline-none">
          {shown ? (
            <MenuBody
              key={shown.openedAt}
              item={shown.item}
              fresh={shown.fresh}
              name={name ?? "Your teammate"}
              onClose={onClose}
            />
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const MENU_ROW =
  "flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none pointer-coarse:min-h-11 pointer-coarse:text-sm";

function MenuBody({
  item,
  fresh,
  name,
  onClose,
}: {
  item: Later;
  fresh: boolean;
  name: string;
  onClose: () => void;
}) {
  const [now] = useState(() => Date.now());
  const [picking, setPicking] = useState(false);
  const [value, setValue] = useState(() =>
    fieldValue(Math.max(item.dueAt, now + HOUR)),
  );
  const picked = new Date(value).getTime();
  const pick = (at: number) => {
    remindAt(item.messageId, at);
    onClose();
  };
  return (
    <>
      <div className="px-2.5 pb-2 pt-1.5">
        <div className="flex items-center gap-1.5 text-[13px] font-medium">
          <LaterIcon
            className={cn(
              "size-3.5",
              item.reminded > 0
                ? "text-amber-600 dark:text-amber-500"
                : "text-muted-foreground",
            )}
          />
          {item.reminded > 0 ? "Waiting for you" : "Saved for later"}
        </div>
        <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          {name} reminds you {item.reminded > 0 ? "again " : ""}
          {when(item.dueAt)}, then every{" "}
          {item.everyMinutes === 60 ? "hour" : `${item.everyMinutes} minutes`}{" "}
          until it's done.
        </div>
      </div>
      {choices(now).map(({ label, at }) => {
        const current =
          item.reminded === 0 && Math.abs(item.dueAt - at) < MINUTE;
        return (
          <button
            key={label}
            type="button"
            aria-pressed={current}
            onClick={() => (current ? onClose() : pick(at))}
            className={MENU_ROW}
          >
            <span className="flex-1">{label}</span>
            <span className="text-xs tabular-nums text-muted-foreground">
              {clock(at)}
            </span>
            <Icon
              name="Check"
              className={cn("size-3.5", !current && "invisible")}
            />
          </button>
        );
      })}
      {picking ? (
        <form
          className="flex items-center gap-1.5 px-1 py-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (picked > Date.now()) pick(picked);
          }}
        >
          <input
            autoFocus
            type="datetime-local"
            aria-label="Date and time"
            value={value}
            min={fieldValue(now)}
            onChange={(event) => setValue(event.target.value)}
            className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-transparent px-2 text-[13px] outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:text-base"
          />
          <button
            type="submit"
            disabled={!(picked > now)}
            className="h-9 shrink-0 rounded-lg bg-foreground px-3 text-xs font-medium text-background hover:bg-foreground/90 disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:px-4 pointer-coarse:text-sm"
          >
            Set
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setPicking(true)}
          className={MENU_ROW}
        >
          Pick a date and time…
        </button>
      )}
      <div className="mx-1 my-1 h-px bg-border/70" />
      <button
        type="button"
        onClick={() => {
          onClose();
          if (fresh) void finishLater(item, true).catch(failed);
          else finish(item);
        }}
        className={MENU_ROW}
      >
        {fresh ? (
          <>
            <Icon name="X" className="size-3.5 text-muted-foreground" />
            Don't remind me
          </>
        ) : (
          <>
            <Icon name="Check" className="size-3.5 text-muted-foreground" />
            It's done
          </>
        )}
      </button>
    </>
  );
}

// ---- On a message -----------------------------------------------------------------

/** The clock beside Reply: saves the message for later and opens the menu. */
export function LaterButton({
  message,
  item,
  className,
}: {
  message: RoomMessage;
  item: Later | undefined;
  className: string;
}) {
  const openMenu = useContext(MenuContext);
  const saved = item !== undefined && item.doneAt === null;
  const label = saved ? "Change the reminder" : "Handle later";
  return (
    <button
      type="button"
      aria-label={label}
      aria-haspopup="dialog"
      title={saved ? label : "Handle later: you get a reminder in an hour"}
      onClick={(event) => openMenu(message.id, event.currentTarget, item)}
      className={className}
    >
      <LaterIcon className="size-3.5 pointer-coarse:size-[18px]" />
    </button>
  );
}

/** Under a saved message: when its reminder comes. Opens the menu. */
export function LaterTag({
  item,
  className,
}: {
  item: Later;
  className?: string;
}) {
  const openMenu = useContext(MenuContext);
  const waiting = item.reminded > 0;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      title="Change the reminder, or mark it done"
      onClick={(event) => openMenu(item.messageId, event.currentTarget, item)}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-full px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:h-9 pointer-coarse:px-2.5",
        className,
      )}
      style={{ animation: "team-pop 140ms ease-out" }}
    >
      <LaterIcon
        className={cn(
          "size-3.5 shrink-0",
          waiting && "text-amber-600 dark:text-amber-500",
        )}
      />
      {waiting ? "Waiting for you" : `Reminds you ${when(item.dueAt)}`}
    </button>
  );
}

// ---- The reminder in the chat -----------------------------------------------------

const REMINDER_BUTTON =
  "h-8 rounded-lg px-3 text-xs font-medium pointer-coarse:h-10 pointer-coarse:px-3.5 pointer-coarse:text-[13px]";
const SECONDARY = "border border-input hover:bg-state-hover";

/**
 * A teammate's reminder. While it waits for you: what it's about, and buttons
 * to finish it or put it off again. After that, one quiet line.
 */
export function Reminder({
  message,
  item,
  onShow,
}: {
  message: RoomMessage;
  item: Later | undefined;
  /** Goes to the message it's about. */
  onShow: (messageId: number) => void;
}) {
  const openMenu = useContext(MenuContext);
  const about =
    item?.text ??
    message.text.replace(/^(?:Reminder|Still on your list): /u, "");
  const messageId = item?.messageId ?? message.replyTo;
  const show = () => messageId !== null && onShow(messageId);

  if (!item || item.doneAt !== null || item.reminded === 0) {
    const done = item !== undefined && item.doneAt !== null;
    return (
      <div className="flex max-w-[min(42rem,100%)] items-center gap-2 rounded-2xl bg-muted py-1.5 pl-3.5 pr-1.5 text-[13px] text-muted-foreground">
        {done ? (
          <Icon
            name="Check"
            className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-500"
          />
        ) : (
          <LaterIcon className="size-3.5 shrink-0" />
        )}
        <span className="shrink-0 font-medium">
          {done
            ? "Done"
            : item
              ? `Reminds you ${when(item.dueAt)}`
              : "Reminder"}
        </span>
        <button
          type="button"
          onClick={show}
          title="Show the message"
          className="min-w-0 truncate py-1 text-left hover:text-foreground"
        >
          {about}
        </button>
        {item ? (
          <button
            type="button"
            aria-haspopup={done ? undefined : "dialog"}
            onClick={(event) =>
              done
                ? undo(item)
                : openMenu(item.messageId, event.currentTarget, item)
            }
            className="ml-auto h-7 shrink-0 rounded-full px-2.5 text-xs font-medium text-foreground hover:bg-accent pointer-coarse:h-9"
          >
            {done ? "Undo" : "Change"}
          </button>
        ) : (
          <span className="w-2 shrink-0" />
        )}
      </div>
    );
  }

  return (
    <section
      aria-label="Reminder"
      className="my-1 w-full max-w-[30rem] rounded-2xl border border-border bg-card px-3.5 pb-3 pt-2.5 text-card-foreground shadow-sm"
    >
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <LaterIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-500" />
        <span className="font-medium text-foreground">Reminder</span>
        <span className="min-w-0 truncate">
          · next one {when(item.dueAt)}
        </span>
        <button
          type="button"
          onClick={show}
          aria-label="Show message"
          className="-mr-1.5 ml-auto h-6 shrink-0 rounded-md px-1.5 font-medium hover:bg-state-hover hover:text-foreground pointer-coarse:h-9"
        >
          Show<span className="max-md:hidden"> message</span>
        </button>
      </div>
      <div className="mt-1 line-clamp-4 break-words text-[0.9rem] leading-relaxed [overflow-wrap:anywhere]">
        {about}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => void finishLater(item, true).catch(failed)}
          className={cn(
            REMINDER_BUTTON,
            "bg-foreground text-background hover:bg-foreground/90",
          )}
        >
          Done
        </button>
        <button
          type="button"
          aria-label="Remind me in 30 minutes"
          onClick={() => remindAt(item.messageId, Date.now() + 30 * MINUTE)}
          className={cn(REMINDER_BUTTON, SECONDARY)}
        >
          30 min
        </button>
        <button
          type="button"
          aria-label="Remind me in 1 hour"
          onClick={() => remindAt(item.messageId, Date.now() + HOUR)}
          className={cn(REMINDER_BUTTON, SECONDARY)}
        >
          1 hour
        </button>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={(event) =>
            openMenu(item.messageId, event.currentTarget, item)
          }
          className={cn(REMINDER_BUTTON, SECONDARY)}
        >
          Other…
        </button>
      </div>
    </section>
  );
}

/** One saved message in a list: show it, another time, done. */
export function LaterRow({
  item,
  onShow,
  lead,
  owner,
  className,
}: {
  item: Later;
  onShow: (messageId: number) => void;
  /** On a page that shows every chat: whose message it is. */
  lead?: ReactNode;
  owner?: string;
  className?: string;
}) {
  const openMenu = useContext(MenuContext);
  const action =
    "grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-10";
  return (
    <li
      className={cn(
        "flex items-center gap-1 rounded-xl pr-1 hover:bg-state-hover",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => onShow(item.messageId)}
        title="Show the message"
        className="flex min-w-0 flex-1 items-start gap-3 px-2.5 py-1.5 text-left"
      >
        {lead}
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-[13px] leading-snug">
            {item.text}
          </span>
          <span
            className={cn(
              "mt-0.5 block text-xs",
              item.reminded > 0
                ? "text-amber-600 dark:text-amber-400"
                : "text-muted-foreground",
            )}
          >
            {owner ? `${owner} · ` : ""}
            {item.reminded > 0
              ? `Waiting · again ${when(item.dueAt)}`
              : `Reminds you ${when(item.dueAt)}`}
          </span>
        </span>
      </button>
      <button
        type="button"
        aria-label={`Change the reminder for "${item.text}"`}
        aria-haspopup="dialog"
        title="Another time"
        onClick={(event) => openMenu(item.messageId, event.currentTarget, item)}
        className={action}
      >
        <LaterIcon className="size-4" />
      </button>
      <button
        type="button"
        aria-label={`Done: "${item.text}"`}
        title="Done"
        onClick={() => finish(item)}
        className={action}
      >
        <Icon name="Check" className="size-4" />
      </button>
    </li>
  );
}

// ---- The list above the message box -------------------------------------------------

/** What you saved in this chat: one quiet line, open it for the list. */
export function LaterDock({
  channel,
  onShow,
}: {
  channel: string;
  onShow: (messageId: number) => void;
}) {
  const { later } = useRoomSnapshot();
  const [open, setOpen] = useState(false);
  const items = useMemo(
    () =>
      later
        .filter((item) => item.channel === channel && item.doneAt === null)
        // What waits for you first, then what comes next.
        .sort(
          (a, b) =>
            Number(b.reminded > 0) - Number(a.reminded > 0) ||
            a.dueAt - b.dueAt,
        ),
    [later, channel],
  );
  const none = items.length === 0;
  // All handled: the next one you save doesn't open the list again.
  useEffect(() => {
    if (none) setOpen(false);
  }, [none]);
  if (none) return null;
  const waiting = items.filter((item) => item.reminded > 0).length;
  const rest = items.length - waiting;
  const next = items.find((item) => item.reminded === 0);
  const summary = [
    waiting ? `${waiting} waiting for you` : null,
    rest ? `${rest} saved for later` : null,
    !waiting && next ? `next ${when(next.dueAt)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="mb-1.5 flex flex-col items-start px-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex h-7 max-w-full items-center gap-1.5 rounded-full bg-muted/60 pl-2.5 pr-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground pointer-coarse:h-9 pointer-coarse:pl-3"
      >
        <LaterIcon
          className={cn(
            "size-3.5 shrink-0",
            waiting > 0 && "text-amber-600 dark:text-amber-500",
          )}
        />
        <span className={cn("truncate", waiting > 0 && "text-foreground")}>
          {summary}
        </span>
        <Icon
          name="ChevronDown"
          className={cn(
            "size-3.5 shrink-0 transition-transform",
            !open && "rotate-180",
          )}
        />
      </button>
      {open ? (
        <ul
          aria-label="Saved for later"
          className="order-first mb-1.5 max-h-72 w-full overflow-y-auto overscroll-contain rounded-2xl border border-border bg-card p-1.5 text-card-foreground shadow-sm"
          style={{ animation: "team-pop 160ms ease-out" }}
        >
          {items.map((item) => (
            <LaterRow key={item.id} item={item} onShow={onShow} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
