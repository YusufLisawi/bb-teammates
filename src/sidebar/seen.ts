// Whether bb shows this sidebar. On a phone it's only drawn while its drawer is
// open, so having drawn it once counts, also after a reload.
const SEEN_KEY = "teammates:sidebar-seen:v1";
let seen = false;
try {
  seen = window.localStorage.getItem(SEEN_KEY) === "1";
} catch {
  // Asked again next time.
}
const listeners = new Set<() => void>();

export const sidebarSeen = {
  get: () => seen,
  mark: () => {
    if (seen) return;
    seen = true;
    try {
      window.localStorage.setItem(SEEN_KEY, "1");
    } catch {
      // Only remembered for this visit.
    }
    for (const listener of listeners) listener();
  },
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
