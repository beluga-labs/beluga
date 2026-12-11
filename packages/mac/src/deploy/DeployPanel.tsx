import { useState } from 'react';
import type { Deploy, DeployStage } from '@beluga/core/ci/deploy.js';
import { deployLive, deployWords, timeLeft } from '@beluga/core/ci/deploy.js';
import { type GhJob, durationWords, runTone, statusWords } from '@beluga/core/ci/model.js';
import { issueForWorkspace } from '@beluga/core/board/model.js';
import type { PullRequest } from '@beluga/core/work-store.js';
import { Button, IconButton, cx } from '../components/ui.js';
import { RunMark } from '../ci/parts.js';
import { useCiActions, useNow } from '../ci/use-ci.js';
import { useApp } from '../lib/beluga.js';
import { askBeforeWork } from '../lib/work-confirm.js';
import { StatusIcon } from '../tasks/marks.js';
import { useTaskActions } from '../tasks/use-tasks.js';
import { DeployMark, PHASE_TONE, deployTook } from './DeployPill.js';
import d from './deploy.module.css';

interface PanelProps {
  readonly wsId: string;
  readonly deploy: Deploy;
  readonly pr: PullRequest;
  readonly projectId: string;
  readonly into: string;
  readonly close: () => void;
}

const took = (from: number | undefined, to: number | undefined, now: number): string | undefined => (from ? durationWords((to ?? now) - from) : undefined);

/** A job's name inside its stage ("test / cloud" in "test" → "cloud"); undefined when it is the stage's own. */
function ownName(job: string, stage: string): string | undefined {
  const own = job.includes(' / ') ? job.split(' / ').slice(1).join(' / ') : job;
  return own === stage ? undefined : own;
}

/** A job's step to name: the one that failed, else the one running. */
const stepOf = (job: GhJob): string | undefined => (job.steps.find((s) => runTone(s) === 'failed') ?? job.steps.find((s) => s.status === 'in_progress'))?.name;

/**
 * The pipeline after a merge, drawn: how far along (a bar that eases job by job), then each stage
 * down a rail in the order it ran, the rail filling as stages pass. The stage that matters (the
 * failed one, else the one running) is open with its jobs and the step each is on; any other opens
 * with a click. What to do sits at the bottom: Investigate Deploy when it failed.
 */
