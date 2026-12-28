// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `winterSite` dresses any site: its commands run, it paints the slab it is
 * given, its pines stay out of the model's elements, and it keeps what else
 * the site has standing round it.
 */
import { boxCorners, insideBox, siteOf, DEFAULT_SETTINGS, displayContextOf, displayResolver, executeCommand, paintingSchema, takeoffTotals, type Command, type ModelState, type Revision, withUpgradePolicy } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { WINTER_LIGHT, winterPines, winterSite, type WinterSiteOptions } from "../src/seed";
import { showcaseWinterSheet, showcaseWinterViews } from "../src/seed/showcase-winter-site";

const YARD = { minX: 64_000, minY: 631_000, maxX: 98_000, maxY: 664_000 };
const START: Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_element", elementId: "yard", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [{ x: YARD.minX, y: YARD.minY }, { x: YARD.maxX, y: YARD.minY }, { x: YARD.maxX, y: YARD.maxY }, { x: YARD.minX, y: YARD.maxY }] }, size: { thicknessMm: 200 } },
  { type: "create_3d_view", viewId: "walk", name: "Walk", projection: "perspective", showCropBox: false, camera: { eye: { x: 70_000, y: 635_000, z: 1700 }, target: { x: 80_000, y: 645_000, z: 1700 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 65, orthoHeightMm: 9000 }, cropBox: { center: { x: 81_000, y: 647_500, z: 5000 }, halfSize: { x: 20_000, y: 20_000, z: 6000 }, rotationDeg: 0 } },
];
const run = (commands: readonly Command[], from: ModelState = { modelId: "winter-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }) =>
  withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, command) => {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return { ...r.model, revision: (m.revision + 1) as Revision };
  }, from));
const dress = (model: ModelState, options: Partial<WinterSiteOptions> = {}) => winterSite(model, { id: "winter", levelId: "L1", yard: YARD, slabId: "yard", viewIds: ["walk"], ...options });
const element = (m: ModelState, id: string) => Object.values(m.elements).find((e) => e.id === id);

beforeAll(() => {
  installFirstPartyAddOns();
});

it("lights the view, paints the slab that is there and lays snow round it", () => {
  const plain = run(START);
  const dressed = run(dress(plain, { office: { x: 70_000, y: 658_000 } }), plain);
  expect(element(dressed, "walk")).toMatchObject({ props: { visualStyle: "realistic", atmosphere: WINTER_LIGHT } });
  expect(JSON.stringify(element(dressed, "yard"))).toContain("project.winter_wet_slab");
  expect(element(dressed, "winter-slab")).toBeUndefined();
  expect([element(dressed, "winter-snow"), element(dressed, "winter-office")]).not.toContain(undefined);
  // No slab given: it makes one.
  const levelOnly = run(START.slice(0, 1));
  expect(element(run(winterSite(levelOnly, { id: "winter", levelId: "L1", yard: YARD }), levelOnly), "winter-slab")).toMatchObject({ kind: "slab" });
});

