// Files and images for the next message: dropped on the chat, pasted into the
// message box or picked with +. Each uploads right away, so sending is instant.
import { useCallback, useEffect, useState } from "react";
import { draftFor, onDrafts, saveDraft, updateDraftFile } from "./drafts.js";
import type { RoomMessage } from "../contract.js";
import type { useTeamRpc } from "./data.js";

export type Uploaded = RoomMessage["attachments"][number];

export interface PendingFile {
  key: string;
  name: string;
  mimeType: string;
  size: number;
  /** A local preview for images. */
  preview: string | null;
  status: "uploading" | "ready" | "error";
  error?: string;
  uploaded?: Uploaded;
}

const MAX_FILES = 10;
const MAX_BYTES = 20 * 1024 * 1024;

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(String(reader.result).replace(/^data:[^,]*,/u, ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error("Couldn't read the file."));
    reader.readAsDataURL(file);
  });
}

export function useAttachments(
  rpc: ReturnType<typeof useTeamRpc>,
  /** The chat these files are for: each chat keeps its own (drafts.ts). */
  channel: string,
) {
  const [, rerender] = useState(0);
  useEffect(() => onDrafts(() => rerender((value) => value + 1)), []);
  const files = draftFor(channel).files;
  const setFiles = useCallback(
    (change: (list: PendingFile[]) => PendingFile[]) => {
      saveDraft(channel, { files: change(draftFor(channel).files) });
      rerender((value) => value + 1);
    },
    [channel],
  );

  const add = useCallback(
    (incoming: readonly File[]) => {
      const room = MAX_FILES - draftFor(channel).files.length;
      for (const file of incoming.slice(0, Math.max(0, room))) {
        const key = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        // Pasted screenshots arrive as "image.png"; give them a findable name.
        const name =
          file.name && file.name !== "image.png"
            ? file.name
            : `screenshot-${new Date().toISOString().slice(0, 19).replace(/[T:]/gu, "-")}.png`;
        const preview = file.type.startsWith("image/")
          ? URL.createObjectURL(file)
          : null;
        const tooBig = file.size > MAX_BYTES;
        setFiles((list) => [
          ...list,
          {
            key,
            name,
            mimeType: file.type || "application/octet-stream",
            size: file.size,
            preview,
            status: tooBig ? "error" : "uploading",
            ...(tooBig ? { error: "Over 20 MB" } : {}),
          },
        ]);
        if (tooBig) continue;
        void toBase64(file)
          .then((data) =>
            rpc.call("attachment_upload", {
              name,
              mimeType: file.type || "application/octet-stream",
              data,
            }),
          )
          .then(
            (uploaded) => updateDraftFile(key, { status: "ready", uploaded }),
            (cause: unknown) =>
              updateDraftFile(key, {
                status: "error",
                error: cause instanceof Error ? cause.message : String(cause),
              }),
          );
      }
    },
    [channel, rpc, setFiles],
  );

  const remove = useCallback(
    (key: string) =>
      setFiles((list) => {
        const gone = list.find((item) => item.key === key);
        if (gone?.preview) URL.revokeObjectURL(gone.preview);
        return list.filter((item) => item.key !== key);
      }),
    [setFiles],
  );
  const clear = useCallback(
    () =>
      setFiles((list) => {
        for (const item of list)
          if (item.preview) URL.revokeObjectURL(item.preview);
        return [];
      }),
    [setFiles],
  );

  return {
    files,
    add,
    remove,
    clear,
    uploading: files.some((item) => item.status === "uploading"),
    ready: files.flatMap((item) =>
      item.status === "ready" && item.uploaded ? [item.uploaded] : [],
    ),
  };
}

export type Attachments = ReturnType<typeof useAttachments>;

/** Files from a drop or a paste, if any. */
export function filesFrom(data: DataTransfer | null): File[] {
  if (!data) return [];
  if (data.files.length > 0) return Array.from(data.files);
  return Array.from(data.items).flatMap((item) =>
    item.kind === "file"
      ? [item.getAsFile()].filter((file): file is File => file !== null)
      : [],
  );
}
