/**
 * @jest-environment node
 *
 * Showcase M-221: elbows that look like the runs they join. Fails on the previous code: an elbow took no finish, and
 * one between two white or two galvanized straights drew and exported in its system's color.
 */
import { asElementId, instanceMaterial, resolveElementSurfaceMaterial, storedViewportOverhangs, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "../src/seed";
import { FINISH_COPPER, FINISH_GALVANIZED, FINISH_WHITE, FITTING_FINISH_DUCT_SYSTEM, FITTING_FINISH_GROUP, FITTING_FINISH_LS, FITTING_FINISH_PIPE_SYSTEM, FITTING_FINISH_SHEET, FITTING_FINISH_VIEW, FITTING_FINISH_VIEWPORT } from "../src/seed/showcase-fitting-finish";

describe("Showcase M-221: fittings take their runs' finish", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  it.each([
    ["A white pipe", "m221-a-f1", FINISH_WHITE],
    ["B galvanized duct", "m221-b-f1", FINISH_GALVANIZED],
    ["C an elbow with its own finish", "m221-c-f1", FINISH_COPPER],
    ["D two straights that differ", "m221-d-f1", null],
  ])("%s", (_name, id, finish) => {
    withModelStatePacks(m, () => {
      const el = m.elements[id];
      if (el?.kind !== "run_fitting") throw new Error(`no elbow ${id}`);
      expect(instanceMaterial(m, el)?.id ?? null).toBe(finish);
      expect(resolveElementSurfaceMaterial(m, el)?.id ?? null).toBe(finish);
      expect("values" in el).toBe(id === "m221-c-f1");
      const prefix = id.slice(0, -3);
      const colors = new Set(extractExportScene(m, { kind: "elements", ids: [`${prefix}-s1`, id, `${prefix}-s2`].map(asElementId) }).materials.map((x) => x.hexColor));
      expect(colors.size).toBe({ "m221-a": 1, "m221-b": 1, "m221-c": 2, "m221-d": 3 }[prefix]);
    });
  });

  it("is on sheet M-221 in its own view, inside the drawing area and hidden everywhere else", () => {
    expect(m.elements[FITTING_FINISH_SHEET]).toMatchObject({ kind: "sheet", number: "M-221" });
    expect(m.elements[FITTING_FINISH_VIEWPORT]).toMatchObject({ kind: "viewport", sheetId: FITTING_FINISH_SHEET, viewId: FITTING_FINISH_VIEW });
    expect(storedViewportOverhangs(m, [FITTING_FINISH_VIEWPORT])).toEqual([]);
    const air = m.elements["view-diag-air"];
    expect(air?.kind === "view" && air.props?.diagram?.hints?.hidden).toEqual(expect.arrayContaining([FITTING_FINISH_DUCT_SYSTEM]));
    const pieces = Object.values(m.elements).filter((el) => (el.kind === "run_segment" || el.kind === "run_fitting") && (el.systemId === FITTING_FINISH_PIPE_SYSTEM || el.systemId === FITTING_FINISH_DUCT_SYSTEM));
    expect(pieces).toHaveLength(FITTING_FINISH_LS.length * 3);
    for (const el of pieces) expect("groupId" in el && el.groupId).toBe(FITTING_FINISH_GROUP);
  });

  it("leaves no finding on its own pieces", () => {
    const ids = new Set(Object.keys(m.elements).filter((id) => id.startsWith("m221-")));
    expect(validateModel(m).filter((issue) => issue.elementIds.some((id) => ids.has(id)))).toEqual([]);
  });
});
