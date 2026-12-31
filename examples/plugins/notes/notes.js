/**
 * What both pages share: the notes, one key each in beluga.storage, and which one is open.
 * The other page hears each change (`beluga.on('storage')`), so the list follows what you write.
 */
const PREFIX = 'note:';
const OPEN = 'open';

/** All notes, the newest first: { id, text, at, chat? }. */
export async function all() {
  const kept = await beluga.storage.all();
  return Object.entries(kept)
    .filter(([key]) => key.startsWith(PREFIX))
    .map(([key, note]) => ({ ...note, id: key.slice(PREFIX.length) }))
    .sort((a, b) => b.at - a.at);
}

export const read = (id) => beluga.storage.get(PREFIX + id);
export const write = (id, note) => beluga.storage.set(PREFIX + id, note);
export const remove = (id) => beluga.storage.remove(PREFIX + id);

export const opened = () => beluga.storage.get(OPEN);
export const open = (id) => beluga.storage.set(OPEN, id);

/** Keeps a new empty note and opens it. */
export async function add(id = newId()) {
  await write(id, { text: '', at: Date.now() });
  await open(id);
  return id;
}
export const newId = () => Date.now().toString(36);

/** Its first line is its name. */
export const nameOf = (note) => note?.text.trim().split('\n', 1)[0].slice(0, 80) || 'New note';
