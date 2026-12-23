/**
 * The sentinels' characters (docs/sentinel-bots.md): one family of small sea mammals, drawn from the
 * same parts, so the desktop app (SVG) and the phone (react-native-svg) show the same animal. Here is
 * only what they look like, as data: each part's shapes in one box (CREATURE_BOX) and the point it
 * turns around. How they move is each screen's own. Browser-safe: no imports.
 *
 * The look: a soft contour a shade darker than the animal, matte colours, small plain eyes, and the
 * wide smile a whale has, along the top of its pale chin.
 */

export const SPECIES = ['beluga', 'narwhal', 'orca', 'humpback', 'sperm', 'dolphin', 'blue'] as const;
export type Species = (typeof SPECIES)[number];
export const SPECIES_LABEL: Readonly<Record<Species, string>> = { beluga: 'Beluga', narwhal: 'Narwhal', orca: 'Orca', humpback: 'Humpback', sperm: 'Sperm whale', dolphin: 'Dolphin', blue: 'Blue whale' };

export const CREATURE_TINTS = ['sage', 'heather', 'slate', 'sand', 'lagoon', 'clay', 'moss', 'mist'] as const;
export type CreatureTint = (typeof CREATURE_TINTS)[number];

/** A colour by what it paints; the palette says which it is. */
export type Paint = 'body' | 'line' | 'mark' | 'belly' | 'ink' | 'mouth' | 'cheek' | 'tusk' | 'tuskLine';
export type Palette = Readonly<Record<Paint, string>>;

const make = (body: string, line: string, mark: string, belly: string, cheek: string): Palette => ({ body, line, mark, belly, cheek, ink: '#3b3f4c', mouth: '#7c5a5e', tusk: '#ecd6ad', tuskLine: '#c3a678' });

/** Matte and quiet: the same animal on a light page and on a dark one. */
export const PALETTES: Readonly<Record<CreatureTint, Palette>> = {
  sage: make('#b9d4c8', '#7fa597', '#a5c5b7', '#e6eee2', '#dfae9f'),
  heather: make('#bfbccb', '#8f8ba0', '#aca8bb', '#eae5e3', '#dba9ae'),
  slate: make('#7f95a8', '#526a7f', '#6d8498', '#d6dfe4', '#cf9d98'),
  sand: make('#eacfa5', '#c09f75', '#dcbd8e', '#f7ead3', '#dd9f84'),
  lagoon: make('#b1cfd2', '#7ba0a5', '#9cbfc3', '#e2ece7', '#dca99c'),
  clay: make('#dcb5a8', '#b38575', '#cda193', '#f5e5db', '#cd8579'),
  moss: make('#c3cba3', '#919b6e', '#b1ba8f', '#edf0dc', '#d9a488'),
  mist: make('#b4c6da', '#7d95b0', '#a0b5cc', '#e4ebf1', '#d9a7a6'),
};

/** An orca is dark whatever its tint: the tint shows in what is dark. */
const ORCA: Readonly<Record<CreatureTint, Pick<Palette, 'body' | 'line' | 'mark'>>> = {
  sage: { body: '#47605a', line: '#2f433e', mark: '#5a756e' },
  heather: { body: '#55526a', line: '#3a384c', mark: '#69667f' },
  slate: { body: '#4a4f5a', line: '#2f343d', mark: '#5f6571' },
  sand: { body: '#665843', line: '#463c2d', mark: '#7b6c55' },
  lagoon: { body: '#3f5c66', line: '#2a4048', mark: '#53717c' },
  clay: { body: '#6b4f4a', line: '#4a3532', mark: '#81635d' },
  moss: { body: '#545d41', line: '#3a412c', mark: '#697353' },
  mist: { body: '#435672', line: '#2d3c52', mark: '#576b88' },
};

/** On a dark page an orca's contour would vanish: it takes a lighter one there. */
export const paletteOf = (species: Species, tint: CreatureTint, dark = false): Palette =>
  species === 'orca' ? { ...PALETTES[tint], ...ORCA[tint], belly: '#f4f2ea', ink: '#1f232b', ...(dark ? { line: ORCA[tint].mark } : {}) } : PALETTES[tint];

