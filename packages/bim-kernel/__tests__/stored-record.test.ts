import { asElementId, resolveMergeConflicts, threeWayMerge, type BimElement } from "../src";
import { catalogKey } from "../src/catalog/key";
import { MATERIAL_CATALOG_ROWS } from "../src/catalog/material-rows";
import { PROJECT_LAYER_SET_ENTRY_TYPE, PROJECT_MATERIAL_ENTRY_TYPE } from "../src/materials/project";
import { isRecord, readStored, storedField } from "../src/stored-record";

const named = (raw: unknown): string | null => (isRecord(raw) && typeof raw.name === "string" ? null : "it needs a name");

describe("stored records", () => {
  it("returns a checked record as the same object, unknown fields and all", () => {
    const raw = { name: "Office", fromANewerRelease: { kept: true } };
    const read = readStored<{ readonly name: string }>(raw, named);
    expect(read.ok && read.value).toBe(raw);
  });

  it("gives the reason and no value when the check fails", () => {
    for (const raw of [null, undefined, "Office", [], [{ name: "Office" }], {}, { name: 4 }]) {
      expect(readStored(raw, named)).toEqual({ ok: false, reason: "it needs a name" });
    }
  });

  it("reads a field no type declares", () => {
    expect(storedField({ kind: "acme.roof", pitch: 30 }, "pitch")).toBe(30);
    expect(storedField({ kind: "acme.roof" }, "pitch")).toBeUndefined();
  });

  it("never takes something that is not a record for one, however lax the check", () => {
    for (const raw of [42, null, [{ name: "Office" }]]) expect(readStored(raw, () => null).ok).toBe(false);
  });
});

/** Records damaged before this release opened them still behave as they always did. */
describe("damaged records", () => {
  it("still lets people settle a conflict on a record whose branch copy lost its id", () => {
    const id = asElementId("x");
    const roof = (label: string) => ({ id, kind: "acme.roof", version: 1, authoredRev: {}, label }) as object as BimElement;
    const { id: _lost, ...noId } = roof("c");
    const base = () => roof("a"), main = () => roof("b"), branch = () => noId as BimElement;
    const merge = threeWayMerge(base, main, branch, [id], [id]);
    expect(merge.conflicts).toEqual([expect.objectContaining({ elementId: id, kind: "both_modified" })]);
    const settled = resolveMergeConflicts(merge, { base, main, branch, changedOnMain: [id], resolutions: [{ elementId: id, choose: "ours" }] });
    expect(settled.conflicts).toEqual([]);
    expect(settled.writes).toEqual([]);
  });

  it("never calls a material unused because a catalog record can't be read", () => {
    const material = MATERIAL_CATALOG_ROWS.find((row) => row.type === PROJECT_MATERIAL_ENTRY_TYPE);
    const id = asElementId("x");
    const entry = (value: unknown) => ({ [id]: { id, kind: "service_catalog", version: 1, authoredRev: {}, entry: value } as BimElement });
    const uses = (value: unknown) => material?.references?.find(entry(value), catalogKey("project.oak"));
    expect(uses({ type: PROJECT_LAYER_SET_ENTRY_TYPE, id: "s", name: "Set", layers: [{ materialId: "project.oak", thicknessMm: 10 }] })).toHaveLength(1);
    expect(() => uses("damaged")).toThrow();
    expect(() => uses(undefined)).toThrow();
  });
});
