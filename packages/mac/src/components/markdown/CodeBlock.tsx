import { CopyMark, copyLook } from '../CopyButton.js';
import { useState } from 'react';
import { Icon } from '../Icon.js';
import { Tip, cx } from '../ui.js';
import { useCopied } from '../use-copied.js';
import { CodeLines } from './CodeLines.js';
import c from './code.module.css';

/** A fenced code block in a document: colored, with its language, soft wrap and Copy on hover. */
export function CodeBlock({ code, lang }: { code: string; lang?: string | undefined }) {
  const [wrap, setWrap] = useState(false);
  const [copied, copy, failed] = useCopied();
  return (
    <div className={c.block}>
      <div className={c.tools}>
        {lang ? <span className={c.lang}>{lang}</span> : null}
        <Tip label={wrap ? 'Don’t wrap long lines' : 'Wrap long lines'}>
          <button type="button" className={cx(c.tool, wrap && c.toolOn)} aria-label="Wrap long lines" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
            <Icon name="wrap" size={12} />
          </button>
        </Tip>
        <button type="button" className={c.tool} aria-label={copyLook(copied, failed, 'Copy code').label} onClick={() => copy(code)}>
          <CopyMark copied={copied} failed={failed} />
        </button>
      </div>
      <CodeLines text={code} lang={lang} wrap={wrap} />
    </div>
  );
}
