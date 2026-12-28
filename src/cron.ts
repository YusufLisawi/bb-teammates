// Scheduled jobs: whose they are, and a cron schedule in plain words.

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const clock = (hour: number, minute: number) => {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
};

/** "every day", "weekdays", "Mondays, Thursdays"; null when it isn't that simple. */
function daysOf(dow: string): string | null {
  if (dow === "*") return "every day";
  if (dow === "1-5") return "weekdays";
  if (dow === "0,6" || dow === "6,0") return "weekends";
  if (!/^[0-7](,[0-7])*$/u.test(dow)) return null;
  return dow
    .split(",")
    .map((day) => `${DAYS[Number(day) % 7]}s`)
    .join(", ");
}

const sentence = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** "Weekdays at 9:00 AM", "Every 15 minutes, 9:00 AM–5:45 PM"; else the cron itself. */
export function describeCron(cron: string): string {
  const [minute = "", hour = "", dom = "", month = "", dow = ""] = cron
    .trim()
    .split(/\s+/u);
  if (month !== "*") return cron;
  const list = /^\d+(,\d+)*$/u;
  if (dom !== "*") {
    return /^\d+$/u.test(dom) &&
      dow === "*" &&
      /^\d+$/u.test(minute) &&
      /^\d+$/u.test(hour)
      ? `Monthly on day ${dom} at ${clock(Number(hour), Number(minute))}`
      : cron;
  }
  const days = daysOf(dow);
  if (!days) return cron;
  const suffix = dow === "*" ? "" : `, ${days}`;

  // Set times: "Weekdays at 12:00 PM, 3:00 PM".
  if (/^\d+$/u.test(minute) && list.test(hour)) {
    const at = hour
      .split(",")
      .map((value) => clock(Number(value), Number(minute)))
      .join(", ");
    return `${sentence(days)} at ${at}`;
  }
  if (minute === "0" && /^\*\/\d+$/u.test(hour))
    return `Every ${hour.slice(2)} hours${suffix}`;

  // Several times an hour, all day or between two hours.
  const step = /^\*\/(\d+)$/u.exec(minute)?.[1];
  const minutes = step
    ? Array.from({ length: Math.ceil(60 / Number(step)) }, (_, n) => n * Number(step))
    : list.test(minute)
      ? minute.split(",").map(Number)
      : null;
  const range = /^(\d+)-(\d+)$/u.exec(hour);
  if (!minutes || (hour !== "*" && !range)) return cron;
  const often =
    step === "1"
      ? "Every minute"
      : step
        ? `Every ${step} minutes`
        : minutes.length === 1
          ? "Every hour"
          : minutes.length === 2
            ? "Twice an hour"
            : `${minutes.length} times an hour`;
  const between = range
    ? `, ${clock(Number(range[1]), minutes[0]!)}–${clock(Number(range[2]), minutes.at(-1)!)}`
    : "";
  return `${often}${between}${suffix}`;
}

/**
 * A reminder for the user ("Remind me at 5…"), rather than a teammate's own
 * job: named one, or its prompt opens by asking for one.
 */
export function remindsUser(name: string, prompt: string): boolean {
  const start = prompt.replace(/^\s*\[chat:[^\]]*\]\s*/iu, "").slice(0, 60);
  return /\breminders?\b/iu.test(name) || /^\W*remind\b/iu.test(start);
}