export interface Shape {
  readonly d: string;
  readonly fill?: Paint;
  readonly stroke?: Paint;
  readonly width?: number;
}

/** The box it is drawn in: room above for a tusk, below for a flipper. */
export const CREATURE_BOX = { x: -5, y: -8, w: 118, h: 104 } as const;
/** The contour's width, in the box's units. */
export const CONTOUR = 2.3;

/**
 * The parts that move on their own, from back to front. The `skin` ones are one silhouette: each is
 * drawn twice, all their contours first and then all their fills, so no line shows where they meet.
 */
export const PARTS = ['tail', 'farFlipper', 'dorsal', 'body', 'inside', 'nearFlipper', 'top'] as const;
export type PartName = (typeof PARTS)[number];
export const SKIN: ReadonlySet<PartName> = new Set(['tail', 'dorsal', 'body']);

export interface Part {
  readonly shapes: readonly Shape[];
  /** The point it turns around. */
  readonly pivot: readonly [number, number];
}

type Point = readonly [number, number];

export interface Rig {
  /** Its body's silhouette: `inside` is cut to it. */
  readonly outline: string;
  readonly parts: Readonly<Partial<Record<PartName, Part>>>;
  readonly eyes: { readonly near: Point; readonly far: Point };
  /** The smile: from one corner to the other, and how deep it dips. */
  readonly mouth: { readonly from: Point; readonly to: Point; readonly dip: number };
  /** Where its breath comes out. */
  readonly blow: Point;
}

const dot = (x: number, y: number, rx: number, ry = rx): string => `M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0Z`;

// ---------------------------------------------------------------- shared parts: it swims to the right and looks at you

const TAIL: Part = {
  pivot: [25, 56],
  shapes: [{ d: 'M36 72C24 68 18 61 16.5 53.5C9.5 54.5 2 49.5 0 40.5C5.5 37.7 12.5 38.2 16.8 42C16.5 36.5 21 32.5 27.5 33.5C31.5 40 29.5 47.5 24.5 51.5C27.5 54 32 54 37 51Z', fill: 'body' }],
};
const flipper = (fill: string, crease: string, pivot: Point): Part => ({ pivot, shapes: [{ d: fill, fill: 'body' }, { d: crease, stroke: 'line', width: CONTOUR }] });
const NEAR = flipper('M56 66C47 65.5 40 72.5 37.5 82C37 85.2 39 86.7 42 86.2C50 85 56.5 79.5 59.5 71Z', 'M51.5 67C44.5 69.5 39.5 75.5 37.5 82C37 85.2 39 86.7 42 86.2C50 85 56.5 79.5 58.5 72', [55, 68]);
const FAR = flipper('M81 76C83 80.5 86.5 84.5 91 86C94 86.6 95.6 84.8 95.3 82C94.8 78 93.5 74.5 91.5 71.5Z', 'M81.5 78C83.5 81.7 87 85 91 86C94 86.6 95.6 84.8 95.3 82C94.9 78.7 94 75.5 92.5 73', [87, 74]);

const ROUND = 'M20 58C27 57 34 53 39 46C46 36 47 27 56 21C62.5 16.8 69.5 15 77 15C93 15 104 28 104 47C104 68 88 83.5 63 83.5C40 83.5 25 76 20 58Z';
/** Pale from the smile down, running back under it to the tail. */
const chin = (from: Point, to: Point, dip: number): string => `M16 62C27 71 41 74.5 52 74C58 72 ${from[0] - 9} ${from[1] + 3} ${from[0]} ${from[1]}Q${(from[0] + to[0]) / 2} ${(from[1] + to[1]) / 2 + dip * 2} ${to[0]} ${to[1]}L116 ${to[1] - 3}V96H16Z`;

type Smile = Rig['mouth'];
const SMILE: Smile = { from: [71.5, 56.5], to: [102.5, 53.5], dip: 4 };

const skin = (d: string): { readonly outline: string; readonly part: Part } => ({ outline: d, part: { pivot: [62, 82], shapes: [{ d, fill: 'body' }] } });
const inside = (shapes: readonly Shape[]): Part => ({ pivot: [62, 82], shapes });

