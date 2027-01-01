import { baseName } from '@beluga/shared/os-path.js';
import { READ_AHEAD, SoundPlayer, mediaUrl } from '../components/SoundPlayer.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { openWithDefaultApp } from '../lib/files.js';
import s from './images.module.css';

/** A sound a message shows by its path (`![Rain](/…/rain.wav)`): one press plays it there. */
export function ChatSound({ path, alt }: { readonly path: string; readonly alt: string }) {
  const { client } = useBeluga();
  const load = async (asked: boolean): Promise<string | undefined> => {
    const at = await client.api.session.localLocation(path, false);
    if (!asked && (await client.api.files.version(at)).size > READ_AHEAD) return undefined;
    const { mediaType, data } = await client.api.files.readImageFile(at);
    return mediaUrl(mediaType, data);
  };
  const open = (): void =>
    void openWithDefaultApp(client, path).catch((err: unknown) => toast(client, `Couldn't open the sound: ${err instanceof Error ? err.message : String(err)}`, 'error'));
  return <SoundPlayer className={s.sound} name={alt.trim() || baseName(path)} title version={path} load={load} onOpen={open} />;
}
