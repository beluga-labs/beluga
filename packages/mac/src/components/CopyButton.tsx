import type { CSSProperties, ComponentProps, ReactNode } from 'react';
import { Icon, type IconName } from './Icon.js';
import { useCopied } from './use-copied.js';
import { Button, IconButton } from './ui.js';

/**
 * Copy buttons that say at the button whether it worked: a check and "Copied", or a cross and
 * "Couldn’t copy", for a moment. The app draws no toasts, so a button that only sends one looks dead.
 */

export type CopyWhat = string | (() => Promise<unknown>);

/** How a copy button looks now: its icon, its tone, and its words (`idle` before a press). */
export function copyLook(copied: boolean, failed: boolean, idle: string, icon: IconName = 'copy'): { readonly icon: IconName; readonly tone?: 'ok' | 'error'; readonly label: string } {
  if (copied) return { icon: 'check', tone: 'ok', label: 'Copied' };
  if (failed) return { icon: 'x', tone: 'error', label: 'Couldn’t copy' };
  return { icon, label: idle };
}

/** Inline, so it shows on a quiet button and under the pointer too. */
export const toneStyle = (tone: 'ok' | 'error' | undefined): { readonly style?: CSSProperties } => (tone ? { style: { color: `var(--${tone})` } } : {});

/** A push button that copies `what`, or what it makes when pressed. */
export function CopyButton({ what, children = 'Copy', ...rest }: Omit<ComponentProps<typeof Button>, 'icon' | 'tone' | 'style' | 'onClick' | 'children'> & { readonly what: CopyWhat; readonly children?: string }) {
  const [copied, copy, failed] = useCopied();
  const look = copyLook(copied, failed, children);
  return (
    <Button {...rest} icon={look.icon} {...toneStyle(look.tone)} onClick={() => copy(what)}>
      {look.label}
    </Button>
  );
}

/** The same as an icon with its tooltip. */
export function CopyIconButton({ what, label, ...rest }: Omit<ComponentProps<typeof IconButton>, 'icon' | 'onClick'> & { readonly what: CopyWhat }) {
  const [copied, copy, failed] = useCopied();
  const look = copyLook(copied, failed, label);
  return <IconButton {...rest} icon={look.icon} label={look.label} {...toneStyle(look.tone)} onClick={() => copy(what)} />;
}

/** The inside of a copy button drawn its own way (a code block's, a card's): the mark and the word. */
export function CopyMark({ copied, failed, children = 'Copy', size = 12 }: { readonly copied: boolean; readonly failed: boolean; readonly children?: string; readonly size?: number }): ReactNode {
  const look = copyLook(copied, failed, children);
  return (
    <>
      <Icon name={look.icon} size={size} />
      {look.label}
    </>
  );
}
