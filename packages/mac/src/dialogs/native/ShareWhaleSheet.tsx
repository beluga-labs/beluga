import { useMemo, useState } from 'react';
import { cloneOf, readsPrivate } from '@beluga/core/sentinel/clone.js';
import { defOf, onlyAtHome, stepText } from '@beluga/core/sentinel/whale-def.js';
import { STEP_INFO } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { presenceOf } from '@beluga/core/friend-share-people.js';
import { cannotTake } from '@beluga/net/mesh/features.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Avatar, Button } from '../../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { yourComputer } from '../../lib/os-words.js';
import { Creature } from '../../sentinel/bot/Creature.js';
import { StepLine } from '../../sentinel/friend/Offers.js';
import { useShareOf } from '../../sentinel/friend/use-whales.js';
import { Check, Choice, Sheet, Tag } from './parts.js';
import f from '../../sentinel/friend/friend.module.css';
import s from './sharing.module.css';

type How = 'clone' | 'mirror';

/**
 * Share with a Friend…: first whose data it is, then who. Clone: they get one of their own, with their
 * accounts and data, and nothing links the two. Mirror: it stays one whale, and both read what it finds.
 */
export function ShareWhaleSheet({ sentinelId, close }: { readonly sentinelId: string; readonly close: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const item = useApp((st) => st.sentinel.items.find((x) => x.id === sentinelId));
  const network = useApp((st) => st.network);
  const peers = useApp((st) => st.peers);
  const self = useApp((st) => st.self?.name);
  const share = useShareOf(sentinelId);
  const [how, setHow] = useState<How>('clone');
  const [keep, setKeep] = useState<readonly string[]>([]);
  const [sent, setSent] = useState<string>();
  const def = useMemo(() => (item?.steps.length ? defOf(item) : undefined), [item]);
  const names = useMemo(() => [self, network.self?.name].filter((n): n is string => Boolean(n)), [self, network.self?.name]);
  const clone = useMemo(() => (def ? cloneOf(def, names, keep) : undefined), [def, names, keep]);
  if (!item || !def || !clone) return null;
  const me = botOf(item);
  const mirrored = share?.name;
  const only = onlyAtHome(def);
  const send = (peerId: string, name: string) => async () => {
    setSent(peerId);
    try {
      await (how === 'clone' ? api.sentinel.shareWith(item.id, peerId, { clone: true, keep: [...keep] }) : api.sentinel.shareWith(item.id, peerId));
      toast(client, how === 'clone' ? `Sent to ${name}. Once they accept, they have a whale of their own` : `Asked ${name}. ${me.name} is theirs too once they accept`, 'success');
      close();
    } catch (err) {
      setSent(undefined);
      toast(client, err instanceof Error ? err.message : String(err), 'warn');
    }
  };
  return (
    <Sheet
      title={`Share ${me.name}`}
      subtitle={item.name}
      badge={<Creature bot={me} mood="happy" size={44} still />}
      close={close}
      footer={
        <>
          <span className={f.stays}>Your chat with it, what it knows about you and your keys stay with you.</span>
          <Button onClick={close}>Cancel</Button>
        </>
      }
    >
      <div className={s.stack}>
        <Choice<How>
          label="How to share it"
          wide
          value={how}
          onChange={setHow}
          options={[
            { value: 'clone', label: 'Clone', icon: 'copy' },
            { value: 'mirror', label: 'Mirror', icon: 'people' },
          ]}
        />
        {how === 'clone' ? (
          <div className={f.means} data-share-how="clone">
            <Line icon="person" text="They get a whale of their own. It does the same job with their accounts and their data." />
            <Line icon="lock" text="You never see what theirs finds, and they never see what yours finds." />
            {def.project ? <Line icon="folder" text={`It works in the project ${def.project.name}, if they have it.`} /> : null}
            {clone.files.length ? <Line icon="file" text={`${clone.files.join(', ')} ${clone.files.length === 1 ? 'stays' : 'stay'} on ${yourComputer()}. Theirs needs its own.`} /> : null}
            {clone.without.length ? <Line icon="minus" text={`Left out, because ${clone.without.length === 1 ? 'it uses' : 'they use'} your chats or your people: ${clone.without.join(', ')}.`} /> : null}
          </div>
        ) : (
          <div className={f.means} data-share-how="mirror">
            <Line icon="people" text="It stays one whale. One computer runs it, and both of you get the same reports and numbers." />
            <Line icon="eye" text="It uses your accounts and your data. They read all of its steps, and everything it finds from now on." />
            <Line icon="laptop" text={only ? `Only ${yourComputer()} can run it: it ${only}.` : `It runs on ${yourComputer()}, and on theirs while yours is off.`} />
            {readsPrivate(def) ? <Line icon="alert" warn text="It looks like this one reads private things, such as your mail. They would read them too. Clone is the safe choice." /> : null}
          </div>
        )}
        {how === 'clone' && clone.personal.length ? (
          <div className={f.found} role="group" aria-label="Taken out before it goes">
            <strong>Taken out before it goes</strong>
            {clone.personal.map((p) => (
              <Check key={p.text} checked={!keep.includes(p.text)} onChange={(out) => setKeep(out ? keep.filter((k) => k !== p.text) : [...keep, p.text])} label={p.text} detail={keep.includes(p.text) ? 'They will see this' : `Becomes ${p.becomes}`} />
            ))}
          </div>
        ) : null}
        <ol className={f.steps} aria-label="What they get, step by step">
          {(how === 'clone' ? clone.def : def).steps.map((st) => (
            <StepLine key={st.id} name={st.name} kind={STEP_INFO[st.kind].label} text={stepText(st)} />
          ))}
        </ol>
        {!network.enabled ? <p>Turn on the Beluga network in Settings to share with friends.</p> : network.friends.length ? null : <p>No friends yet. Add one first, then share it.</p>}
        <div className={s.list} role="list" aria-label="Friends">
          {network.friends.map((x) => {
            const presence = presenceOf({ network, peers }, x.peerId);
            const why =
              how === 'mirror' && mirrored
                ? mirrored === x.name ? 'It is mirrored with them already' : `It is mirrored with ${mirrored}. A whale has one mirror`
                : x.beluga ? cannotTake(x.name, x.beluga, how === 'clone' ? 'share.whale.clone' : 'share.whale', x.online) : `Beluga hasn’t met ${x.name}’s computer yet`;
            return (
              <div key={x.peerId} role="listitem" className={s.item}>
                <Avatar name={x.name} id={x.peerId} size={26} />
                <span className={s.itemText}>
                  <span className={s.itemTitle}>
                    {x.name} {presence.state === 'online' ? null : <Tag tone="muted">{presence.label}</Tag>}
                  </span>
                  {why ? <span className={f.stays}>{why}</span> : null}
                </span>
                <Button variant="primary" size="small" disabled={why !== undefined || sent !== undefined || (how === 'clone' && !clone.def.steps.length)} aria-label={how === 'clone' ? `Send a clone to ${x.name}` : `Mirror with ${x.name}`} onClick={() => void send(x.peerId, x.name)()}>
                  {how === 'clone' ? 'Send' : 'Share'}
                </Button>
              </div>
            );
          })}
        </div>
      </div>
    </Sheet>
  );
}

const Line = ({ icon, text, warn }: { icon: IconName; text: string; warn?: boolean }) => (
  <p className={f.fact} data-warn={warn || undefined}>
    <Icon name={icon} size={14} />
    <span>{text}</span>
  </p>
);
