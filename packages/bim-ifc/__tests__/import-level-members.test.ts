/**
 * @jest-environment node
 *
 * An IFC member lying level (a rafter, a purlin, a stair stringer) whose shape is an exact prism that isn't a box comes
 * in as a generic part laid on its side, keeps its class, and is written back in the same place. Beams and columns
 * don't come in this way, and a member that leans, or a round bar lying down, stays linked with its reason.
 *
 * Fails before the change: every member lying level that wasn't a box stayed linked, left for steel framing.
 */
import { evaluateSchedule, landImport, SCHEDULE_CATEGORIES, takeoffTotals, withUpgradePolicy, type BimElement, type ModelState, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "../../bim-lint/src";
import { danglingReferences, exportIfc, importIfc, readIfcSource, readStep } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type V = readonly [number, number, number];
type P = readonly [number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "level", sourceId: "v1", label: "Other tool", disciplines: ["architecture"] };
const project = { id: "p", name: "Members" };
const timeStamp = "2026-12-29T00:00:00";
/** A 60 x 200 section notched at one lower corner. */
const NOTCHED: readonly P[] = [[0, 0], [40, 0], [40, 30], [60, 30], [60, 200], [0, 200]];
/** A rafter seen from its side: level bottom, sloped top, a plumb cut at the ridge. */
const SIDE: readonly P[] = [[0, 0], [4000, 0], [4000, 1800], [3800, 1800]];

function start(): IfcText {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  return t;
}

/** A product on Level 1 at `at`, its own z along `z` and x along `x`. */
function placed(t: IfcText, entity: string, name: string, at: V, z: V, x: V, body: number, rest: string): number {
  const p = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3(at, z, x));
  const id = t.add(entity, `${t.guid()},$,'${name}',$,$,#${p},#${body},'${name}',${rest}`);
  const s = t.storeys.get("Level 1");
  if (s) t.contained.set(s, [...(t.contained.get(s) ?? []), id]);
  return id;
}

const ofKind = <K extends BimElement["kind"]>(els: readonly BimElement[], kind: K) => els.filter((e): e is Extract<BimElement, { kind: K }> => e.kind === kind);
const land = (plan: ReturnType<typeof importIfc>): ModelState => {
  const landed = withUpgradePolicy(() => true, () => landImport(opts.model, plan.records));
  expect(landed.dropped).toEqual([]);
  return landed.model;
};
const boundsOf = (text: string) => new Map(readIfcSource(text, opts).products.map((p) => [p.name, p.geometry.bounds]));

function sameBounds(was: ReturnType<typeof boundsOf>, now: ReturnType<typeof boundsOf>, names: readonly string[]): void {
  for (const name of names) for (const end of ["min", "max"] as const) for (const axis of ["x", "y", "z"] as const) {
    expect(now.get(name)?.[end][axis]).toBeCloseTo(was.get(name)?.[end][axis] ?? NaN, 3);
  }
}

const slant = Math.PI / 6;

