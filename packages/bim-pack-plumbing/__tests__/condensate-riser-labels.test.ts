/**
 * @jest-environment node
 *
 * A condensate riser reads as condensate where the layout draws it beside
 * other drains: its unnamed stacks aren't numbered like sanitary ones, and it
 * shows a cleanout only where one is modeled.
 */
import { evaluateDiagram, withUpgradePolicy, type DiagramHints, type PartTypeDefinition, type ViewElement } from "@permitzip/bim-kernel";
import { plumbingDiagramGraph } from "../src";
import { layoutDwvRiser } from "../src/diagrams/dwv-riser-layout";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { partType } from "../../bim-kernel/__tests__/fixtures/sample-market-risers";

const FT = 304.8;
const FLOOR = 12;
const FLOORS = 2;
const STACKS = 2;
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * 25.4, material: "pvc" as const });

interface Sys {
  readonly id: string;
  readonly kind: "condensate" | "sanitary";
  readonly name: string;
}
const COND: Sys = { id: "sys-cd", kind: "condensate", name: "Condensate" };
const COND_EAST: Sys = { id: "sys-cd-east", kind: "condensate", name: "Condensate East" };
const SAN: Sys = { id: "sys-san", kind: "sanitary", name: "Sanitary" };

function twoStoreys(): Building {
  const b = new Building();
  for (let i = 2; i <= FLOORS; i++) b.ok({ type: "create_level", levelId: `lvl-${i}`, name: `Level ${i}`, elevationMm: (i - 1) * FLOOR * FT });
  return b;
}

type Connector = PartTypeDefinition["connectors"][number];
/** A part whose connectors carry condensate. */
function condensatePart(name: string, category: PartTypeDefinition["category"], connectors: readonly (Partial<Connector> & { readonly id: string })[]): PartTypeDefinition {
  const base = partType(name, category, connectors.map((c) => ({ id: c.id, kind: "sanitary" })));
  return { ...base, connectors: base.connectors.map((c, i) => ({ ...c, systemKind: "condensate", ...connectors[i] })) };
}
/** The catalog's units make condensate: their drain connector is a source. */
const AIR_HANDLER = condensatePart("Air handler", "mechanical_equipment", [{ id: "c", flowDirection: "out", role: "source" }]);
const PUMP = condensatePart("Condensate pump", "pipe_accessory", [{ id: "in", direction: [-1, 0, 0] }, { id: "out" }]);
const CLEANOUT = condensatePart("Cleanout", "pipe_accessory", [{ id: "in", direction: [-1, 0, 0] }, { id: "out" }]);
const FIXTURE = partType("Lavatory", "plumbing_fixture", [{ id: "c", kind: "sanitary", flow: 1 }]);

/** Two stacks on one main at `y` ft, each with a branch 8 ft over every floor: air handler, pump and 3/4 in. discharge on condensate, a fixture on sanitary. */
function drain(b: Building, sys: Sys, y = 0, inLine: "pump" | "cleanout" = "pump"): void {
  const p = sys.id;
  const run = (idPrefix: string, inches: number, points: readonly (readonly [number, number, number?])[], ends: object = {}) =>
    b.ok({
      type: "route_run", idPrefix: `${p}-${idPrefix}`, levelId: "lvl-1", domain: "pipe", size: pvc(inches), system: sys, ...(points[0]?.[2] === undefined ? {} : { elevationMm: points[0][2] * FT }),
      points: points.map(([px, py, pz]) => ({ x: px * FT, y: (y + py) * FT, ...(pz === undefined ? {} : { elevationMm: pz * FT }) })), ...ends,
    });
  /** The piece of a run standing at `at` ft along an axis, and its height there. */
  const pieceAt = (idPrefix: string, axis: "x" | "z", at: number) => {
    for (const e of Object.values(b.head.elements)) {
      if (e.kind !== "run_segment" || !e.id.startsWith(`${p}-${idPrefix}-s`)) continue;
      const t = (at * FT - e.start[axis]) / (e.end[axis] - e.start[axis]);
      if (t > 0 && t < 1) return { id: e.id, zFt: (e.start.z + t * (e.end.z - e.start.z)) / FT };
    }
    throw new Error(`no ${idPrefix} at ${axis} ${at}`);
  };
  const place = (partId: string, typeId: string, type: PartTypeDefinition, xFt: number, zFt: number, mark: string) =>
    withUpgradePolicy(() => true, () => b.ok({ type: "place_part", partId, typeId, ...(b.head.elements[typeId] ? {} : { partType: type }), levelId: "lvl-1", position: { x: xFt * FT, y: (y + 6) * FT }, offsetMm: zFt * FT, rotationDeg: 180, mark }));

  run("main", 3, [[0, 0, -3], [STACKS * 30 + 10, 0, -3]], { slopeInPerFt: 0.25 });
  for (let s = 0; s < STACKS; s++) {
    const x = 10 + s * 30;
    const main = pieceAt("main", "x", x);
    run(`k${s}`, 2, [[x, 6, FLOORS * FLOOR - 2], [x, 6, main.zFt + 0.125], [x, 0, main.zFt]], { to: { kind: "run_branch", segmentId: main.id } });
    for (let f = 1; f <= FLOORS; f++) {
      const z = (f - 1) * FLOOR + 8;
      const to = { kind: "run_branch", segmentId: pieceAt(`k${s}`, "z", z).id };
      const unit = `${p}-u${s}-${f}`;
      if (sys.kind === "sanitary") {
        place(unit, "t-fixture", FIXTURE, x + 8, z, `L${s}${f}`);
        run(`b${s}-${f}`, 0.75, [[x, 6]], { from: { kind: "part", partId: unit, connectorId: "c" }, to });
        continue;
      }
      place(unit, "t-ahu", AIR_HANDLER, x + 12, z, `AH${s}${f}`);
      if (inLine === "cleanout") place(`${unit}-pump`, "t-cleanout", CLEANOUT, x + 8, z, `CO-${s}${f}`);
      else place(`${unit}-pump`, "t-pump", PUMP, x + 8, z, `CP${s}${f}`);
      run(`a${s}-${f}`, 0.75, [], { from: { kind: "part", partId: unit, connectorId: "c" }, to: { kind: "part", partId: `${unit}-pump`, connectorId: "in" } });
      run(`b${s}-${f}`, 0.75, [[x, 6]], { from: { kind: "part", partId: `${unit}-pump`, connectorId: "out" }, to });
    }
  }
}

