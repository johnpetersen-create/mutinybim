/**
 * @jest-environment node
 *
 * #1377 on Showcase sheet M-208: two identical unit supply trees on Level 1
 * (a riser up from the air handler into a bullhead tee part, two trunks, side
 * taps and sidewall registers). Tree B was lowered 250 mm by one
 * `move_elements` with `dzMm` over the set `collectHeightChange` picks from
 * its runs: everything but the riser moved; the riser, joined to the air
 * handler that stays, is 250 mm shorter. Tree A is the control, as drawn.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, buildViewScene, collectHeightChange, executeCommand, sceneToSvg, validateModel, withUpgradePolicy, type BimElement, type PartInstance, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { CHANGE_HEIGHT_DROP_MM, CHANGE_HEIGHT_ELEVATION, CHANGE_HEIGHT_PLAN, CHANGE_HEIGHT_SHEET, CHANGE_HEIGHT_TREES, CHANGE_HEIGHT_TRUNK_MM, changeHeightRunPrefix } from "../src/seed/showcase-change-height";

describe("Showcase M-208: lower a duct network with its terminals (#1377)", () => {
  const m = createShowcaseDemoModel();
  const get = <T extends BimElement>(id: string): T => {
    const el = m.elements[id];
    if (!el) throw new Error(`missing ${id}`);
    return el as T;
  };
  const tree = (t: string) => Object.keys(m.elements).filter((id) => id.startsWith(`m208-${t}-`)).sort();
  const mirror = (id: string) => id.replace("m208-a-", "m208-b-");
  const PARTS = ["bt", "sr-n", "sr-s", "sr-ne", "sr-se"];

  it("tree B is tree A element for element, 30 ft east", () => {
    const a = tree(CHANGE_HEIGHT_TREES.asDrawn);
    expect(a.length).toBeGreaterThanOrEqual(15);
    expect(tree(CHANGE_HEIGHT_TREES.lowered)).toEqual(a.map(mirror).sort());
  });

  it("tree B's runs, fittings, taps, tee and registers are 250 mm below tree A's; its riser is 250 mm shorter at its top", () => {
    const pieces = tree(CHANGE_HEIGHT_TREES.asDrawn).filter((id) => id.startsWith(changeHeightRunPrefix("a")) && id !== `${changeHeightRunPrefix("a")}riser-s1`);
    expect(pieces.length).toBeGreaterThanOrEqual(8);
    for (const id of pieces) {
      const a = get<RunSegment | RunFitting>(id);
      const b = get<RunSegment | RunFitting>(mirror(id));
      if (a.kind === "run_segment" && b.kind === "run_segment") {
        expect(b.start.z).toBeCloseTo(a.start.z - CHANGE_HEIGHT_DROP_MM, 3);
        expect(b.end.z).toBeCloseTo(a.end.z - CHANGE_HEIGHT_DROP_MM, 3);
      } else if (a.kind === "run_fitting" && b.kind === "run_fitting") {
        expect(b.position.z).toBeCloseTo(a.position.z - CHANGE_HEIGHT_DROP_MM, 3);
      }
    }
    for (const p of PARTS) {
      expect(get<PartInstance>(`m208-a-${p}`).offsetMm).toBe(CHANGE_HEIGHT_TRUNK_MM);
      expect(get<PartInstance>(`m208-b-${p}`).offsetMm).toBe(CHANGE_HEIGHT_TRUNK_MM - CHANGE_HEIGHT_DROP_MM);
      expect(get<PartInstance>(`m208-b-${p}`).links).toEqual(Object.fromEntries(Object.entries(get<PartInstance>(`m208-a-${p}`).links ?? {}).map(([k, v]) => [k, { ...v, elementId: mirror(v.elementId) }])));
    }
    const ra = get<RunSegment>("m208-a-sa-riser-s1");
    const rb = get<RunSegment>("m208-b-sa-riser-s1");
    expect(rb.links.start).toEqual({ elementId: "m208-b-ah", port: "supply" });
    expect(rb.start.z).toBeCloseTo(ra.start.z, 3);
    expect(rb.end.z - rb.start.z).toBeCloseTo(ra.end.z - ra.start.z - CHANGE_HEIGHT_DROP_MM, 3);
    expect(get<PartInstance>("m208-b-ah").offsetMm).toBe(0);
  });

  it("the same lowering on tree A: the riser stays and stretches, and a drop past its shortest straight piece is refused, naming it", () => {
    const set = collectHeightChange(m.elements, tree("a").filter((id) => id.startsWith(changeHeightRunPrefix("a"))));
    expect(set.stretchIds).toEqual(["m208-a-sa-riser-s1"]);
    expect([...set.partIds].sort()).toEqual(PARTS.map((p) => `m208-a-${p}`).sort());
    const riser = get<RunSegment>("m208-a-sa-riser-s1");
    const r = withUpgradePolicy(() => true, () => executeCommand(m, { type: "move_elements", ids: [...set.elementIds], delta: { x: 0, y: 0 }, dzMm: -(riser.end.z - riser.start.z - 10) }));
    expect(r.ok ? "" : r.error.message).toMatch(/\(m208-a-sa-riser-s1\)/);
  });

  it("the north bearer follows its trunk only when requested", () => {
    expect(get<PartInstance>("m208-a-bearer").offsetMm).toBe(CHANGE_HEIGHT_TRUNK_MM);
    expect(get<PartInstance>("m208-b-bearer")).toMatchObject({
      supportedRunId: "m208-b-sa-north-s1", offsetMm: CHANGE_HEIGHT_TRUNK_MM - CHANGE_HEIGHT_DROP_MM,
    });
  });

  it("adds no error to the model", () => {
    const ids = new Set([...tree("a"), ...tree("b")]);
    expect(validateModel(m).filter((i) => i.elementIds.some((id) => ids.has(id)))).toEqual([]);
  });

  it("the elevation hides Level 2, which the building elevations keep", () => {
    const levels = (viewId: string) => buildViewScene(m, viewId).scene.primitives.flatMap((p, i, all) => {
      const name = all[i - 1];
      return p.kind === "text" && p.text.startsWith("EL. ") && name?.kind === "text" ? [name.text] : [];
    });
    expect(levels(CHANGE_HEIGHT_ELEVATION).sort()).toEqual(["L1 CEILING", "LEVEL 1"]);
    expect(levels("view-elev-south").sort()).toEqual(["L1 CEILING", "LEVEL 1", "LEVEL 2", "ROOF"]);
  });

  it("M-208 shows both trees in elevation and plan, and they stay off the building sheets", () => {
    expect(m.elements[CHANGE_HEIGHT_SHEET]).toMatchObject({ kind: "sheet", number: "M-208" });
    for (const view of [CHANGE_HEIGHT_ELEVATION, CHANGE_HEIGHT_PLAN]) {
      expect(Object.values(m.elements).some((el) => el.kind === "viewport" && (el as { sheetId?: string }).sheetId === CHANGE_HEIGHT_SHEET && (el as { viewId?: string }).viewId === view)).toBe(true);
    }
    const print = (id: string) => sceneToSvg(buildSheetSceneFor(m, id, { projectName: "Showcase" }));
    const detail = print(CHANGE_HEIGHT_SHEET);
    expect(detail).toContain("CHANGE HEIGHT OF A DUCT NETWORK");
    const text = detail.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toMatch(/routes\.changeHeight\(ctx, .*carrySupports: true/i);
    expect(print("sheet-m202")).not.toContain("B-BT");
  });
});
