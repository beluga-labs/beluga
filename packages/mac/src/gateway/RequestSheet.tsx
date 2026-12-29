import { useState } from 'react';
import { type TaskView, isFinal, oneLine, originalOf, stateLabel, stateTone } from '@beluga/core/gateway/model.js';
import { TRUST_INFO } from '@beluga/core/trust.js';
import { Avatar, Button, Dot } from '../components/ui.js';
import { Sheet } from '../dialogs/native/parts.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { backLine, gistOf, whereLine } from './popup-model.js';
import { closeRequest, useRequestSheet } from './request-native.js';
import { Effects, SeeMore } from './Brief.js';
import { TaskStep } from './TaskStep.js';
import { openFriendCard } from '../network/use-net.js';
import s from './access.module.css';

/**
 * A friend's request: who, what they want and what it does, in plain words; behind See more the
 * steps, where it would run, what goes back, and the request word for word.
 * Allow (this request, all of it, once), or Decline with an optional reason. Once it runs, its
 * steps and Stop. Opened from a notification, the menu bar, the task's card or Requests.
 */

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

type Mode = 'choose' | 'decline';

function Body({ task }: { task: TaskView }) {
  const api = useApi();
  const { client } = useBeluga();
  const level = useApp((st) => st.levels[task.peerId] ?? st.remembered[task.peerId]?.trust ?? (st.policy === 'deny' ? 'blocked' : st.policy === 'auto' ? 'trusted' : 'ask'));
  const friend = useApp((st) => st.network.friends.some((f) => f.peerId === task.peerId));
  const [mode, setMode] = useState<Mode>('choose');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const waiting = task.state === 'awaiting_approval';
  const who = `${task.peerName}${task.by === 'agent' ? '’s agent' : ''}`;
  const answer = async (decision: Parameters<typeof api.gateway.decide>[1]): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await api.gateway.decide(task.id, decision);
      setMode('choose');
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };
  const footer = !waiting ? (
    <>
      {!isFinal(task.state) ? (
        <Button variant="quiet" icon="stop" onClick={() => void api.gateway.cancel(task.id)}>
          Stop
        </Button>
      ) : null}
      <span className={s.grow} />
      <Button variant="primary" onClick={closeRequest}>
        Done
      </Button>
    </>
  ) : mode === 'decline' ? (
    <>
      <span className={s.footNote}>{error ?? `${task.peerName} sees your reason.`}</span>
      <Button onClick={() => setMode('choose')}>Back</Button>
      <Button variant="danger" disabled={busy} onClick={() => void answer({ answer: 'no', ...(reason.trim() ? { reason: reason.trim() } : {}) })}>
        Decline
      </Button>
    </>
  ) : (
    <>
      {error ? <span className={s.footNote} style={{ color: 'var(--error)' }}>{error}</span> : <span className={s.grow} />}
      <Button onClick={() => setMode('decline')}>Decline…</Button>
      <Button variant="primary" disabled={busy} onClick={() => void answer({ answer: 'yes' })}>
        {task.secret ? 'Allow Once' : 'Allow'}
      </Button>
    </>
  );
  return (
    <Sheet
      title={task.secret ? `${who} wants ${task.secret.label}` : `${who} wants to ${gistOf(task)}`}
      subtitle={waiting && task.secret ? 'This is a secret. You’re asked each time: if you allow it, Beluga sends this one file, and their agent is told you approved it.' : waiting ? 'Allow covers all of this request, and only this one.' : stateLabel(task)}
      badge={<Avatar name={task.peerName} id={task.peerId} claude={task.by === 'agent'} size={32} />}
      close={closeRequest}
      footer={footer}
      wide
    >
      <div className={s.request}>
        {task.brief ? <Effects brief={task.brief} /> : null}
        <SeeMore brief={task.brief} peer={task.peerName} original={originalOf(task)}>
          <div className={s.facts} role="list" aria-label="About this request">
            <span className={s.factLabel}>From</span>
            <span className={s.factValue} role="listitem">
              {task.peerName} · you: {TRUST_INFO[level].label.toLowerCase()}
              {friend ? (
                <button
                  type="button"
                  className={s.linkButton}
                  onClick={() => {
                    closeRequest();
                    openFriendCard(client, task.peerId);
                  }}
                >
                  Their card…
                </button>
              ) : null}
            </span>
            <span className={s.factLabel}>Where</span>
            <span className={s.factValue} role="listitem">
              {whereLine(task)}
            </span>
            <span className={s.factLabel}>Sends back</span>
            <span className={s.factValue} role="listitem">
              {backLine(task)}
              {task.deadline ? ` · by ${new Date(task.deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
            </span>
          </div>
        </SeeMore>
      </div>
      {waiting && mode === 'decline' ? <textarea className={s.reason} aria-label="Reason (optional)" placeholder={`Why not (optional; ${task.peerName} sees it)`} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoFocus /> : null}
      {!waiting ? (
        <div className={s.live} aria-label="Progress">
          <div className={s.liveHead}>
            <Dot tone={stateTone(task) === 'claude' ? 'claude' : stateTone(task) === 'ok' ? 'ok' : stateTone(task) === 'warn' ? 'warn' : stateTone(task) === 'error' ? 'error' : 'muted'} live={!isFinal(task.state)} />
            {stateLabel(task)}
            {task.allowedBy ? ` · ${task.allowedBy}` : ''}
          </div>
          {task.steps.length ? (
            <div className={s.steps}>
              {task.steps.slice(-6).map((step, i) => (
                <TaskStep key={i} line={step} className={s.step} />
              ))}
            </div>
          ) : null}
          {task.result && isFinal(task.state) ? <div className={s.preview} style={{ marginTop: 6 }}>{oneLine(task.result.summary, 280)}</div> : null}
        </div>
      ) : null}
    </Sheet>
  );
}

/** The request sheet, when one is open (see request-native.ts). */
export function RequestSheet() {
  const id = useRequestSheet();
  const task = useApp((st) => (id ? st.gateway.tasks.find((t) => t.id === id && t.direction === 'received') : undefined));
  if (!id || !task) return null;
  return <Body task={task} />;
}
