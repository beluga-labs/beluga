import { useEffect, useRef, useState } from 'react';
import { clockOf } from '@beluga/shared/call-notes.js';
import { Icon } from './Icon.js';
import s from './sound-player.module.css';
import { Button, cx } from './ui.js';

// shortcut: a longer sound says its length only once it is played; read its start alone when that matters.
export const READ_AHEAD = 8 * 1024 * 1024;

let playing: HTMLMediaElement | undefined;
/** One sound at a time, wherever it is: this one plays now, the one before stops. */
export function playsAlone(el: HTMLMediaElement): void {
  if (playing !== el) playing?.pause();
  playing = el;
}

/** A URL for a video's or a sound's bytes. Whoever makes one revokes it. */
export const mediaUrl = (mime: string, base64: string): string => URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: mime }));

const lengthText = (seconds: number): string => (seconds < 10 ? `${seconds.toFixed(1)} s` : clockOf(0, seconds * 1000));

const whyNot = (err: unknown): string => {
  const said = err instanceof Error ? err.message : String(err);
  return /too (big|large)/i.test(said) ? 'Too big to play here' : /ENOENT|no such file|is not there|is gone/i.test(said) ? 'Sound not found' : 'Can’t be read now';
};

interface SoundPlayerProps {
  readonly name: string;
  /** Its name, shown over how far it is; a card that says it already leaves it out. */
  readonly title?: boolean;
  /** Another one reads the sound again. */
  readonly version?: string | number;
  /** Its bytes, as a URL the player revokes. Until it is `asked` for with a press, a big one (over READ_AHEAD) gives none. */
  readonly load: (asked: boolean) => Promise<string | undefined>;
  readonly onOpen: () => void;
  readonly className?: string | undefined;
}

/** A sound in a chat: one press plays it in its place. It sits in text too, so it is all spans. */
export function SoundPlayer({ name, title = false, version, load, onOpen, className }: SoundPlayerProps) {
  const audio = useRef<HTMLAudioElement>(null);
  const [big, setBig] = useState(false);
  const [asked, setAsked] = useState(false);
  // Pressed before its bytes came: it plays as soon as it can.
  const [pressed, setPressed] = useState(false);
  const [url, setUrl] = useState<string>();
  const [length, setLength] = useState<number>();
  const [at, setAt] = useState(0);
  const [on, setOn] = useState(false);
  const [wrong, setWrong] = useState<string>();
  const whole = big && asked;
  useEffect(() => {
    let alive = true;
    let made: string | undefined;
    setWrong(undefined);
    load(whole).then(
      (got) => {
        if (!alive) return void (got && URL.revokeObjectURL(got));
        made = got;
        setUrl(got);
        if (!got) setBig(true);
      },
      (err: unknown) => alive && setWrong(whyNot(err)),
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [version, whole]);
  const press = (): void => {
    setAsked(true);
    if (!url) setPressed(!pressed);
    else if (on) audio.current?.pause();
    else void audio.current?.play().catch(() => undefined);
  };
  const going = on || (pressed && !url);
  return (
    <span className={cx(s.sound, className)} data-wrong={wrong ? '' : undefined}>
      {wrong ? (
        <>
          {title ? <span className={s.title} translate="no">{name}</span> : null}
          <span className={s.wrong} role="status">{wrong}</span>
          <Button size="small" icon="external" onClick={onOpen}>
            Open in Default App
          </Button>
        </>
      ) : (
        <>
          <button type="button" className={s.play} aria-label={`${going ? 'Pause' : 'Play'} ${name}`} title={going ? 'Pause' : 'Play'} onClick={press}>
            <Icon name={going ? 'pause' : 'play'} size={14} />
          </button>
          <span className={s.middle}>
            {title ? <span className={s.title} translate="no">{name}</span> : null}
            <span className={s.track} aria-hidden="true">
              <i style={{ width: `${length ? Math.min(100, (at / length) * 100) : 0}%` }} />
            </span>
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
    </span>
  );
}