export function DeployPanel({ wsId, deploy, pr, projectId, into, close }: PanelProps) {
  const live = deployLive(deploy);
  const now = useNow(live);
  const left = timeLeft(deploy, now);
  const a = useCiActions();
  const issue = useApp((st) => issueForWorkspace(st.board, wsId));
  const { open: openTask } = useTaskActions();
  // Follows the stage that matters until you pick one.
  const [picked, setPicked] = useState<string>();
  const openId = picked && deploy.stages.some((s) => s.id === picked) ? picked : deploy.stages[deploy.current]?.id;
  const share = deploy.total ? deploy.done / deploy.total : 0;
  const tone = PHASE_TONE[deploy.phase];
  const failedRuns = deploy.runs.filter((r) => runTone(r) === 'failed');
  const shownStage = deploy.stages.find((s) => s.id === openId);
  const runId = shownStage?.runId ?? deploy.runs[0]?.id;
  const workflows = new Set(deploy.stages.map((s) => s.workflow).filter(Boolean));
  const ghUrl = shownStage?.url ?? deploy.runs[0]?.url;

  return (
    <div className={d.panel} data-deploy-panel={deploy.phase}>
      <header className={d.head}>
        <span className={d.headMark}>
          <DeployMark deploy={deploy} size={22} />
        </span>
        <div className={d.headText}>
          <div key={deploy.phase} className={cx(d.title, d.swap)}>
            {deployWords(deploy)}
          </div>
          <div className={d.sub}>
            PR #{pr.number} into {into} · <span className={d.mono}>{deploy.sha.slice(0, 7)}</span> · {durationWords(deployTook(deploy, now))}
            {deploy.typicalMs ? <span title={`From the last ${deploy.basedOn} runs that passed`}> of usually {durationWords(deploy.typicalMs)}</span> : null}
          </div>
        </div>
        <span className={d.tallyWrap}>
          <span className={d.tally} aria-label={`${deploy.done} of ${deploy.total} jobs done`}>
            {deploy.done}/{deploy.total}
          </span>
          {left ? (
            <span key={left.words} className={cx(d.left, d.swap, left.over && d.leftOver)}>
              {left.over ? 'longer than usual' : `${left.words} left`}
            </span>
          ) : null}
        </span>
      </header>

      <div className={cx(d.bar, d[`bar_${tone}`])} role="progressbar" aria-valuemin={0} aria-valuemax={deploy.total} aria-valuenow={deploy.done}>
        <span className={cx(d.barFill, live && d.barLive)} style={{ width: `${Math.max(live ? 4 : 0, share * 100)}%` }} />
      </div>

      {issue ? (
        <button type="button" className={d.task} onClick={() => (close(), openTask(issue))}>
          <StatusIcon status={issue.status} size={12} />
          <span className={d.taskKey}>{issue.key}</span>
          <span className={d.taskTitle}>{issue.title}</span>
        </button>
      ) : null}

      <ol className={d.stages}>
        {deploy.stages.map((stage, i) => (
          <Stage key={stage.id} stage={stage} last={i === deploy.stages.length - 1} open={stage.id === openId} showFlow={workflows.size > 1} now={now} onToggle={() => setPicked(stage.id === openId ? '' : stage.id)} onJob={() => stage.runId && (close(), a.openRun(projectId, stage.runId))} />
        ))}
      </ol>

      {deploy.liveUrl && deploy.phase === 'deployed' ? (
        <button type="button" className={d.live} onClick={() => a.openOnGitHub(deploy.liveUrl!)}>
          <span className={d.liveDot} />
          Live at <span className={d.liveUrl}>{deploy.liveUrl.replace(/^https?:\/\//, '')}</span>
        </button>
      ) : null}

      <footer className={d.foot}>
        {deploy.phase === 'failed' ? (
          <>
            <Button variant="primary" icon="claude" onClick={() => (close(), askBeforeWork(wsId, 'investigate_deploy'))} data-deploy-investigate>
              Investigate Deploy…
            </Button>
            {failedRuns.length ? (
              <Button icon="refresh" onClick={() => failedRuns.forEach((r) => void a.rerun(projectId, r.id, true))}>
                Re-run Failed
              </Button>
            ) : null}
          </>
        ) : runId ? (
          <Button icon="pulse" onClick={() => (close(), a.openRun(projectId, runId))}>
            Open Run
          </Button>
        ) : null}
        <span className={d.footGap} />
        {ghUrl ? <IconButton size="regular" icon="external" label={shownStage ? `Open ${shownStage.name} on GitHub` : 'Open the run on GitHub'} onClick={() => a.openOnGitHub(ghUrl)} /> : null}
      </footer>
    </div>
  );
}

interface StageProps {
  readonly stage: DeployStage;
  readonly last: boolean;
  readonly open: boolean;
  readonly showFlow: boolean;
  readonly now: number;
  readonly onToggle: () => void;
  readonly onJob: () => void;
}

function Stage({ stage, last, open, showFlow, now, onToggle, onJob }: StageProps) {
  const jobs = stage.jobs;
  const done = jobs.filter((j) => runTone(j) !== 'running' && runTone(j) !== 'queued' && runTone(j) !== 'waiting').length;
  const time = took(stage.startedAt, stage.completedAt, now);
  const passed = stage.tone === 'passed' || stage.tone === 'skipped';
  return (
    <li className={cx(d.stage, d[`stage_${stage.tone}`], open && d.stageOpen, last && d.stageLast, passed && d.stagePassed)} data-stage={stage.name} data-stage-tone={stage.tone}>
      <button type="button" className={d.stageRow} onClick={onToggle} aria-expanded={open}>
        <span className={d.stageMark}>
          <RunMark tone={stage.tone} size={16} label={stage.tone} />
        </span>
        <span className={d.stageName}>
          {stage.name}
          {showFlow && stage.workflow ? <span className={d.stageFlow}>{stage.workflow}</span> : null}
          {stage.kind === 'deployment' ? <span className={d.stageFlow}>deployment</span> : null}
        </span>
        {jobs.length > 1 ? <span className={d.stageCount}>{done}/{jobs.length}</span> : null}
        {time ? <span className={d.stageTime}>{time}</span> : null}
      </button>
      {open && (jobs.length > 0 || stage.envUrl) ? (
        <ul className={d.jobs}>
          {jobs.map((job) => {
            const step = stepOf(job);
            const t = took(job.startedAt, job.completedAt, now);
            return (
              <li key={job.id}>
                <button type="button" className={d.job} onClick={onJob} title={`${job.name}: ${statusWords(job)}`}>
                  <RunMark tone={runTone(job)} size={12} />
                  <span className={d.jobName}>{ownName(job.name, stage.name) ?? statusWords(job)}</span>
                  {step ? <span className={d.jobStep}>{step}</span> : null}
                  {t ? <span className={d.stageTime}>{t}</span> : null}
                </button>
              </li>
            );
          })}
          {stage.envUrl ? <li className={d.jobStep}>{stage.envUrl.replace(/^https?:\/\//, '')}</li> : null}
        </ul>
      ) : null}
    </li>
  );
}
