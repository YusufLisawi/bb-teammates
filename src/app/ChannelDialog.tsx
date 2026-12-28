// A channel's name and the teammates in it: in the "New" dialog's Channel tab,
// and on its own to edit one. Teammates only talk in a channel to answer what
// you say there.
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { TeamChannel } from "../contract.js";
import { fieldBase } from "./AgentPanel.js";
import { Avatar, RoomAvatar } from "./bits.js";
import { teamAction, useRoomSnapshot } from "./data.js";

export function ChannelForm({
  existing,
  header,
  onClose,
  onSaved,
}: {
  existing: TeamChannel | undefined;
  /** The dialog's title row (the "New" dialog puts its tabs there). */
  header: ReactNode;
  onClose: () => void;
  onSaved: (channelId: string) => void;
}) {
  const { members } = useRoomSnapshot();
  const [name, setName] = useState(existing?.name ?? "");
  const [picked, setPicked] = useState<string[]>(existing?.members ?? []);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const inside = members.filter((member) => picked.includes(member.id));

  const toggle = (id: string) =>
    setPicked((list) =>
      list.includes(id) ? list.filter((other) => other !== id) : [...list, id],
    );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const { id } = await teamAction((rpc) =>
        rpc.call("channel_save", {
          id: existing?.id ?? null,
          name,
          members: picked,
        }),
      );
      onSaved(id);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!existing) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setSaving(true);
    try {
      await teamAction((rpc) =>
        rpc.call("channel_delete", { id: existing.id }),
      );
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-col">
      {header}
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-2 pt-1">
        <div className="flex items-center gap-3.5">
          <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-muted/60">
            {inside.length > 0 ? (
              <RoomAvatar members={inside} size={42} />
            ) : (
              <span className="text-2xl font-medium text-muted-foreground">
                #
              </span>
            )}
          </span>
          <div className="relative min-w-0 flex-1">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-base text-muted-foreground">
              #
            </span>
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="website-launch"
              maxLength={60}
              aria-label="Channel name"
              className={cn(fieldBase, "h-11 pl-7 text-base font-medium")}
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-baseline gap-2">
            <h3 className="text-[13px] font-semibold">Teammates</h3>
            <span className="text-xs text-muted-foreground">
              {picked.length === 0
                ? "Pick who's in it"
                : `${picked.length} in it · the first answers unless you @mention someone`}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {members.map((member) => {
              const on = picked.includes(member.id);
              return (
                <button
                  key={member.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(member.id)}
                  className={cn(
                    "flex min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors",
                    on
                      ? "bg-background shadow-sm ring-1 ring-border"
                      : "hover:bg-muted/60",
                  )}
                >
                  <Avatar member={member} size={24} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{member.name}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {member.role}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "grid size-4 shrink-0 place-items-center rounded-full transition-colors",
                      on
                        ? "bg-foreground text-background"
                        : "ring-1 ring-border",
                    )}
                  >
                    {on ? <Icon name="Check" className="size-2.5" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          They only talk here to answer what you say here; everything else stays
          in their own chats.
        </p>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>

      <DialogFooter className="gap-2 border-t border-border/60 px-5 py-3 sm:justify-between">
        {existing ? (
          <Button
            type="button"
            variant={confirming ? "destructive" : "ghost"}
            onClick={() => void remove()}
            disabled={saving}
          >
            {confirming ? "Delete it" : "Delete channel"}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={saving || !name.trim() || picked.length === 0}
          >
            {existing ? "Save" : "Create channel"}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

/** Editing a channel (rename, who's in it, delete). */
export function ChannelDialog({
  editing,
  onClose,
  onSaved,
}: {
  /** The id of the channel to edit; null when closed. */
  editing: string | null;
  onClose: () => void;
  onSaved: (channelId: string) => void;
}) {
  const { channels } = useRoomSnapshot();
  const existing = channels.find((channel) => channel.id === editing);
  return (
    <Dialog
      open={editing !== null && existing !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-[90dvh] max-w-lg flex-col gap-0 overflow-hidden p-0">
        {existing ? (
          <ChannelForm
            key={existing.id}
            existing={existing}
            onClose={onClose}
            onSaved={onSaved}
            header={
              <DialogHeader className="px-5 pb-3 pt-5">
                <DialogTitle>#{existing.name}</DialogTitle>
                <DialogDescription>
                  Rename it or change who's in it.
                </DialogDescription>
              </DialogHeader>
            }
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
