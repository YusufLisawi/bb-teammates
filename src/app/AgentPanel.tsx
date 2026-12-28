// A teammate's profile, in bb's right side panel. Everything saves as you go
// into their AGENT.md; their next message starts a session that reads it.
import { tilde } from "../roster.js";
import { ModelPicker, modelValue } from "./ModelPicker.js";
import { browserVoices, pickBrowserVoice } from "./voice.js";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  experimental_useFixedTabTarget,
  experimental_usePluginId,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { Member } from "../contract.js";
import { Blob, blobLook } from "./Blob.js";
import { LookEditor } from "./LookEditor.js";
import { Schedules } from "./Schedules.js";
import {
  channelFromSubPath,
  useRoom,
  useTeamRpc,
  useRoomSnapshot,
} from "./data.js";
import {
  TEAMMATE_TAB,
  joinBody,
  splitBody,
  type TeammateTarget,
} from "./panelTab.js";

interface Draft {
  name: string;
  role: string;
  color: string;
  shape: string;
  eyes: string;
  isDefault: boolean;
  personality: string;
  instructions: string;
  skills: string[];
  voice: string;
  access: "full" | "auto" | "accept-edits";
}

function draftOf(member: Member): Draft {
  const look = blobLook(member.name, member.shape, member.eyes);
  const { personality, instructions } = splitBody(member.body);
  return {
    name: member.name,
    role: member.role,
    color: member.color,
    shape: look.shape,
    eyes: look.eyes,
    isDefault: member.isDefault,
    personality,
    instructions,
    skills: member.skills,
    voice: member.voice ?? "",
    access:
      member.access === "auto" || member.access === "accept-edits"
        ? member.access
        : "full",
  };
}

export const fieldBase =
  "w-full rounded-xl bg-muted/50 px-3 text-sm text-foreground outline-none ring-1 ring-transparent transition-[background-color,box-shadow] duration-150 placeholder:text-muted-foreground/70 hover:bg-muted/80 focus:bg-background focus:ring-ring/50";

function Section({
  title,
  hint,
  children,
  action,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2.5 px-4 py-4 sm:px-5">
      <div className="flex items-baseline gap-2">
        <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
        {hint ? (
          <span className="truncate text-xs text-muted-foreground">{hint}</span>
        ) : null}
        <span className="flex-1" />
        {action}
      </div>
      {children}
    </section>
  );
}

/** A textarea that grows with its text: no inner scrollbars, no resize handle. */
export function Prose({
  value,
  onChange,
  placeholder,
  label,
  minRows = 3,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  minRows?: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight + 2}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      aria-label={label}
      value={value}
      rows={minRows}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      className={cn(fieldBase, "resize-none py-2.5 leading-relaxed")}
    />
  );
}

