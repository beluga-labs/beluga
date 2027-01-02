/** Moved this far, a touch is a swipe and no longer a tap (px). */
const SLOP = 12;
/** A flick this fast decides by itself (px per ms). */
const FLICK = 0.45;

/** Whether a touch that moved this much is going sideways; undefined while it's too early to say. */
export function isSideSwipe(dx: number, dy: number): boolean | undefined {
  if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return undefined;
  return Math.abs(dx) > Math.abs(dy) * 1.6;
}

/** Where the drawer ends up when the finger leaves: a flick's way, else the nearer side. */
export function drawerLands({ open, dx, ms, width }: { readonly open: boolean; readonly dx: number; readonly ms: number; readonly width: number }): boolean {
  const speed = dx / Math.max(1, ms);
  if (Math.abs(speed) >= FLICK) return speed > 0;
  return (open ? 1 : 0) + dx / width > 0.5;
}
