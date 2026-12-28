// Names of the live updates the server sends to open pages. On their own, so the
// app can use them without the contract and its server-side packages.
export const ROOM_CHANGED = "room-changed";
/** The user read a chat up to `lastId` on some device: `{ channel, lastId }`. */
export const ROOM_READ = "room-read";
