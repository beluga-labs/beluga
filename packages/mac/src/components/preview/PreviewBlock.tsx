import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { type PreviewRef, type PreviewSize, PREVIEW_SIZES, SIZE_WIDTH, STILLS_DIR, parsePreviewRef, previewTitle, stillName } from '@beluga/shared/preview/ref.js';
import { SCRATCH_DIR } from '@beluga/shared/scratch-dir.js';
import { shareNameOf } from '@beluga/shared/share-names.js';
import { useImageUrl } from '../markdown/MdImage.js';
import { PreviewRecency, heightOf, isAwake, memoryKey, pictureOf, wake } from './preview-memory.js';
import { quoteInBox } from '../../chat/message-menu.js';
import { copyText } from '../../lib/copy.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { openExternal } from '../../lib/system.js';
import { useWindowActive } from '../../lib/window-active.js';
import { Icon } from '../Icon.js';
import { ActionsContext, ActionsDropdown, type ActionItem } from '../SpecMenu.js';
import { Button, IconButton, Segmented, Tip, cx } from '../ui.js';
import { PropControls } from './PropControls.js';
import { PreviewNotice, usePreviewHere } from './PreviewNotice.js';
import { AuditPanel, EventsStrip, ProblemCard } from './PreviewParts.js';
import { type ComponentWidth, COMPONENT_WIDTHS, DESKTOP, FRAME, type Fit, askToFix, fitOf, floatsOverFrame, pageLike, pageScale, propsForAgent, variantField } from './preview-model.js';
import { PIN_STATES, type PinState, usePreview } from './use-preview.js';
import s from './preview.module.css';

/**
 * A live preview (Settings › Experimental › Live previews): a component or page of the worktree,
 * built on this computer (src/preview) and drawn in a frame of its own, beside the props it was
 * given, which you can change. It's built only once it scrolls into view, follows the file as it
 * changes, and says what's wrong in plain words when it can't draw (the details go to your agent).
 */

/** How tall a page is shown (a component's frame takes its own height). */
const PAGE_HEIGHT = { regular: 420, expanded: 720 } as const;
const SIZE_LABEL: Readonly<Record<PreviewSize, string>> = { phone: 'Phone', tablet: 'Tablet', desktop: 'Desktop' };
/** Built a little before it scrolls into view, so it's there when you get to it. */
const AHEAD = '240px';
/** A frame this far off screen is unloaded (its memory, its connection), and loads again on the way back. */
const NEAR = '1200px';
/** Away from Beluga this long, frames are unloaded too (their builds and watchers let go); back, they draw again. */
const AWAY_MS = 2 * 60_000;

/** You've been away from Beluga's window a while (a moment away changes nothing). */
function useAwayLong(): boolean {
  const looking = useWindowActive();
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (looking) return setAway(false);
    const t = setTimeout(() => setAway(true), AWAY_MS);
    return () => clearTimeout(t);
  }, [looking]);
  return away;
}


/**
 * A ```beluga-preview block in a message that can draw here (Markdown.tsx checks with
 * usePreviewHere first, and shows PreviewNotice otherwise). `live`: still being written.
 */
export function PreviewBlock({ code, live, local }: { code: string; live: boolean; local: boolean }) {
  const ref = useMemo(() => parsePreviewRef(code), [code]);
  const { draws, wsId } = usePreviewHere(local);
  if (!ref) return live ? <Waiting text="Getting the preview ready…" /> : <PreviewNotice code={code} local={local} />;
  if (!draws || !wsId) return <PreviewNotice code={code} local={local} />;
  if (live) return <Waiting text={`Getting ${previewTitle(ref)} ready…`} />;
  return <PreviewView ref_={ref} wsId={wsId} />;
}

function Waiting({ text }: { text: string }) {
  return (
    <figure className={cx(s.preview, s.waiting)}>
      <div className={s.skeleton}>
        <span className={s.skeletonPulse} />
        {text}
      </div>
    </figure>
  );
}

/** Whether the element is (or is about to be) within `margin` of the screen. */
function useOnScreen(el: React.RefObject<HTMLElement | null>, margin: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') return setOn(true);
    const io = new IntersectionObserver((entries) => setOn(entries.some((e) => e.isIntersecting)), { rootMargin: margin });
    io.observe(node);
    return () => io.disconnect();
  }, [el, margin]);
  return on;
}

