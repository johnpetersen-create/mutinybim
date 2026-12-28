/**
 * @jest-environment node
 *
 * A merge doesn't take a hardware set away from a door the other side gave it to, as deleting it there is refused.
 */
import { withPackSet } from "@permitzip/bim-pack";
import { asElementId, catalogElementId, mergeDependencies, threeWayMerge, type BimElement, type ElementAt, type ElementId } from "@permitzip/bim-kernel";
import { openingsSet } from "./helpers/model";

const record = (id: string, kind: string, fields: object, version = 1) =>
  ({ id, kind, version, authoredRev: {}, partition: { level: "*", zone: "*", discipline: "architecture" }, ...fields }) as unknown as BimElement;
const at = (...records: readonly BimElement[]): ElementAt => {
  const byId = new Map(records.map((r) => [r.id, r] as const));
  return (id: ElementId) => byId.get(id) ?? null;
};

it("keeps a hardware set a door on Main now names, and removes one no door names", () => {
  withPackSet(openingsSet(), () => {
    const set = record(catalogElementId("openings.hardware_set", "HS-1"), "service_catalog", { trade: "general", entry: { type: "openings.hardware_set", id: "HS-1" } });
    const door = (version: number, hardware?: string) => record("door", "opening", { openingType: "door", mark: "101A", hostId: "w1", values: hardware ? { "openings.hardware_set": hardware } : {} }, version);
    const hung = door(2, "HS-1");
    const changes = new Map<ElementId, BimElement | null>([[hung.id, hung], [set.id, set]]);
    expect(mergeDependencies(changes, { connectionsOf: () => [], targetOf: at(door(1)) }).get(hung.id)).toEqual([set.id]);
    const merge = (onMain: BimElement) => threeWayMerge(at(set, door(1)), at(set, onMain), at(door(1)), [set.id], [asElementId("door")]);
    expect(merge(door(2, "HS-1"))).toMatchObject({ writes: [], conflicts: [{ elementId: set.id, kind: "deleted_on_branch", dependentIds: ["door"] }] });
    expect(merge(door(2, "HS-2"))).toMatchObject({ writes: [{ elementId: set.id, record: null }], conflicts: [] });
  });
});
