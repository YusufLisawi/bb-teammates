// bb's model picker for a teammate. The picker also reports values nobody
// picked: it fills in what is missing (a speed tier, a thinking level the model
// has) as soon as it shows. Only a real change goes to `onPick`.
import { useRef, useState } from "react";
import {
  experimental_ProviderModelPicker as ProviderModelPicker,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";

export type ModelValue = ExperimentalProviderModelPickerValue;

/** What the picker shows for a teammate, or null when there's no model yet. */
export function modelValue(from: {
  provider: string | null;
  model: string | null;
  reasoning: string | null;
  speed?: string | null;
}): ModelValue | null {
  if (!from.provider || !from.model) return null;
  return {
    providerId: from.provider,
    model: from.model,
    reasoningLevel: (from.reasoning ?? "medium") as ModelValue["reasoningLevel"],
    ...(from.speed
      ? { serviceTier: from.speed as ModelValue["serviceTier"] }
      : {}),
  };
}

const same = (a: ModelValue | null, b: ModelValue | null) =>
  a !== null &&
  b !== null &&
  a.providerId === b.providerId &&
  a.model === b.model &&
  a.reasoningLevel === b.reasoningLevel &&
  (a.serviceTier ?? "default") === (b.serviceTier ?? "default");

export function ModelPicker({
  value,
  onPick,
  hostId,
  className,
}: {
  value: ModelValue;
  onPick: (next: ModelValue) => Promise<unknown> | void;
  hostId: string | null;
  className?: string;
}) {
  const [filledIn, setFilledIn] = useState<ModelValue | null>(null);
  const [pending, setPending] = useState<ModelValue | null>(null);
  const sent = useRef<ModelValue | null>(null);
  return (
    <ProviderModelPicker
      value={pending ?? (same(filledIn, value) ? filledIn! : value)}
      onChange={(next) => {
        if (same(next, value)) {
          setFilledIn(next);
          return;
        }
        // The same report again while it's being saved.
        if (same(next, sent.current)) return;
        sent.current = next;
        setPending(next);
        void Promise.resolve(onPick(next)).finally(() => {
          setPending(null);
          // A later pick of the same model counts again.
          window.setTimeout(() => {
            if (sent.current === next) sent.current = null;
          }, 2_000);
        });
      }}
      routing={hostId ? { kind: "host", hostId } : undefined}
      className={className}
    />
  );
}
