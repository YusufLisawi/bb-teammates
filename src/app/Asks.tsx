// What a teammate's thread is waiting on you for, answered from the chat: the
// provider's question form (choices, "Other…", a note), an approval, or a
// pointer to a form only the thread can show. It sits above the composer the
// way bb's own form sits in a thread's composer, and goes away once answered,
// here or in the thread.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Ask, Member } from "../contract.js";
import { Avatar } from "./bits.js";
import { useRoomSnapshot, useTeamRpc } from "./data.js";

type Question = Ask["questions"][number];
type Decision = NonNullable<Ask["approval"]>["decisions"][number];

/** One question's answer while you're choosing. */
interface Draft {
  selected: string[];
  /** "Other…" is picked: the text is the answer. */
  other: boolean;
  /** A note goes with the picked choice. */
  noting: boolean;
  text: string;
}

const EMPTY: Draft = { selected: [], other: false, noting: false, text: "" };

function answered(question: Question, draft: Draft): boolean {
  return draft.selected.length > 0 || (draft.other && draft.text.trim() !== "");
}

function ready(question: Question, draft: Draft): boolean {
  if (draft.other && draft.text.trim() === "") return false;
  return !question.required || answered(question, draft);
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** The asks for this chat, above the composer. */
export function AskDock({
  channel,
  members,
  onOpenThread,
}: {
  channel: string;
  members: readonly Member[];
  onOpenThread: (threadId: string) => void;
}) {
  const { asks } = useRoomSnapshot();
  // Answered here: gone at once, before the server's word arrives.
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set());
  const mine = useMemo(
    () => asks.filter((ask) => ask.channel === channel && !done.has(ask.id)),
    [asks, channel, done],
  );
  if (mine.length === 0) return null;
  return (
    <div className="mb-2 flex flex-col gap-2">
      {mine.map((ask, index) => (
        <AskCard
          key={ask.id}
          ask={ask}
          member={members.find((member) => member.id === ask.agentId)}
          startOpen={index === 0}
          onOpenThread={onOpenThread}
          onDone={() => setDone((current) => new Set(current).add(ask.id))}
        />
      ))}
    </div>
  );
}

