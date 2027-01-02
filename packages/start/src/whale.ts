/**
 * The scene that stays while the words change: Beluga's whale in calm water. The whale is the app's own drawing
 * (src/shared/creature, the steel one Connect a Phone has), written out here so the page carries no more than it
 * shows. Everything in here is decoration: hidden from a screen reader, and still with reduced motion (style.css).
 */

/** What it's up to. `rest`: eyes closed, long breaths. `low`: awake, a little lower in the water. `look`: it stops and looks. */
export type Mood = 'float' | 'swim' | 'rest' | 'low' | 'look';

export interface Scene {
  readonly el: HTMLElement;
  /** `where`: how far along the water, 0 to 1. It turns round to swim back. */
  be(mood: Mood, where: number): void;
  /** Once: up out of the water and in again. */
  leap(): void;
  /** It has nothing to do: it swims here and there, and leaps now and then. Until the next `be`. */
  roam(): void;
}

const SKIN = 'M27 34.3C31 36.7 36.6 34 41 29.2C47.5 21.6 49 13.5 59 8C64.5 5 71.5 3.4 77.5 3.4C91.5 3.4 102.7 13.6 102.7 28.5C102.7 31 102.4 32.2 102.6 33.6C103 35.6 104 37 103.8 39.6C103.5 42.8 102 43.8 101 44.4C98.5 52 90.5 58.5 79 63C73 65.4 67 66.6 60 66.6C41 66.6 25 57 19.6 41.2Z';
const TAIL = 'M20.5 43C16 38.5 9.6 37.4 6.2 33.3C3.9 30.5 3.1 27.8 3.4 26.1C3.6 25.1 4.7 25.2 5.8 25.4C10.2 26.1 15.7 24 19.7 27.3C21 23.3 25.7 22 28.6 19.2C29.8 18.2 31 18.6 31.5 20.6C32.6 25.8 31 31 27 34.3L36 40L27 52Z';
const FAR = 'M80.6 62C82.8 65.4 86 67.8 89.6 68.4C92.4 68.6 93 66.8 93.3 64C93.7 60.4 93 57.6 91.6 55.2';
const NEAR = 'M50 51.6C44.5 53.5 42 57 40.4 62C39.6 64.6 38.3 66.2 38.6 68C38.9 69.8 41 70.2 43.5 70.1C52.5 69.6 59.6 62 60 52.8';
const BELLY = 'M22 45C28 52.4 35 55.7 42 56.6C50 57.5 58.9 55.5 62.9 50.5C65.9 46.5 67.9 42.6 72.4 42C74.5 44 77.5 44.9 81 44.6C86 44.2 88 42 92 42.1C96 42.3 97.5 44.2 101 44.2C102.6 44.1 103.5 42.6 103.8 40.6L116 39V80H12Z';
const SMILE = 'M72.4 42C74.5 44 77.5 44.9 81 44.6C86 44.2 88 42 92 42.1C96 42.3 97.5 44.2 101 44.2C102.6 44.1 103.5 42.6 103.8 40.6';

const WHALE = `<svg class="whale" viewBox="-2 -18 118 92"><defs><clipPath id="skin"><path d="${SKIN}"/></clipPath></defs>
<path class="fin far" d="${FAR}"/>
<path class="rim tail" d="${TAIL}"/><path class="rim" d="${SKIN}"/>
<path class="body tail" d="${TAIL}"/><path class="body" d="${SKIN}"/>
<path class="line" d="M26.2 33.2C27 34.3 28 35 29.2 35.5"/>
<g clip-path="url(#skin)"><path class="belly" d="${BELLY}"/></g>
<path class="line faint" d="M83.5 35.2C86.5 33.6 90.5 33.3 94.3 34.9"/><path class="line" d="${SMILE}"/>
<g class="open"><ellipse cx="68.1" cy="35.5" rx="2.5" ry="3"/><ellipse cx="98" cy="33.6" rx="1.75" ry="2.58"/></g>
<path class="shut" d="M64.7 34.7Q68.1 38.1 71.5 34.7M95.6 32.8Q98 36.2 100.4 32.8"/>
<path class="fin near" d="${NEAR}"/>
<g class="breath"><circle cx="108" cy="6" r="2.4"/><circle cx="114" cy="-3" r="3.4"/></g></svg>`;

