// Teammate avatars: a soft colored blob with eyes. Every few seconds they blink
// or glance around, and they bob while responding. The shape and eyes come
// from AGENT.md (`shape:`, `eyes:`) or, when unset, from the name.
import { useEffect, useId, useState, type ReactNode } from "react";

export const SHAPES = [
  "round",
  "squircle",
  "drop",
  "dome",
  "pill",
  "clover",
  "can",
  "oval",
  "egg",
  "cloud",
  "flower",
  "ghost",
  "cat",
  "mochi",
  "pebble",
  "star",
] as const;
export const EYES = [
  "pills",
  "dots",
  "slant",
  "happy",
  "sleepy",
  "wide",
  "wink",
  "sparkle",
  "determined",
  "surprised",
  "shades",
] as const;
export type BlobShape = (typeof SHAPES)[number];
export type BlobEyes = (typeof EYES)[number];

function hash(text: string): number {
  let value = 2166136261;
  for (const char of text)
    value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return value >>> 0;
}

export function blobLook(
  name: string,
  shape?: string | null,
  eyes?: string | null,
): { shape: BlobShape; eyes: BlobEyes } {
  const seed = hash(name.toLowerCase());
  return {
    shape: (SHAPES as readonly string[]).includes(shape ?? "")
      ? (shape as BlobShape)
      : SHAPES[seed % SHAPES.length]!,
    eyes: (EYES as readonly string[]).includes(eyes ?? "")
      ? (eyes as BlobEyes)
      : EYES[(seed >>> 4) % EYES.length]!,
  };
}

function starPoints(
  cx: number,
  cy: number,
  outer: number,
  inner: number,
): string {
  const points: string[] = [];
  for (let index = 0; index < 10; index += 1) {
    const radius = index % 2 === 0 ? outer : inner;
    const angle = -Math.PI / 2 + (index * Math.PI) / 5;
    points.push(
      `${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`,
    );
  }
  return points.join(" ");
}

/** Body shapes on a 100×100 canvas, in one color (used for the fill and as a clip). */
function Body({ shape, fill }: { shape: BlobShape; fill: string }) {
  switch (shape) {
    case "round":
      return <circle cx="50" cy="52" r="40" fill={fill} />;
    case "squircle":
      return (
        <rect
          x="12"
          y="14"
          width="76"
          height="76"
          rx="26"
          fill={fill}
          transform="rotate(-5 50 52)"
        />
      );
    case "drop":
      return (
        <path
          d="M50 8 C58 22 88 36 88 60 A38 36 0 1 1 12 60 C12 36 42 22 50 8Z"
          fill={fill}
        />
      );
    case "dome":
      return (
        <path
          d="M12 70 C8 36 30 14 54 14 C80 14 94 36 90 62 C87 86 62 90 46 88 C26 86 13 82 12 70Z"
          fill={fill}
        />
      );
    case "pill":
      return (
        <rect
          x="6"
          y="28"
          width="88"
          height="50"
          rx="25"
          fill={fill}
          transform="rotate(16 50 53)"
        />
      );
    case "clover":
      return (
        <g fill={fill}>
          <circle cx="34" cy="36" r="22" />
          <circle cx="66" cy="36" r="22" />
          <circle cx="34" cy="68" r="22" />
          <circle cx="66" cy="68" r="22" />
          <rect x="30" y="32" width="40" height="40" />
        </g>
      );
    case "can":
      return (
        <rect
          x="18"
          y="12"
          width="64"
          height="82"
          rx="20"
          fill={fill}
          transform="rotate(-16 50 53)"
        />
      );
    case "oval":
      return <ellipse cx="50" cy="54" rx="44" ry="36" fill={fill} />;
    case "egg":
      return (
        <path
          d="M50 10 C74 10 88 40 88 60 C88 80 72 92 50 92 C28 92 12 80 12 60 C12 40 26 10 50 10Z"
          fill={fill}
        />
      );
    case "cloud":
      return (
        <g fill={fill}>
          <circle cx="32" cy="58" r="22" />
          <circle cx="55" cy="45" r="27" />
          <circle cx="74" cy="60" r="20" />
          <rect x="18" y="56" width="68" height="28" rx="14" />
        </g>
      );
    case "flower":
      return (
        <g fill={fill}>
          {[0, 72, 144, 216, 288].map((angle) => (
            <circle
              key={angle}
              cx={50 + 24 * Math.cos(((angle - 90) * Math.PI) / 180)}
              cy={52 + 24 * Math.sin(((angle - 90) * Math.PI) / 180)}
              r="19"
            />
          ))}
          <circle cx="50" cy="52" r="27" />
        </g>
      );
    case "ghost":
      return (
        <path
          d="M18 52 C18 28 32 12 50 12 C68 12 82 28 82 52 L82 86 Q76 79 69 86 Q62 93 55 86 Q50 80 45 86 Q38 93 31 86 Q24 79 18 86Z"
          fill={fill}
        />
      );
    case "cat":
      return (
        <g fill={fill} stroke={fill} strokeWidth="6" strokeLinejoin="round">
          <path d="M22 40 L25 12 L46 28Z" />
          <path d="M78 40 L75 12 L54 28Z" />
          <circle cx="50" cy="57" r="34" stroke="none" />
        </g>
      );
    case "mochi":
      return (
        <path
          d="M8 68 C8 40 30 26 50 26 C70 26 92 40 92 68 C92 84 74 90 50 90 C26 90 8 84 8 68Z"
          fill={fill}
        />
      );
    case "pebble":
      return (
        <path
          d="M50 12 C57 12 61 17 65 23 L88 68 C93 79 86 88 75 88 L25 88 C14 88 7 79 12 68 L35 23 C39 17 43 12 50 12Z"
          fill={fill}
        />
      );
    case "star":
      return (
        <polygon
          points={starPoints(50, 56, 40, 22)}
          fill={fill}
          stroke={fill}
          strokeWidth="12"
          strokeLinejoin="round"
        />
      );
  }
}

