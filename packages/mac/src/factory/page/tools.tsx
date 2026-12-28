import { useEffect, useState } from 'react';
import type { FactoryView, SignInTarget } from '@beluga/shared/factory.js';
import { type ToolOffer, type ToolRow, ToolAdd } from '@beluga/shared/factory-tools.js';
import { Alert } from '../../components/Alert.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { FormSheet } from '../../components/FormSheet.js';
import { Button, IconButton } from '../../components/ui.js';
import { Group, Row } from '../../dialogs/settings-controls.js';
import { useBeluga } from '../../lib/beluga.js';
import { thisComputer, yourComputer } from '../../lib/os-words.js';
import { useFactoryTools } from './use-factory-tools.js';
import s from '../../dialogs/settings.module.css';
import t from './tools.module.css';

/**
 * Tools on a factory (docs/factory.md, Tools there): Slack, Linear and the rest, each signed in for
 * you alone or, by an admin, for the factory's own work. The same rows on both sides of its page.
 */

/** How a tool is, in a few words. */
export function toolLine(tool: ToolRow): string {
  switch (tool.state) {
    case 'ready':
      return tool.forAll ? 'Ready · everyone’s work can use it' : 'Ready';
    case 'sign-in':
      return 'Needs a sign-in';
    case 'values':
      return `Needs ${(tool.missing ?? []).join(', ') || 'a value'}`;
    case 'off':
      return 'Turned off';
    case 'failed':
      return tool.why ?? 'Doesn’t answer now';
  }
}

export function ToolsGroup({ factory, target }: { readonly factory: FactoryView; readonly target: SignInTarget }) {
  const { tools, why, waiting, change, signIn } = useFactoryTools(factory);
  const [adding, setAdding] = useState(false);
  const [valueOf, setValueOf] = useState<{ readonly tool: ToolRow; readonly name: string }>();
  const [removing, setRemoving] = useState<ToolRow>();
  const mine = target === 'mine';
  const may = mine || factory.you.role === 'admin';
  const rows = tools?.[target] ?? [];
  // One of yours of the same name goes first in your work, so the shared one isn't used.
  const shared = mine ? (tools?.factory ?? []).filter((x) => x.forAll && x.state === 'ready' && !rows.some((r) => r.name === x.name)) : [];

  const menu = (tool: ToolRow): ActionItem[] => [
    { label: tool.state === 'off' ? 'Turn On' : 'Turn Off', icon: tool.state === 'off' ? 'play' : 'pause', onSelect: () => void change('factory.tools.setOn', [target, tool.id, tool.state === 'off']) },
    ...(mine ? [] : [{ label: tool.forAll ? 'Only for the Factory’s Own Work' : 'Let Everyone’s Work Use It', icon: 'people' as const, hint: tool.forAll ? 'Members’ work stops using it' : 'Each member’s work acts as this account', onSelect: () => void change('factory.tools.setForAll', [tool.id, !tool.forAll]) }]),
    ...(tool.signedIn ? [{ label: 'Sign Out', icon: 'lock' as const, onSelect: () => void change('factory.tools.signOut', [target, tool.id], `Signed out of ${tool.label}`) }] : []),
    { label: 'Remove…', icon: 'x', danger: true, separate: true, onSelect: () => setRemoving(tool) },
  ];

  return (
    <Group title={mine ? 'My Tools There' : `${factory.name}’s Own Tools`}>
      <div data-factory-tools={target}>
        <Row
          label={mine ? 'Only your work uses these' : 'Work on the factory’s own accounts uses these'}
          detail={mine ? `Sign in once, and your chats and whales on ${factory.name} use them also while ${thisComputer()} is off.` : may ? 'A member’s work uses one only when you let it.' : 'Its admins add them and sign them in.'}
        >
          {may ? (
            <Button icon="plus" onClick={() => setAdding(true)} disabled={!factory.online || !tools}>
              Add…
            </Button>
          ) : null}
        </Row>
        {why ? <div className={s.note} role="alert">{why}</div> : !tools ? <div className={s.note}>{factory.online ? 'Looking…' : `${factory.name} doesn’t answer now.`}</div> : null}
        {rows.map((tool) => (
          <div key={tool.id} data-tool={tool.name} data-state={tool.state}>
            <Row label={tool.label} detail={toolLine(tool)} name>
              {!may ? null : tool.state === 'sign-in' ? (
                <Button disabled={waiting.has(tool.id)} onClick={() => void signIn(target, tool)}>
                  {waiting.has(tool.id) ? 'Waiting for Browser…' : 'Sign In…'}
                </Button>
              ) : tool.state === 'values' && tool.missing?.[0] ? (
                <Button onClick={() => setValueOf({ tool, name: tool.missing![0]! })}>Set It…</Button>
              ) : null}
              {may ? (
                <ActionsDropdown items={menu(tool)}>
                  <IconButton icon="more" label={`More for ${tool.label}`} />
                </ActionsDropdown>
              ) : null}
            </Row>
          </div>
        ))}
        {shared.map((tool) => (
          <div key={tool.id} data-tool-shared={tool.name}>
            <Row label={tool.label} detail={`${factory.name}’s own, for everyone’s work. Add yours to use your account instead.`} name />
          </div>
        ))}
        <Row
          label="Chrome"
          detail={
            mine
              ? `Pages that need your sign-ins open in Chrome on ${yourComputer()}, while it is on. ${factory.name} has one desktop for all its members, so a Chrome of yours there would not be private.`
              : `Work on the factory’s own accounts can use a Chrome on its desktop, with the Claude extension signed in to ${factory.name}’s own Claude. Every member can see that desktop.`
          }
        />
        {mine && rows.length ? <div className={s.note}>{`Other members never use these. Everything on ${factory.name} runs under one login though, so someone who can run commands there could read what is kept there.`}</div> : null}
      </div>
      {adding ? <AddTool factory={factory} target={target} have={rows} add={(tool) => change('factory.tools.add', [target, tool], `${tool.label} is on ${factory.name}`)} close={() => setAdding(false)} /> : null}
      {valueOf ? <ToolValue {...valueOf} factory={factory} save={(v) => change('factory.tools.setValue', [target, valueOf.tool.id, valueOf.name, v])} close={() => setValueOf(undefined)} /> : null}
      {removing ? (
        <Alert
          title={`Remove ${removing.label} from ${factory.name}?`}
          message={mine ? 'Its sign-in there is deleted. Your work there stops using it.' : 'Its sign-in there is deleted. Work on the factory’s own accounts stops using it.'}
          tone="danger"
          confirm={{ label: 'Remove', destructive: true, onClick: () => (setRemoving(undefined), void change('factory.tools.remove', [target, removing.id])) }}
          onCancel={() => setRemoving(undefined)}
        />
      ) : null}
    </Group>
  );
}