/** One swell after another, each `long` px, wide enough for any window; the sea below it is a plain box. */
function crest(name: string, long: number, high: number): string {
  const swells = Math.ceil(4400 / long);
  const half = long / 2;
  let d = `M0 ${high}`;
  for (let i = 0; i < swells * 2; i++) d += `q${half / 2} ${i % 2 ? high : -high} ${half} 0`;
  return `<div class="sea ${name}"><svg class="crest"><path d="${d}V40H0Z"/></svg><i></i></div>`;
}

/** How long it takes to swim all the way across. */
const ACROSS_MS = 5200;

export function makeScene(): Scene {
  const el = document.createElement('div');
  el.className = 'scene';
  el.setAttribute('aria-hidden', 'true');
  // Constant markup only: nothing from a computer comes near it.
  el.innerHTML = `${crest('back', 340, 9)}<div class="held"><div class="splash">${'<i></i>'.repeat(7)}</div><div class="rises"><div class="tilts"><div class="phone"><b class="home"></b><b class="chats"></b><b class="chat"></b><b class="work"></b><i></i></div></div></div></div><div class="lane"><div class="way"><div class="splash">${'<i></i>'.repeat(7)}</div><div class="leap"><div class="turn"><div class="bob">${WHALE}</div></div></div></div></div>${crest('front', 260, 8)}${crest('deep', 420, 10)}`;
  const way = el.querySelector<HTMLElement>('.way')!;
  let at: number | undefined;
  let turning: ReturnType<typeof setTimeout> | undefined;
  let next: ReturnType<typeof setTimeout> | undefined;
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  // The phone in the water leans a little towards the pointer.
  const held = el.querySelector<HTMLElement>('.held')!;
  const lean = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse' || still.matches || !held.offsetWidth) return;
    held.style.setProperty('--x', (e.clientX / innerWidth - 0.5).toFixed(3));
    held.style.setProperty('--y', (e.clientY / innerHeight - 0.5).toFixed(3));
  };
  addEventListener('pointermove', lean, { passive: true });

  const scene: Scene = {
    el,
    roam() {
      clearTimeout(next);
      if (still.matches) return;
      // On a computer there is open water between the words and the phone: there it leaps, and nowhere else.
      const open = held.offsetWidth > 0;
      let turn = 0;
      const go = (): void => {
        const leaps = open && turn % 4 === 1;
        next = setTimeout(go, turn === 0 ? 3_400 : 5_500 + Math.random() * 3_000);
        if (document.hidden) return;
        if (leaps) scene.leap();
        else swim(turn % 2 ? 0.1 + Math.random() * 0.25 : open ? 0.86 : 0.65 + Math.random() * 0.25);
        turn++;
      };
      next = setTimeout(go, open ? 700 : 4_000);
    },
    be(mood, where) {
      clearTimeout(next);
      el.dataset.mood = mood;
      // The water runs faster past one that swims, without a jump.
      for (const a of el.getAnimations({ subtree: true })) if (a instanceof CSSAnimation && a.animationName === 'run') a.updatePlaybackRate(mood === 'swim' ? 3.2 : mood === 'rest' ? 0.6 : 1);
      swim(where);
    },
    leap() {
      way.classList.remove('leaps');
      void way.offsetWidth;
      way.classList.add('leaps');
      setTimeout(() => way.classList.remove('leaps'), 1700);
    },
  };
  function swim(where: number): void {
    if (where === at) return;
    const far = at === undefined ? 0 : Math.abs(where - at);
    const back = at !== undefined && where < at;
    at = where;
    way.style.setProperty('--for', `${Math.round(Math.max(far ? 900 : 0, far * ACROSS_MS))}ms`);
    way.style.setProperty('--at', String(where));
    clearTimeout(turning);
    way.classList.toggle('returns', back);
    // There: it faces the way on again.
    if (back) turning = setTimeout(() => way.classList.remove('returns'), Math.max(900, far * ACROSS_MS));
  }
  return scene;
}
