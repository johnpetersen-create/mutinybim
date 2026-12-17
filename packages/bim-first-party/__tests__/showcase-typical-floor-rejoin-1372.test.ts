/**
 * @jest-environment node
 *
 * #1372 on Showcase sheet M-207: unit 1A's supply trunk from air handler
 * 1A-AH on Level 1, copied to Level 2 by one `copy_to_levels` with
 * `rejoin: "coincident"`. Level 2's own air handler, 2A-AH, already stood at
 * the same spot, so the copied trunk starts on its supply: no open end.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, executeCommand, planCopyToLevels, sceneToSvg, validateModel, withUpgradePolicy, type BimElement, type CopyToLevels, type PartInstance, type RunSegment } from "@permitzip/bim-kernel";
import { REJOIN_AIR_HANDLERS, REJOIN_PREFIXES, REJOIN_SHEET, REJOIN_VIEWPORTS, REJOIN_VIEWS } from "../src/seed/showcase-typical-floor-rejoin";

describe("Showcase M-207: copy a unit and rejoin each floor's air handler (#1372)", () => {
  const m = createShowcaseDemoModel();
  const get = <T extends BimElement>(id: string): T => {
    const el = m.elements[id];
    if (!el) throw new Error(`missing ${id}`);
    return el as T;
  };
  const unit = (token: string) => Object.keys(m.elements).filter((id) => new RegExp(`^m207-(sa|sd)-${token}-`).test(id)).sort();

  it("unit 2A on Level 2 is unit 1A, element for element, and the air handlers aren't copied", () => {
    const l1 = unit("1a");
    expect(l1.length).toBeGreaterThanOrEqual(3);
    expect(unit("2a")).toEqual(l1.map((id) => id.replace("-1a-", "-2a-")).sort());
    for (const id of unit("2a")) expect((m.elements[id] as { levelId?: string }).levelId).toBe("L2");
    expect(Object.keys(m.elements).filter((id) => /^m207-ah-/.test(id)).sort()).toEqual([REJOIN_AIR_HANDLERS.L1, REJOIN_AIR_HANDLERS.L2]);
  });

  it("joins the copied trunk to 2A-AH's supply, both ways, and leaves 1A-AH on unit 1A", () => {
    expect(get<RunSegment>("m207-sa-2a-trunk-s1").links.start).toEqual({ elementId: REJOIN_AIR_HANDLERS.L2, port: "supply" });
    expect(get<PartInstance>(REJOIN_AIR_HANDLERS.L2).links).toEqual({ supply: { elementId: "m207-sa-2a-trunk-s1", port: "start" } });
    expect(get<PartInstance>(REJOIN_AIR_HANDLERS.L1).links).toEqual({ supply: { elementId: "m207-sa-1a-trunk-s1", port: "start" } });
    expect(get<PartInstance>("m207-sd-2a-1").mark).toBe("2A-SD-1");
  });

  it("a fresh coincident copy of the same unit to Level 2 would find nothing open there and leave its end open, saying why", () => {
    const ids = unit("1a");
    const cmd: CopyToLevels = { type: "copy_to_levels", ids, targets: [{ levelId: "L2", idMap: Object.fromEntries(ids.map((id) => [id, `${id}-again`])) }], rejoin: "coincident" };
    const plan = withUpgradePolicy(() => true, () => planCopyToLevels(m, cmd));
    expect(plan.copies[0]?.rejoined).toEqual([]);
    expect(plan.copies[0]?.openEnds.map((e) => [e.copyId, e.note])).toEqual([["m207-sa-1a-trunk-s1-again", "No unjoined part connector meets this port on Level 2; left open"]]);
    // And linkTo to the taken connector is refused in words.
    const taken = executeCommand(m, { ...cmd, rejoin: undefined, targets: [{ ...cmd.targets[0]!, linkTo: { [REJOIN_AIR_HANDLERS.L1]: REJOIN_AIR_HANDLERS.L2 } }] });
    expect(taken.ok ? "" : taken.error.message).toBe("Can't rejoin m207-sa-1a-trunk-s1-again's start to m207-ah-2a on Level 2: 2A-AH (m207-ah-2a)'s supply is already joined to m207-sa-2a-trunk-s1; disconnect it first");
  });

  it("adds no error to the model", () => {
    const ids = new Set([...unit("1a"), ...unit("2a"), ...Object.values(REJOIN_AIR_HANDLERS)]);
    expect(validateModel(m).filter((i) => i.elementIds.some((id) => ids.has(id)))).toEqual([]);
  });

  it("M-207 shows both floors side by side, and the units stay off the building schematic", () => {
    expect(m.elements[REJOIN_SHEET]).toMatchObject({ kind: "sheet", number: "M-207" });
    expect(m.elements[REJOIN_VIEWPORTS.L1]).toMatchObject({ kind: "viewport", sheetId: REJOIN_SHEET, viewId: REJOIN_VIEWS.L1 });
    expect(m.elements[REJOIN_VIEWPORTS.L2]).toMatchObject({ kind: "viewport", sheetId: REJOIN_SHEET, viewId: REJOIN_VIEWS.L2 });
    const print = (id: string) => sceneToSvg(buildSheetSceneFor(m, id, { projectName: "Showcase" }));
    const detail = print(REJOIN_SHEET);
    const building = print("sheet-m202");
    for (const mark of ["1A-SD-1", "2A-SD-1"]) {
      expect(detail).toContain(mark);
      expect(building).not.toContain(mark);
    }
    expect(REJOIN_PREFIXES.every((p) => !p.includes("-ah-"))).toBe(true);
  });
});