export function SkillPicker({
  value,
  onChange,
}: {
  value: string[];
  onChange: (skills: string[]) => void;
}) {
  const rpc = useTeamRpc();
  const [catalog, setCatalog] = useState<
    Array<{ name: string; description: string }>
  >([]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    rpc.call("skills_catalog", null).then(
      (result) => setCatalog(result.skills),
      () => setCatalog([]),
    );
  }, [rpc]);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return catalog
      .filter((skill) => !value.includes(skill.name))
      .filter(
        (skill) =>
          !needle ||
          skill.name.toLowerCase().includes(needle) ||
          skill.description.toLowerCase().includes(needle),
      )
      .slice(0, 6);
  }, [catalog, query, value]);
  const add = (name: string) => {
    const clean = name.trim();
    if (clean && !value.includes(clean)) onChange([...value, clean]);
    setQuery("");
  };
  return (
    <div className="relative">
      <div
        className={cn(
          fieldBase,
          "flex min-h-10 flex-wrap items-center gap-1.5 py-1.5 focus-within:bg-background focus-within:ring-ring/50",
        )}
      >
        {value.map((skill) => (
          <span
            key={skill}
            className="inline-flex items-center gap-1 rounded-lg bg-background py-0.5 pl-2 pr-1 text-xs ring-1 ring-border"
          >
            {skill}
            <button
              type="button"
              onClick={() => onChange(value.filter((item) => item !== skill))}
              aria-label={`Remove ${skill}`}
              className="grid size-4 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Icon name="X" className="size-3" />
            </button>
          </span>
        ))}
        <input
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
          onKeyDown={(event) => {
            if ((event.key === "Enter" || event.key === ",") && query.trim()) {
              event.preventDefault();
              add(matches[0]?.name ?? query);
            } else if (event.key === "Escape") {
              setOpen(false);
            } else if (
              event.key === "Backspace" &&
              !query &&
              value.length > 0
            ) {
              onChange(value.slice(0, -1));
            }
          }}
          placeholder={value.length ? "Add a skill" : "Search your skills"}
          aria-label="Add a skill"
          className="min-w-24 flex-1 bg-transparent py-0.5 text-sm outline-none placeholder:text-muted-foreground/70"
        />
      </div>
      {open && matches.length > 0 ? (
        <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl border border-border bg-popover p-1 shadow-lg">
          {matches.map((skill) => (
            <button
              key={skill.name}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => add(skill.name)}
              className="flex w-full flex-col items-start rounded-lg px-2.5 py-1.5 text-left hover:bg-accent"
            >
              <span className="text-sm">{skill.name}</span>
              {skill.description ? (
                <span className="line-clamp-1 text-xs text-muted-foreground">
                  {skill.description}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

type VoiceOption = {
  id: string;
  name: string;
  category: string;
  description: string;
};

function VoicePicker({
  agentId,
  agentIndex,
  name,
  value,
  onChange,
}: {
  agentId: string;
  /** Their place on the team, which picks a browser voice when none is set. */
  agentIndex: number;
  name: string;
  value: string;
  onChange: (voice: string) => void;
}) {
  const rpc = useTeamRpc();
  const pluginId = experimental_usePluginId();
  const [voices, setVoices] = useState<VoiceOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const list = useRef<HTMLDivElement>(null);

  // The list opens below the fold; bring it into view.
  useEffect(() => {
    if (open)
      list.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open]);

  /** The browser speaks replies: its own voices, previewed locally. */
  const [local, setLocal] = useState(false);
  useEffect(() => {
    rpc.call("voice_list", null).then(
      (result) => {
        setLocal(result.local);
        if (!result.local) setVoices(result.voices);
      },
      (cause: unknown) =>
        setError(cause instanceof Error ? cause.message : String(cause)),
    );
  }, [rpc]);
  // Browser voices load asynchronously in some browsers.
  useEffect(() => {
    if (!local || !("speechSynthesis" in window)) return;
    const load = () =>
      setVoices(
        browserVoices().map((voice) => ({
          id: voice.name,
          name: voice.name,
          category: voice.localService ? "on this device" : "online",
          description: voice.lang,
        })),
      );
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () =>
      window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, [local]);
  useEffect(
    () => () => {
      player.current?.pause();
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    },
    [],
  );

  const play = (voiceId: string) => {
    player.current?.pause();
    if (local) {
      window.speechSynthesis.cancel();
      const spoken = new SpeechSynthesisUtterance(
        `Hi, I'm ${name}. What are we working on today?`,
      );
      const voice = pickBrowserVoice(voiceId || null, agentIndex);
      if (voice) {
        spoken.voice = voice;
        spoken.lang = voice.lang;
      }
      setPlaying(voiceId || "auto");
      spoken.onend = () => setPlaying(null);
      spoken.onerror = () => setPlaying(null);
      window.speechSynthesis.speak(spoken);
      return;
    }
    const params = new URLSearchParams({
      agent: agentId,
      text: `Hi, I'm ${name}. What are we working on today?`,
    });
    if (voiceId) params.set("voice", voiceId);
    const audio = new Audio(
      `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/tts?${params.toString()}`,
    );
    player.current = audio;
    setPlaying(voiceId || "auto");
    audio.onended = () => setPlaying(null);
    audio.onerror = () => setPlaying(null);
    void audio.play().catch(() => setPlaying(null));
  };

  const selected = voices?.find((voice) => voice.id === value);
  const needle = query.trim().toLowerCase();
  const shown = (voices ?? []).filter(
    (voice) =>
      !needle ||
      `${voice.name} ${voice.description}`.toLowerCase().includes(needle),
  );

  const PlayButton = ({ id }: { id: string }) => (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        play(id);
      }}
      aria-label="Preview voice"
      className="grid size-8 shrink-0 place-items-center rounded-full bg-background text-foreground ring-1 ring-border transition-colors hover:bg-accent"
    >
      <Icon
        name={playing === (id || "auto") ? "Volume2" : "Play"}
        fallback="Play"
        className="size-3.5"
      />
    </button>
  );

  return (
    <div className="flex flex-col gap-1.5">
      <div className={cn(fieldBase, "flex items-center gap-2.5 py-2")}>
        <PlayButton id={value} />
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="min-w-0 flex-1 text-left"
        >
          <span className="block truncate text-sm">
            {selected?.name.split(" - ")[0] ?? (value ? value : "Automatic")}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {error ??
              selected?.description ??
              (voices === null
                ? "Loading voices…"
                : local
                  ? "Picked for them from this browser's voices"
                  : "Picked for them from your account")}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label="Choose a voice"
          className="grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-background hover:text-foreground"
        >
          <Icon
            name={open ? "ChevronUp" : "ChevronDown"}
            fallback="ChevronDown"
            className="size-4"
          />
        </button>
      </div>
      {open ? (
        <div
          ref={list}
          className="scroll-mb-4 overflow-hidden rounded-xl border border-border"
        >
          <div className="flex items-center gap-2 border-b border-border px-3">
            <Icon name="Search" className="size-3.5 text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search voices"
              aria-label="Search voices"
              className="h-9 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/70"
            />
          </div>
          <div className="max-h-64 overflow-y-auto p-1">
            {shown.map((voice) => (
              <div
                key={voice.id}
                role="option"
                aria-selected={voice.id === value}
                tabIndex={0}
                onClick={() => {
                  onChange(voice.id);
                  setOpen(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    onChange(voice.id);
                    setOpen(false);
                  }
                }}
                className={cn(
                  "flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 outline-none hover:bg-accent focus-visible:bg-accent",
                  voice.id === value && "bg-accent",
                )}
              >
                <PlayButton id={voice.id} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">
                    {voice.name.split(" - ")[0]}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {voice.name.split(" - ")[1] ?? voice.description}
                  </span>
                </span>
                {voice.id === value ? (
                  <Icon name="Check" className="size-4 text-foreground" />
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Profile({
  member,
  hostId,
  folders,
}: {
  member: Member;
  hostId: string | null;
  folders: readonly string[];
}) {
  const rpc = useTeamRpc();
  const { members } = useRoomSnapshot();
  const [moving, setMoving] = useState(false);
  const navigate = useBbNavigate();
  const [draft, setDraft] = useState<Draft>(() => draftOf(member));
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  /** The look editor (color, shape, eyes) folds away until you ask for it. */
  const [editingLook, setEditingLook] = useState(false);
  const dirty = useRef(false);
  const timer = useRef<number | null>(null);

  // Take changes made elsewhere (the file, another window) unless you're mid-edit.
  useEffect(() => {
    if (!dirty.current) setDraft(draftOf(member));
  }, [member]);

  const save = async (next: Draft) => {
    setStatus("saving");
    try {
      await rpc.call("agent_update", {
        agentId: member.id,
        name: next.name.trim() || member.name,
        role: next.role.trim() || member.role,
        color: next.color,
        shape: next.shape,
        eyes: next.eyes,
        skills: next.skills,
        provider: member.provider,
        model: member.model,
        reasoning: member.reasoning,
        voice: next.voice || null,
        access: next.access,
        isDefault: next.isDefault,
        body: joinBody(next.personality, next.instructions),
      });
      dirty.current = false;
      setStatus("saved");
      setError(null);
    } catch (cause) {
      setStatus("error");
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const change = (patch: Partial<Draft>, delay = 700) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    dirty.current = true;
    setStatus("idle");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(next), delay);
  };

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const model = modelValue(member);

  const openFile = () => {
    if (hostId)
      navigate.experimental_openFilePreview({
        target: { kind: "host", hostId, path: member.file },
        location: null,
      });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[32rem]">
          <header className="flex items-center gap-3.5 px-4 pb-3 pt-5 sm:px-5">
            <button
              type="button"
              onClick={() => setEditingLook((value) => !value)}
              aria-label={
                editingLook ? "Done editing the look" : "Edit the look"
              }
              aria-expanded={editingLook}
              title="Edit the look"
              className="group relative shrink-0 rounded-2xl p-1 transition-colors hover:bg-muted/60"
            >
              <Blob
                name={draft.name || member.name}
                color={draft.color}
                shape={draft.shape}
                eyes={draft.eyes}
                size={56}
                busy={member.busy}
              />
              <span
                className={cn(
                  "absolute -bottom-0.5 -right-0.5 grid size-6 place-items-center rounded-full border border-border bg-background text-muted-foreground shadow-sm transition-colors group-hover:text-foreground",
                  editingLook && "bg-foreground text-background",
                )}
              >
                <Icon
                  name={editingLook ? "Check" : "Pencil"}
                  fallback="Edit"
                  className="size-3"
                />
              </span>
            </button>
            <div className="min-w-0 flex-1">
              <input
                value={draft.name}
                onChange={(event) => change({ name: event.target.value }, 900)}
                aria-label="Name"
                className="w-full rounded-lg bg-transparent px-1.5 py-0.5 text-lg font-semibold leading-tight outline-none transition-colors hover:bg-muted/60 focus:bg-muted/60"
              />
              <input
                value={draft.role}
                onChange={(event) => change({ role: event.target.value }, 900)}
                aria-label="Role"
                placeholder="What they do"
                className="w-full rounded-lg bg-transparent px-1.5 py-0.5 text-sm text-muted-foreground outline-none transition-colors hover:bg-muted/60 focus:bg-muted/60"
              />
              <div
                className="h-4 px-1.5 text-[11px] text-muted-foreground"
                aria-live="polite"
              >
                {status === "saving" ? (
                  "Saving…"
                ) : status === "saved" ? (
                  "Saved · applies from your next message"
                ) : status === "error" ? (
                  <span className="text-destructive">{error}</span>
                ) : null}
              </div>
            </div>
          </header>

          <div
            className={cn(
              "grid px-4 transition-[grid-template-rows] duration-300 ease-out sm:px-5",
              editingLook ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
            )}
          >
            <div className="min-h-0 overflow-hidden">
              <LookEditor
                name={draft.name || member.name}
                color={draft.color}
                shape={draft.shape}
                eyes={draft.eyes}
                onChange={(patch) => change(patch, 200)}
              />
            </div>
          </div>

          <Section title="Model">
            {model ? (
              <div className={cn(fieldBase, "flex items-center py-1.5")}>
                <ModelPicker
                  key={member.id}
                  value={model}
                  onPick={(next) =>
                    rpc.call("agent_set_model", {
                      agentId: member.id,
                      providerId: next.providerId,
                      model: next.model,
                      reasoningLevel: next.reasoningLevel,
                      serviceTier: next.serviceTier ?? null,
                    })
                  }
                  hostId={hostId}
                />
              </div>
            ) : (
              <p className="px-1 text-xs text-muted-foreground">
                No model yet. Connect an agent, such as Claude Code or Codex, in
                bb's settings.
              </p>
            )}
            <label className="flex items-center gap-3 rounded-xl px-1 py-1">
              <span className="min-w-0 flex-1">
                <span className="block text-sm">Leads channels</span>
                <span className="block text-xs text-muted-foreground">
                  Answers channel messages that don't @mention anyone, in channels they're in.
                </span>
              </span>
              <Switch
                checked={draft.isDefault}
                onCheckedChange={(isDefault) => change({ isDefault }, 0)}
                aria-label="Leads channels"
              />
            </label>
            {folders.length > 0 ? (
              <label className="flex items-center justify-between gap-3 px-1 pt-1">
                <span className="text-sm">Folder</span>
                <select
                  value={member.folder ?? ""}
                  disabled={moving}
                  onChange={(event) => {
                    setMoving(true);
                    void rpc
                      .call("agent_move", {
                        agentId: member.id,
                        folder: event.target.value || null,
                      })
                      .finally(() => setMoving(false));
                  }}
                  className="h-8 max-w-[60%] rounded-lg border border-border/70 bg-muted/40 px-2 text-sm outline-none focus:border-ring"
                >
                  <option value="">No folder</option>
                  {folders.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="flex flex-col gap-1.5 px-1 pt-1">
              <span className="text-sm">Access</span>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted/50 p-1">
                {(
                  [
                    ["full", "Full", "Never asks"],
                    ["auto", "Auto", "Asks for risky steps"],
                    ["accept-edits", "Edits", "Asks before commands"],
                  ] as const
                ).map(([value, label, hint]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={draft.access === value}
                    title={hint}
                    onClick={() => change({ access: value }, 0)}
                    className={cn(
                      "flex flex-col items-center rounded-lg px-2 py-1.5 text-xs transition-colors",
                      draft.access === value
                        ? "bg-background font-medium shadow-sm ring-1 ring-border"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                    <span className="text-[10px] font-normal text-muted-foreground">
                      {hint}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </Section>

          <Section
            title="Notifications"
            hint={
              member.notifyOwn ? `Just for ${member.name}` : "Team default"
            }
          >
            <div className="flex flex-col gap-1.5 px-1">
              <div className="grid grid-cols-4 gap-1 rounded-xl bg-muted/50 p-1">
                {(
                  [
                    ["all", "All", "Every message"],
                    ["updates", "Updates", "Answers, reports, needs"],
                    ["needs", "Needed", "Only when they need you"],
                    ["off", "Off", "Never"],
                  ] as const
                ).map(([value, label, hint]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={member.notify === value}
                    title={hint}
                    onClick={() =>
                      void rpc.call("agent_set_notify", {
                        agentId: member.id,
                        level: value,
                      })
                    }
                    className={cn(
                      "flex flex-col items-center rounded-lg px-1.5 py-1.5 text-xs transition-colors",
                      member.notify === value
                        ? "bg-background font-medium shadow-sm ring-1 ring-border"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                    <span className="text-center text-[10px] font-normal leading-tight text-muted-foreground">
                      {hint}
                    </span>
                  </button>
                ))}
              </div>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                {member.notify === "all"
                  ? `Every message from ${member.name}, their talk with teammates too.`
                  : member.notify === "updates"
                    ? `Answers and reports meant for you, and anything that needs you. Not ${member.name}'s talk with teammates.`
                    : member.notify === "needs"
                      ? `Only a decision, an approval or an error from ${member.name}.`
                      : `Nothing from ${member.name}; the chat still shows everything.`}
                {member.notifyOwn ? (
                  <button
                    type="button"
                    onClick={() =>
                      void rpc.call("agent_set_notify", {
                        agentId: member.id,
                        level: null,
                      })
                    }
                    className="ml-auto shrink-0 underline-offset-2 hover:text-foreground hover:underline"
                  >
                    Use team default
                  </button>
                ) : null}
              </span>
            </div>
          </Section>

          <Section title="Schedules" hint="Reminders and recurring jobs">
            <Schedules agentId={member.id} name={draft.name || member.name} />
          </Section>

          <Section title="Personality" hint="How they talk and come across">
            <Prose
              label="Personality"
              value={draft.personality}
              onChange={(personality) => change({ personality })}
              placeholder="Calm and upbeat. Short answers, a bit of humor, never pushy."
              minRows={2}
            />
          </Section>

          <Section title="Instructions" hint="What they own and how they work">
            <Prose
              label="Instructions"
              value={draft.instructions}
              onChange={(instructions) => change({ instructions })}
              placeholder="You own… When asked to…, open a bb thread in the right project and…"
              minRows={5}
            />
          </Section>

          <Section title="Skills" hint="They reach for these first">
            <SkillPicker
              value={draft.skills}
              onChange={(skills) => change({ skills }, 200)}
            />
          </Section>

          <Section title="Voice">
            <VoicePicker
              agentId={member.id}
              agentIndex={Math.max(
                0,
                members.findIndex((candidate) => candidate.id === member.id),
              )}
              name={draft.name || member.name}
              value={draft.voice}
              onChange={(voice) => change({ voice }, 0)}
            />
          </Section>
        </div>
      </div>

      <footer className="flex shrink-0 items-center gap-1 border-t border-border px-3 py-2">
        <button
          type="button"
          onClick={openFile}
          title={member.file}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Icon name="FileText" className="size-3.5 shrink-0" />
          <span className="truncate font-mono">
            {tilde(member.dir)}/AGENT.md
          </span>
        </button>
        <button
          type="button"
          onClick={() => void rpc.call("agent_reset", { agentId: member.id })}
          title="Start a new session"
          aria-label="Start fresh"
          className="grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Icon name="RotateCcw" className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() =>
            confirmRemove
              ? void rpc.call("agent_delete", { agentId: member.id })
              : setConfirmRemove(true)
          }
          onBlur={() => setConfirmRemove(false)}
          aria-label={
            confirmRemove
              ? `Confirm removing ${member.name}`
              : `Remove ${member.name}`
          }
          title={
            confirmRemove
              ? "Click again: their folder moves to .trash"
              : "Remove from the team"
          }
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs transition-colors",
            confirmRemove
              ? "bg-destructive/10 text-destructive"
              : "text-muted-foreground hover:bg-accent hover:text-destructive",
          )}
        >
          <Icon name="Trash2" className="size-3.5" />
          {confirmRemove ? "Remove?" : null}
        </button>
      </footer>
    </div>
  );
}

/** The side panel tab: the teammate whose chat is open, or the one the tab was opened for. */
export function AgentPanel({ subPath }: PluginNavPanelProps) {
  const { members, hostId, folders } = useRoom();
  const target = experimental_useFixedTabTarget<TeammateTarget>(TEAMMATE_TAB);
  const channel = channelFromSubPath(subPath);
  const agentId = channel.startsWith("dm:")
    ? channel.slice("dm:".length)
    : target?.target.agentId;
  const member = members.find((candidate) => candidate.id === agentId);
  if (!member) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
        Open a teammate's chat to see their profile here.
      </div>
    );
  }
  return (
    <Profile
      key={member.id}
      member={member}
      hostId={hostId}
      folders={folders.map((folder) => folder.name)}
    />
  );
}
