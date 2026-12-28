/**
 * @jest-environment node
 *
 * Civil grading feature lines leave an IFC file as true 3D curves (#2338): an IfcPolyline in an Axis / Curve3D
 * representation, placed in the line's storey, every point at its stated height, a closed line ending on its first
 * point. A line with a point whose height is not stated (an open end with nothing given, a point set on a surface that
 * is missing) or with no length is written without a curve, and the export warns. The civil read
 * `civil.feature_line_exchange` answers from the same face, so it and the file agree point for point, and says why.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asElementId, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { CREATE_FEATURE_LINE, evaluateFeatureLineExchange, featureLineExchangeSheetSpec, gradingSurfaceRecord, type FeatureLineExchangeResult } from "@permitzip/bim-pack-civil";
import { qty } from "@permitzip/bim-units";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { apply } from "../src/import/geometry";
import { danglingReferences, exportIfc, GeometryReader, importIfc, lengthScale, readStep, type StepToken } from "../src";

const project = { id: "4cea3173-01b4-4af7-9232-55f05c1d9f15", name: "Synthetic feature line curves" };
const timeStamp = "2026-12-06T00:00:00";
const WHOLE = { complete: true, holdsAll: () => true } as const;

function list(token: StepToken | undefined) {
  if (token?.kind !== "list") throw new Error("Missing STEP list");
  return token.items;
}

function exchange(model: ModelState, featureLineIds?: readonly string[]): FeatureLineExchangeResult {
  const out = evaluateFeatureLineExchange(model, featureLineIds === undefined ? {} : { featureLineIds }, WHOLE);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

function reopened(model: ModelState) {
  const out = exportIfc({ model, project, timeStamp });
  const file = readStep(out.text), geo = new GeometryReader(file, lengthScale(file));
  function entity(id: string) {
    const guid = out.report.globalIds[id];
    expect(guid).toBeDefined();
    const row = [...file.entities.values()].find((item) => item.args[0]?.kind === "string" && item.args[0].value === guid);
    if (!row) throw new Error("Missing product " + id);
    return row;
  }
  function points(id: string, name: string) {
    const row = entity(id);
    expect(row.args[2]).toEqual({ kind: "string", value: name });
    expect(geo.readsLocalPlacement(row.args[5])).toBe(true);
    const frame = geo.placement(row.args[5]);
    const shape = geo.entity(row.args[6]);
    expect(shape?.type).toBe("IFCPRODUCTDEFINITIONSHAPE");
    const [representation, extra] = list(shape?.args[2]);
    expect(extra).toBeUndefined();
    const rep = geo.entity(representation);
    expect(rep?.type).toBe("IFCSHAPEREPRESENTATION");
    expect(rep?.args.slice(1, 3)).toEqual([{ kind: "string", value: "Axis" }, { kind: "string", value: "Curve3D" }]);
    const [curve] = list(rep?.args[3]);
    const line = geo.entity(curve);
    expect(line?.type).toBe("IFCPOLYLINE");
    return list(line?.args[0]).map((point) => {
      const local = geo.point(point);
      if (!local) throw new Error("Missing point");
      return apply(frame, local);
    });
  }
  expect(danglingReferences(file)).toEqual([]);
  return { out, entity, points };
}

beforeAll(() => installFirstPartyAddOns());

it("exports open sloping and closed feature lines as true 3D curves at a nonzero storey", () => {
  const m = twoLevels("feature-curve");
  m.ok({ type: CREATE_FEATURE_LINE, id: "slope", levelId: "L2", role: "swale", name: "Fire access swale", vertices: [
    { xMm: 100, yMm: -200, elevationMm: 5150 },
    { xMm: 1100, yMm: -200, gradePctFromPrev: -2 },
    { xMm: 2100, yMm: -200, elevationMm: 5100 },
  ] });
  m.ok({ type: CREATE_FEATURE_LINE, id: "curb", levelId: "L2", role: "curb_top", name: "Closed curb", closed: true, vertices: [
    { xMm: 2200, yMm: 500, elevationMm: 5105 },
    { xMm: 3000, yMm: 500, elevationMm: 5110 },
    { xMm: 3000, yMm: 1500, elevationMm: 5115 },
  ] });
  const result = reopened(m.head);
  const slope = [{ x: 100, y: -200, z: 5150 }, { x: 1100, y: -200, z: 5130 }, { x: 2100, y: -200, z: 5100 }];
  const curb = [{ x: 2200, y: 500, z: 5105 }, { x: 3000, y: 500, z: 5110 }, { x: 3000, y: 1500, z: 5115 }, { x: 2200, y: 500, z: 5105 }];
  expect(result.points("slope", "Fire access swale")).toEqual(slope);
  expect(result.points("curb", "Closed curb")).toEqual(curb);
  expect(result.out.report.warnings.filter((w) => w.startsWith("slope:") || w.startsWith("curb:"))).toEqual([]);
  // The read gives the same points, and the 3D length along them.
  const read = exchange(m.head, ["slope", "curb"]);
  expect(read).toMatchObject({ curves: 2, withoutCurve: 0 });
  expect(read.lines[0]).toMatchObject({ id: "slope", curve: true, pointsMm: slope, lowMm: 5100, highMm: 5150 });
  expect(read.lines[1]).toMatchObject({ id: "curb", curve: true, closed: true, pointsMm: curb });
  const first = read.lines[0];
  if (!first?.curve) throw new Error("slope has no curve");
  expect(first.lengthMm).toBeCloseTo(Math.hypot(1000, 20) + Math.hypot(1000, 30), 9);
});

it("writes lines with an unstated height or no length without a curve, warns, and the read says which point", () => {
  const m = twoLevels("unresolved-feature");
  m.ok({ type: CREATE_FEATURE_LINE, id: "missing", levelId: "L2", role: "swale", name: "Missing surface", vertices: [
    { xMm: 100, yMm: -200, elevationMm: 5150 },
    { xMm: 1100, yMm: -200, relativeToSurfaceId: "absent-surface", elevationMm: 5151 },
  ] });
  m.ok({ type: CREATE_FEATURE_LINE, id: "no-height", levelId: "L2", role: "swale", name: "Unresolved height", vertices: [
    { xMm: 100, yMm: -200, elevationMm: 5150 },
    { xMm: 1100, yMm: -200 },
  ] });
  m.ok({ type: CREATE_FEATURE_LINE, id: "collapsed", levelId: "L2", role: "swale", name: "No curve length", vertices: [
    { xMm: 100, yMm: -200, elevationMm: 5150 },
    { xMm: 100, yMm: -200, elevationMm: 5150 },
  ] });
  const result = reopened(m.head);
  for (const id of ["missing", "no-height", "collapsed"]) {
    expect(result.entity(id).args[6]).toEqual({ kind: "null" });
    expect(result.out.report.warnings).toContainEqual(expect.stringContaining(`${id}: no valid 3D path`));
  }
  expect(result.out.text).not.toContain("'Curve3D'");
  const read = exchange(m.head);
  expect(read).toMatchObject({ curves: 0, withoutCurve: 3 });
  expect(Object.fromEntries(read.lines.map((l) => [l.id, l.curve ? null : l.reason]))).toEqual({
    collapsed: "It has fewer than two distinct 3D points, so it has no length.",
    missing: 'Point 2 is set on surface "absent-surface", which is missing or does not reach that point.',
    "no-height": "Point 2 has no stated height. Give it an elevation, a grade from the point before, or a surface.",
  });
});

it("omits the curve while the referenced grading surface is marked deleted and recovers on restore", () => {
  const m = twoLevels("feature-surface-liveness");
  const id = asElementId("grade");
  m.ok({ type: CREATE_FEATURE_LINE, id: "ditch", levelId: "L2", role: "swale", name: "Ditch", vertices: [
    { xMm: 0, yMm: 0, elevationMm: 5100 },
    { xMm: 500, yMm: 500, relativeToSurfaceId: id, offsetMm: 20, elevationMm: 9999 },
  ] });
  const surface = gradingSurfaceRecord(id, {
    id, name: "Grade", role: "existing", linearUnit: "mm", sourceLinearUnit: "millimeter",
    points: ([[0, 0], [2000, 0], [0, 2000]] as const).map(([x, y], i) => ({
      id: String(i), easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", 5000, "mm"),
    })),
    faces: [{ a: 0, b: 1, c: 2 }],
  }, { levelId: "L2", levelName: "Level 2" });
  const points = [{ x: 0, y: 0, z: 5100 }, { x: 500, y: 500, z: 5020 }];
  for (const deleted of [false, true, false]) {
    const record = { ...surface, deleted };
    const model: ModelState = { ...m.head, elements: { ...m.head.elements, [id]: record } };
    const read = exchange(model, ["ditch"]);
    const file = reopened(model);
    if (deleted) {
      expect(read.lines[0]).toMatchObject({ curve: false, reason: expect.stringContaining('Point 2 is set on surface "grade"') });
      expect(file.entity("ditch").args[6]).toEqual({ kind: "null" });
      expect(file.out.report.warnings).toContainEqual(expect.stringContaining("ditch: no valid 3D path"));
    } else {
      expect(read.lines[0]).toMatchObject({ curve: true, pointsMm: points });
      expect(file.points("ditch", "Ditch")).toEqual(points);
    }
  }
});

it("reads every case the exchange read must decide: omitted, empty, unknown, wrong kind and partial reads", () => {
  const m = twoLevels("exchange-inputs");
  m.ok({ type: CREATE_FEATURE_LINE, id: "line", levelId: "L2", role: "swale", name: "Line", vertices: [
    { xMm: 0, yMm: 0, elevationMm: 5000 }, { xMm: 1000, yMm: 0, elevationMm: 5010 },
  ] });
  m.ok({ type: CREATE_FEATURE_LINE, id: "on-surface", levelId: "L2", role: "swale", name: "On a surface", vertices: [
    { xMm: 0, yMm: 0, elevationMm: 5000 }, { xMm: 1000, yMm: 0, relativeToSurfaceId: "gs-unread" },
  ] });
  const model = m.head;
  expect(exchange(model, []).lines).toEqual([]);
  expect(exchange(model).lines.map((l) => l.id)).toEqual(["line", "on-surface"]);
  expect(exchange(model, ["gone", "L2", "line"]).lines).toEqual([
    { id: "gone", name: null, role: null, closed: null, curve: false, reason: "No element has this id. It may have been deleted." },
    { id: "L2", name: null, role: null, closed: null, curve: false, reason: "It is a level, not a feature line." },
    expect.objectContaining({ id: "line", curve: true }),
  ]);
  // A missing height leaves a named product without geometry. Missing, deleted and wrong-kind IDs add no feature line.
  const line = model.elements["line"];
  if (!line) throw new Error("Missing fixture line");
  const removed = { ...line, id: asElementId("removed"), deleted: true };
  const mixed = exchange({ ...model, elements: { ...model.elements, [removed.id]: removed } },
    ["line", "on-surface", "gone", "removed", "L2", "line"]);
  expect(mixed.lines.map((l) => l.id)).toEqual(["line", "on-surface", "gone", "removed", "L2"]);
  expect(mixed).toMatchObject({ curves: 1, withoutCurve: 1, notWritten: 3 });
  const spec = featureLineExchangeSheetSpec(mixed, "metric");
  expect(spec.inputs.map((input) => [input.key, input.bind])).toEqual([
    ["curves", { from: "typed", value: 1 }],
    ["without_curve", { from: "typed", value: 1 }],
    ["not_written", { from: "typed", value: 3 }],
  ]);
  const file = reopened(model);
  expect(file.points("line", "Line")).toHaveLength(2);
  expect(file.entity("on-surface").args[6]).toEqual({ kind: "null" });
  const partial = { complete: false, holdsAll: () => false };
  const refused = (input: unknown) => evaluateFeatureLineExchange(model, input, partial);
  expect(refused({})).toEqual({ refused: expect.stringContaining('add "civil.feature_line" to reads.kinds') });
  expect(refused({ featureLineIds: ["gone"] })).toEqual({ refused: expect.stringContaining('"gone" is not in what the script read') });
  expect(refused({ featureLineIds: ["on-surface"] })).toEqual({ refused: expect.stringContaining('"gs-unread", which the script did not read') });
  expect(evaluateFeatureLineExchange(model, { featureLineIds: ["line"] }, partial)).toMatchObject({ curves: 1 });
  expect(evaluateFeatureLineExchange(model, { ids: ["line"] }, WHOLE)).toEqual({ refused: expect.stringContaining('Unknown option "ids"') });
  expect(evaluateFeatureLineExchange(model, { featureLineIds: [""] }, WHOLE)).toEqual({ refused: expect.stringContaining("non-empty") });
});

it("writes every Showcase feature line as the curve the read gives, in order, and an import links them", () => {
  const showcase = createShowcaseDemoModel("native-showcase-feature-curves");
  const result = reopened(showcase);
  const read = exchange(showcase);
  expect(read.withoutCurve).toBe(0);
  expect(read.curves).toBeGreaterThanOrEqual(8);
  for (const line of read.lines) {
    if (!line.curve) throw new Error(line.reason);
    const actual = result.points(line.id, line.name);
    expect(actual).toHaveLength(line.pointsMm.length);
    actual.forEach((point, i) => {
      const expected = line.pointsMm[i]!;
      expect(point.x).toBeCloseTo(expected.x, 6);
      expect(point.y).toBeCloseTo(expected.y, 6);
      expect(point.z).toBeCloseTo(expected.z, 6);
    });
  }
  const empty: ModelState = { modelId: "feature-curve-import", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const imported = importIfc(result.out.text, { model: empty, referenceId: "showcase-ref", sourceKey: "showcase-r1", sourceId: "showcase-curve-source", label: "Showcase", disciplines: ["civil"] });
  const lineReport = imported.report.classes.find((entry) => entry.classId === "civil.feature_line");
  expect(lineReport).toMatchObject({ converted: 0, linked: [{ count: read.curves }] });
}, 120_000);