/** It came near the screen once: previews are built only then (and kept). */
function useSeen(el: React.RefObject<HTMLElement | null>): boolean {
  const near = useOnScreen(el, AHEAD);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (near) setSeen(true);
  }, [near]);
  return seen;
}

/** The box's width, kept up to date (a page is scaled to it). */
function useWidth(el: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = el.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => entry && setWidth(Math.round(entry.contentRect.width)));
    ro.observe(node);
    return () => ro.disconnect();
  }, [el]);
  return width;
}

/**
 * A preview: live, or paused when it's from an earlier turn of the conversation (it runs nothing
 * then, and shows its last picture until you ask for it live). Used in chat and in Files.
 */
export function PreviewView({ ref_: ref, wsId, embedded = false }: { ref_: PreviewRef; wsId: string; embedded?: boolean }) {
  const recent = useContext(PreviewRecency);
  const key = memoryKey(wsId, ref);
  // Decided as it appears: a picture when it asked to start as one (show: picture) or is from an
  // earlier turn; live otherwise. One that was live stays live while it's on screen, and one you
  // showed live stays so when it scrolls back (the chat draws only the rows near the screen).
  const [live, setLive] = useState(() => embedded || isAwake(key) || (recent && ref.show !== 'picture'));
  const goLive = (): void => {
    wake(key);
    setLive(true);
  };
  if (!live) return <PicturePreview ref_={ref} wsId={wsId} mode={recent ? 'picture' : 'paused'} onWake={goLive} />;
  return <LivePreview ref_={ref} wsId={wsId} embedded={embedded} />;
}

/** The tallest a picture is shown before it's cut, softly (a paused one shorter: it's from before). */
const PICTURE_MAX = { picture: 560, paused: 360 } as const;
/**
 * Pictures are taken at the screen's density (twice their size on a Retina screen, at most;
 * preview/tools.ts), on this Mac, so they're shown at that density: sharp, at their own size.
 */
const pictureScale = (): number => Math.min(2, window.devicePixelRatio || 1) || 1;

/**
 * A preview as a picture: one shown as a picture on purpose (`show: picture`: instant, nothing
 * built), or one from an earlier turn (paused, so a long chat stays light). One click makes it live.
 */
function PicturePreview({ ref_: ref, wsId, mode, onWake }: { ref_: PreviewRef; wsId: string; mode: 'picture' | 'paused'; onWake: () => void }) {
  const selfId = useApp((st) => st.selfId);
  const title = previewTitle(ref);
  const key = memoryKey(wsId, ref);
  const inMemory = pictureOf(key);
  // Not drawn this session: its picture in the worktree's scratch folder (the check's, or the last drawing's).
  const still = !inMemory && ref.target.kind !== 'url' ? { owner: selfId, share: shareNameOf(wsId), path: `${SCRATCH_DIR}/${STILLS_DIR}/${stillName(ref.target, ref.scene)}` } : undefined;
  const { url, error } = useImageUrl(still);
  const picture = inMemory ?? url;
  // Asked to show as a picture, but there's none (never checked): live instead.
  useEffect(() => {
    if (mode === 'picture' && !inMemory && (error || !still)) onWake();
  }, [mode, error]);
  const max = PICTURE_MAX[mode];
  const remembered = heightOf(key);
  const [size, setSize] = useState<{ w: number; h: number }>();
  const cut = (size ? size.h : remembered ?? 0) > max;
  const live = mode === 'picture' ? 'Try It Live' : 'Show Live';
  return (
    <figure className={cx(s.preview, s.paused)} data-preview={title}>
      <figcaption className={s.head}>
        <Icon name="eye" size={12} className={s.headIcon} />
        <span className={s.title}>{title}</span>
        {mode === 'paused' ? (
          <Tip label="Earlier previews rest, so a long chat stays light">
            <span className={s.pausedChip}>Paused</span>
          </Tip>
        ) : (
          <Tip label="A picture of it, drawn when your agent checked it">
            <span className={s.pausedChip}>Picture</span>
          </Tip>
        )}
        <span className={s.grow} />
        <Button size="small" variant="quiet" icon="play" onClick={onWake}>
          {live}
        </Button>
      </figcaption>
      {ref.note ? <div className={s.note}>{ref.note}</div> : null}
      <button type="button" className={cx(s.pausedStage, cut && s.pausedCut)} style={{ maxHeight: max, ...(picture || !remembered ? {} : { height: Math.min(remembered, max) }) }} onClick={onWake} aria-label={`${live}: ${title}`}>
        {picture ? (
          <img
            className={s.pausedPicture}
            src={picture}
            alt={`The last drawing of ${title}`}
            style={size ? { width: size.w } : undefined}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth) setSize({ w: Math.round(img.naturalWidth / pictureScale()), h: Math.round(img.naturalHeight / pictureScale()) });
            }}
          />
        ) : (
          <span className={s.pausedWords}>{mode === 'picture' ? 'Getting its picture…' : 'Show it live to draw it again.'}</span>
        )}
      </button>
    </figure>
  );
}

