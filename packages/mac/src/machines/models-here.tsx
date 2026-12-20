import { useEffect, useState } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { ModelsHereView } from '@beluga/machines/models-here.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { thisComputer } from '../lib/os-words.js';

/**
 * A computer's ••• rows for its local models on this Mac (BLG-1532): Use Its Models Here, a switch
 * (its Ollama becomes an endpoint in this Mac's model picker, named after it), and while it's on,
 * Copy Address and Copy Key for your own scripts and other tools.
 */

/** The computers whose models are used here, read when the settings open. */
export function useModelsHere(client: SocketClient): [readonly ModelsHereView[] | undefined, () => void] {
  const [list, setList] = useState<readonly ModelsHereView[]>();
  const [n, setN] = useState(0);
  useEffect(() => void client.call('machines.models.list').then((l) => setList(l as ModelsHereView[]), () => setList(undefined)), [client, n]);
  return [list, () => setN((x) => x + 1)];
}

export interface ModelsRowsDeps {
  readonly client: SocketClient;
  readonly machine: { readonly id: string; readonly name: string };
  readonly used: readonly ModelsHereView[] | undefined;
  readonly say: (text: string) => void;
  readonly changed: () => void;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function copy(text: string): Promise<void> {
  const { copyText } = await import('../lib/copy.js');
  await copyText(text);
}

export function modelsRows(d: ModelsRowsDeps): ActionItem[] {
  const on = d.used?.find((v) => v.machineId === d.machine.id);
  const turn = (want: boolean): void =>
    void (want ? d.client.call('machines.models.useHere', d.machine.id, 'ollama') : d.client.call('machines.models.stop', d.machine.id)).then(
      (v) => {
        const view = v as ModelsHereView | undefined;
        d.say(want && view ? `${view.name}’s Ollama models are in ${thisComputer()}’s model picker now (Local model › ${d.machine.name}’s models).` : `${d.machine.name}’s models are no longer used here.`);
        d.changed();
      },
      (err: unknown) => d.say(`Couldn’t ${want ? 'use' : 'stop using'} ${d.machine.name}’s models: ${errorText(err)}`),
    );
  return [
    { label: 'Use Its Models Here', hint: `Its Ollama, in ${thisComputer()}’s model picker`, icon: 'sparkles', separate: true, toggle: true, checked: Boolean(on), onSelect: () => turn(!on) },
    ...(on
      ? [
          { label: 'Copy Models Address', icon: 'copy' as const, onSelect: () => void copy(on.address).then(() => d.say(`Copied ${on.address}`)) },
          {
            label: 'Copy Models Key',
            icon: 'key' as const,
            onSelect: () =>
              void d.client.call('machines.models.key', d.machine.id).then(
                (k) => copy(k as string).then(() => d.say('Copied the key. It goes in x-api-key or Authorization: Bearer.')),
                (err: unknown) => d.say(errorText(err)),
              ),
          },
        ]
      : []),
  ];
}