/** A key a tool needs, typed in once and never shown again. */
function ToolValue({ tool, name, factory, save, close }: { readonly tool: ToolRow; readonly name: string; readonly factory: FactoryView; readonly save: (value: string) => Promise<boolean>; readonly close: () => void }) {
  const [value, setValue] = useState('');
  return (
    <FormSheet title={`${name} for ${tool.label}`} intro={`It goes to ${factory.name} and is not shown again.`} icon="key" submitLabel="Save" canSubmit={Boolean(value)} onSubmit={async () => ((await save(value)) ? close() : undefined)} onCancel={close} width={440}>
      <input className={s.text} type="password" autoComplete="off" aria-label={name} value={value} onChange={(e) => setValue(e.target.value)} />
    </FormSheet>
  );
}

const nameFrom = (label: string): string => label.trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '').slice(0, 60);

/** What this computer has, one Add each; and one by its address. */
function AddTool({ factory, target, have, add, close }: { readonly factory: FactoryView; readonly target: SignInTarget; readonly have: readonly ToolRow[]; readonly add: (tool: ToolAdd) => Promise<boolean>; readonly close: () => void }) {
  const { home: client } = useBeluga();
  const [offers, setOffers] = useState<readonly ToolOffer[]>();
  const [busy, setBusy] = useState<string>();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  useEffect(() => {
    void client.call('factory.tools.offers', factory.id).then((v) => setOffers(v as readonly ToolOffer[]), () => setOffers([]));
  }, [client, factory.id]);
  const typed = ToolAdd.safeParse({ name: nameFrom(name), label: name.trim(), config: { kind: 'web', url: url.trim() } });
  const put = async (tool: ToolAdd): Promise<boolean> => {
    setBusy(tool.name);
    const ok = await add(tool);
    setBusy(undefined);
    return ok;
  };
  const taken = (n: string): boolean => have.some((x) => x.name === n);
  return (
    <FormSheet title={target === 'mine' ? `Add Your Tools to ${factory.name}` : `Add Tools to ${factory.name}’s Own`} intro="Only the name and address go there. You sign in there yourself." icon="plus" submitLabel="Done" hideSubmit cancelLabel="Done" onSubmit={close} onCancel={close} width={560}>
      <div className={t.list} role="list" aria-label={`Tools on ${thisComputer()}`}>
        {offers === undefined ? <div className={s.note}>{`Looking on ${thisComputer()}…`}</div> : null}
        {offers?.length === 0 ? <div className={s.note}>{`Your Claude Code has no MCP servers on ${thisComputer()}.`}</div> : null}
        {offers?.map((o) => (
          <div key={o.name} className={t.offer} role="listitem" data-offer={o.name}>
            <span className={t.text}>
              <span translate="no">{o.label}</span>
              {o.stays ? <span className={t.why}>{o.stays}</span> : null}
            </span>
            {o.add ? (
              <Button size="small" disabled={taken(o.add.name) || busy !== undefined} onClick={() => void put(o.add!)}>
                {taken(o.add.name) ? 'Added' : busy === o.add.name ? 'Adding…' : 'Add'}
              </Button>
            ) : null}
          </div>
        ))}
      </div>
      <div className={t.other}>
        <input className={s.text} aria-label="Name" placeholder="Another one: its name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <input className={s.text} aria-label="Address" placeholder="https://mcp.example.com/mcp" value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button disabled={!typed.success || taken(nameFrom(name)) || busy !== undefined} onClick={() => typed.success && void put(typed.data).then((ok) => ok && (setName(''), setUrl('')))}>
          Add
        </Button>
      </div>
    </FormSheet>
  );
}
