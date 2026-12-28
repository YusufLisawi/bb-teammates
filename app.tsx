// The Teammates page: a chat, with the list of teammates and channels in bb's
// sidebar.
// Its title bar shows who you're talking to and bb's model picker; a teammate's
// profile opens in bb's right side panel.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { AgentPanel } from "./src/app/AgentPanel.js";
import { ChatHeaderActions, ChatTitle } from "./src/app/ChatHeader.js";
import { ChatPage } from "./src/app/ChatPage.js";
import { TEAMMATE_TAB } from "./src/app/panelTab.js";
import { REMINDERS_PANEL, RemindersPage } from "./src/app/RemindersPage.js";
import { TeamBridge, TeamList, useUnreadBadge } from "./src/app/TeamList.js";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "room",
    title: "Teammates",
    icon: "teammates/team",
    path: "room",
    component: ChatPage,
    experimental_sidebar: TeamList,
    experimental_headerTitle: ChatTitle,
    experimental_useBadge: useUnreadBadge,
    headerContent: ChatHeaderActions,
  });

  // Every reminder in one place, opened from the list of teammates.
  app.slots.navPanel({
    id: REMINDERS_PANEL,
    title: "Reminders",
    icon: "Clock",
    path: "reminders",
    component: RemindersPage,
    experimental_sidebar: TeamList,
    experimental_hideFromNavigation: true,
  });

  // A teammate's profile, in bb's right side panel.
  app.slots.experimental_tab({
    ...TEAMMATE_TAB,
    title: "Teammate",
    icon: "Settings",
    layout: "flush",
    component: AgentPanel,
  });

  // Keeps the chats live app-wide, and carries a live call from page to page.
  app.slots.experimental_appOverlay({ id: "bridge", component: TeamBridge });
});