/** Where the eyes sit for each shape (its visual middle). */
const EYE_Y: Partial<Record<BlobShape, number>> = {
  cloud: 4,
  ghost: -6,
  cat: 4,
  mochi: 8,
  pebble: 10,
  star: 4,
  flower: -2,
  egg: 4,
};

const INK = "rgba(20,20,24,0.9)";

function Eyes({
  eyes,
  glance,
  blink,
}: {
  eyes: BlobEyes;
  glance: number;
  blink: boolean;
}) {
  const style = {
    transform: `translateX(${glance}px) scaleY(${blink ? 0.12 : 1})`,
    transformBox: "fill-box" as const,
    transformOrigin: "center",
    transition: "transform 160ms ease",
  };
  const blush = (
    <g fill="#ff6b8a" opacity="0.35">
      <ellipse cx="30" cy="66" rx="6" ry="3.5" />
      <ellipse cx="70" cy="66" rx="6" ry="3.5" />
    </g>
  );
  let face: ReactNode;
  switch (eyes) {
    case "pills":
      face = (
        <g fill={INK}>
          <rect x="37" y="44" width="8" height="20" rx="4" />
          <rect x="55" y="44" width="8" height="20" rx="4" />
        </g>
      );
      break;
    case "dots":
      face = (
        <g fill={INK}>
          <circle cx="40" cy="54" r="6" />
          <circle cx="60" cy="54" r="6" />
        </g>
      );
      break;
    case "slant":
      face = (
        <g fill={INK}>
          <rect
            x="36"
            y="44"
            width="8"
            height="18"
            rx="4"
            transform="rotate(18 40 53)"
          />
          <rect
            x="56"
            y="44"
            width="8"
            height="18"
            rx="4"
            transform="rotate(18 60 53)"
          />
        </g>
      );
      break;
    case "happy":
      return (
        <>
          {blush}
          <g
            style={style}
            fill="none"
            stroke={INK}
            strokeWidth="6"
            strokeLinecap="round"
          >
            <path d="M33 56 Q39 46 45 56" />
            <path d="M55 56 Q61 46 67 56" />
          </g>
        </>
      );
    case "sleepy":
      face = (
        <g fill="none" stroke={INK} strokeWidth="5.5" strokeLinecap="round">
          <path d="M33 54 Q39 60 45 54" />
          <path d="M55 54 Q61 60 67 54" />
        </g>
      );
      break;
    case "wide":
      face = (
        <g>
          <circle cx="39" cy="53" r="10" fill="#fff" />
          <circle cx="61" cy="53" r="10" fill="#fff" />
          <circle cx="40.5" cy="54" r="5.5" fill={INK} />
          <circle cx="62.5" cy="54" r="5.5" fill={INK} />
        </g>
      );
      break;
    case "wink":
      return (
        <>
          {blush}
          <g style={style}>
            <rect x="36" y="44" width="8" height="19" rx="4" fill={INK} />
            <path
              d="M54 55 Q60 46 66 55"
              fill="none"
              stroke={INK}
              strokeWidth="6"
              strokeLinecap="round"
            />
          </g>
        </>
      );
    case "sparkle":
      face = (
        <g>
          <circle cx="39" cy="54" r="7.5" fill={INK} />
          <circle cx="61" cy="54" r="7.5" fill={INK} />
          <circle cx="36.5" cy="51" r="2.6" fill="#fff" />
          <circle cx="58.5" cy="51" r="2.6" fill="#fff" />
          <circle cx="41" cy="57" r="1.2" fill="#fff" />
          <circle cx="63" cy="57" r="1.2" fill="#fff" />
        </g>
      );
      break;
    case "determined":
      face = (
        <g>
          <path
            d="M31 41 L46 46"
            stroke={INK}
            strokeWidth="5"
            strokeLinecap="round"
          />
          <path
            d="M69 41 L54 46"
            stroke={INK}
            strokeWidth="5"
            strokeLinecap="round"
          />
          <rect x="36" y="50" width="8" height="14" rx="4" fill={INK} />
          <rect x="56" y="50" width="8" height="14" rx="4" fill={INK} />
        </g>
      );
      break;
    case "surprised":
      face = (
        <g>
          <circle cx="39" cy="51" r="7" fill={INK} />
          <circle cx="61" cy="51" r="7" fill={INK} />
          <circle cx="37" cy="49" r="2" fill="#fff" />
          <circle cx="59" cy="49" r="2" fill="#fff" />
          <ellipse cx="50" cy="69" rx="4" ry="5" fill={INK} />
        </g>
      );
      break;
    case "shades":
      face = (
        <g>
          <path
            d="M28 46 H72 V52 C72 60 66 64 59 64 C54 64 51 60 50 55 C49 60 46 64 41 64 C34 64 28 60 28 52Z"
            fill={INK}
          />
          <path
            d="M33 50 L40 50"
            stroke="#fff"
            strokeOpacity="0.55"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </g>
      );
      break;
  }
  return <g style={style}>{face}</g>;
}

const reducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Blinks and glances at random, a few seconds apart. */
function useAlive(): { blink: boolean; glance: number } {
  const [blink, setBlink] = useState(false);
  const [glance, setGlance] = useState(0);
  useEffect(() => {
    if (reducedMotion()) return;
    let timer = 0;
    const next = () => {
      timer = window.setTimeout(
        () => {
          if (Math.random() < 0.6) {
            setBlink(true);
            timer = window.setTimeout(() => {
              setBlink(false);
              next();
            }, 140);
          } else {
            setGlance(Math.random() < 0.5 ? -4 : 4);
            timer = window.setTimeout(
              () => {
                setGlance(0);
                next();
              },
              900 + Math.random() * 600,
            );
          }
        },
        2500 + Math.random() * 5000,
      );
    };
    next();
    return () => window.clearTimeout(timer);
  }, []);
  return { blink, glance };
}

export function Blob({
  name,
  color,
  shape,
  eyes,
  size,
  busy = false,
}: {
  name: string;
  color: string;
  shape?: string | null;
  eyes?: string | null;
  size: number;
  busy?: boolean;
}) {
  const look = blobLook(name, shape, eyes);
  const { blink, glance } = useAlive();
  const id = useId().replace(/[^a-zA-Z0-9_-]/gu, "");
  const dy = EYE_Y[look.shape] ?? 0;
  // Light from the top left: a soft highlight and a gentle shade underneath,
  // so the blobs feel squishy rather than flat. Small sizes skip the detail.
  const detailed = size >= 22;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden
      className="shrink-0 overflow-visible"
      style={
        busy && !reducedMotion()
          ? { animation: "team-blob-bob 0.9s ease-in-out infinite" }
          : undefined
      }
    >
      <style>
        {
          "@keyframes team-blob-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-6%)}}"
        }
      </style>
      {detailed ? (
        <defs>
          <clipPath id={`clip-${id}`}>
            <Body shape={look.shape} fill="#000" />
          </clipPath>
          <radialGradient id={`shine-${id}`} cx="0.3" cy="0.22" r="0.75">
            <stop offset="0" stopColor="#fff" stopOpacity="0.34" />
            <stop offset="0.45" stopColor="#fff" stopOpacity="0.08" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
        </defs>
      ) : null}
      <Body shape={look.shape} fill={color} />
      {detailed ? (
        <g clipPath={`url(#clip-${id})`}>
          <rect
            x="0"
            y="0"
            width="100"
            height="100"
            fill={`url(#shine-${id})`}
          />
          <ellipse cx="54" cy="100" rx="52" ry="22" fill="#000" opacity="0.1" />
        </g>
      ) : null}
      <g transform={dy ? `translate(0 ${dy})` : undefined}>
        <Eyes eyes={look.eyes} glance={glance} blink={blink} />
      </g>
    </svg>
  );
}