function AskCard({
  ask,
  member,
  startOpen,
  onOpenThread,
  onDone,
}: {
  ask: Ask;
  member: Member | undefined;
  startOpen: boolean;
  onOpenThread: (threadId: string) => void;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const name = member?.name ?? ask.agentId;
  const count = ask.questions.length;
  // Open, the card itself shows who asks and what: the header needn't too.
  const summary =
    ask.kind === "question"
      ? open
        ? count > 1
          ? `${count} questions for you`
          : "A question for you"
        : count > 1
          ? `${name} has ${count} questions for you`
          : `${name}: ${ask.questions[0]!.prompt}`
      : ask.kind === "approval"
        ? open
          ? "Waiting for your approval"
          : `${name} is waiting for your approval: ${ask.approval?.title ?? ""}`
        : `${name} is waiting on “${ask.formTitle ?? "a form"}” in the thread`;
  const by = [
    `Asked by ${name}`,
    ask.work ? `in “${ask.work}”` : null,
    ask.provider ? `· ${ask.provider}` : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section
      aria-label={`${name} is waiting for you`}
      className="overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-sm"
      style={{ animation: "team-pop 160ms ease-out" }}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left hover:bg-state-hover"
      >
        <span className="relative mt-1.5 flex size-2 shrink-0">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-amber-500/50" />
          <span className="relative inline-flex size-2 rounded-full bg-amber-500" />
        </span>
        <span className="line-clamp-2 min-w-0 flex-1 text-[13px] font-medium leading-snug">
          {summary.replace(/\s+/gu, " ")}
        </span>
        <Icon
          name="ChevronDown"
          className={cn(
            "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open ? (
        <div className="border-t border-border/70 px-3.5 pb-3 pt-2.5">
          <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            {member ? <Avatar member={member} size={16} /> : null}
            <span className="min-w-0 truncate">{by}</span>
            <button
              type="button"
              onClick={() => onOpenThread(ask.threadId)}
              className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-state-hover hover:text-foreground"
            >
              Open thread
              <Icon name="ExternalLink" className="size-3" />
            </button>
          </div>
          <div className="max-h-[min(55vh,32rem)] overflow-y-auto overscroll-contain">
            {ask.kind === "question" ? (
              <QuestionForm ask={ask} name={name} onDone={onDone} />
            ) : ask.kind === "approval" && ask.approval ? (
              <ApprovalForm ask={ask} onDone={onDone} />
            ) : (
              <div className="flex items-center justify-between gap-3 text-[13px]">
                <span className="text-muted-foreground">
                  This one is answered in the thread itself.
                </span>
                <button
                  type="button"
                  onClick={() => onOpenThread(ask.threadId)}
                  className="h-8 shrink-0 rounded-lg bg-foreground px-3 text-xs font-medium text-background hover:bg-foreground/90"
                >
                  Open thread
                </button>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function QuestionForm({
  ask,
  name,
  onDone,
}: {
  ask: Ask;
  name: string;
  onDone: () => void;
}) {
  const rpc = useTeamRpc();
  const questions = ask.questions;
  const [step, setStep] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [sending, setSending] = useState<"answer" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const question = questions[step]!;
  const draft = drafts[question.id] ?? EMPTY;
  const last = step === questions.length - 1;
  const text = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const shownStep = useRef(step);
  const writing = draft.other || draft.noting;

  useEffect(() => {
    if (writing) text.current?.focus();
  }, [writing, question.id]);

  // Another question can take the focused choice away with it: keep the
  // keyboard in the form so 1–9 and Enter go on working.
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    const box = form.current;
    if (box && !box.contains(document.activeElement)) box.focus({ preventScroll: true });
  }, [step]);

  // "Stop …?" doesn't wait forever for its second press (a tap never blurs it).
  useEffect(() => {
    if (!sure) return;
    const timer = setTimeout(() => setSure(false), 6_000);
    return () => clearTimeout(timer);
  }, [sure]);

  const update = (patch: Partial<Draft>) => {
    setError(null);
    setDrafts((current) => ({
      ...current,
      [question.id]: { ...(current[question.id] ?? EMPTY), ...patch },
    }));
  };

  const choose = (value: string) => {
    if (question.multiSelect) {
      const selected = draft.selected.includes(value)
        ? draft.selected.filter((item) => item !== value)
        : [...draft.selected, value];
      update({ selected });
    } else {
      update({ selected: [value], other: false });
    }
  };

  const chooseOther = () => {
    if (question.multiSelect) update({ other: !draft.other, noting: false });
    else update({ selected: [], other: true, noting: false });
  };

  const choices = question.options.length + (question.allowFreeText ? 1 : 0);
  const pick = (index: number) => {
    if (index < question.options.length) choose(question.options[index]!.value);
    else if (question.allowFreeText && index === question.options.length) chooseOther();
  };

  const submit = async () => {
    const missing = questions.findIndex(
      (item) => !ready(item, drafts[item.id] ?? EMPTY),
    );
    if (missing !== -1) {
      setStep(missing);
      setError(
        (drafts[questions[missing]!.id] ?? EMPTY).other
          ? "Write your answer, or pick a choice."
          : "This one needs an answer.",
      );
      return;
    }
    const answers: Record<string, { selected: string[]; freeText?: string }> = {};
    for (const item of questions) {
      const value = drafts[item.id] ?? EMPTY;
      if (!answered(item, value)) continue;
      const note = value.other || value.noting ? value.text.trim() : "";
      answers[item.id] = note
        ? { selected: value.selected, freeText: note }
        : { selected: value.selected };
    }
    setSending("answer");
    setError(null);
    try {
      await rpc.call("ask_answer", { threadId: ask.threadId, id: ask.id, answers });
      onDone();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSending(null);
    }
  };

  const cancel = async () => {
    if (!sure) {
      setSure(true);
      return;
    }
    setSending("cancel");
    setError(null);
    try {
      await rpc.call("ask_cancel", { threadId: ask.threadId, id: ask.id });
      onDone();
    } catch (cause) {
      setError(errorText(cause));
      setSure(false);
    } finally {
      setSending(null);
    }
  };

  const next = () => {
    if (!ready(question, draft)) {
      setError(draft.other ? "Write your answer, or pick a choice." : "This one needs an answer.");
      return;
    }
    setError(null);
    if (last) void submit();
    else setStep(step + 1);
  };

  // Like bb's form: 1–9 pick a choice, Enter goes on. Not while typing.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (sending) return;
    const typing = event.target instanceof HTMLTextAreaElement;
    if (event.key === "Enter" && (!typing || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      next();
      return;
    }
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    const digit = Number(event.key);
    if (Number.isInteger(digit) && digit >= 1 && digit <= Math.min(9, choices)) {
      event.preventDefault();
      pick(digit - 1);
    }
  };

  return (
    <div ref={form} tabIndex={-1} onKeyDown={onKeyDown} className="outline-none">
      {questions.length > 1 ? (
        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          <span>
            Question {step + 1} of {questions.length}
          </span>
          {question.shortLabel ? <span>· {question.shortLabel}</span> : null}
        </div>
      ) : null}
      <div className="text-[13px] leading-relaxed [&_p]:my-1">
        <Markdown content={question.prompt} />
      </div>
      <div
        role={question.multiSelect ? "group" : "radiogroup"}
        aria-label={question.shortLabel ?? "Choices"}
        className="mt-2 flex flex-col gap-0.5"
      >
        {question.options.map((option, index) => (
          <Choice
            key={option.value}
            multi={question.multiSelect}
            checked={draft.selected.includes(option.value)}
            label={option.label}
            detail={option.description}
            shortcut={index < 9 ? index + 1 : null}
            onChoose={() => choose(option.value)}
          />
        ))}
        {question.allowFreeText ? (
          <Choice
            multi={question.multiSelect}
            checked={draft.other}
            label={question.options.length > 0 ? "Other…" : "Write an answer…"}
            detail={null}
            shortcut={question.options.length < 9 ? question.options.length + 1 : null}
            onChoose={chooseOther}
          />
        ) : null}
      </div>
      {writing ? (
        <textarea
          ref={text}
          value={draft.text}
          onChange={(event) => update({ text: event.target.value })}
          rows={2}
          placeholder={draft.other ? "Your answer" : `A note for ${name} (optional)`}
          aria-label={draft.other ? "Your answer" : "Note"}
          className="mt-2 block max-h-40 min-h-[3.25rem] w-full resize-y rounded-lg border border-input bg-muted/40 px-2.5 py-2 text-[13px] leading-snug outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
        />
      ) : question.allowFreeText && draft.selected.length > 0 ? (
        <button
          type="button"
          onClick={() => update({ noting: true })}
          className="mt-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
        >
          <Icon name="Plus" className="size-3" />
          Add a note
        </button>
      ) : null}
      {error ? (
        <div role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={() => void cancel()}
          onBlur={() => setSure(false)}
          disabled={sending !== null}
          title={`Ends the question and stops ${name}'s turn, like Cancel in the thread`}
          className={cn(
            "h-8 rounded-lg px-2.5 text-xs font-medium hover:bg-state-hover disabled:opacity-50",
            sure ? "text-destructive" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {sending === "cancel" ? "Cancelling…" : sure ? `Stop ${name}?` : "Cancel"}
        </button>
        <div className="ml-auto flex items-center gap-1.5">
          {step > 0 ? (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep(step - 1);
              }}
              disabled={sending !== null}
              className="h-8 rounded-lg border border-input px-3 text-xs font-medium hover:bg-state-hover disabled:opacity-50"
            >
              Back
            </button>
          ) : null}
          <button
            type="button"
            onClick={next}
            disabled={sending !== null}
            className="h-8 rounded-lg bg-foreground px-3.5 text-xs font-medium text-background hover:bg-foreground/90 disabled:opacity-50"
          >
            {sending === "answer"
              ? "Sending…"
              : last
                ? questions.length > 1
                  ? "Send answers"
                  : "Submit answer"
                : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Choice({
  multi,
  checked,
  label,
  detail,
  shortcut,
  onChoose,
}: {
  multi: boolean;
  checked: boolean;
  label: string;
  detail: string | null;
  shortcut: number | null;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      role={multi ? "checkbox" : "radio"}
      aria-checked={checked}
      onClick={onChoose}
      className={cn(
        "flex min-h-9 w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-state-hover",
        checked && "bg-state-active hover:bg-state-active",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "mt-0.5 grid size-4 shrink-0 place-items-center border transition-colors",
          multi ? "rounded-[5px]" : "rounded-full",
          checked ? "border-foreground bg-foreground text-background" : "border-muted-foreground/50",
        )}
      >
        {checked ? (
          multi ? (
            <Icon name="Check" className="size-3" />
          ) : (
            <span className="size-1.5 rounded-full bg-background" />
          )
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block leading-snug">{label}</span>
        {detail ? (
          <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </span>
      {shortcut !== null ? (
        <span className="mt-0.5 shrink-0 text-xs tabular-nums text-muted-foreground">
          {shortcut}
        </span>
      ) : null}
    </button>
  );
}

const DECISION_LABEL: Record<Decision, string> = {
  allow_once: "Allow",
  allow_for_session: "Allow for this session",
  deny: "Deny",
};

function ApprovalForm({ ask, onDone }: { ask: Ask; onDone: () => void }) {
  const rpc = useTeamRpc();
  const approval = ask.approval!;
  const [sending, setSending] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = async (decision: Decision) => {
    setSending(decision);
    setError(null);
    try {
      await rpc.call("ask_decide", { threadId: ask.threadId, id: ask.id, decision });
      onDone();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSending(null);
    }
  };
  // Deny, then the wider grant, then the plain one as the main button.
  const order: Decision[] = ["deny", "allow_for_session", "allow_once"];
  const offered = order.filter((decision) => approval.decisions.includes(decision));
  const main = offered.includes("allow_once") ? "allow_once" : offered.at(-1);
  return (
    <div>
      <div className="text-[13px] font-medium">{approval.title}</div>
      {approval.detail ? (
        approval.subject === "plan" ? (
          <div className="mt-1.5 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-[13px] leading-relaxed [&_p]:my-1">
            <Markdown content={approval.detail} />
          </div>
        ) : approval.subject === "command" ? (
          <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed">
            {approval.detail}
          </pre>
        ) : (
          <div className="mt-1 whitespace-pre-line text-[13px] text-muted-foreground">
            {approval.detail}
          </div>
        )
      ) : null}
      {approval.cwd ? (
        <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={approval.cwd}>
          in {approval.cwd}
        </div>
      ) : null}
      {approval.reason ? (
        <div className="mt-1.5 text-xs text-muted-foreground">{approval.reason}</div>
      ) : null}
      {error ? (
        <div role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
        {offered.map((decision) => (
          <button
            key={decision}
            type="button"
            onClick={() => void decide(decision)}
            disabled={sending !== null}
            className={cn(
              "h-8 rounded-lg px-3 text-xs font-medium disabled:opacity-50",
              decision === main
                ? "bg-foreground text-background hover:bg-foreground/90"
                : "border border-input hover:bg-state-hover",
            )}
          >
            {sending === decision ? "Sending…" : DECISION_LABEL[decision]}
          </button>
        ))}
      </div>
    </div>
  );
}
