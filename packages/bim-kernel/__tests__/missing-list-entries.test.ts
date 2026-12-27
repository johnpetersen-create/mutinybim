/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Damaged lists: an entry that is missing is never skipped to give a
 * plausible wrong number. Each reader keeps the answer it can still give, or
 * fails.
 */
import { DEFAULT_SETTINGS, asElementId, asRevision, executeCommand, pointInPolygon2D, withUpgradePolicy, type Command, type ModelState } from "../src";
import { kindCreateValueMax } from "../src/registry/kind-row-faces";
import { normalizePhotometricDistribution, samplePhotometricDistribution } from "../src/rendering-photometrics";
import { hostedSlidePlan } from "../src/routing/pipe/run-checks";
import { measureReferencePoints } from "../src/spaces/reference-measurement";
import { linkedWallAtCut } from "../src/surfaces/linked-geometry";
import { measureWallSurface } from "../src/surfaces/wall-junction-clearance";
import type { Vec2 } from "../src/types";
import { boundedList } from "../src/words";

/** The list with the entry at `at` missing, as a sparse array leaves it. */
function without<T>(list: readonly T[], at: number): T[] {
  const copy = [...list];
  delete copy[at];
  return copy;
}

describe("a list with a missing entry", () => {
  it("still reads a photometric table between the angles it has", () => {
    const vertical = normalizePhotometricDistribution({
      symmetry: "axial", verticalAnglesDeg: without([0, 45, 90], 0), horizontalAnglesDeg: [0], candelaGrid: [[10, 50, 100]],
    });
    expect(samplePhotometricDistribution(vertical, 45, 0)).toBe(0.5);
    const horizontal = normalizePhotometricDistribution({
      symmetry: "quadrant", verticalAnglesDeg: [0], horizontalAnglesDeg: without([0, 45, 90], 0), candelaGrid: [[10], [50], [100]],
    });
    expect(samplePhotometricDistribution(horizontal, 0, 45)).toBe(0.5);
  });

  it("does not measure a length or an area around the gap", () => {
    const page: Vec2 = { x: 10, y: 10 };
    const points = [{ x: 9, y: 9 }, { x: 0, y: 0 }, { x: 3, y: 4 }, { x: 0, y: 8 }];
    expect(() => measureReferencePoints("length", without(points, 0), page, 1)).toThrow("Missing geometry entry at index 0.");
    expect(() => measureReferencePoints("area", without(points, 2), page, 1)).toThrow("Missing geometry entry");
  });

  it("does not read a damaged outline as open or solid", () => {
    const ring = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(pointInPolygon2D(5, 5, ring)).toBe(true);
    for (let i = 0; i < ring.length; i++) expect(() => pointInPolygon2D(5, 5, without(ring, i))).toThrow("missing an outline corner");
  });

  it("still returns a linked wall whose cut line lost a coordinate", () => {
    const wall = {
      linkedModelId: "link", linkedModelLabel: "IFC", globalId: "w", name: "Wall", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 },
      thicknessMm: 200, baseMm: 0, topMm: 3000, lengthMm: 4000, unitDir: { x: 1, y: 0 }, normalLeft: { x: 0, y: 1 },
    };
    const faces = linkedWallAtCut(wall, without([0, 100, 4000, 100, 0, -100, 4000, -100], 5)).faces;
    expect(faces?.[0]).toEqual({ start: { x: 0, y: 100 }, end: { x: 4000, y: 100 } });
    expect(faces?.[1]?.start.y).toBeNaN();
  });
});

it("a create value declared without its limit fails instead of taking the fallback", () => {
  expect(kindCreateValueMax({ values: { title: { maxLength: 12 } } }, "title", 400)).toBe(12);
  expect(kindCreateValueMax({ values: {} }, "title", 400)).toBe(400);
  const damaged = JSON.parse('{"values":{"title":null}}');
  expect(() => kindCreateValueMax(damaged, "title", 400)).toThrow('create.values["title"] must be { maxLength }.');
});

it("a wall profile with a missing station gives no clearance rather than one measured across the gap", () => {
  let model: ModelState = { modelId: "m", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 },
    { type: "add_architecture", levelId: "l1", walls: [{ wallId: "w1", start: { x: 0, y: 0 }, end: { x: 2000, y: 0 }, thicknessMm: 200, heightMm: 3000 }], rooms: [], openings: [], casework: [] },
  ];
  for (const command of commands) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const wall = model.elements[asElementId("w1")];
  if (wall?.kind !== "wall") throw new Error("The test wall was not made.");
  const outline = [{ x: -500, y: -500 }, { x: 2500, y: -500 }, { x: 2500, y: 500 }, { x: -500, y: 500 }];
  const surface = { outline, offsetMm: 0, facets: () => [outline], faceAt: () => 3010 };
  const stations = [0, 500, 2000].map((atMm) => ({ atMm, topMm: 3000, baseMm: 0 }));
  const measured = (bodyProfile: typeof stations) => measureWallSurface(model.elements, { ...wall, bodyProfile }, surface, "topMm", (at) => at);
  expect(measured(stations).low?.deltaMm).toBeCloseTo(10);
  expect(() => measured(without(stations, 0))).toThrow();
  expect(() => measured(without(stations, 1))).toThrow();
});

it("counts names after the full words are written", () => {
  const names = ["Alpha", "Beta", "Gamma"];
  const list = { names, one: "level", many: "levels", full: (joined: string) => {
    names.push("Delta");
    return `${joined} are all of the levels in this building`;
  } };
  expect(boundedList([list], "; ", 42)).toBe("4 levels (Alpha, Beta, Gamma and Delta)");
});

it("packs crowded branches in order with the least travel", () => {
  const span = (id: string, s: number) => ({ id: asElementId(id), name: id, s, half: 50 });
  const plan = hostedSlidePlan({ spans: [span("a", 100), span("b", 120), span("c", 400)], lo: 0, hi: 1000 });
  expect(plan.ok && plan.slides.map((slide) => [slide.id, slide.toS])).toEqual([["b", 200]]);
});
