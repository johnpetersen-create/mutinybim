import type { BimElement, Profile, Vec2 } from "@permitzip/bim-kernel";

/**
 * The duct and equipment records models have stored since round 1. The Mechanical add-on types them, and a shared
 * package imports no add-on, so the checks read the few fields they need here.
 */
interface StoredNetworkRecord {
  readonly partition?: { readonly level: string };
}
export interface StoredDuct extends StoredNetworkRecord {
  readonly start: Vec2;
  readonly end: Vec2;
  readonly profile: Profile;
}
export interface StoredEquipment extends StoredNetworkRecord {
  readonly position: Vec2;
  readonly size: Vec2;
}
export interface StoredMark {
  readonly mark: string;
  readonly typeName: string;
}

/** Reads `el` when it is one of `kinds`. Its fields are typed, not checked, as for any kind the kernel types. */
function storedAs<T>(el: object & { readonly kind: string }, ...kinds: readonly string[]): T | null {
  return kinds.includes(el.kind) ? (el as T) : null;
}

export const storedDuct = (el: BimElement): StoredDuct | null => storedAs<StoredDuct>(el, "duct_segment");
export const storedEquipment = (el: BimElement): StoredEquipment | null => storedAs<StoredEquipment>(el, "equipment");
export const storedMark = (el: BimElement): StoredMark | null => storedAs<StoredMark>(el, "equipment", "terminal");
