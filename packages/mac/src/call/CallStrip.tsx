import { useEffect, useState } from 'react';
import type { CallPersonView, CallView } from '@beluga/shared/calls.js';
import { callLength, sharerOf } from '@beluga/shared/calls.js';
import { Icon } from '../components/Icon.js';
import { Tip, cx } from '../components/ui.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import type { AudioDevices } from './engine.js';
import { languageName } from '@beluga/shared/language-name.js';
import { TINYASR_KNOWS, VOICE_MODELS, type VoiceModelId } from '@beluga/shared/voice-models.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { CallAvatar } from './CallAvatar.js';
import { useCallEngine, useCallLive, useCallUnreachable, useConversationCall, useSecond } from './use-call.js';
import { osName, systemSettingsName } from '../lib/os-words.js';
import { keyPlatform } from '../lib/shortcuts-model.js';
import { lineWords } from './ice.js';
import { namesOf } from './names.js';
import c from './call.module.css';

function People({ call }: { call: CallView }) {
  const live = useCallLive();
  return (
    <span className={c.people} role="list" aria-label="In the call">
      {call.people.map((p) => (
        <Tip key={p.peerId} label={p.me ? `You${p.muted ? ' · muted' : ''}` : `${p.name} · ${p.muted ? 'muted · ' : ''}${lineWords(live.lines[p.peerId])}`}>
          <span role="listitem" className={c.person}>
            <CallAvatar peerId={p.peerId} name={p.name} speaking={live.speaking.has(p.peerId)} muted={p.muted} sharing={p.sharing} />
          </span>
        </Tip>
      ))}
    </span>
  );
}

/** What the others see of you now, in words; nothing while neither is on. */
export function sendingWords(me: Pick<CallPersonView, 'camera' | 'sharing'> | undefined): string {
  if (me?.camera && me.sharing) return 'They see your camera and screen';
  if (me?.sharing) return 'They see your screen';
  return me?.camera ? 'They see your camera' : '';
}

/**
 * The call's own buttons while you're in it: mute, camera, screen, leave. Camera and screen are
 * apart from each other, each named for what a click does and filled while it's on.
 */
export function CallControls({ call, compact }: { call: CallView; compact?: boolean }) {
  const engine = useCallEngine();
  const me = call.people.find((p) => p.me);
  const muted = me?.muted ?? false;
  const sharing = me?.sharing ?? false;
  const camera = me?.camera ?? false;
  const other = call.people.find((p) => p.sharing && !p.me);
  const cameraLabel = camera ? 'Stop Camera' : 'Start Camera';
  const shareLabel = sharing ? 'Stop Sharing' : 'Share Screen';
  return (
    <span className={cx(c.controls, compact && c.compact)}>
      <Tip label={muted ? 'Unmute' : 'Mute'} keys="⌘⇧M">
        <button type="button" className={cx(c.control, muted && c.controlOff)} aria-pressed={muted} aria-label={muted ? 'Unmute' : 'Mute'} onClick={() => void engine.mute(!muted)}>
          <Icon name={muted ? 'micOff' : 'mic'} size={15} />
        </button>
      </Tip>
      {compact ? null : <DevicesButton />}
      {compact ? null : <NotesButton call={call} />}
      {/* Small (the sidebar's pill), camera and screen are there only while on: one click stops them. */}
      {compact && !camera ? null : (
        <Tip label={camera ? 'Stop your camera. Your screen share isn’t touched' : 'Show yourself, with or without a shared screen'}>
          <button type="button" className={cx(c.control, !compact && c.controlNamed, camera && c.controlOn)} aria-pressed={camera} aria-label={cameraLabel} onClick={() => void engine.camera(!camera)}>
            <Icon name={camera ? 'video' : 'videoOff'} size={15} />
            {compact ? null : <span className={c.controlLabel}>{cameraLabel}</span>}
          </button>
        </Tip>
      )}
      {compact && !sharing ? null : (
        <Tip label={sharing ? 'Stop sharing your screen. Your camera isn’t touched' : other ? `Share a window or screen instead of ${other.name}’s` : 'Share a window or a whole screen'}>
          <button type="button" className={cx(c.control, !compact && c.controlNamed, sharing && c.controlOn)} aria-pressed={sharing} aria-label={shareLabel} onClick={() => void (sharing ? engine.stopSharing() : engine.share())}>
            <Icon name="screenShare" size={15} />
            {compact ? null : <span className={c.controlLabel}>{shareLabel}</span>}
          </button>
        </Tip>
      )}
      <Tip label="Leave Call">
        <button type="button" className={cx(c.control, c.leave)} aria-label="Leave Call" onClick={() => void engine.leave()}>
          <Icon name="callEnd" size={16} />
        </button>
      </Tip>
    </span>
  );
}