function riser(b: Building, hints: DiagramHints) {
  const view = { id: "v" as ViewElement["id"], props: { diagram: { kind: "plumbing_riser" as const, hints } } };
  const ev = evaluateDiagram(b.head.elements, view, "imperial");
  if (!ev) throw new Error("no riser");
  return { ...ev, words: ev.texts.map((t) => t.text), width: ev.extent.max.x - ev.extent.min.x };
}

const CONDENSATE: DiagramHints = { systemKinds: ["condensate"] };

describe("condensate beside other drains on a riser", () => {
  it("numbers unnamed condensate stacks CD, and draws no cleanout nobody modeled", () => {
    const b = twoStoreys();
    drain(b, COND);
    drain(b, COND_EAST, 60);
    const { words, boxes } = riser(b, CONDENSATE);
    const all = words.join("\n");
    expect(all).toContain("CD-1");
    expect(all).toContain("CD-2");
    expect(all).not.toMatch(/\bS-\d/);
    expect(words).not.toContain("CO");
    expect(boxes.some((box) => box.name.includes("Condensate Stack CD-1"))).toBe(true);
    expect(boxes.some((box) => box.name.includes("Soil"))).toBe(false);
  });

  it("starts the main at the first unit, with no stub where a cleanout would be", () => {
    const b = twoStoreys();
    drain(b, COND);
    drain(b, COND_EAST, 60);
    const { roots } = plumbingDiagramGraph(b.head.elements, CONDENSATE);
    const { items } = layoutDwvRiser(roots, [{ id: "lvl-1", name: "Level 1", elevationMm: 0 }, { id: "lvl-2", name: "Level 2", elevationMm: FLOOR * FT }]);
    const xs = (nodeId: string) => items.flatMap((i) => (i.nodeId?.startsWith(nodeId) && (i.shape === "line" || i.shape === "polyline") ? i.points.map((p) => p.x) : []));
    for (const root of roots) {
      const main = xs(`pipe:${root.id}:main:`);
      expect(main.length).toBeGreaterThan(0);
      const p = root.id.slice("root:".length);
      const units = [xs(`${p}-u0-1`), xs(`${p}-u1-1`)].map((box) => (Math.min(...box) + Math.max(...box)) / 2);
      expect(Math.min(...main)).toBeCloseTo(Math.min(...units), 1);
    }
  });

  it("still draws a cleanout that is modeled", () => {
    const b = twoStoreys();
    drain(b, COND);
    drain(b, COND_EAST, 60, "cleanout");
    expect(riser(b, CONDENSATE).words).toContain("CO");
  });

  it("leaves the sanitary drain beside it numbered S, with its cleanout", () => {
    const b = twoStoreys();
    drain(b, SAN);
    drain(b, COND, 60);
    const { words, boxes } = riser(b, { systemKinds: ["sanitary", "condensate"] });
    expect(words.join("\n")).toMatch(/\bS-1\b/);
    expect(words.join("\n")).toMatch(/\bCD-1\b/);
    expect(words.filter((w) => w === "CO")).toHaveLength(1);
    expect(boxes.some((box) => box.name.includes("Soil Stack S-1"))).toBe(true);
  });
});
