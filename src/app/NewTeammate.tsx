// The "New" dialog: a teammate (their folder with an AGENT.md, all editable
// later in their profile) or a channel, on two tabs.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { PALETTE, tilde } from "../roster.js";
import { ModelPicker, modelValue, type ModelValue } from "./ModelPicker.js";
import { Prose, SkillPicker, fieldBase } from "./AgentPanel.js";
import { Blob, blobLook } from "./Blob.js";
import { ChannelForm } from "./ChannelDialog.js";
import { useRoomSnapshot, useTeamRpc } from "./data.js";
import { LookEditor } from "./LookEditor.js";

export type NewKind = "teammate" | "channel";

function Part({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
        {hint ? (
          <span className="truncate text-xs text-muted-foreground">{hint}</span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** Teammate | Channel, at the top of the dialog. */
function Tabs({
  kind,
  onChange,
}: {
  kind: NewKind;
  onChange: (kind: NewKind) => void;
}) {
  return (
    <div className="px-5 pb-3 pt-5">
      <DialogTitle className="sr-only">
        {kind === "teammate" ? "New teammate" : "New channel"}
      </DialogTitle>
      <DialogDescription className="sr-only">
        {kind === "teammate"
          ? "Add a teammate to the team."
          : "Make a group chat with a few teammates."}
      </DialogDescription>
      <div className="grid w-fit grid-cols-2 gap-1 rounded-xl bg-muted/50 p-1">
        {(
          [
            ["teammate", "UserRoundPlus", "Teammate"],
            ["channel", null, "Channel"],
          ] as const
        ).map(([value, icon, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={kind === value}
            onClick={() => onChange(value)}
            className={cn(
              "flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors",
              kind === value
                ? "bg-background font-medium shadow-sm ring-1 ring-border"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {icon ? (
              <Icon name={icon} fallback="Plus" className="size-3.5" />
            ) : (
              <span className="w-3.5 text-center text-[15px] leading-none">
                #
              </span>
            )}
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function TeammateForm({
  header,
  agentsDir,
  folders,
  initialFolder,
  onClose,
  onCreated,
}: {
  header: ReactNode;
  agentsDir: string;
  folders: readonly string[];
  initialFolder: string | null;
  onClose: () => void;
  onCreated: (file: string, id: string) => void;
}) {
  const rpc = useTeamRpc();
  const { members, defaults, hostId } = useRoomSnapshot();
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [color, setColor] = useState(
    () =>
      PALETTE.find((one) => members.every((member) => member.color !== one)) ??
      PALETTE[members.length % PALETTE.length]!,
  );
  /** Picked by hand; until then the look follows the name. */
  const [shape, setShape] = useState<string | null>(null);
  const [eyes, setEyes] = useState<string | null>(null);
  const [editingLook, setEditingLook] = useState(false);
  const [personality, setPersonality] = useState("");
  const [instructions, setInstructions] = useState("");
  const [skills, setSkills] = useState<string[]>([]);
  const [folder, setFolder] = useState<string | null>(initialFolder);
  const [model, setModel] = useState<ModelValue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const look = blobLook(name || "?", shape, eyes);
  const teamModel = modelValue(defaults);
  const shownModel = model ?? teamModel;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !role.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await rpc.call("agent_create", {
        name: name.trim(),
        role: role.trim(),
        personality: personality.trim(),
        instructions: instructions.trim(),
        skills,
        model: model?.model ?? null,
        provider: model?.providerId ?? null,
        reasoning: model?.reasoningLevel ?? null,
        speed: model?.serviceTier ?? null,
        folder: folder && folders.includes(folder) ? folder : null,
        color,
        shape,
        eyes,
      });
      onClose();
      onCreated(created.file, created.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-col">
      {header}
      <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 pb-4 pt-1">
        <div className="flex items-center gap-3.5">
          <button
            type="button"
            onClick={() => setEditingLook((value) => !value)}
            aria-expanded={editingLook}
            aria-label={editingLook ? "Done with the look" : "Pick their look"}
            title="Pick their look"
            className="group relative shrink-0 rounded-2xl p-1 transition-colors hover:bg-muted/60"
          >
            <Blob
              name={name || "?"}
              color={color}
              shape={look.shape}
              eyes={look.eyes}
              size={56}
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
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Name, like Sara"
              aria-label="Name"
              maxLength={40}
              className={cn(fieldBase, "h-10 text-base font-medium")}
            />
            <input
              value={role}
              onChange={(event) => setRole(event.target.value)}
              placeholder="What they do, like Security"
              aria-label="Role"
              maxLength={60}
              className={cn(fieldBase, "h-9")}
            />
          </div>
        </div>

        <div
          className={cn(
            "grid transition-[grid-template-rows] duration-300 ease-out",
            editingLook ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
          )}
        >
          <div className="min-h-0 overflow-hidden">
            <LookEditor
              name={name || "?"}
              color={color}
              shape={look.shape}
              eyes={look.eyes}
              onChange={(patch) => {
                if (patch.color) setColor(patch.color);
                if (patch.shape) setShape(patch.shape);
                if (patch.eyes) setEyes(patch.eyes);
              }}
            />
          </div>
        </div>

        <Part title="Model" hint={model ? "Their own" : "Team default"}>
          {shownModel ? (
            <div className={cn(fieldBase, "flex items-center py-1.5")}>
              <ModelPicker value={shownModel} onPick={setModel} hostId={hostId} />
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              No model yet. Connect an agent, such as Claude Code or Codex, in bb's settings.
            </span>
          )}
        </Part>

        <Part title="Personality" hint="How they talk and come across">
          <Prose
            label="Personality"
            value={personality}
            onChange={setPersonality}
            placeholder="Calm, a little paranoid in a good way, explains risks plainly."
            minRows={2}
          />
        </Part>

        <Part title="Instructions" hint="What they own and how they work">
          <Prose
            label="Instructions"
            value={instructions}
            onChange={setInstructions}
            placeholder="You own security: review changes for vulnerabilities, check dependencies, and open threads to fix what you find."
            minRows={3}
          />
        </Part>

        <Part title="Skills" hint="They reach for these first">
          <SkillPicker value={skills} onChange={setSkills} />
        </Part>

        {folders.length > 0 ? (
          <Part title="Folder">
            <div className="flex flex-wrap gap-1.5">
              {[null, ...folders].map((option) => (
                <button
                  key={option ?? "none"}
                  type="button"
                  aria-pressed={folder === option}
                  onClick={() => setFolder(option)}
                  className={cn(
                    "flex h-8 items-center gap-1.5 rounded-xl px-3 text-xs transition-colors",
                    folder === option
                      ? "bg-background font-medium text-foreground shadow-sm ring-1 ring-border"
                      : "bg-muted/50 text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon
                    name={option ? "Folder" : "UserRound"}
                    className="size-3.5"
                  />
                  {option ?? "No folder"}
                </button>
              ))}
            </div>
          </Part>
        ) : null}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>

      <DialogFooter className="items-center gap-2 border-t border-border/60 px-5 py-3 sm:justify-between">
        <span className="hidden min-w-0 truncate text-[11px] text-muted-foreground sm:block">
          Saved in {tilde(agentsDir) || "the teammates folder"}
          {folder ? `/${folder}` : ""}
        </span>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!name.trim() || !role.trim() || saving}
          >
            Add to the team
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

export function NewTeammateDialog({
  open,
  kind,
  onKindChange,
  onOpenChange,
  agentsDir,
  folders,
  initialFolder,
  onCreated,
  onChannelCreated,
}: {
  open: boolean;
  kind: NewKind;
  onKindChange: (kind: NewKind) => void;
  onOpenChange: (open: boolean) => void;
  agentsDir: string;
  /** Group folders to put them in. */
  folders: readonly string[];
  initialFolder: string | null;
  onCreated: (file: string, id: string) => void;
  onChannelCreated: (channelId: string) => void;
}) {
  // A fresh form each time it opens.
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (open) setRound((value) => value + 1);
  }, [open]);
  const close = () => onOpenChange(false);
  const header = <Tabs kind={kind} onChange={onKindChange} />;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] max-w-lg flex-col gap-0 overflow-hidden p-0">
        {kind === "teammate" ? (
          <TeammateForm
            key={`t${round}`}
            header={header}
            agentsDir={agentsDir}
            folders={folders}
            initialFolder={initialFolder}
            onClose={close}
            onCreated={onCreated}
          />
        ) : (
          <ChannelForm
            key={`c${round}`}
            existing={undefined}
            header={header}
            onClose={close}
            onSaved={onChannelCreated}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
