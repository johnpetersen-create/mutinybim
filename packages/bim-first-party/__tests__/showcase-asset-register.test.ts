/**
 * @jest-environment node
 *
 * Showcase sheet G-970 (#2263): room 101's asset register. Illustrative care
 * is stored on the switchboard, transformer and panel types; T-1 has its own
 * warranty start. The live schedule prints the same rows the register read
 * gives, MISSING for each value the model doesn't hold, and it is drawn from
 * the model each time: an edit changes the print and undo restores it.
 */
import {
  assetRegister, buildSheetSceneFor, planCommit, sceneToSvg, withUpgradePolicy,
  EXPECTED_LIFE_YEARS_PARAM, WARRANTY_START_PARAM,
  type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  ASSET_REGISTER_CATEGORIES, ASSET_REGISTER_SHEET, ASSET_REGISTER_SPACE, ASSET_REGISTER_UNIT_START, ASSET_REGISTER_VIEW,
} from "../src/seed/showcase-asset-register";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-asset-register");
}, 300_000);

const OPTIONS = { categories: ASSET_REGISTER_CATEGORIES, spaces: [ASSET_REGISTER_SPACE] };
const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, ASSET_REGISTER_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const words = (m: ModelState) => buildSheetSceneFor(m, ASSET_REGISTER_SHEET, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
const actor = { id: "g970-test", name: "Asset register test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `g970-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase G-970: asset register for handover", () => {
  it("is one sheet with one live schedule", () => {
    expect(model.elements[ASSET_REGISTER_SHEET]).toMatchObject({ kind: "sheet", number: "G-970" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-970")).toHaveLength(1);
    const view = model.elements[ASSET_REGISTER_VIEW];
    expect(view).toMatchObject({ kind: "view", viewType: "schedule" });
    // Live: the view stores the template, never rows.
    expect(view?.kind === "view" && view.props?.scheduleV2?.source.kind).toBe("classes");
  });

  it("reads room 101's nine pieces of equipment with each value's basis", () => {
    const reg = assetRegister(model.elements, OPTIONS);
    expect(reg.rows.map((r) => r.mark)).toEqual(["HP-1", "LP-1", "MDP", "SD-1(E)", "SD-2(D)", "T-1", "WH-1", "WH-2", "WH-3"]);
    const by = (mark: string) => reg.rows.find((r) => r.mark === mark)!;
    expect(by("MDP").warrantyEnd).toEqual({ value: "2028-09-01", basis: "type" });
    expect(by("T-1").warrantyEnd).toEqual({ value: "2029-08-15", basis: "instance" });
    expect(by("WH-1")).toMatchObject({ manufacturer: { value: "A.O. Smith", basis: "type" }, model: { value: "DRE-52-18", basis: "type" } });
    expect(by("WH-1").system.basis).toBe("inferred");
    for (const r of reg.rows) expect(r.space).toMatchObject({ value: { id: ASSET_REGISTER_SPACE }, basis: "inferred" });
    expect(reg.missing).toMatchObject({ manufacturer: 7, model: 7, warrantyEnd: 7, expectedLifeYears: 6 });
    expect(reg.summary).toContain("7 of 9 assets (78 %) have no model.");
    expect(reg.problems).toEqual([]);
  });

  it("prints the register: MISSING for values not held, gaps totalled", () => {
    const w = words(model);
    expect(w.join(" ")).toContain("WARRANTY TO");
    expect(w).toEqual(expect.arrayContaining(["2028-09-01", "2029-08-15", "A.O. Smith", "DRE-52-18", "GAPS"]));
    expect(w.filter((t) => t === "MISSING").length).toBeGreaterThan(30);
    const total = Object.values(assetRegister(model.elements, OPTIONS).missing).reduce((a, b) => a + b, 0);
    expect(w).toContain(`${total} ea`);
    expect(print(model)).toContain("ROOM 101 MEP / ELECTRICAL — ASSET REGISTER");
  });

  it("draws from the model each time: an edit changes the print and undo restores it exactly", () => {
    const before = print(model);
    const t1 = Object.values(model.elements).find((e) => e.kind === "part" && e.mark === ASSET_REGISTER_UNIT_START.partId)!;
    const { model: edited, changeset } = commit(model, { type: "set_parameters", id: t1.id, scope: "instance", values: { [WARRANTY_START_PARAM]: "2028-01-10" } });
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(after).toContain("2030-01-10");
    expect(after).not.toContain("2029-08-15");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("follows a type edit too: clearing a life prints MISSING", () => {
    const lp = model.elements["builtin:panelboard-225@1"];
    if (lp?.kind !== "part_type") throw new Error("missing panel type");
    const { [EXPECTED_LIFE_YEARS_PARAM]: _gone, ...rest } = lp.definition.typeValues;
    const { model: edited } = commit(model, { type: "save_part_types", preserveInstanceParams: true, types: [{ typeId: lp.id, definition: { ...lp.definition, typeValues: rest } }] });
    const row = assetRegister(edited.elements, OPTIONS).rows.find((r) => r.mark === "LP-1")!;
    expect(row.expectedLifeYears.basis).toBe("missing");
    expect(print(edited)).not.toBe(print(model));
  });
});
