/**
 * Test helpers: build made-up door models through real commands inside the Openings + Door detailer pack set. The
 * door, wall and set builders follow bim-pack-openings' own test helpers; every id is invented.
 */
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { OPENINGS_PACK } from "bim-pack-openings";
import { DOOR_DETAILER_PACK } from "../../src";

export function detailerSet(): PackSet {
  return PackSet.create([OPENINGS_PACK, DOOR_DETAILER_PACK]);
}

export function emptyModel(modelId: string): ModelState {
  return { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

/** Parse and run raw commands inside the set; throws on the first refusal. */
export function apply(set: PackSet, model: ModelState, raws: readonly unknown[]): ModelState {
  return withPackSet(set, () =>
    withUpgradePolicy(
      () => true,
      () =>
        raws.reduce<ModelState>((m, raw) => {
          const cmd = commandSchema.parse(raw);
          const res = executeCommand(m, cmd);
          if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code}: ${res.error.message}`);
          return { ...res.model, revision: (m.revision + 1) as Revision };
        }, model),
    ),
  );
}

/** Run one raw command and return the refusal message, or null when it ran. */
export function refusal(set: PackSet, model: ModelState, raw: unknown): string | null {
  return withPackSet(set, () =>
    withUpgradePolicy(
      () => true,
      () => {
        const parsed = commandSchema.safeParse(raw);
        if (!parsed.success) return parsed.error.message;
        const res = executeCommand(model, parsed.data);
        return res.ok ? null : `${res.error.code}: ${res.error.message}`;
      },
    ),
  );
}

export const level = { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as const;

export function wall(id: string, index: number): Record<string, unknown> {
  const y = index * 4000;
  return { type: "create_element", elementId: id, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y }, end: { x: 3000, y } } };
}

export function door(id: string, hostId: string, values: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: "create_hosted", elementId: id, kind: "opening", openingType: "door", mark: id, hostId, s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 }, values };
}

/** An Openings hardware set; the defaults are a closer, a latch and a fail-secure electrified lock with a free egress side. */
export function saveSet(id: string, f: Record<string, string | undefined> = {}, replaces?: string): Record<string, unknown> {
  const entry: Record<string, unknown> = { type: "openings.hardware_set", id, name: `Set ${id}`, closingDevice: "closer", latching: "positive_latch", holdOpen: "none", pairHardware: "none", handed: "non_handed", electrifiedLock: "fail_secure", egressSide: "free" };
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined) delete entry[k];
    else entry[k] = v;
  }
  return { type: "save_catalog_entry", entry, ...(replaces ? { replaces } : {}) };
}

/** A detailing for set `id`; the defaults are STR-1 as designed. */
export function saveDetailing(id: string, f: Record<string, unknown> = {}, replaces?: string): Record<string, unknown> {
  return { type: "save_catalog_entry", entry: { type: "door_detailer.detailing", id, opening: "STR-1", exitSwitchInput: "exit_request_input", outsidePlate: "none", ...f }, ...(replaces ? { replaces } : {}) };
}

export function setValues(ids: readonly string[], values: Record<string, unknown>): Record<string, unknown> {
  return { type: "set_element_values", elementIds: ids, values };
}

/** A copy of the model with one element replaced by hand (for stored states no command writes). */
export function withElement(model: ModelState, el: BimElement): ModelState {
  return { ...model, elements: { ...model.elements, [el.id]: el } };
}
