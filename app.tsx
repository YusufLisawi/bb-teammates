// The Teammates page is a chat. The way in is the sidebar this plugin draws:
// the team on top, then your threads (src/sidebar).
// The page's title bar shows who you're talking to and bb's model picker; a teammate's
// profile opens in bb's right side panel.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { AgentPanel } from "./src/app/AgentPanel.js";
import { ChatHeaderActions, ChatTitle } from "./src/app/ChatHeader.js";
import { ChatPage } from "./src/app/ChatPage.js";
import { TEAMMATE_TAB } from "./src/app/panelTab.js";
import { REMINDERS_PANEL, RemindersPage } from "./src/app/RemindersPage.js";
import { TeamBridge } from "./src/app/TeamBlock.js";
import { LayoutEditor } from "./src/sidebar/LayoutEditor.js";
import { Sidebar } from "./src/sidebar/Sidebar.js";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "room",
    title: "Teammates",
    icon: "teammates/team",
    path: "room",
    component: ChatPage,
    // No entry in bb's navigation: the team in the sidebar is the way in.
    experimental_hideFromNavigation: true,
    experimental_headerTitle: ChatTitle,
    headerContent: ChatHeaderActions,
  });

  // Every reminder in one place, opened from the list of teammates.
  app.slots.navPanel({
    id: REMINDERS_PANEL,
    title: "Reminders",
    icon: "Clock",
    path: "reminders",
    component: RemindersPage,
    experimental_hideFromNavigation: true,
  });

  // The way in when bb shows another sidebar.
  app.commands.register({
    id: "open",
    title: "Open Teammates",
    run: ({ navigate }) => navigate.toPluginPanel("room"),
  });

  // A teammate's profile, in bb's right side panel.
  app.slots.experimental_tab({
    ...TEAMMATE_TAB,
    title: "Teammate",
    icon: "Settings",
    layout: "flush",
    component: AgentPanel,
  });

  // The sidebar: the team, then threads sorted by what needs you. bb uses it by
  // itself; Settings, Appearance, Sidebar switches back.
  app.slots.experimental_threadList({
    id: "sidebar",
    title: "Teammates",
    description:
      "Your team on top. Below it, threads by what needs you, what's running and what's done, and projects as folders.",
    component: Sidebar,
  });
  app.slots.settingsSection({
    id: "layout",
    title: "Sidebar layout",
    description:
      "Which parts the sidebar shows, and in what order. The sliders button in the sidebar opens the same settings.",
    component: () => (
      <div className="max-w-md rounded-lg border border-border bg-card p-4">
        <LayoutEditor />
      </div>
    ),
  });

  // Keeps the chats live app-wide, and carries a live call from page to page.
  app.slots.experimental_appOverlay({ id: "bridge", component: TeamBridge });
});
