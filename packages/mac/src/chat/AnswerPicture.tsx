import { type ReactNode, createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { cx } from '../components/ui.js';
import { useBeluga } from '../lib/beluga.js';
import { Thumb } from './ChatImages.js';
import { type ChatImage, imageGone, knownMissing, loadImage, setMissing, useHeldUrl, useImage } from './images.js';
import { partPicture } from './part-pictures.js';
import s from './images.module.css';

/** A file that isn't there is looked for once more after this long: it may be just being written. */
const LOOK_AGAIN_MS = 400;

const InRow = createContext(false);

/** A paragraph of nothing but pictures: it closes up as they leave. */
export function PictureRow({ className, count, children }: { readonly className?: string; readonly count: number; readonly children: ReactNode }) {
  return (
    <div className={cx(s.pictures, className)} data-pictures data-count={count > 1 ? 'many' : 'one'}>
      <InRow.Provider value>{children}</InRow.Provider>
    </div>
  );
}

interface Props {
  readonly image: ChatImage;
  /** Every picture of the message, for the lightbox. */
  readonly all: readonly ChatImage[];
  /** The answer is still being written. */
  readonly live: boolean;
}

/** A picture in an answer. One whose file is gone leaves the answer instead of saying so (part-pictures.ts). */
export function AnswerPicture(props: Props) {
  const inRow = useContext(InRow);
  const picture = <Picture {...props} />;
  // Among words, it gets a row of its own to close.
  return inRow ? picture : <span className={cx(s.pictures, s.alone)} data-pictures>{picture}</span>;
}

function Picture({ image, all, live }: Props) {
  const { client } = useBeluga();
  const api = client.api;
  const [again, setAgain] = useState(0);
  const state = useImage(api, image, 'thumb', again);
  const [away, setAway] = useState(() => knownMissing(api, image));
  const [leaving, setLeaving] = useState(false);
  // The picture as it last was fades, if this message showed it before its file went.
  const [last, setLast] = useState<string>();
  if (state.status === 'ready' && state.url !== last) setLast(state.url);
  useHeldUrl(last);
  const el = useRef<HTMLButtonElement>(null);
  const gone = state.status === 'error' && imageGone(state.error);

  useEffect(() => {
    if (state.status !== 'ready') return;
    setMissing(api, image, false);
    setAway(false);
  }, [state.status]);

  // Never while the answer is being written: an agent may name a picture before it saves it.
  useEffect(() => {
    if (!gone || live || away || leaving) return;
    let alive = true;
    const t = setTimeout(() => {
      loadImage(api, image, 'thumb').then(
        () => alive && setAgain((n) => n + 1),
        (err: unknown) => alive && (imageGone(err instanceof Error ? err.message : String(err)) ? setLeaving(true) : setAgain((n) => n + 1)),
      );
    }, LOOK_AGAIN_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [gone, live, away, leaving]);

  useLayoutEffect(() => {
    if (!leaving || !el.current) return;
    setMissing(api, image, true);
    return partPicture(el.current, () =>
      flushSync(() => {
        setAway(true);
        setLeaving(false);
      }),
    );
  }, [leaving]);

  if (away && state.status !== 'ready') return null;
  if (gone) {
    return (
      <button ref={el} type="button" className={cx(s.thumb, !last && s.loading)} aria-hidden disabled tabIndex={-1}>
        {last ? <img src={last} alt="" draggable={false} /> : null}
      </button>
    );
  }
  // The lightbox steps past those that left.
  const shown = all.filter((i) => i.href === image.href || !knownMissing(api, i));
  return <Thumb image={image} all={shown} index={Math.max(0, shown.findIndex((i) => i.href === image.href))} tiled={false} />;
}