/** The live preview: the frame, its header, its props. */
function LivePreview({ ref_: ref, wsId, embedded = false }: { ref_: PreviewRef; wsId: string; embedded?: boolean }) {
  const api = useApi();
  const { client, ui } = useBeluga();
  const box = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const seen = useSeen(box);
  const near = useOnScreen(box, NEAR);
  const stageWidth = useWidth(stage);
  const target = ref.target;
  const page = target.kind !== 'component';
  // Far off screen, or away from Beluga a while, the frame is unloaded (Files' own preview stays while you look).
  const away = useAwayLong();
  const framed = (near || embedded) && !away;
  const [pick, setPick] = useState<string>();
  const p = usePreview({ wsId, ref, pick, seen, framed });
  const [showProps, setShowProps] = useState(embedded);
  const [expanded, setExpanded] = useState(embedded);
  const [size, setSize] = useState<PreviewSize>(ref.size ?? 'desktop');
  const [width, setWidth] = useState<ComponentWidth>(ref.size ?? 'fit');

  const title = previewTitle(ref);
  const name = p.ok?.component?.name ?? title;
  const fields = p.ok?.component?.props ?? [];
  const exports = p.ok?.component?.exports ?? [];
  const variantOf = useMemo(() => variantField(fields), [fields]);
  const file = target.kind === 'url' ? undefined : target.file;
  const goTo = (): void => void (file && api.workbench.openCode(wsId, file));
  const say = (text: string, level: 'success' | 'warn' = 'success'): void => toast(client, text, level);
  const ask = (): void => void (p.problem && quoteInBox(ui, askToFix(title, p.problem, p.values)));
  const tools = !page && p.drawn && !p.problem;
  const savePicture = (): void =>
    void p.picture().then((out) => (out.path ? say(`Saved a picture to ${out.path}`) : say(`Couldn’t save a picture: ${out.failed}`, 'warn')));
  const togglePin = (state: PinState): void => p.setPinned(p.pinned.includes(state) ? p.pinned.filter((x) => x !== state) : [...p.pinned, state]);

  // ••• and right-click: everything beyond the frame and its props.
  const items: ActionItem[] = [
    ...(file ? [{ label: 'Open in Editor', icon: 'external' as const, onSelect: goTo }] : []),
    ...(target.kind === 'url' ? [{ label: 'Open in Browser', icon: 'globe' as const, onSelect: () => void openExternal(target.url) }] : []),
    { label: 'Draw Again', icon: 'refresh', onSelect: p.redraw },
    ...(!page && exports.length > 1
      ? [
          {
            label: 'Component',
            separate: true,
            onSelect: () => undefined,
            submenu: [
              ...exports.map((e) => ({ label: e, checked: !p.gallery && e === name, onSelect: () => (setPick(e), p.setGallery(false)) })),
              ...(p.ok?.gallery ? [{ label: 'All Components', separate: true, checked: p.gallery, onSelect: () => p.setGallery(!p.gallery) }] : []),
            ],
          },
        ]
      : []),
    ...(!page
      ? [
          { label: 'Width', separate: exports.length <= 1, onSelect: () => undefined, submenu: COMPONENT_WIDTHS.map((w) => ({ label: w.label, checked: width === w.value, onSelect: () => setWidth(w.value) })) },
          { label: 'Canvas', onSelect: () => undefined, submenu: [{ label: 'Light', checked: p.canvas === 'light', onSelect: () => p.setCanvas('light') }, { label: 'Dark', checked: p.canvas === 'dark', onSelect: () => p.setCanvas('dark') }] },
          { label: 'Pin State', onSelect: () => undefined, submenu: PIN_STATES.map((st) => ({ label: st[0]!.toUpperCase() + st.slice(1), checked: p.pinned.includes(st), onSelect: () => togglePin(st) })) },
          { label: 'Check Accessibility', icon: 'eye' as const, separate: true, disabled: !tools, onSelect: p.check },
          { label: 'Save as Picture', icon: 'image' as const, disabled: !tools, onSelect: savePicture },
          { label: 'Use These Props', icon: 'chat' as const, separate: true, disabled: !fields.length, onSelect: () => quoteInBox(ui, propsForAgent(name, file, p.values)) },
          { label: 'Copy Props as JSON', icon: 'copy' as const, disabled: !fields.length, onSelect: () => void copyText(JSON.stringify(p.values, null, 2)).then(() => say('Copied the props')) },
          { label: 'Reset Props', disabled: !p.touched.size, onSelect: p.reset },
        ]
      : []),
    ...(p.problem ? [{ label: p.problem.kind === 'provider' ? 'Ask Agent to Set Up' : 'Ask Agent to Fix', icon: 'chat' as const, separate: true, onSelect: ask }] : []),
  ];

  // How it sits, by its size (preview-model.ts fitOf), with the width on Auto: a small part centred
  // at its own size; a page, or a layout wider than the chat, at a desktop's width shown smaller;
  // the rest as wide as the chat. A page-like one (a route's page, a Screen) is wide from the start;
  // one that went wide stays wide (drawn wide, it measures as if it fit).
  const isPage = pageLike(file, p.ok?.component?.name);
  const [auto, setAuto] = useState<{ readonly fit: Fit; readonly width?: number }>({ fit: 'fit' });
  useEffect(() => {
    if (page || width !== 'fit' || !p.drawn || !stageWidth || p.problem) return;
    const next = fitOf(p.measured, stageWidth, isPage);
    setAuto((was) => (was.fit === 'wide' || (next.fit === was.fit && next.width === was.width) ? was : next));
  }, [page, width, p.drawn, p.measured, stageWidth, isPage, p.problem]);
  const fit = width === 'fit' ? (isPage ? { fit: 'wide' as const, width: DESKTOP } : auto) : { fit: 'fit' as const };
  useEffect(() => p.setCenter(!page && fit.fit === 'center'), [page, fit.fit]);
  // How wide it's drawn (a page, a device's width or a wide layout is shown smaller to fit).
  const deviceWidth = page ? SIZE_WIDTH[size] : width !== 'fit' ? SIZE_WIDTH[width] : fit.fit === 'wide' ? fit.width : undefined;
  const scale = deviceWidth ? pageScale(stageWidth, deviceWidth) : 1;
  const pageHeight = expanded ? PAGE_HEIGHT.expanded : PAGE_HEIGHT.regular;
  // A component's height follows it, shown at its scale, up to a cap: taller, it's cut softly with Show All.
  const cap = expanded ? FRAME.maxExpanded : FRAME.max;
  const drawnHeight = p.height === undefined ? FRAME.initial : Math.ceil(p.height * scale);
  const componentHeight = Math.max(FRAME.min, Math.min(drawnHeight, cap));
  const cut = !page && p.drawn && !p.problem && p.height !== undefined && p.height * scale > cap + 2;
  const stageHeight = page ? (size === 'desktop' ? Math.min(pageHeight, Math.round(stageWidth * 0.62) || pageHeight) : pageHeight) : componentHeight;
  const frameStyle = page ? { width: deviceWidth, height: stageHeight / scale, transform: `scale(${scale})` } : deviceWidth ? { width: deviceWidth, height: componentHeight / scale, transform: `scale(${scale})` } : undefined;
  const shown = p.drawn && !(p.result && !p.result.ok);
  // Nothing to draw: the stage is just the note, at its own height, in the app's colours.
  const blocked = !!p.problem && !floatsOverFrame(p.problem);
  const heading = (
    <button type="button" className={s.title} onClick={exports.length > 1 ? undefined : goTo}>
      {p.gallery ? `All components · ${file?.split('/').pop() ?? title}` : exports.length > 1 ? `${name} · ${file?.split('/').pop() ?? ''}` : title}
      {exports.length > 1 ? <Icon name="chevronDown" size={10} className={s.titleChevron} /> : null}
    </button>
  );

  return (
    <ActionsContext items={items}>
      <figure ref={box} className={cx(s.preview, embedded && s.embedded)} data-preview={title}>
        <figcaption className={s.head}>
          <Icon name="eye" size={12} className={s.headIcon} />
          {exports.length > 1 ? (
            <ActionsDropdown align="start" items={items.find((i) => i.label === 'Component')?.submenu ?? []}>
              {heading}
            </ActionsDropdown>
          ) : file ? (
            <Tip label="Open in Editor">{heading}</Tip>
          ) : (
            <span className={s.title}>{title}</span>
          )}
          {p.stale ? (
            <Tip label={`${p.stale.title}. ${p.stale.detail}`}>
              <span className={s.staleChip}>Waiting for the file</span>
            </Tip>
          ) : p.ok ? (
            <Tip label="Follows the file: it redraws when it changes">
              <span className={s.liveChip}>
                <span className={s.liveDot} />
                Live
              </span>
            </Tip>
          ) : null}
          {p.pinned.length ? <span className={s.pinChip}>{p.pinned.map((x) => x[0]!.toUpperCase() + x.slice(1)).join(', ')} pinned</span> : null}
          <span className={s.grow} />
          {page ? <Segmented size="small" label="Width" value={size} onChange={setSize} options={PREVIEW_SIZES.map((v) => ({ value: v, label: SIZE_LABEL[v] }))} /> : null}
          {!page && p.ok && fields.length && !p.gallery ? (
            <Button size="small" variant="quiet" icon="wrench" aria-pressed={showProps} className={cx(showProps && s.on)} onClick={() => setShowProps((v) => !v)}>
              Props
            </Button>
          ) : null}
          <IconButton size="small" icon="refresh" label="Draw again" onClick={p.redraw} />
          <ActionsDropdown items={items}>
            <IconButton size="small" icon="more" label="More" />
          </ActionsDropdown>
          {!embedded ? <IconButton size="small" icon="expand" label={expanded ? 'Smaller' : 'Bigger'} active={expanded} onClick={() => setExpanded((v) => !v)} /> : null}
        </figcaption>
        {ref.note ? <div className={s.note}>{ref.note}</div> : null}
        <div ref={stage} className={cx(s.stage, page && s.pageStage, p.canvas === 'dark' && s.stageDark, blocked && s.stageBlocked)} style={{ height: blocked ? undefined : stageHeight }}>
          {p.src && p.ok && framed ? (
            <iframe
              ref={p.frame}
              key={p.src.url}
              className={cx(s.frame, shown && s.frameShown)}
              title={`Preview of ${title}`}
              src={p.src.url}
              sandbox="allow-scripts allow-same-origin allow-forms"
              referrerPolicy="no-referrer"
              loading="lazy"
              onLoad={() => page && p.loaded()}
              style={{ ...frameStyle, colorScheme: p.canvas }}
            />
          ) : null}
          {p.problem ? (
            <ProblemCard problem={p.problem} touched={p.touched.size > 0} onReset={p.reset} onAsk={ask} onRetry={p.redraw} onTurnOn={() => ui.patch({ settings: 'experimental' })} url={target.kind === 'url' ? target.url : undefined} />
          ) : !shown ? (
            <div className={s.skeleton}>
              <span className={s.skeletonPulse} />
              {seen ? `Drawing ${name}…` : title}
            </div>
          ) : null}
          {cut && !expanded ? (
            <div className={s.cutFade}>
              <Button size="small" variant="quiet" icon="expand" className={s.cutButton} onClick={() => setExpanded(true)}>
                Show All
              </Button>
            </div>
          ) : null}
        </div>
        <EventsStrip events={p.events} />
        {p.audit ? <AuditPanel issues={p.audit} onShow={p.highlight} onAgain={p.check} onClose={p.closeAudit} /> : null}
        {showProps && p.ok && fields.length && !p.gallery ? (
          <div className={s.panel}>
            <div className={s.panelHead}>
              <span className={s.panelTitle}>Props</span>
              <span className={s.panelHint}>{p.touched.size ? 'Yours are kept for next time.' : 'Filled in from its types. Change any to redraw it.'}</span>
              <span className={s.grow} />
              {variantOf ? (
                <Tip label={`Draw it once for each ${variantOf.name}`}>
                  <button type="button" className={cx(s.choice, p.variants && s.choiceOn)} aria-pressed={p.variants} onClick={() => p.setVariants(!p.variants)}>
                    Every {variantOf.name}
                  </button>
                </Tip>
              ) : null}
              <Button size="small" variant="quiet" disabled={!p.touched.size} onClick={p.reset}>
                Reset
              </Button>
            </div>
            <PropControls fields={fields} values={p.values} onChange={p.change} onClear={p.clear} fired={p.fired} />
          </div>
        ) : null}
      </figure>
    </ActionsContext>
  );
}
