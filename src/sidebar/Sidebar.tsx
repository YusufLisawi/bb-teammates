import "./sidebar.css";
import { useEffect } from "react";
import type { PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import { sidebarSeen } from "./seen";
import { SidebarList } from "./SidebarList";

export function Sidebar(props: PluginThreadListProps) {
  useEffect(sidebarSeen.mark, []);
  return <SidebarList {...props} />;
}
