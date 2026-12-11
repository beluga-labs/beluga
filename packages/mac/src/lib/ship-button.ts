import type { ShipButton } from "@beluga/core/branch-state.js";

/**
 * The Main button setting (BLG-1260): what the branch button does for work with no pull request yet.
 * Set in Settings › Workspaces, or from the branch button's chevron (Main Button ▸).
 */
export const SHIP_BUTTON_CHOICES: ReadonlyArray<{
  readonly value: ShipButton;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    value: "pr",
    label: "Create PR",
    detail: "Opens a pull request on GitHub.",
  },
  {
    value: "merge",
    label: "Squash and Merge",
    detail: "Merges into main on this computer. You push later.",
  },
  {
    value: "merge_push",
    label: "Squash, Merge and Push",
    detail: "Merges into main and pushes it to origin. Asks first.",
  },
];

export const isShipButton = (v: string): v is ShipButton =>
  SHIP_BUTTON_CHOICES.some((c) => c.value === v);
