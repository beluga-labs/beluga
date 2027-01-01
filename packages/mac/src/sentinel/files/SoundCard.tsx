import { useEffect, useRef, useState } from 'react';
import { type DocumentRead, documentMime, kindWords, sizeWords } from '@beluga/core/sentinel/columns.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { type RunMade, baseName } from '@beluga/core/sentinel/whale-file-model.js';
import { clockOf } from '@beluga/shared/call-notes.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { useApi } from '../../lib/beluga.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './files.module.css';

// shortcut: a longer sound says its length only once it is played; read its start alone when that matters.
const READ_AHEAD = 8 * 1024 * 1024;

let playing: HTMLAudioElement | undefined;
/** One sound at a time: this one plays now, the one before stops. */
export function playsAlone(el: HTMLAudioElement): void {
  if (playing !== el) playing?.pause();
  playing = el;
}

/** A URL for a video's or a sound's bytes. Whoever makes one revokes it. */
export const mediaUrl = (doc: DocumentRead): string | undefined => (doc.base64 ? URL.createObjectURL(new Blob([Uint8Array.from(atob(doc.base64), (c) => c.charCodeAt(0))], { type: doc.mime })) : undefined);

const lengthText = (seconds: number): string => (seconds < 10 ? `${seconds.toFixed(1)} s` : clockOf(0, seconds * 1000));

/** A sound a whale made for you: one press plays it here. Its name opens it, as any file's card does. */
export function SoundCard({ item, file, stamp, onOpen }: { item: Sentinel; file: RunMade; stamp?: number; onOpen: () => void }) {
  const api = useApi();
  const a = useSentinelActions();
  const audio = useRef<HTMLAudioElement>(null);
  const [wanted, setWanted] = useState(file.size <= READ_AHEAD);
  // Pressed before its bytes came: it plays as soon as it can.
  const [pressed, setPressed] = useState(false);
  const [url, setUrl] = useState<string>();
  const [length, setLength] = useState<number>();
  const [at, setAt] = useState(0);
  const [on, setOn] = useState(false);
  const [wrong, setWrong] = useState<string>();
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    let made: string | undefined;
    setWrong(undefined);
    api.sentinel.file(item.id, file.name).then(
      (doc) => {
        if (!alive) return;
        made = mediaUrl(doc);
        setUrl(made);
        if (!made) setWrong(doc.tooBig ? 'Too big to play here' : 'There is no sound in it');
      },
      () => alive && setWrong('Can’t be read now'),
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [api, item.id, file.name, file.size, stamp, wanted]);
  const name = baseName(file.name);
  const press = (): void => {
    setWanted(true);
    if (!url) setPressed(!pressed);
    else if (on) audio.current?.pause();
    else void audio.current?.play().catch(() => undefined);
  };
  const going = on || (pressed && !url);
  return (
    <div className={s.card} data-whale-file={file.name}>
      <div className={s.sound} data-wrong={wrong ? '' : undefined}>
        {wrong ? (
          <>
            <span className={s.wrong} role="status">{wrong}</span>
            <Button size="small" icon="external" onClick={() => void a.act(() => api.sentinel.fileOpen(item.id, file.name, 'open'))}>
              Open in Default App
            </Button>
          </>
        ) : (
          <>
            <button type="button" className={s.play} aria-label={`${going ? 'Pause' : 'Play'} ${name}`} title={going ? 'Pause' : 'Play'} onClick={press}>
              <Icon name={going ? 'pause' : 'play'} size={14} />
            </button>
            <span className={s.track} aria-hidden="true">
              <i style={{ width: `${length ? Math.min(100, (at / length) * 100) : 0}%` }} />
            </span>
            {length !== undefined ? <span className={s.length}>{lengthText(length)}</span> : null}
          </>
        )}
        {url ? (
          <audio
            ref={audio}
            src={url}
            preload="auto"
            autoPlay={pressed}
            onDurationChange={(e) => setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : undefined)}
            onPlay={(e) => (playsAlone(e.currentTarget), setOn(true), setPressed(false))}
            onPause={() => setOn(false)}
            onEmptied={() => (setOn(false), setAt(0))}
            onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
            onEnded={() => setAt(0)}
            onError={() => setWrong('This sound can’t be played here')}
          />
        ) : null}
      </div>
      <button type="button" className={s.about} title={file.name} onClick={onOpen}>
        <span className={s.name} translate="no">{name}</span>
        <span className={s.kind}>{`${kindWords(name, documentMime(file.name))} · ${sizeWords(file.size)}`}</span>
      </button>
    </div>
  );
}
