/**
 * @jest-environment node
 *
 * The record an IFC import leaves (`ifc_import`) is a note, not a thing in the building. What goes through every
 * element of a model by group, phase or body answers the same with it as without it, and an agent can ask for its kind.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { IFC_IMPORT_KIND, carryDesignMetrics, designMetrics, disciplinesInUse, executeCommand, ifcOrganizationProperties, landImport, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { elementKindRefusal, summarizeModel } from "@permitzip/bim-sync";
import { importIfc } from "../../bim-ifc/src";
import { scene } from "../../bim-ifc/__tests__/base-fixtures";
import { hostModel } from "../../bim-ifc/__tests__/i9-fixtures";
import { bodilessRecord } from "../../bim-moves/src/bodiless-record";
import { listGroupsAndPhases } from "../src/coordination/organization";

beforeAll(() => installFirstPartyAddOns());

const record = {
  id: "imp.v1.import.0123456789abcdef", kind: IFC_IMPORT_KIND, version: 0, authoredRev: {}, partition: { level: "*", zone: "*", discipline: "architecture" },
  label: "Sample shell", provenance: { ifcReferenceId: "ref", source: "ver-1" }, file: { digest: `sha384:${"0".repeat(96)}`, schema: "IFC4" },
} as unknown as BimElement;
const run = (m: ModelState, command: object) => withUpgradePolicy(() => true, () => executeCommand(m, command as Command));

function models(): { readonly without: ModelState; readonly withIt: ModelState } {
  const host = hostModel();
  const without = withUpgradePolicy(() => true, () => landImport(host, importIfc(scene(), { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Sample", disciplines: [] }).records).model);
  return { without, withIt: { ...without, elements: { ...without.elements, [record.id]: record } } };
}

describe("a model with the record of an IFC import", () => {
  it("counts the same elements in each group and phase", () => {
    const { without, withIt } = models();
    const before = listGroupsAndPhases(without, true);
    expect(JSON.stringify(before)).toMatch(/[1-9]/);
    expect(listGroupsAndPhases(withIt, true)).toEqual(before);
  });

  it("has no group or phase to give the record, and none is written for it", () => {
    const { withIt } = models();
    const [group] = listGroupsAndPhases(withIt, false).groups;
    const answer = run(withIt, { type: "assign_elements_to_group", ids: [record.id], groupId: group?.id });
    expect(answer).toMatchObject({ ok: false, error: { code: "wrong_kind" } });
    expect(ifcOrganizationProperties(withIt, record)).toBeNull();
  });

  it("isn't an element in the design metrics, built afresh or carried from one revision to the next", () => {
    const { without, withIt } = models();
    const before = designMetrics(without).counts;
    expect(before.total).toBeGreaterThan(0);
    expect(designMetrics(withIt).counts).toEqual(before);
    const [added, removed] = [{ ...without.elements, [record.id]: record }, { ...without.elements }];
    carryDesignMetrics(without.elements, added, [record.id]);
    expect(designMetrics({ ...without, elements: added }).counts).toEqual(before);
    carryDesignMetrics(added, removed, [record.id]);
    expect(designMetrics({ ...without, elements: removed }).counts).toEqual(before);
  });

  it("isn't among the elements with no discipline", () => {
    const { without, withIt } = models();
    expect(disciplinesInUse(withIt.elements)).toEqual(disciplinesInUse(without.elements));
  });

  it("is nothing a moving object can touch", () => {
    const { withIt } = models();
    expect(bodilessRecord(record, withIt.elements)).toBe("record-not-a-built-thing");
  });

  it("can be asked for by its kind, and shows as one more record in the summary", () => {
    const { without, withIt } = models();
    expect(elementKindRefusal(withIt, [IFC_IMPORT_KIND])).toBeNull();
    const kinds = (m: ModelState) => summarizeModel(m).countsByKind;
    expect(kinds(withIt)).toEqual({ ...kinds(without), [IFC_IMPORT_KIND]: 1 });
  });
});
