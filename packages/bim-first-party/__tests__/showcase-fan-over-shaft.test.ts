/**
 * @jest-environment node
 *
 * Showcase M-214: roof exhaust fans curb-mounted over shaft openings in their
 * host cap slabs. The floating-equipment rule read the host's top at the
 * fan's insertion point only, so a fan centred over the opening was told
 * "its host slab … is gone" with the slab standing there. It reads the fan's
 * footprint now: a curb bearing on the slab round the opening stands on it;
 * a fan with none of the slab under it is over an opening, said so. The
 * sheet's note says what the check reports; this holds the note to the model.
 */
import { asElementId, buildViewScene, hostState, surfacesAt, validateModel, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "@permitzip/bim-lint";
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";
import { FAN_CURB_MM, FAN_OVER_SHAFT_IDS, FAN_OVER_SHAFT_SHEET, FAN_OVER_SHAFT_VIEW } from "../src/seed/showcase-fan-over-shaft";

const demoIds = new Set<string>(Object.values(FAN_OVER_SHAFT_IDS));
const PLACEMENT = ["outside-building", "floating-equipment", "buried-equipment"];

function placementFindings(m: ModelState): Finding[] {
  const engine = new LintEngine();
  engine.build(m);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, onlyRules: PLACEMENT });
}

describe("Showcase M-214: roof exhaust fans over shaft openings", () => {
  let m: ModelState;
  let found: Finding[];
  beforeAll(() => {
    installFirstPartyAddOns();
    m = createShowcaseDemoModel();
    found = placementFindings(m);
  });
  const on = (id: string, findings = found) => findings.filter((f) => f.elementIds.includes(id));
  const part = (id: string) => m.elements[id] as PartInstance;

  it("the fan whose curb bears on the cap round the opening stands on the cap: no finding", () => {
    expect(on(FAN_OVER_SHAFT_IDS.fanBearing)).toEqual([]);
    expect(hostState(m, part(FAN_OVER_SHAFT_IDS.fanBearing))).toMatchObject({ status: "seated", opening: "spans" });
    const r = surfacesAt(m, { elementId: asElementId(FAN_OVER_SHAFT_IDS.fanBearing) });
    if (!r.ok) throw new Error(r.reason);
    const roof = m.elements["ROOF"];
    expect(r.floor?.elevationMm).toBe(roof?.kind === "level" ? roof.elevationMm : NaN);
  });

  it("the fan wholly over its cap's opening is a warning worded as over an opening, not a host that is gone", () => {
    expect(on(FAN_OVER_SHAFT_IDS.fanClear).map((f) => [f.rule, f.severity, f.message])).toEqual([
      ["floating-equipment", "warning", `M214-2 has nothing under it: it is over an opening in its host slab ${FAN_OVER_SHAFT_IDS.capClear} on Roof, with none of the slab under its footprint`],
    ]);
  });

  it("delete the cap and the fan's host is gone, as before", () => {
    const { [FAN_OVER_SHAFT_IDS.capBearing]: _cap, ...rest } = m.elements;
    const after: ModelState = { ...m, elements: rest };
    // With the cap gone the fan is also past the level's modeled footprint (outside-building); the host finding is the one here.
    expect(on(FAN_OVER_SHAFT_IDS.fanBearing, placementFindings(after)).filter((f) => f.rule === "floating-equipment").map((f) => f.message)).toEqual([
      `M214-1 has nothing under it: its host slab ${FAN_OVER_SHAFT_IDS.capBearing} (deleted) is gone`,
    ]);
  });

  it("the sheet's note says what the check reports", () => {
    const all = JSON.stringify(m.elements);
    const said = (text: string) => all.includes(JSON.stringify(text).slice(1, -1));
    const finding = on(FAN_OVER_SHAFT_IDS.fanClear)[0];
    expect(said(`"${finding?.message.replace(/^M214-2 /, "")}"`)).toBe(true);
    expect(said("it stands on the cap, no finding")).toBe(true);
    expect(part(FAN_OVER_SHAFT_IDS.fanBearing).curbMm).toBe(FAN_CURB_MM);
  });

  it("puts the Roof plan with both fans tagged on sheet M-214, and the demo adds no model problems", () => {
    expect(m.elements[FAN_OVER_SHAFT_SHEET]).toMatchObject({ kind: "sheet", number: "M-214" });
    const viewports = Object.values(m.elements).filter((e) => e.kind === "viewport" && (e as { sheetId?: string }).sheetId === FAN_OVER_SHAFT_SHEET);
    expect(viewports.map((v) => (v as { viewId?: string }).viewId)).toEqual([FAN_OVER_SHAFT_VIEW]);
    const { scene } = buildViewScene(m, FAN_OVER_SHAFT_VIEW);
    const texts = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    for (const mark of ["M214-1", "M214-2"]) expect(texts.some((t) => t.includes(mark))).toBe(true);
    expect(validateModel(m).filter((i) => i.elementIds?.some((id) => demoIds.has(id)))).toEqual([]);
  });

  it("groups exactly the two caps and two fans", () => {
    const cap = m.elements[FAN_OVER_SHAFT_IDS.capBearing];
    const group = cap && "groupId" in cap && cap.groupId;
    expect(group).toBeTruthy();
    const members = Object.values(m.elements).filter((el) => "groupId" in el && el.groupId === group);
    expect(members.map((el) => el.id).sort()).toEqual(Object.values(FAN_OVER_SHAFT_IDS).sort());
  });

  it("keeps clear of the rest of the Showcase", () => {
    const near = (p: { x: number; y: number }) => p.x > 495_000 && p.x < 515_000 && p.y > 325_000 && p.y < 340_000;
    const others = Object.values(m.elements).filter((el) => {
      if (demoIds.has(el.id)) return false;
      const r = el as { position?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number }; placement?: { outline?: readonly { x: number; y: number }[] } };
      return [r.position, r.start, ...(r.outline ?? []), ...(r.placement?.outline ?? [])].some((p) => p && typeof p.x === "number" && near(p));
    });
    expect(others.map((el) => el.id)).toEqual([]);
  });
});