it("keeps the snow to the views it lights, so it buries no plan", () => {
  const plain = run([...START, { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1" } }]);
  const dressed = run(dress(plain), plain);
  const shownIn = (viewId: string) => {
    const view = element(dressed, viewId);
    if (view?.kind !== "view") throw new Error("no view");
    const display = displayResolver(dressed, displayContextOf(view));
    return ["yard", "winter-snow"].map((id) => display(element(dressed, id)!).visible);
  };
  expect(shownIn("plan")).toEqual([true, false]);
  expect(shownIn("walk")).toEqual([true, true]);
});

it("keeps the pines out of the elements and the takeoff, off the slab, and beside what the site has", () => {
  const trees = { id: "street-trees", assetId: winterPines("x", YARD).assetId, label: "Street trees", instances: [{ x: 0, y: 0 }] };
  const plain = run([...START, { type: "set_site_visual_context", scatterGroups: [trees] }]);
  const dressed = run(dress(plain), plain);
  const groups = Object.values(dressed.elements).flatMap((e) => (e.kind === "site" ? (e.visualContext?.scatterGroups ?? []) : []));
  expect(groups.map((g) => g.id)).toEqual(["street-trees", "winter-pines"]);
  const pines = groups[1]!.instances;
  expect(pines.length).toBeGreaterThan(200);
  expect(pines.filter((p) => p.x > YARD.minX - 15_000 && p.x < YARD.maxX + 15_000 && p.y > YARD.minY - 15_000 && p.y < YARD.maxY + 15_000)).toEqual([]);
  expect(Object.keys(dressed.elements).length - Object.keys(plain.elements).length).toBeLessThan(6);
  expect(JSON.stringify(takeoffTotals(dressed.elements))).not.toMatch(/pine/i);
});

it("paints within the limits, the same every time, and differently for another seed", () => {
  const sheets = (commands: readonly Command[]) => {
    const found: unknown[] = [];
    JSON.stringify(commands, (_key, value: unknown) => {
      if (value && typeof value === "object" && "marks" in value && "width" in value && "height" in value && !("kind" in value)) found.push(value);
      return value;
    });
    return found;
  };
  const plain = run(START);
  const once = sheets(dress(plain, { office: { x: 0, y: 0 } }));
  expect(once.length).toBeGreaterThan(4);
  for (const sheet of once) expect(paintingSchema.safeParse(sheet).error).toBeUndefined();
  expect(dress(plain)).toEqual(dress(plain));
  expect(dress(plain, { seed: 2 })).not.toEqual(dress(plain));
});

it("uses the level for the wood and keeps each view's own crop and group overrides", () => {
  const box = { center: { x: 81_000, y: 647_500, z: 56_000 }, halfSize: { x: 260_000, y: 30_000, z: 80_000 }, rotationDeg: 29 };
  const plain = run([
    { type: "create_level", levelId: "L1", name: "High site", elevationMm: 10_000 },
    ...START.slice(1),
    { type: "create_3d_view", viewId: "tower", name: "Tower", cropBox: box },
    { type: "set_view_properties", viewId: "tower", props: { groupDisplay: { "grp-new": "hide" } } },
    { type: "set_view_properties", viewId: "walk", props: { groupDisplay: { "grp-existing": "halftone" } } },
  ]);
  const dressed = run(dress(plain, { viewIds: ["tower", "walk"] }), plain);
  expect(new Set(siteOf(dressed).visualContext?.scatterGroups?.[0]?.instances.map((tree) => tree.z))).toEqual(new Set([9870]));
  const tower = element(dressed, "tower");
  const expanded = tower?.kind === "view" ? tower.props?.cropBox3d : undefined;
  if (!expanded) throw new Error("Missing tower crop");
  expect(expanded.rotationDeg).toBe(box.rotationDeg);
  for (const corner of boxCorners(box)) expect(insideBox(expanded, corner, 0.01)).toBe(true);
  expect(tower).toMatchObject({ props: { groupDisplay: { "grp-new": "hide", "winter-ground": "show" } } });
  expect(element(dressed, "walk")).toMatchObject({ props: { groupDisplay: { "grp-existing": "halftone", "winter-ground": "show" } } });
});

it("places the winter office on G-463, keeps the snow off other views and preserves the campus trees", () => {
  const campus = run([
    ...START,
    { type: "set_site_visual_context", scatterGroups: [{ id: "existing", assetId: "civil.deciduous_tree", instances: [{ x: 10, y: 20 }] }] },
    ...showcaseWinterViews(),
  ]);
  const commands = showcaseWinterSheet(campus);
  const model = run(commands, campus);
  // The GLB part reader accepts spans up to 300 m. Cover all the trees with one continuous sheet.
  const snow = commands.find(c => c.type === "place_part" && c.partId === "g463-snow");
  if (snow?.type !== "place_part") throw new Error("Missing snow");
  expect(snow.partType).toMatchObject({ symbol: [{ kind: "rect", size: [284_000, 280_000] }] });
  const trees = siteOf(model).visualContext?.scatterGroups?.find(g => g.id === "g463-pines");
  expect(trees?.instances.length).toBeGreaterThan(200);
  expect(trees?.instances.every(p => Math.abs(p.x - 60_000) < 142_000 && Math.abs(p.y - 900_000) < 140_000)).toBe(true);
  expect(element(model, "vp-g463-winter-office")).toMatchObject({ sheetId: "sheet-g463-winter", viewId: "view-g463-winter-office" });
  expect(siteOf(model).visualContext?.scatterGroups?.map((g) => g.id)).toEqual(["existing", "g463-pines"]);
  for (const id of ["view-g463-winter-walk", "view-g463-winter-office", "walk"]) {
    const view = element(model, id);
    if (view?.kind !== "view") throw new Error(id);
    if (id !== "walk") expect(view.props?.atmosphere?.fog?.sky).toBe(true);
    const display = displayResolver(model, displayContextOf(view));
    for (const part of ["g463-office", "g463-slab", "g463-snow"]) expect(display(element(model, part)!).visible).toBe(id !== "walk");
  }
});
