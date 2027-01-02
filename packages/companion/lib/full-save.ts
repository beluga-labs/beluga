import { Directory, File, Paths } from 'expo-file-system';
import { fromB64 } from './b64';
import { pickFolder, savedFolder } from './saved';
import { store } from './store';

/**
 * A file the page saves (Full Beluga): fetched from the phone's own port with this run's secret, as the web view's
 * requests are, then put where the app's other saved files go. Only the page's own one-time download links.
 */
export async function saveFromFull(origin: string, entry: string, url: string, name: string): Promise<void> {
  const path = url.startsWith(origin) ? url.slice(origin.length) : url;
  if (!/^\/download\/[\w-]{16,128}$/.test(path)) return;
  const secret = entry.slice('/enter/'.length);
  const safe = safeName(name);
  try {
    await keep(await File.downloadFileAsync(`${origin}${path}`, new File(fresh(), safe), { headers: { cookie: `beluga_full=${secret}` } }));
  } catch (e) {
    store.toast({ text: `Couldn’t save it: ${(e as Error).message}`, tone: 'error' });
  }
}

/** A file the page made itself (a table as CSV, a picture). */
export async function saveData(name: string, b64: string): Promise<void> {
  try {
    const file = new File(fresh(), safeName(name));
    file.create();
    await file.write(fromB64(b64));
    await keep(file);
  } catch (e) {
    store.toast({ text: `Couldn’t save it: ${(e as Error).message}`, tone: 'error' });
  }
}

const safeName = (name: string): string => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'download';

/** An empty folder of the cache, for the one file on its way. */
function fresh(): Directory {
  const dir = new Directory(Paths.cache, 'full-saving');
  if (dir.exists) dir.delete();
  dir.create();
  return dir;
}

async function keep(file: File): Promise<void> {
  const folder = savedFolder() ?? (await pickFolder());
  if (!folder) return;
  await file.copy(folder);
  store.toast({ text: `Saved ${file.name}`, tone: 'ok' });
}
