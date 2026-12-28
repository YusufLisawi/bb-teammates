import { useMemo } from "react";
import {
  experimental_useThreadRequests as useThreadRequests,
  useBbNavigate,
  useSdk,
} from "@get-bb/plugin-sdk/app";

/** What a row or folder does to a thread, all through bb itself. */
export function useThreadActions() {
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const requests = useThreadRequests();
  return useMemo(
    () => ({
      open: (threadId: string, options?: { split?: boolean }) =>
        navigate.toThread(threadId, options),
      openNewThread: (options: { projectId: string; sectionId?: string }) =>
        navigate.toCompose({
          projectId: options.projectId,
          placement: { sectionId: options.sectionId ?? null, pinned: false },
          focusPrompt: true,
        }),
      setRead: (threadId: string, read: boolean) =>
        read
          ? sdk.threads.markRead({ threadId })
          : sdk.threads.markUnread({ threadId }),
      rename: (threadId: string, title: string) =>
        sdk.threads.update({ threadId, title }),
      archive: (threadIds: readonly string[]) =>
        void requests.requestArchive(threadIds),
      requestDelete: (threadId: string) =>
        void requests.requestDelete([threadId]),
    }),
    [navigate, sdk, requests],
  );
}