const BELUGA = skin('M20 58C27 57 34 53 39 46C46 36 47 27 56 21C62.5 16.8 69.5 15 77 15C91 15 100.5 24 102 37C102.3 40 102.3 42.5 102.3 45C105 47 106 50.5 104.5 53.5C103.5 55.3 102 56 101 57C97 73 85 83.5 63 83.5C40 83.5 25 76 20 58Z');
const HUMPBACK = skin('M20 58C27 57 34 53 39 46.5C46 37 48.5 28 57 22C63.5 17.5 70.5 16 78 16C94.5 16 106 28.5 106 47C106 68 89 83.5 63 83.5C40 83.5 25 76 20 58Z');
const SPERM = skin('M20 58C27 57 33.5 53 37.5 46C42 37 42 28.5 49 22.5C54.5 18 62 16 71 14.5C81 12.9 90.5 12.5 96.5 14.5C102.5 16.5 105 23 105.5 34C106 44 105.5 52 104 58.5C102 62 98 61.5 95.5 64C89.5 76.5 80 83.5 63 83.5C40 83.5 25 76 20 58Z');
const DOLPHIN = skin('M20 58C27 57 34 53 39 46C46 36 47 28 56 22C62.5 17.8 69 16.5 76 16.5C89 16.5 97.5 26 99 40C102 43 107.5 44.5 110 47.5C112 50.5 110 53.5 106.5 54.5C103.5 55.5 101 56.5 99.5 59C95 74 84 83.5 63 83.5C40 83.5 25 76 20 58Z');
const BLUE = skin('M18 59C25 58.5 32 55.5 37 50C43 43 47 34.5 55 29.5C62 25 70 23.5 79 23.5C96.5 23.5 108 34 108 50C108 69.5 90 83.5 63 83.5C40 83.5 24 76 18 59Z');

const NARWHAL_SMILE: Smile = { from: [78.5, 52], to: [90.5, 51.5], dip: 3.2 };
const SPERM_SMILE: Smile = { from: [68, 59.5], to: [103.5, 58], dip: 3.2 };
const BLUE_SMILE: Smile = { from: [70, 58], to: [107, 52], dip: 4.5 };
const HUMP_SMILE: Smile = { from: [70, 56], to: [105, 52.5], dip: 4 };
const DOLPHIN_SMILE: Smile = { from: [73, 57], to: [108, 52], dip: 2.6 };
/** The narwhal's smile is a small one, so its pale side is its own shape. */
const NARWHAL_BELLY = 'M16 62C27 71 41 74.5 52 74C60 67.5 70 64 82 64C91 64 97 66 100 70L104 96H16Z';

// ---------------------------------------------------------------- each species

