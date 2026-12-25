import type { IconName } from '../../components/Icon.js';

/** What people ask for, by what starts it. Point at one and the box shows how it is said; a click writes it there. */
export const IDEAS: ReadonlyArray<{ readonly label: string; readonly icon: IconName; readonly all: ReadonlyArray<{ readonly label: string; readonly say: string }> }> = [
  {
    label: 'At a time',
    icon: 'clock',
    all: [
      { label: 'A morning brief', say: 'Every weekday at 8, tell me what changed in my projects and what needs me first' },
      { label: 'The week, summed up', say: 'Every Friday at 16:00, sum up the week: what shipped, what is stuck and what is next' },
      { label: 'Tidy my tasks', say: 'Every Monday at 9, look through my open tasks and tell me which are done, stale or stuck' },
    ],
  },
  {
    label: 'When something happens',
    icon: 'bolt',
    all: [
      { label: 'My site goes down', say: 'When my website stops answering, tell me at once, and again when it is back' },
      { label: 'The tests fail', say: 'When the tests fail on GitHub, find out why, fix it and open a pull request for me' },
      { label: 'A file lands in Downloads', say: 'When a PDF lands in Downloads, tell me in one line what it is and where it belongs' },
    ],
  },
  {
    label: 'To keep a number',
    icon: 'chartLine',
    all: [
      { label: 'Revenue, each day', say: 'Every morning at 8, keep yesterday’s Stripe revenue and show it on my dashboard' },
      { label: 'How fast my site is', say: 'Every hour, measure how fast my home page loads and show it on my desktop' },
      { label: 'Stars on GitHub', say: 'Every day at 18:00, keep how many GitHub stars my repository has' },
    ],
  },
];
