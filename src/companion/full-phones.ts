import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';

/**
 * The phones that may open Full Beluga here (BLG-2000), kept apart from the phones themselves in
 * ~/.beluga/full-phones.json (0600). Off for every phone until you allow it on this computer; a phone you remove
 * loses it with the rest. What can't be read allows nobody.
 */

const Stored = z.array(z.object({ id: z.string().regex(/^[0-9a-f]{16}$/), at: z.number().int().min(0), /** When it first opened it since it was let. */ opened: z.number().int().min(0).optional() })).max(64);

export class FullPhones {
  private list: z.infer<typeof Stored>;

  constructor(private readonly file: string) {
    const parsed = Stored.safeParse(readJson(file));
    this.list = parsed.success ? parsed.data : [];
  }

  has = (id: string): boolean => this.list.some((p) => p.id === id);

  /** Allow it or take it back; whether that changed anything. */
  set(id: string, on: boolean, now = Date.now()): boolean {
    if (this.has(id) === on) return false;
    this.list = on ? [...this.list, { id, at: now }] : this.list.filter((p) => p.id !== id);
    writeJson(this.file, this.list);
    return true;
  }

  /** It opens it now: true the first time since it was let. */
  firstOpen(id: string, now = Date.now()): boolean {
    const phone = this.list.find((p) => p.id === id);
    if (!phone || phone.opened !== undefined) return false;
    this.list = this.list.map((p) => (p === phone ? { ...p, opened: now } : p));
    writeJson(this.file, this.list);
    return true;
  }
}
