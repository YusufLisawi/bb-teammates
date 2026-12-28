// The look editor in a teammate's profile: color, shape and eyes, each a row
// of live previews. It opens from the pencil on their avatar.
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { PALETTE } from "../roster.js";
import { Blob, EYES, SHAPES } from "./Blob.js";

const EYE_LABEL: Record<(typeof EYES)[number], string> = {
  pills: "Calm",
  dots: "Dots",
  slant: "Cool",
  happy: "Happy",
  sleepy: "Sleepy",
  wide: "Curious",
  wink: "Wink",
  sparkle: "Sparkle",
  determined: "Focused",
  surprised: "Wow",
  shades: "Shades",
};

function Label({ children }: { children: string }) {
  return (
    <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
      {children}
    </div>
  );
}

export function LookEditor({
  name,
  color,
  shape,
  eyes,
  onChange,
}: {
  name: string;
  color: string;
  shape: string;
  eyes: string;
  onChange: (patch: { color?: string; shape?: string; eyes?: string }) => void;
}) {
  return (
    <div className="mb-2 flex flex-col gap-4 rounded-2xl bg-muted/40 p-3.5">
      <div>
        <Label>Color</Label>
        <div className="grid grid-cols-9 gap-1.5">
          {PALETTE.map((option) => (
            <button
              key={option}
              type="button"
              aria-label={`Color ${option}`}
              aria-pressed={color === option}
              onClick={() => onChange({ color: option })}
              className={cn(
                "aspect-square w-full max-w-7 justify-self-center rounded-full transition-transform duration-150 hover:scale-110",
                color === option &&
                  "ring-2 ring-foreground ring-offset-2 ring-offset-background",
              )}
              style={{ background: option }}
            />
          ))}
        </div>
        <CustomColor
          color={color}
          onChange={(next) => onChange({ color: next })}
        />
      </div>
      <div>
        <Label>Shape</Label>
        <div className="grid grid-cols-8 gap-1">
          {SHAPES.map((option) => (
            <button
              key={option}
              type="button"
              aria-label={`Shape ${option}`}
              aria-pressed={shape === option}
              title={option}
              onClick={() => onChange({ shape: option })}
              className={cn(
                "grid aspect-square place-items-center rounded-xl transition-colors hover:bg-background",
                shape === option &&
                  "bg-background shadow-sm ring-1 ring-border",
              )}
            >
              <Blob
                name={name}
                color={color}
                shape={option}
                eyes={eyes}
                size={28}
              />
            </button>
          ))}
        </div>
      </div>
      <div>
        <Label>Eyes</Label>
        <div className="grid grid-cols-4 gap-1 sm:grid-cols-6">
          {EYES.map((option) => (
            <button
              key={option}
              type="button"
              aria-label={`Eyes ${EYE_LABEL[option]}`}
              aria-pressed={eyes === option}
              onClick={() => onChange({ eyes: option })}
              className={cn(
                "flex flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-background",
                eyes === option &&
                  "bg-background text-foreground shadow-sm ring-1 ring-border",
              )}
            >
              <Blob
                name={name}
                color={color}
                shape={shape}
                eyes={option}
                size={30}
              />
              {EYE_LABEL[option]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** "#abc" → "#aabbcc", for the native color picker. */
function sixDigits(color: string): string {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/iu.exec(color);
  if (short)
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  return /^#[0-9a-f]{6}/iu.test(color) ? color.slice(0, 7) : "#6366f1";
}

/** Any color: the system color picker, or a hex code typed in. */
function CustomColor({
  color,
  onChange,
}: {
  color: string;
  onChange: (color: string) => void;
}) {
  const custom = !(PALETTE as readonly string[]).includes(color.toLowerCase());
  const [hex, setHex] = useState(color);
  useEffect(() => setHex(color), [color]);
  return (
    <div className="mt-3 flex items-center gap-2.5">
      <label
        title="Pick any color"
        className={cn(
          "relative grid size-7 shrink-0 cursor-pointer place-items-center rounded-full transition-transform duration-150 hover:scale-110",
          custom &&
            "ring-2 ring-foreground ring-offset-2 ring-offset-background",
        )}
        style={{
          background: custom
            ? color
            : "conic-gradient(from 0deg, #ef4444, #f59e0b, #eab308, #22c55e, #06b6d4, #3b82f6, #8b5cf6, #ec4899, #ef4444)",
        }}
      >
        <input
          type="color"
          value={sixDigits(color)}
          onChange={(event) => onChange(event.target.value)}
          aria-label="Pick any color"
          className="absolute inset-0 size-full cursor-pointer rounded-full opacity-0"
        />
      </label>
      <input
        value={hex}
        onChange={(event) => {
          const next = event.target.value.trim();
          setHex(next);
          const normalized = next.startsWith("#") ? next : `#${next}`;
          if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu.test(normalized))
            onChange(normalized.toLowerCase());
        }}
        spellCheck={false}
        maxLength={7}
        aria-label="Hex color"
        placeholder="#6366f1"
        className="h-7 w-[5.5rem] rounded-lg bg-background px-2 font-mono text-xs uppercase outline-none ring-1 ring-border/70 placeholder:normal-case placeholder:text-muted-foreground focus:ring-border"
      />
      <span className="text-[11px] text-muted-foreground">
        Any color you like
      </span>
    </div>
  );
}