export const RIGS: Readonly<Record<Species, Rig>> = {
  beluga: {
    outline: BELUGA.outline,
    parts: { tail: TAIL, farFlipper: FAR, body: BELUGA.part, inside: inside([{ d: chin(SMILE.from, SMILE.to, SMILE.dip), fill: 'belly' }, { d: 'M84 46.5Q89 43.8 94 45.5', stroke: 'mark', width: 1.8 }]), nearFlipper: NEAR },
    eyes: { near: [68, 49], far: [98.2, 47] },
    mouth: SMILE,
    blow: [73, 14],
  },
  narwhal: {
    outline: ROUND,
    parts: {
      tail: TAIL,
      farFlipper: FAR,
      body: skin(ROUND).part,
      inside: inside([{ d: NARWHAL_BELLY, fill: 'belly' }, { d: `${dot(55, 33, 2.8, 2.3)}${dot(63, 25, 2, 1.7)}${dot(49, 44, 2.1, 1.8)}${dot(45, 55, 2.5, 2)}${dot(37, 61, 1.7, 1.4)}`, fill: 'mark' }]),
      nearFlipper: NEAR,
      top: {
        pivot: [86, 24],
        shapes: [
          { d: 'M80.5 24C84 14 90 4 97 -4.5C98.6 -5.6 99.8 -4.6 99.5 -3C98.5 8 95.5 18.5 91.5 27C88 29.5 81.5 28 80.5 24Z', fill: 'tusk', stroke: 'tuskLine', width: CONTOUR },
          { d: 'M84.5 15.5L94 19.5M88.5 8.5L96.5 12', stroke: 'tuskLine', width: 1.6 },
        ],
      },
    },
    eyes: { near: [68, 48.5], far: [97.5, 47.5] },
    mouth: NARWHAL_SMILE,
    blow: [66, 17],
  },
  orca: {
    outline: ROUND,
    parts: {
      tail: TAIL,
      farFlipper: FAR,
      dorsal: { pivot: [55, 28], shapes: [{ d: 'M46 38C48 29 47.5 21 44 13.5C43 11 44 9.3 46.8 9.5C55 10 62.5 13 68 19Z', fill: 'body' }] },
      body: skin(ROUND).part,
      inside: inside([
        { d: chin([71.5, 58], [103, 54], 4), fill: 'belly' },
        { d: 'M46.5 44C47 39 52.5 36.5 58.5 37.2C63.5 38 65 42.5 62 46C58.5 49.5 46 50.5 46.5 44Z', fill: 'belly' },
        { d: 'M101 36C98.5 38.5 98.8 43.5 101.5 46.5L108 45V34Z', fill: 'belly' },
      ]),
      nearFlipper: NEAR,
    },
    eyes: { near: [69, 50], far: [97.5, 48.5] },
    mouth: { from: [71.5, 58], to: [103, 54], dip: 4 },
    blow: [80, 14],
  },
  // Long flippers, a bumpy brow and the grooves under its chin.
  humpback: {
    outline: HUMPBACK.outline,
    parts: {
      tail: TAIL,
      farFlipper: flipper('M82 75C85 81.5 91 88.5 98 92C101 93 102.8 91.3 102 88.5C100.5 82 97.5 76 93.5 71Z', 'M83 77.5C86 83 91.5 89 98 92C101 93 102.8 91.3 102 88.5C100.7 82.8 98 77 95 72.8', [88, 74]),
      dorsal: { pivot: [47, 37], shapes: [{ d: 'M39 47C41.5 41 41 36.5 38.8 33C38 31.2 39 29.7 41.2 30C46 30.5 50 32.5 53 35.5Z', fill: 'body' }] },
      body: HUMPBACK.part,
      inside: inside([
        { d: chin(HUMP_SMILE.from, HUMP_SMILE.to, HUMP_SMILE.dip), fill: 'belly' },
        { d: 'M68 67C70 72.5 69.5 77.5 67 83M77.5 66.5C79.5 71.5 79.5 76.5 77 81.5M87 65.5C89 70 88.7 74 86.5 78.5M96 63C97.3 66.5 97 69.5 95 73', stroke: 'mark', width: 1.8 },
        { d: `${dot(71, 24, 1.9)}${dot(80, 22, 1.9)}${dot(89, 24, 1.9)}${dot(75.5, 30, 1.5)}${dot(85, 30, 1.5)}`, fill: 'mark' },
      ]),
      nearFlipper: flipper('M56 65C44 66 32.5 77 28.5 90C28 93.5 30 95.3 33.2 94.3C44.5 90.5 54.5 82.5 60 71.5Z', 'M51 66.5C41 70 32 79 28.5 90C28 93.5 30 95.3 33.2 94.3C44 90.8 53.5 83 59 73', [55, 68]),
    },
    eyes: { near: [67, 48], far: [100, 46] },
    mouth: HUMP_SMILE,
    blow: [76, 15],
  },
  // Mostly forehead.
  sperm: {
    outline: SPERM.outline,
    parts: {
      tail: TAIL,
      farFlipper: FAR,
      body: SPERM.part,
      inside: inside([{ d: chin(SPERM_SMILE.from, SPERM_SMILE.to, SPERM_SMILE.dip), fill: 'belly' }, { d: 'M49.5 44C51.5 47 52 50.5 51 54M55.5 41C57.8 44.5 58.3 48.5 57.3 52.5', stroke: 'mark', width: 1.8 }]),
      nearFlipper: NEAR,
    },
    eyes: { near: [66, 51.5], far: [99.5, 50.5] },
    mouth: SPERM_SMILE,
    blow: [93, 12.5],
  },
  // A beak and a swept fin.
  dolphin: {
    outline: DOLPHIN.outline,
    parts: {
      tail: TAIL,
      farFlipper: FAR,
      dorsal: { pivot: [55, 28], shapes: [{ d: 'M45 39C48.5 30.5 47.5 22.5 43.5 16C42.3 13.7 43.3 12 46 12.2C54 12.7 62 15.5 67.5 21Z', fill: 'body' }] },
      body: DOLPHIN.part,
      inside: inside([{ d: chin(DOLPHIN_SMILE.from, DOLPHIN_SMILE.to, DOLPHIN_SMILE.dip), fill: 'belly' }, { d: 'M84 47Q89 44.5 93.5 46', stroke: 'mark', width: 1.8 }]),
      nearFlipper: NEAR,
    },
    eyes: { near: [68.5, 49], far: [95.5, 45.5] },
    mouth: DOLPHIN_SMILE,
    blow: [76, 15.5],
  },
  // The widest one, with a broad pleated chin.
  blue: {
    outline: BLUE.outline,
    parts: {
      tail: { pivot: [25, 58], shapes: TAIL.shapes },
      farFlipper: FAR,
      body: BLUE.part,
      inside: inside([
        { d: chin(BLUE_SMILE.from, BLUE_SMILE.to, BLUE_SMILE.dip), fill: 'belly' },
        { d: 'M69 69C70.5 73.5 70 78 68 82.5M78.5 69C80 73 79.7 77 77.7 81M88 67.5C89.5 71 89.2 74.5 87.2 78M97.5 64.5C98.5 67.5 98 70 96.3 73', stroke: 'mark', width: 1.8 },
        { d: `${dot(59, 39.5, 2.8, 2.1)}${dot(68, 33, 2, 1.6)}${dot(52, 49, 2.2, 1.7)}${dot(93, 33, 2.2, 1.6)}${dot(84, 30.5, 1.5, 1.2)}`, fill: 'mark' },
      ]),
      nearFlipper: NEAR,
    },
    eyes: { near: [66.5, 50], far: [102, 46.5] },
    mouth: BLUE_SMILE,
    blow: [79, 22.5],
  },
};

