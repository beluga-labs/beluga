import { motion } from 'motion/react';
import type { ReactNode } from 'react';

/**
 * How the README shows a scene: the onboarding's own scene, tilted in 3D like the Parallel scene.
 * The camera holds still, or moves only to follow the story (a camera that never stops changes
 * every pixel of every frame, and the GIFs grow past what GitHub will show).
 */
export interface Pose {
  /** Tilt toward you (rx), sideways (ry), a touch of roll (rz), in degrees; and a slide (x, px). */
  readonly rx: number;
  readonly ry: number;
  readonly rz?: number;
  readonly x?: number;
}

export interface Staging {
  /** How much nearer the camera is (1: as the scene draws itself). */
  readonly near?: number;
  /** Where the camera sits. */
  readonly pose?: Pose;
  /** Or where it looks over time: poses at times (ms), held between, round and round every `period` ms. */
  readonly shots?: { readonly period: number; readonly at: readonly (readonly [number, Pose])[] };
}

const LEFT: Pose = { rx: 14, ry: 13, rz: -1, x: 55 };
const RIGHT: Pose = { rx: 14, ry: -13, rz: 1, x: -55 };

export const STAGING: Record<string, Staging> = {
  // Tilted by itself.
  parallel: { near: 1.22 },
  look: { near: 0.98 },
  task: { pose: { rx: 11, ry: -12, rz: 1 } },
  tables: { near: 0.94, pose: { rx: 12, ry: -14, rz: 1.2 } },
  // The camera turns to whoever is doing something (Friends' beats): your Mac while yours works and
  // asks, Ada's while she allows it and her agent works, yours again when the result comes back.
  friends: {
    near: 1.08,
    shots: {
      period: 11_400,
      at: [
        [0, LEFT],
        [1300, LEFT],
        [2200, RIGHT],
        [8000, RIGHT],
        [8900, LEFT],
        [11_400, LEFT],
      ],
    },
  },
  // Your chat on the left, Scratch filling up on the right: turned toward Scratch.
  scratch: { near: 1.04, pose: { rx: 12, ry: -13, rz: 1 } },
  // The Share sheet opens at the top right.
  together: { near: 1.12, pose: { rx: 12, ry: -12, rz: 1 } },
  // Your app and phone on the left, your computers on the right: turned toward the computers, where the work goes.
  machines: { near: 1.06, pose: { rx: 14, ry: -14, rz: 1 } },
  earnings: { pose: { rx: 14, ry: 16, rz: -1 } },
};

const transformOf = (p: Pose): string => `translateX(${p.x ?? 0}px) rotateX(${p.rx}deg) rotateY(${p.ry}deg) rotateZ(${p.rz ?? 0}deg)`;

export function Staged({ staging, children }: { readonly staging: Staging; readonly children: ReactNode }) {
  const box = { width: '100%', height: '100%', display: 'grid', placeItems: 'center' } as const;
  const { shots, pose, near = 1 } = staging;
  return (
    <div style={{ ...box, perspective: 1500, scale: String(near) }}>
      {shots ? (
        <motion.div
          style={{ ...box, transformStyle: 'preserve-3d' }}
          initial={{ x: shots.at[0]![1].x ?? 0, rotateX: shots.at[0]![1].rx, rotateY: shots.at[0]![1].ry, rotateZ: shots.at[0]![1].rz ?? 0 }}
          animate={{
            x: shots.at.map(([, p]) => p.x ?? 0),
            rotateX: shots.at.map(([, p]) => p.rx),
            rotateY: shots.at.map(([, p]) => p.ry),
            rotateZ: shots.at.map(([, p]) => p.rz ?? 0),
          }}
          transition={{ duration: shots.period / 1000, times: shots.at.map(([t]) => t / shots.period), ease: 'easeInOut', repeat: Infinity }}
        >
          {children}
        </motion.div>
      ) : (
        <div style={{ ...box, transformStyle: 'preserve-3d', ...(pose ? { transform: transformOf(pose) } : {}) }}>{children}</div>
      )}
    </div>
  );
}
