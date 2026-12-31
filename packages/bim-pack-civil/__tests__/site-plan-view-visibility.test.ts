/**
 * @jest-environment node
 *
 * The civil overlay draws zones itself, so it has to ask the view what it
 * shows: hidden elements and category overrides as well as phase and group.
 */
import { asElementId, type BimElement, type ModelState, type Primitive, type ViewElement, type ViewGraphicsContext, type ViewProps } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_CLASS, CIVIL_PACK, CIVIL_SITE_GRAPHICS_ROW, SITE_LAYOUT_CLASS } from "../src";
import type { CivilSiteViewProps } from "../src/site-plan-overlay";

const SET = PackSet.create([CIVIL_PACK]);
type Mode = NonNullable<CivilSiteViewProps["mode"]>;

/** A square zone `size` mm wide with its corner at `x`; `purpose` is how scripts classify civil zones. */
function zone(id: string, classId: string, x: number, size = 20_000): BimElement {
  return {
    id: asElementId(id), kind: "zone", name: id, purpose: classId, version: 1,
    bounds: { kind: "outline", outline: [{ x, y: 0 }, { x: x + size, y: 0 }, { x: x + size, y: size }, { x, y: size }] },
  } as unknown as BimElement;
}

function modelOf(...zones: BimElement[]): ModelState {
  return { modelId: "m", revision: 1, elements: Object.fromEntries(zones.map((z) => [z.id, z])), connections: new Map() } as unknown as ModelState;
}

function draw(model: ModelState, mode: Mode, props: ViewProps = {}, hints: CivilSiteViewProps = {}, prims: Primitive[] = []): Primitive[] {
  const view = { id: "v", kind: "view", viewType: "floor_plan", name: "C-101", props } as unknown as ViewElement;
  withPackSet(SET, () => CIVIL_SITE_GRAPHICS_ROW.draw({
    model, view, shown: [], scale: 200, detail: "medium", prims,
    toPaper: (p: { x: number; y: number }) => ({ x: p.x / 200, y: p.y / 200 }),
    window: { min: { x: -500, y: -500 }, max: { x: 2000, y: 2000 } },
  } as unknown as ViewGraphicsContext, { mode, ...hints }));
  return prims;
}

const texts = (prims: readonly Primitive[]) => prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));

/** For each mode, a zone class it draws. */
const CASES: ReadonlyArray<readonly [Mode, string]> = [
  ["site_plan", SITE_LAYOUT_CLASS.easement],
  ["site_plan", SITE_LAYOUT_CLASS.parcel],
  ["site_plan", SITE_LAYOUT_CLASS.setback],
  ["site_plan", SITE_LAYOUT_CLASS.pavementArea],
  ["site_plan", SITE_LAYOUT_CLASS.parkingBay],
  ["esc", SITE_LAYOUT_CLASS.escSeedingZone],
  ["esc", SITE_LAYOUT_CLASS.escStockpile],
  ["esc", SITE_LAYOUT_CLASS.escLod],
  ["landscaping", SITE_LAYOUT_CLASS.landscapeBed],
  ["utilities", SITE_LAYOUT_CLASS.sidewalk],
  ["photometrics", SITE_LAYOUT_CLASS.sidewalk],
];

describe("civil overlay view visibility", () => {
  it.each(CASES)("%s: a hidden %s zone draws nothing in that view and stays in others", (mode, classId) => {
    const model = modelOf(zone("z", classId, 0));
    // Legends and quantities describe the model, not the view; compare the linework and labels.
    const hints = { showLegend: false, maskBuildingInterior: false };
    const shown = draw(model, mode, {}, hints);
    expect(shown.length).toBeGreaterThan(0);
    expect(draw(model, mode, { hiddenElementIds: [asElementId("z")] }, hints)).toEqual(draw(modelOf(), mode, {}, hints));
    expect(draw(model, mode, { hiddenElementIds: [asElementId("other")] }, hints)).toEqual(shown);
  });

  it("hides a civil class by category override and leaves the other zones as they were", () => {
    const easement = zone("wash", SITE_LAYOUT_CLASS.easement, 0);
    const setback = zone("yard", SITE_LAYOUT_CLASS.setback, 30_000);
    const hidden = draw(modelOf(easement, setback), "site_plan", { categoryOverrides: { [SITE_LAYOUT_CLASS.easement]: { visible: false } } });
    expect(texts(hidden)).not.toContain("WASH");
    expect(hidden).toEqual(draw(modelOf(setback), "site_plan"));
  });

  it("labels a setback line without distances", () => {
    const words = texts(draw(modelOf(zone("yard", SITE_LAYOUT_CLASS.setback, 0)), "site_plan", {}, { showLegend: false }));
    expect(words).toEqual(["BUILDING SETBACK LINE"]);
  });

  it("names each service in the utility legend without a pipe material, class or size", () => {
    expect(texts(draw(modelOf(), "utilities", {}, { maskBuildingInterior: false }))).toEqual([
      "SITE UTILITY LEGEND",
      "W", "Domestic Water Main",
      "FP", "Fire Protection Main (NFPA 24)",
      "SS", "Sanitary Sewer",
      "SD", "Storm Drainage (Halftone Ref.)",
      "WMV", "Water Meter Vault / 5' Bldg POC",
      "FH", "Fire Hydrant / PIV / FDC Assembly",
      "SAN", "Sanitary Manhole / CO",
    ]);
  });

  it("prints a shown parcel's bearings, not a hidden parcel's", () => {
    const first = zone("first", SITE_LAYOUT_CLASS.parcel, 0, 10_000);
    const second = zone("second", SITE_LAYOUT_CLASS.parcel, 30_000, 40_000);
    const hidden = draw(modelOf(first, second), "site_plan", { hiddenElementIds: [asElementId("first")] });
    expect(hidden).toEqual(draw(modelOf(second), "site_plan"));
  });

  it("still follows the view's phase and group", () => {
    const later = { ...zone("later", SITE_LAYOUT_CLASS.easement, 0), phaseCreated: "phase-new" } as BimElement;
    const grouped = { ...zone("grouped", SITE_LAYOUT_CLASS.easement, 30_000), groupId: "grp-coordination" } as BimElement;
    const model = modelOf(later, grouped);
    expect(texts(draw(model, "site_plan", { phaseId: "phase-existing" }))).not.toContain("LATER");
    expect(texts(draw(model, "site_plan", { groupDisplay: { "grp-coordination": "hide" } }))).not.toContain("GROUPED");
    expect(texts(draw(model, "site_plan", {}))).toEqual(expect.arrayContaining(["LATER", "GROUPED"]));
  });

  it("adds nothing to views without the civil overlay, such as architectural and MEP plans", () => {
    const model = modelOf(zone("z", SITE_LAYOUT_CLASS.easement, 0));
    expect(draw(model, "off")).toEqual([]);
    expect(draw(model, "off", { hiddenElementIds: [asElementId("z")] })).toEqual([]);
  });
});

