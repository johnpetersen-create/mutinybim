import { asElementId, evaluateDiagram, type DiagramHints } from "@permitzip/bim-kernel";
import { COPPER, CW, K15Model, PVC, SAN } from "../../bim-kernel/__tests__/k15-fixtures";

function tower() {
  const m = new K15Model();
  for (let i = 2; i <= 14; i++) {
    m.ok({ type: "create_level", levelId: "lvl-" + i, name: "Level " + i, elevationMm: (i - 1) * 3600 });
  }
  return m;
}

function riser(m: K15Model, viewId: string, hidden: string[]) {
  m.ok({ type: "create_view", viewId, name: viewId, viewType: "detail", props: { diagram: { kind: "plumbing_riser", hints: { hidden } } } });
  const view = m.el(viewId);
  if (view.kind !== "view") throw new Error("Missing riser");
  const drawing = evaluateDiagram(m.head.elements, view, "imperial");
  if (!drawing) throw new Error("Missing diagram");
  return {
    labels: drawing.texts.map(t => t.text.toUpperCase()).filter(s => s.startsWith("LEVEL ")),
    height: drawing.extent.max.y - drawing.extent.min.y,
  };
}

it.each([SAN, CW])("fits the $name riser without unused storeys, keeping the pipe's own level", system => {
  const m = tower();
  m.ok({ type: "route_run", idPrefix: "branch", levelId: "lvl-3", domain: "pipe", size: system === SAN ? PVC(4) : COPPER(1), system,
    elevationMm: 400, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] });
  const full = riser(m, "All floors", []);
  expect(full.height).toBeGreaterThan(600);
  const hidden = Array.from({ length: 14 }, (_, i) => "lvl-" + (i + 1));
  const trimmed = riser(m, "Branch only", hidden);
  expect(trimmed.labels).toEqual(["LEVEL 3"]);
  expect(trimmed.height).toBeLessThan(300);
  expect(riser(m, "Unrelated id", ["missing"])).toEqual(full);
});

it("keeps intermediate floors crossed by a vertical pipe", () => {
  const m = tower();
  m.ok({ type: "route_run", idPrefix: "stack", levelId: "lvl-1", domain: "pipe", size: COPPER(1), system: CW,
    elevationMm: 500, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 7700 }] });
  const drawing = riser(m, "Stack", ["lvl-2", "lvl-3", "lvl-14"]);
  expect(drawing.labels).toEqual(expect.arrayContaining(["LEVEL 1", "LEVEL 2", "LEVEL 3", "LEVEL 13"]));
  expect(drawing.labels).not.toContain("LEVEL 14");
});

it("uses gas floor bands for high mains and ignores a hidden system on another floor", () => {
  const m = tower();
  m.ok({ type: "route_run", idPrefix: "gas", levelId: "lvl-3", domain: "pipe",
    size: { shape: "pipe", nominalMm: 31.75, material: "black_steel", spec: "sch40" },
    system: { id: "sys-gas", kind: "natural_gas", name: "Gas" },
    elevationMm: 3100, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] });
  m.ok({ type: "route_run", idPrefix: "other", levelId: "lvl-8", domain: "pipe", size: COPPER(1), system: CW,
    elevationMm: 400, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] });
  const hidden = Array.from({ length: 14 }, (_, i) => "lvl-" + (i + 1));
  expect(riser(m, "Gas only", [...hidden, CW.id]).labels).toEqual(["LEVEL 3"]);
  expect(riser(m, "Both systems", hidden).labels).toEqual(expect.arrayContaining(["LEVEL 3", "LEVEL 8"]));
});

it("leaves a hidden floor unmarked on an isometric, even where a riser keeps it because a pipe crosses it", () => {
  const m = tower();
  m.ok({ type: "create_level", levelId: "lvl-ceiling", name: "Level 2 Ceiling", elevationMm: 6300, buildingStory: false });
  m.ok({ type: "route_run", idPrefix: "stack", levelId: "lvl-1", domain: "pipe", size: COPPER(1), system: CW,
    elevationMm: -500, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 7700 }] });
  const floors = (hints: DiagramHints) => {
    const saved = m.el("Riser");
    if (saved.kind !== "view") throw new Error("Missing riser");
    const view = { ...saved, id: asElementId("iso"), props: { diagram: { kind: "plumbing_isometric", hints: { showFloorDatums: true, ...hints } } } };
    return evaluateDiagram(m.head.elements, view, "imperial")?.texts.map(t => t.text.toUpperCase()).filter(s => s.startsWith("LEVEL ")).map(s => s.replace(/ \(.*/, "")).sort();
  };
  expect(riser(m, "Riser", ["lvl-2"]).labels).toContain("LEVEL 2");
  expect(floors({})).toEqual(["LEVEL 1", "LEVEL 2", "LEVEL 3"]);
  expect(floors({ hidden: ["lvl-2"] })).toEqual(["LEVEL 1", "LEVEL 3"]);
  // Ceilings asked for can be hidden one by one too.
  expect(floors({ showCeilingLevels: true })).toEqual(["LEVEL 1", "LEVEL 2", "LEVEL 2 CEILING", "LEVEL 3"]);
  expect(floors({ showCeilingLevels: true, hidden: ["lvl-ceiling", "lvl-1"] })).toEqual(["LEVEL 2", "LEVEL 3"]);
});