describe("importIfc: a member lying level comes in as an exact generic part", () => {
  it.each<[string, readonly P[], number, V, V, string]>([
    ["a notched rafter along x", NOTCHED, 4000, [1, 0, 0], [0, 1, 0], ".RAFTER."],
    ["a notched purlin turned 30 degrees in plan", NOTCHED, 4000, [Math.cos(slant), Math.sin(slant), 0], [-Math.sin(slant), Math.cos(slant), 0], ".PURLIN."],
    ["a sloped rafter pushed across its side view", SIDE, 60, [0, -1, 0], [1, 0, 0], ".RAFTER."],
    ["a stair stringer whose class is only on the file", SIDE, 50, [0, -1, 0], [1, 0, 0], ".STRINGER."],
  ])("%s, in its place, with its class, there and back", (_what, outline, length, z, x, kind) => {
    const t = start();
    placed(t, "IFCMEMBER", "M-1", [1000, 2000, 2500], z, x, t.body([t.extrude(t.polygon(outline), length)]), kind);
    const text = t.text();
    const plan = importIfc(text, opts);
    expect(plan.report.stayLinked).toBe(0);
    const [part] = ofKind(plan.records, "part") as PartInstance[];
    const [type] = ofKind(plan.records, "part_type") as PartTypeElement[];
    expect(part).toMatchObject({ mount: "on_side", mark: "M-1" });
    expect(type?.definition).toMatchObject({ category: "generic", connectors: [], source: { kind: "ifc", entity: "IfcMember", exportClass: { occurrence: kind.replaceAll(".", "") } } });
    expect(type?.definition.geometry).toHaveLength(1);
    expect(type?.definition.geometry[0]).toMatchObject({ kind: "extrusion", height: expect.closeTo(length, 6) as number });

    const out = exportIfc({ model: land(plan), project, timeStamp }).text;
    expect(danglingReferences(readStep(out))).toEqual([]);
    sameBounds(boundsOf(text), boundsOf(out), ["M-1"]);
    const back = readIfcSource(out, opts).products.find((p) => p.name === "M-1");
    expect(back).toMatchObject({ entity: "IfcMember", predefinedType: kind.replaceAll(".", "") });
    // Brought in again from that file: the same part, still on its side.
    const again = importIfc(out, opts);
    expect(again.report.stayLinked).toBe(0);
    expect(ofKind(again.records, "part")).toEqual([expect.objectContaining({ mount: "on_side" })]);
  });

  it("copies placed alike share one type; the same member turned end for end is still exact", () => {
    const t = start();
    const body = t.body([t.extrude(t.polygon(NOTCHED), 4000)]);
    const ids = [
      placed(t, "IFCMEMBER", "A", [0, 0, 2500], [1, 0, 0], [0, 1, 0], body, ".RAFTER."),
      placed(t, "IFCMEMBER", "B", [0, 600, 2500], [1, 0, 0], [0, 1, 0], body, ".RAFTER."),
      placed(t, "IFCMEMBER", "C", [4000, 1200, 2500], [-1, 0, 0], [0, -1, 0], body, ".RAFTER."),
    ];
    const type = t.add("IFCMEMBERTYPE", `${t.guid()},$,$,$,$,$,$,$,$,.RAFTER.`);
    t.add("IFCRELDEFINESBYTYPE", `${t.guid()},$,$,$,(${ids.map((id) => `#${id}`).join(",")}),#${type}`);
    const text = t.text();
    const plan = importIfc(text, opts);
    expect(plan.report.stayLinked).toBe(0);
    const [a, b] = ofKind(plan.records, "part");
    expect(a?.typeId).toBe(b?.typeId);
    sameBounds(boundsOf(text), boundsOf(exportIfc({ model: land(plan), project, timeStamp }).text), ["A", "B", "C"]);
  });

  it("keeps its shape without rounding it to its box: the notch stays open", () => {
    const t = start();
    placed(t, "IFCMEMBER", "M-1", [0, 0, 2500], [1, 0, 0], [0, 1, 0], t.body([t.extrude(t.polygon(NOTCHED), 4000)]), ".RAFTER.");
    const [type] = ofKind(importIfc(t.text(), opts).records, "part_type");
    const [solid] = type?.definition.geometry ?? [];
    if (solid?.kind !== "extrusion") throw new Error("expected an extrusion");
    const area = Math.abs(solid.profile.reduce((sum, [x, y], i) => {
      const [u, v] = solid.profile[(i + 1) % solid.profile.length]!;
      return sum + (Number(x) * Number(v) - Number(u) * Number(y)) / 2;
    }, 0));
    expect(area).toBeCloseTo(60 * 200 - 20 * 30, 3);
  });
});

it("lists and counts a level member as a generic model only, never as equipment, a fixture or a device", () => {
  const t = start();
  placed(t, "IFCMEMBER", "M-1", [1000, 2000, 2500], [1, 0, 0], [0, 1, 0], t.body([t.extrude(t.polygon(NOTCHED), 4000)]), ".RAFTER.");
  const model = land(importIfc(t.text(), opts));
  const listed = SCHEDULE_CATEGORIES.filter((category) => category !== "sheet_list" && evaluateSchedule(model, { category, columns: [{ field: "mark" }] }).rows.length > 0);
  expect(listed).toEqual(["generic"]);
  expect(takeoffTotals(model.elements).map((line) => line.group.label)).toEqual(["Generic models"]);
});

describe("types the file leaves without a name, in the duplicate check", () => {
  /** Two rafters at one place, each with an unnamed type of its own unless `shared`. */
  const duplicates = (shared: boolean) => {
    const t = start();
    const unnamed = (ids: readonly number[]) => t.add("IFCRELDEFINESBYTYPE", `${t.guid()},$,$,$,(${ids.map((id) => `#${id}`).join(",")}),#${t.add("IFCMEMBERTYPE", `${t.guid()},$,$,$,$,$,$,$,$,.RAFTER.`)}`);
    const rafter = (name: string, length: number) => placed(t, "IFCMEMBER", name, [0, 0, 2500], [1, 0, 0], [0, 1, 0], t.body([t.extrude(t.polygon(NOTCHED), length)]), ".RAFTER.");
    if (shared) unnamed([rafter("Rafter A", 4000), rafter("Rafter B", 4000)]);
    else [rafter("Rafter A", 4000), rafter("Hip B", 3900)].forEach((id) => unnamed([id]));
    const plan = importIfc(t.text(), opts);
    expect(ofKind(plan.records, "part")).toHaveLength(2);
    const engine = new LintEngine();
    engine.build(land(plan), []);
    return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } }).filter((f) => f.rule === "duplicate-footprint").length;
  };

  it("finds two copies of one unnamed type, and doesn't take two different unnamed types for copies", () => {
    expect(duplicates(true)).toBe(1);
    expect(duplicates(false)).toBe(0);
  });
});

