import { createContext, useContext, type ReactNode, type DragEvent } from "react";
import type { PluginSidebarSection } from "@get-bb/plugin-sdk/app";
import { useProjectSections } from "./ProjectSections";

const MIME = "application/x-bb-sidebar-thread";
type Scope = { projectId: string; section: PluginSidebarSection | null; ids: readonly string[] };
const Context = createContext<Scope | null>(null);
export function ThreadDragScope({ children, ...scope }: Scope & { children: ReactNode }) {
  return <Context.Provider value={scope}>{children}</Context.Provider>;
}
export function useThreadDrag() {
  const scope = useContext(Context);
  const sections = useProjectSections();
  return {
    scope,
    start(event: DragEvent, threadId: string) {
      event.dataTransfer.setData(MIME, threadId);
      event.dataTransfer.effectAllowed = "move";
    },
    over(event: DragEvent) {
      if (!Array.from(event.dataTransfer.types).includes(MIME)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    },
    drop(event: DragEvent, target?: Scope, before?: string) {
      const id = event.dataTransfer.getData(MIME);
      const destination = target ?? scope;
      if (!id || !destination || !sections) return;
      event.preventDefault();
      event.stopPropagation();
      if (id === before) return;
      void sections.dropThread(id, destination.projectId, destination.section, destination.ids, before);
    },
    move(threadId: string, before?: string) {
      if (scope && sections) void sections.dropThread(threadId, scope.projectId, scope.section, scope.ids, before);
    },
  };
}