/**
 * Which microphone you speak into and which speaker you hear them on (BLG-737), beside Mute.
 * Picked during a call, it switches at once; Beluga remembers it for the next one. With them,
 * Noise Removal (BLG-744): off until you turn it on, then on in every call on this Mac.
 */
function DevicesButton() {
  const engine = useCallEngine();
  const live = useCallLive();
  const [devices, setDevices] = useState<AudioDevices | undefined>();
  useEffect(() => {
    let alive = true;
    const load = (): void => void engine.devices().then((d) => alive && setDevices(d));
    load();
    // Headphones plugged in, a USB microphone taken out: the list follows.
    navigator.mediaDevices?.addEventListener?.('devicechange', load);
    return () => {
      alive = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', load);
    };
  }, [engine]);
  const reload = (): void => void engine.devices().then(setDevices);
  // Opening the menu is the click that may ask for the microphone, so Windows names the devices.
  const open = (): void => void engine.devices(true).then(setDevices);
  const choices = (list: AudioDevices['mics'], current: string | undefined, pick: (id: string | undefined) => void): ActionItem[] => [
    { label: `Same as ${osName()}`, checked: !current || !list.some((d) => d.id === current), onSelect: () => pick(undefined) },
    ...list.map((d, i) => ({ label: d.label, checked: d.id === current, ...(i === 0 ? { separate: true } : {}), onSelect: () => pick(d.id) })),
  ];
  const items: ActionItem[] = [
    { label: 'Microphone', icon: 'mic', submenu: choices(devices?.mics ?? [], devices?.mic, (id) => void engine.pickMic(id).then(reload)), onSelect: () => undefined },
    live.quiet === 'none'
      ? { label: 'Noise Removal', icon: 'wand', hint: 'Can’t run here: they hear your microphone as it is', disabled: true, onSelect: () => undefined }
      : {
          label: 'Noise Removal',
          icon: 'wand',
          checked: live.quiet === 'on',
          hint: live.quiet === 'on' ? 'Typing, fans and the room stay out · if they can’t hear you, turn it off' : 'Off: they hear the room too · on to take out typing and fans',
          onSelect: () => void engine.setQuiet(live.quiet !== 'on'),
        },
    devices?.canPickSpeaker === false
      ? { label: 'Speaker', icon: 'speaker', hint: keyPlatform() === 'mac' ? 'As set in macOS (Control Center › Sound)' : `As set in ${systemSettingsName()} › Sound`, disabled: true, onSelect: () => undefined }
      : {
          label: 'Speaker',
          icon: 'speaker',
          submenu: choices(devices?.speakers ?? [], devices?.speaker, (id) => {
            engine.pickSpeaker(id);
            reload();
          }),
          onSelect: () => undefined,
        },
  ];
  return (
    <ActionsDropdown items={items} align="start">
      <button type="button" className={cx(c.control, c.controlMore)} aria-label="Microphone and Speaker" onPointerDown={open}>
        <Icon name="chevronDown" size={12} />
      </button>
    </ActionsDropdown>
  );
}

