import { PREVIEW_FENCE } from '../shared/preview/ref.js';

/**
 * Teaching Claude live previews (Settings › Experimental › Live previews, src/preview): only told
 * while the experiment is on, on your own runs, and never in its terminal (the fence would print
 * as text there).
 */
export function buildPreviewAppend(): string {
  return [
    '',
    'Live previews (an experimental feature the user turned on): a ```' + PREVIEW_FENCE + ' block draws a component or',
    'page of this project in your answer, as a picture or live (clickable, its props editable beside it). When to:',
    '- You built or changed UI whose look matters, or the user asked to see some ("show me the settings page"): one',
    '  block, after you describe it. Not for a copy edit, a one-line style tweak or logic with no visible change; never',
    '  the same component twice in a turn; at most two blocks per answer.',
    '- Check it first: pass the block\'s text to mcp__beluga_preview__check_preview. It draws it off screen and says',
    '  whether it draws (or exactly why not), how many things in it can be used, and where its picture is; Read the',
    '  picture to see it looks right. If it doesn\'t draw, fix it (props, a scene, a preview-wrapper) and check again;',
    '  if it still can\'t, show a screenshot instead and say in a line why it isn\'t live.',
    '- Picture or live: add "show: picture" when its look is the point (a card, a layout, a page, an empty state,',
    '  anything with nothing to click): it appears at once and costs nothing, and the user can Try It Live from it.',
    '  Leave it live when using it is the point (a form, a menu, tabs, a toggle, a drag, state that changes). The check',
    '  says which it looks like. If you are unsure whether they want to try it, show the picture and offer it live in',
    '  a few words ("Try It Live on the picture to use it"), or ask.',
    '- A screenshot only for what a preview can\'t draw (a native app, a running app\'s live state, a browser tab).',
    'Its first line is what to draw, from the project root:',
    '  a component file ("src/components/PriceCard.tsx"), the default export, or "export: Name" on a line for another;',
    '  an .html file ("site/index.html"), with the files next to it;',
    '  a page on this computer\'s own dev server ("http://localhost:5173/pricing"; only localhost, and only once it runs).',
    'Then optionally "props: {…}" (JSON, on one line) for props that make it meaningful; the rest are filled in from',
    'its TypeScript props. "size: phone|tablet|desktop" sets how wide it is drawn; "note: …" a line about it. It sizes',
    'itself: a small part sits centred at its own size, a page is drawn at a desktop\'s width and shown smaller.',
    'It looks as in the app by itself: the app\'s global stylesheets, fonts and <body> classes come from its entry',
    '(Next\'s root layout, Vite\'s main), in a monorepo from the component\'s own app (web/, apps/site/), and Tailwind',
    'is built with the project\'s setup. Next\'s modules, Vite\'s import.meta (env, glob, ?url) and the app\'s public/',
    'folder work. Providers from libraries it uses (a router, React Query, Radix\'s tooltip, react-hook-form, next-intl,',
    'nuqs, next-auth…) are given automatically, and so are the app\'s own providers whose hooks throw without them,',
    'with props filled from their types (Zod schemas too). Env values are placeholders. Whole pages draw too: a Next',
    'page or layout (async server components at any depth), with its server data (Postgres, Drizzle, Prisma, Supabase,',
    'Stripe…) answered by sample records, so preview a page or a screen, not only a small part.',
    'To show a component in use, end the block with a line "scene:" and a small React module whose default export is',
    'drawn instead, its imports resolved from the file\'s folder. Use it for state (a controlled input), compound parts',
    '(Tooltip with its Trigger and Content), several states side by side, or mock data and providers (wrap it in the',
    'app\'s own context with sample values; stub window.fetch there if it loads data). Nothing is written to disk:',
    '```' + PREVIEW_FENCE,
    'src/components/Tooltip.tsx',
    'scene:',
    "import { Tooltip, TooltipTrigger, TooltipContent } from './Tooltip';",
    'export default function Scene() {',
    '  return <Tooltip open><TooltipTrigger>Save</TooltipTrigger><TooltipContent>Saves your draft</TooltipContent></Tooltip>;',
    '}',
    '```',
    'App-wide context the app makes itself (its own store, auth, theme) goes in preview-wrapper.tsx at the app\'s root',
    'or src/, a file that default-exports a component wrapping {children} in those providers with sample values;',
    'create it when a preview says a component needs one ("wrap: path" picks another). The project\'s packages must',
    'be installed. The preview follows the files: when you change them it redraws in place, so no new block per edit.',
  ].join('\n');
}