describe("importIfc: what still stays linked, and why", () => {
  const reasons = (entity: string, make: (t: IfcText) => number, z: V, x: V, rest: string) => {
    const t = start();
    placed(t, entity, "M-1", [0, 0, 2500], z, x, t.body([make(t)]), rest);
    const plan = importIfc(t.text(), opts);
    expect(ofKind(plan.records, "part")).toEqual([]);
    return plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason));
  };

  it("a round bar lying level", () => {
    expect(reasons("IFCMEMBER", (t) => t.extrude(t.circle(50), 1000), [1, 0, 0], [0, 0, 1], ".MEMBER.")).toEqual(["it is a cylinder lying on its side, and a generic model here only stands a cylinder upright"]);
  });

  it("a member that leans", () => {
    expect(reasons("IFCMEMBER", (t) => t.extrude(t.polygon(NOTCHED), 4000), [1, 0, 0.2], [0, 1, 0], ".RAFTER.")).toEqual(["it is a prism or cylinder tilted, neither plumb nor level, and a generic model here only stands upright or lies level"]);
  });
});

it("a slab its own rule refuses comes in as a generic part when its type has no name too", () => {
  const t = start();
  // A roof plate square to its slope, which no slab record holds.
  const id = placed(t, "IFCSLAB", "RP-1", [1000, 2000, 2500], [0, -Math.sin(slant), Math.cos(slant)], [1, 0, 0], t.body([t.extrude(t.rect(4000, 2000), 200)]), ".ROOF.");
  const type = t.add("IFCSLABTYPE", `${t.guid()},$,$,$,$,$,$,$,$,.ROOF.`);
  t.add("IFCRELDEFINESBYTYPE", `${t.guid()},$,$,$,(#${id}),#${type}`);
  const plan = importIfc(t.text(), opts);
  expect(plan.report.stayLinked).toBe(0);
  expect(ofKind(plan.records, "slab")).toEqual([]);
  expect(ofKind(plan.records, "part_type").map((r) => [r.definition.familyName, r.definition.typeName])).toEqual([["RP-1", "Unnamed type"]]);
  const out = exportIfc({ model: land(plan), project, timeStamp }).text;
  expect(out).toContain("IFCSLAB(");
  sameBounds(boundsOf(t.text()), boundsOf(out), ["RP-1"]);
});