/** Who writes the notes down with what, in words: "TinyASR on yours and Berca’s computers · in Turkish" (BLG-738). */
export function scribingWords(call: CallView, scribing: { readonly writers: Readonly<Record<string, VoiceModelId>>; readonly language?: string }): string {
  const byModel = new Map<VoiceModelId, string[]>();
  for (const [peerId, model] of Object.entries(scribing.writers)) {
    const p = call.people.find((x) => x.peerId === peerId);
    if (!p) continue;
    byModel.set(model, [...(byModel.get(model) ?? []), p.me ? 'yours' : `${p.name}’s`]);
  }
  const who = [...byModel].map(([model, names]) => `${VOICE_MODELS[model].label} on ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} computers` : `${names[0]} computer`}`);
  const lang = scribing.language ? `in ${languageName(scribing.language)}` : 'the language is settled once a few phrases were heard';
  return [...who, lang].join(' · ');
}

/** Your words in the call's notes: on, paused, or not possible here (no voice model). */
function NotesButton({ call }: { call: CallView }) {
  const engine = useCallEngine();
  const live = useCallLive();
  const on = live.notes === 'on';
  const label =
    live.notes === 'none'
      ? live.scribing.language
        ? `No computer in this call can write down ${languageName(live.scribing.language)}, so your words aren’t in the notes. TinyASR knows ${TINYASR_KNOWS}`
        : 'Notes need a voice model on one of your computers in the call (Settings › Voice)'
      : on && live.scribing.unwritable
        ? `No computer in this call can write down ${languageName(live.scribing.unwritable)}: what you say in it isn’t in the notes. TinyASR knows ${TINYASR_KNOWS}. Click to pause`
      : on
        ? `Your words go in the call’s notes, written down by the best voice model in the call: ${scribingWords(call, live.scribing)}. Click to pause`
        : 'Notes paused: what you say now stays out';
  return (
    <Tip label={label}>
      <button type="button" className={cx(c.control, on && c.controlOn)} aria-pressed={on} aria-label={on ? 'Pause Notes' : 'Resume Notes'} disabled={live.notes === 'none'} onClick={() => void engine.notes(!on)}>
        <Icon name="book" size={15} />
      </button>
    </Tip>
  );
}

/**
 * The call in a conversation (BLG-706), right under its header: who's in and who's talking, how
 * long it's been, and its buttons. The chat stays where it is, and it's the same chat: what you
 * write during the call is just a message here.
 */
export function CallStrip({ id }: { id: string }) {
  const { client } = useBeluga();
  const engine = useCallEngine();
  const call = useConversationCall(id);
  const live = useCallLive();
  const now = useSecond();
  const ringer = useApp((st) => (call?.ringBy ? (st.network.friends.find((f) => f.peerId === call.ringBy)?.name ?? call.people.find((p) => p.peerId === call.ringBy)?.name) : undefined));
  if (!call) return null;
  const others = call.people.filter((p) => !p.me);
  const sharer = sharerOf(call);
  if (call.mine === 'in') {
    const alone = !others.length;
    const talking = others.find((p) => live.speaking.has(p.peerId));
    const sending = alone ? '' : sendingWords(call.people.find((p) => p.me));
    return (
      <div className={cx(c.strip, c.stripIn)} role="region" aria-label="Call">
        <span className={c.liveDot} aria-hidden="true" />
        <span className={c.stripTime}>{alone ? (call.reach === 'calling' ? 'Calling…' : 'Ringing…') : callLength(now - call.startedAt)}</span>
        <People call={call} />
        <span className={c.stripNote}>{alone ? 'Waiting for them to pick up' : talking ? `${talking.name} is talking` : sharer && !sharer.me ? `${sharer.name} is sharing` : ''}</span>
        <span className={c.grow} />
        {sending ? (
          <span className={c.sending} role="status">
            <Icon name="eye" size={12} />
            {sending}
          </span>
        ) : null}
        {live.problem ? (
          <span className={c.problem} role="status">
            <Icon name="alert" size={12} />
            {live.problem}
          </span>
        ) : null}
        <CallControls call={call} />
      </div>
    );
  }
  const join = (): void => void engine.join(id).catch((err: unknown) => client.store.dispatch({ type: 'toast', text: `Couldn’t join: ${err instanceof Error ? err.message : String(err)}`, level: 'error' }));
  if (call.mine === 'ringing') {
    return (
      <div className={cx(c.strip, c.stripRinging)} role="region" aria-label="Incoming call">
        <span className={c.ringIcon} aria-hidden="true">
          <Icon name="call" size={14} />
        </span>
        <span className={c.stripTitle}>{ringer ?? 'Someone'} is calling</span>
        <People call={call} />
        <span className={c.grow} />
        <button type="button" className={c.pillQuiet} onClick={() => void client.api.calls.decline(id)}>
          Not Now
        </button>
        <button type="button" className={c.pillJoin} onClick={join}>
          <Icon name="call" size={13} />
          Join
        </button>
      </div>
    );
  }
  return (
    <div className={c.strip} role="region" aria-label="Call going on">
      <span className={c.liveDot} aria-hidden="true" />
      <span className={c.stripTitle}>
        {namesOf(others)} {others.length === 1 ? 'is' : 'are'} in a call
      </span>
      <span className={c.stripTime}>{callLength(now - call.startedAt)}</span>
      <People call={call} />
      <span className={c.grow} />
      <button type="button" className={c.pillJoin} onClick={join}>
        <Icon name="call" size={13} />
        Join
      </button>
    </div>
  );
}

/** The header's call button: Call (rings everyone here), or nothing once the strip has it. */
export function CallButton({ id, label }: { id: string; label: string }) {
  const { client } = useBeluga();
  const engine = useCallEngine();
  const call = useConversationCall(id);
  const unreachable = useCallUnreachable(id);
  if (call) return null;
  const start = (): void => {
    // Nobody to ring: it says why rather than calling into nothing (it stays focusable, so its tip shows).
    if (unreachable) return void client.store.dispatch({ type: 'toast', text: unreachable, level: 'info' });
    void engine.start(id).catch((err: unknown) => client.store.dispatch({ type: 'toast', text: `Couldn’t start the call: ${err instanceof Error ? err.message : String(err)}`, level: 'error' }));
  };
  return (
    <Tip label={unreachable ?? `Call ${label}`}>
      <button type="button" className={c.callButton} aria-label={`Call ${label}`} aria-disabled={unreachable ? true : undefined} onClick={start}>
        <Icon name="call" size={15} />
      </button>
    </Tip>
  );
}