it.each([false, true])("attaches a displaced plant label to the angled edge, not its bounding box (top blocked: %s)", (blockTop) => {
  const outline = [[20, 20], [30, 20], [50, 40], [40, 40]].map(([x = 0, y = 0]) => ({ x: x * 200, y: y * 200 }));
  const bed = { ...zone("garden", SITE_LAYOUT_CLASS.landscapeBed, 0), bounds: { kind: "outline", outline } } as BimElement;
  const occupied: Primitive[] = (blockTop ? [30, 17] : [30]).map((y) => ({
    kind: "text", text: "TO-11", at: { x: 35, y }, size: 1.5, anchor: "middle",
  }));
  const prims = draw(modelOf(bed), "landscaping", {}, { showLegend: false }, occupied);
  const label = prims.find((p) => p.kind === "text" && p.text === "GARDEN");
  expect(label).toMatchObject({ at: { x: 35, y: blockTop ? 43 : 17 } });
  expect(prims).toContainEqual(expect.objectContaining({
    kind: "line", a: { x: 35, y: blockTop ? 35 : 25 }, b: { x: 35, y: blockTop ? 41 : 17.7 },
  }));
});

describe("civil overlay lettering", () => {
  it("capitalizes a zone's name as the rest of the drawing does, keeping its symbols", () => {
    const strip = { ...zone("z", SITE_LAYOUT_CLASS.easement, 0), name: "5 µm filter strip" } as BimElement;
    expect(texts(draw(modelOf(strip), "site_plan"))).toContain("5 µm FILTER STRIP");
  });

  it("prints the type code on erosion control parts and storm structures without a mark", () => {
    const part = (id: string, classId: string, x: number, mark: string): BimElement =>
      ({ id: asElementId(id), kind: "part", classId, typeId: "t", mark, values: {}, position: { x, y: 0, z: 0 }, version: 1 }) as unknown as BimElement;
    const words = (mark: (code: string) => string) => texts(draw(modelOf(
      part("ce", SITE_LAYOUT_CLASS.escConstructionEntrance, 0, mark("CE")),
      part("ci", CIVIL_CLASS.stormInlet, 20_000, mark("CI")),
      part("ci-sack", CIVIL_CLASS.stormInlet, 40_000, mark("CI")),
      part("sack", SITE_LAYOUT_CLASS.escInletProtection, 40_500, mark("IP")),
      part("ip", SITE_LAYOUT_CLASS.escInletProtection, 60_000, mark("IP")),
      part("mh", CIVIL_CLASS.manhole, 80_000, mark("SMH")),
      part("of", CIVIL_CLASS.outfall, 100_000, mark("OF")),
    ), "esc", {}, { showLegend: false, maskBuildingInterior: false }));
    const labels = (n: string) => [
      `CE${n} — STABILIZED CONST. ENTRANCE`, `CI${n} STORM INLET`, `CI${n} INLET / IP${n} SILT SACK`,
      `IP${n} INLET PROTECTION`, `SMH${n} STORM MH`, `OF${n} OUTFALL / RIPRAP`,
    ].sort();
    expect(words(() => "").sort()).toEqual(labels(""));
    expect(words(() => " ").sort()).toEqual(labels(""));
    expect(words((code) => `${code}-7`).sort()).toEqual(labels("-7"));
  });
});
