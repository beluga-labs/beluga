/** A picture is a function of `t`, which goes from 0 to 1 and starts over: what it is at 1 is what it is at 0. */
export const TAU = Math.PI * 2;

export const clamp = (x: number): number => Math.min(1, Math.max(0, x));
export const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
export const smooth = (x: number): number => x * x * (3 - 2 * x);

/** From 0 to 1 while `t` goes from `a` to `b`. */
export const between = (t: number, a: number, b: number): number => smooth(clamp((t - a) / (b - a)));
/** There from `a` to `b`, coming and going in `fade`. */
export const during = (t: number, a: number, b: number, fade = 0.025): number => between(t, a, a + fade) * (1 - between(t, b - fade, b));
/** Lands a little past its place, then settles. */
export const pop = (x: number): number => (x >= 1 ? 1 : 1 + 2.7 * (x - 1) ** 3 + 1.7 * (x - 1) ** 2);
/** Up and down `times` in one round. */
export const sway = (t: number, times: number, shift = 0): number => Math.sin(TAU * (t * times + shift));

/** The top of water: its height at `x`, moving, and the same again after a round. */
export const swell = (x: number, t: number, high: number, long = 260, times = 2): number => high * (Math.sin(TAU * (x / long - t * times)) + 0.45 * Math.sin(TAU * (x / (long * 0.57) + t * (times + 1) + 0.3)));

/** That top as a line from `from` to `to`. */
export const surface = (from: number, to: number, level: number, t: number, high: number, long?: number, times?: number): string => {
  const steps = Math.max(8, Math.round((to - from) / 8));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const x = mix(from, to, i / steps);
    return `${i ? 'L' : 'M'}${x.toFixed(1)} ${(level + swell(x, t, high, long, times)).toFixed(2)}`;
  }).join('');
};