// ---------------------------------------------------------------- how it feels

/** What a sentinel is up to, as its character shows it. */
export const MOODS = ['idle', 'working', 'asking', 'happy', 'sorry', 'asleep'] as const;
export type Mood = (typeof MOODS)[number];

export interface Face {
  readonly eyes: 'open' | 'wide' | 'smiling' | 'closed' | 'low';
  /** The mouth's line (or, when `open`, its shape). */
  readonly mouth: string;
  readonly open?: true;
  readonly blush?: true;
}

/** An eye's half width and height, open. */
export const EYE = { rx: 2.7, ry: 3.2 } as const;

/** This animal's face in a mood. */
export function faceOf(species: Species, mood: Mood): Face {
  const { from, to, dip } = RIGS[species].mouth;
  const mid = (from[0] + to[0]) / 2;
  const y = (from[1] + to[1]) / 2;
  const curve = (depth: number): string => `M${from[0]} ${from[1]}Q${mid} ${y + depth * 2} ${to[0]} ${to[1]}`;
  switch (mood) {
    case 'asking':
      return { eyes: 'wide', mouth: curve(dip) };
    case 'happy':
      // The same smile, open: its upper lip is the resting one.
      return { eyes: 'smiling', mouth: `M${mid - 7} ${y + dip * 0.9}Q${mid} ${y + dip * 1.15} ${mid + 7} ${y + dip * 0.75}C${mid + 5.5} ${y + dip + 7.5} ${mid - 5.5} ${y + dip + 8} ${mid - 7} ${y + dip * 0.9}Z`, open: true, blush: true };
    case 'sorry':
      return { eyes: 'low', mouth: curve(dip) };
    case 'asleep':
      return { eyes: 'closed', mouth: curve(dip) };
    default:
      return { eyes: 'open', mouth: curve(dip) };
  }
}
