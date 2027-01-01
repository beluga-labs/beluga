import type { GhPull } from '@beluga/core/issues/model.js';
import { Button, Tip } from '../../components/ui.js';
import { type PullAsk, canFixChecks } from './pull-asks.js';
import pr from './pull-row.module.css';

/**
 * A pull request unfolded under its row, for one you have no worktree of: what it says, where it
 * merges and how big it is, then what to do with it. Each of the first buttons checks its branch
 * out in a new worktree; the ones that name your agent also start it there.
 */
export function PullDetails({ id, pull, onOpen, onGitHub }: { id: string; pull: GhPull; onOpen: (ask?: PullAsk) => void; onGitHub: () => void }) {
  const size = pull.size;
  return (
    <div id={id} className={pr.details} role="group" aria-label={`Pull request #${pull.number}`}>
      <p className={pr.about}>{pull.about ?? <span className={pr.none}>No description.</span>}</p>
      <div className={pr.facts}>
        {pull.base ? <span>Merges into {pull.base}</span> : null}
        {size ? (
          <span>
            {size.files === 1 ? '1 file' : `${size.files} files`} <span className={pr.added}>+{size.added}</span> <span className={pr.removed}>−{size.removed}</span>
          </span>
        ) : null}
        {pull.fork ? <span>From a fork: pushing from here doesn’t change it</span> : null}
      </div>
      <div className={pr.actions}>
        <Button size="small" variant="primary" icon="branch" onClick={() => onOpen()}>
          Open in Worktree
        </Button>
        <Tip label="Opens it in a worktree, where your agent reads the changes and tells you what it found. It changes nothing">
          <Button size="small" icon="review" onClick={() => onOpen('review')}>
            Review with Agent
          </Button>
        </Tip>
        {canFixChecks(pull) ? (
          <Tip label="Opens it in a worktree, where your agent reads the failing logs, fixes them and pushes">
            <Button size="small" icon="wand" onClick={() => onOpen('fix_checks')}>
              Fix Checks
            </Button>
          </Tip>
        ) : null}
        <Button size="small" variant="quiet" icon="external" onClick={onGitHub}>
          GitHub
        </Button>
      </div>
    </div>
  );
}
