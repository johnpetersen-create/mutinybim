/** @jest-environment node */
import { buildViewScene, DEFAULT_SETTINGS, executeCommand, paperToModel, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { bindModelPacks, PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "../src/pack";

const packs = PackSet.create([CIVIL_PACK]);

function edit(model: ModelState, command: unknown) {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command as Command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

// A planar grade rising 1 in 10 along x, with no change across y.
// The cuts are inside the surface, away from any of its outer edges.
function ground() {
  const modelId = "grading-drawing";
  bindModelPacks(modelId, packs);
  const empty: ModelState = { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = edit(empty, { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 });
  return edit(level, {
    type: "civil.build_grading_surface", id: "grade", name: "Park", role: "existing",
    spotPoints: [
      { xMm: 0, yMm: 0, elevationMm: 1000 }, { xMm: 20000, yMm: 0, elevationMm: 3000 },
      { xMm: 20000, yMm: 20000, elevationMm: 3000 }, { xMm: 0, yMm: 20000, elevationMm: 1000 },
    ],
  });
}

test("a section through the surface draws its true profile without filling the ground below it", () => withPackSet(packs, () => {
  const model = edit(ground(), { type: "create_view", viewId: "section", name: "Cut", viewType: "section",
    props: { scale: 100, section: { start: { x: 0, y: 10000 }, end: { x: 20000, y: 10000 }, direction: 1, depthMm: 500 } },
    crop: { min: { x: 3000, y: 500 }, max: { x: 17000, y: 3500 } },
  });
  const { scene, frame } = buildViewScene(model, "section");
  const grade = scene.primitives.flatMap(p => p.kind === "line" ? [paperToModel(frame, p.a), paperToModel(frame, p.b)] : [])
    .filter(p => Math.abs(p.y - (1000 + p.x / 10)) < 0.1);
  expect(grade.length).toBeGreaterThanOrEqual(2);
  expect(Math.min(...grade.map(p => p.x))).toBeCloseTo(3000, 1);
  expect(Math.max(...grade.map(p => p.x))).toBeCloseTo(17000, 1);
  // Level heads put white fills on the sheet even when the surface is hidden.
  const hidden = edit(model, { type: "set_view_properties", viewId: "section", props: { hiddenElementIds: ["grade"] } });
  const control = buildViewScene(hidden, "section").scene;
  expect(scene.primitives.filter(p => p.kind === "fill")).toEqual(control.primitives.filter(p => p.kind === "fill"));
}));

test("a hidden-line 3D crop inside the surface strokes the cropped perimeter and respects hiding", () => withPackSet(packs, () => {
  const cropBox = { center: { x: 5000, y: 10000, z: 1500 }, halfSize: { x: 1200, y: 1000, z: 500 }, rotationDeg: 23 };
  const model = edit(ground(), { type: "create_3d_view", viewId: "park", name: "Park", cropBox, lookFrom: "south_east" });
  const scene = buildViewScene(model, "park").scene;
  expect(scene.primitives.filter(p => p.kind === "line")).toHaveLength(4);
  const hidden = edit(model, { type: "set_view_properties", viewId: "park", props: { hiddenElementIds: ["grade"] } });
  expect(buildViewScene(hidden, "park").scene.primitives).toEqual([]);
}));

test("a shaded view shows the top of the grade and leaves the air below it empty", () => withPackSet(packs, () => {
  const cropBox = { center: { x: 10000, y: 10000, z: 2000 }, halfSize: { x: 8000, y: 8000, z: 1500 }, rotationDeg: 0 };
  let model = edit(ground(), { type: "create_3d_view", viewId: "grade-view", name: "Slope", cropBox, lookFrom: "south_east" });
  model = edit(model, { type: "set_view_properties", viewId: "grade-view", props: { visualStyle: "shaded_edges" } });
  expect(buildViewScene(model, "grade-view").scene.primitives.some(p => p.kind === "fill")).toBe(true);
  const below = edit(model, { type: "set_3d_crop_box", viewId: "grade-view", box: { ...cropBox, center: { ...cropBox.center, z: -2000 } } });
  expect(buildViewScene(below, "grade-view").scene.primitives).toEqual([]);
}));

test("separate LandXML patches leave the gap open when a section crosses them", () => withPackSet(packs, () => {
  const landXml = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
    <Surface name="Banks"><Definition surfType="TIN"><Pnts>
      <P id="1">0 0 1</P><P id="2">0 4 1</P><P id="3">4 0 1</P>
      <P id="4">0 8 2</P><P id="5">0 12 2</P><P id="6">4 8 2</P>
    </Pnts><Faces><F>1 2 3</F><F>4 5 6</F></Faces></Definition></Surface>
  </Surfaces></LandXML>`;
  const site = edit(ground(), { type: "civil.import_landxml_surfaces", levelId: "L1", landXml, roles: { Banks: "proposed" } });
  const model = edit(site, { type: "create_view", viewId: "cross", name: "Across", viewType: "section",
    props: { scale: 100, section: { start: { x: 0, y: 1000 }, end: { x: 12000, y: 1000 }, direction: 1, depthMm: 500 } },
    crop: { min: { x: -500, y: 500 }, max: { x: 12500, y: 2500 } },
  });
  function profiles(source: ModelState) {
    const { scene, frame } = buildViewScene(source, "cross");
    return scene.primitives.flatMap(p => {
      if (p.kind !== "line") return [];
      const a = paperToModel(frame, p.a);
      const b = paperToModel(frame, p.b);
      // Only the section spans more than the 500 mm projected side edges.
      if (Math.min(a.y, b.y) < 999 || Math.abs(a.x - b.x) < 501) return [];
      const [left, right] = a.x < b.x ? [a, b] : [b, a];
      return [[Math.round(left.x), Math.round(right.x), Math.round(left.y), Math.round(right.y)] as const];
    }).sort((a, b) => a[0] - b[0]);
  }
  // At y = 1 m each 4 m triangle is 3 m wide. The proposal alone leaves the gap empty.
  const hidden = edit(model, { type: "set_view_properties", viewId: "cross", props: { hiddenElementIds: ["grade"] } });
  const banks = [[0, 3000, 1000, 1000], [8000, 11000, 2000, 2000]];
  expect(profiles(hidden)).toEqual(banks);
  const section = profiles(model);
  expect(section.filter(([, , a, b]) => a === b)).toEqual(banks);
  // Existing ground retains its true 1:10 slope only between and beyond the banks.
  // Adjacent facets can divide either interval into multiple lines.
  const spans: [number, number][] = [];
  for (const [start, end, z0, z1] of section) {
    if (z0 === z1) continue;
    expect([z0, z1]).toEqual([1000 + start / 10, 1000 + end / 10]);
    const last = spans.at(-1);
    if (last && last[1] === start) last[1] = end;
    else spans.push([start, end]);
  }
  expect(spans).toEqual([[3000, 8000], [11000, 12500]]);
}));
