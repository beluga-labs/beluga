import { documentMime, kindWords, sizeWords } from '@beluga/core/sentinel/columns.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { type RunMade, baseName } from '@beluga/core/sentinel/whale-file-model.js';
import { READ_AHEAD, SoundPlayer, mediaUrl } from '../../components/SoundPlayer.js';
import { useApi } from '../../lib/beluga.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './files.module.css';

/** A sound a whale made for you: one press plays it here. Its name opens it, as any file's card does. */
export function SoundCard({ item, file, stamp, onOpen }: { item: Sentinel; file: RunMade; stamp?: number; onOpen: () => void }) {
  const api = useApi();
  const a = useSentinelActions();
  const name = baseName(file.name);
  const load = async (asked: boolean): Promise<string | undefined> => {
    if (!asked && file.size > READ_AHEAD) return undefined;
    const doc = await api.sentinel.file(item.id, file.name);
    if (doc.tooBig) throw new Error('Too big');
    return mediaUrl(doc.mime, doc.base64 ?? '');
  };
  return (
    <div className={s.card} data-whale-file={file.name}>
      <SoundPlayer className={s.sound} name={name} version={`${item.id}/${file.name}/${file.size}/${stamp ?? ''}`} load={load} onOpen={() => void a.act(() => api.sentinel.fileOpen(item.id, file.name, 'open'))} />
      <button type="button" className={s.about} title={file.name} onClick={onOpen}>
        <span className={s.name} translate="no">{name}</span>
        <span className={s.kind}>{`${kindWords(name, documentMime(file.name))} · ${sizeWords(file.size)}`}</span>
      </button>
    </div>
  );
}
