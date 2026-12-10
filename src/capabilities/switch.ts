import type { SwitchChoice, SwitchKept } from './ports/switch-log.js';

/**
 * Whether your agents work through Beluga's search (desk.ts) instead of their own copies of your
 * servers and skills. Only you turn it, for all of them or not in a project. It counts from the next
 * run on, both ways.
 */
export class CapabilitySwitch {
  private readonly listeners = new Set<() => void>();

  constructor(private readonly kept: SwitchKept) {}

  get choice(): SwitchChoice {
    return this.kept.get();
  }

  /** For a run in this project's folder. */
  onIn(project: string | undefined): boolean {
    const { on, without } = this.choice;
    return on && !(project !== undefined && without.includes(project));
  }

  change(to: Partial<SwitchChoice>): void {
    this.kept.put({ ...this.choice, ...to });
    for (const listener of [...this.listeners]) listener();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}
