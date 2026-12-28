// bb's title bar on the Team page: who you're talking to and, in a direct
// chat, bb's own model picker for that teammate; on the right, the settings
// profile toggle (bb's side panel).
import { useState } from "react";
import {
  experimental_useAppPanel,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { ModelPicker, modelValue, type ModelValue } from "./ModelPicker.js";
import { Avatar, RoomAvatar } from "./bits.js";
import { channelFromSubPath, dmChannel, isChannel, useRoom } from "./data.js";
import { TalkIcon } from "./glyphs.js";
import { setUi, showTeamTalk, useUi } from "./uiState.js";
import { TEAMMATE_TAB } from "./panelTab.js";

export function ChatTitle({ subPath }: PluginNavPanelProps) {
  const { members, rpc, hostId, channels } = useRoom();
  const channel = channelFromSubPath(subPath);
  const agent = members.find((member) => dmChannel(member.id) === channel);
  const group = channels.find((candidate) => candidate.id === channel);

  if (!agent) {
    if (!group) return <span className="text-sm font-medium">Teammates</span>;
    const inside = members.filter((member) =>
      group.members.includes(member.id),
    );
    return (
      <button
        type="button"
        onClick={() => setUi({ editingChannel: group.id })}
        title="Edit channel"
        className="flex min-w-0 items-center gap-2 rounded-md px-1 py-0.5 hover:bg-accent"
      >
        <RoomAvatar members={inside} size={26} />
        <span className="truncate text-sm font-medium">#{group.name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {inside.map((member) => member.name).join(", ")}
        </span>
      </button>
    );
  }

  const value = modelValue(agent);

  const change = (next: ModelValue) =>
    rpc.call("agent_set_model", {
      agentId: agent.id,
      providerId: next.providerId,
      model: next.model,
      reasoningLevel: next.reasoningLevel,
      serviceTier: next.serviceTier ?? null,
    });

  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar member={agent} size={24} busy={agent.busy || agent.working > 0} />
      <span className="flex min-w-0 items-baseline gap-1.5 max-sm:shrink-0">
        <span className="truncate text-sm font-medium max-sm:max-w-28">
          {agent.name}
        </span>
        <span className="hidden truncate text-xs text-muted-foreground sm:inline">
          {agent.role}
        </span>
      </span>
      {value ? (
        <ModelPicker
          key={agent.id}
          value={value}
          onPick={change}
          hostId={hostId}
          className="ml-1"
        />
      ) : null}
    </div>
  );
}

export function ChatHeaderActions({ subPath }: PluginNavPanelProps) {
  const panel = experimental_useAppPanel();
  const { teamTalk } = useUi();
  const channel = channelFromSubPath(subPath);
  const button =
    "grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground";
  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        onClick={() => showTeamTalk(!teamTalk)}
        aria-label="Agents' own talk"
        aria-pressed={teamTalk}
        title={
          teamTalk
            ? "Hide what agents say to each other"
            : "Show what agents say to each other"
        }
        className={cn(button, teamTalk && "bg-accent text-foreground")}
      >
        <TalkIcon className="size-4" />
      </button>
      {isChannel(channel) ? (
        <button
          type="button"
          onClick={() => setUi({ editingChannel: channel })}
          aria-label="Edit channel"
          title="Name and teammates"
          className={button}
        >
          <Icon name="Settings" className="size-4" />
        </button>
      ) : !channel.startsWith("dm:") ? null : (
        <button
          type="button"
          onClick={() =>
            panel.toggleTab({
              tab: TEAMMATE_TAB,
              target: { agentId: channel.slice("dm:".length) },
            })
          }
          aria-label="Teammate profile"
          title="Profile and settings"
          className={button}
        >
          <Icon name="Settings" className="size-4" />
        </button>
      )}
    </div>
  );
}
