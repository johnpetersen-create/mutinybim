/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, asRevision, DEFAULT_SETTINGS, flexPoints, landImport, portInfo, withUpgradePolicy, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { syntheticModel, PROJECT_ID, TIME_STAMP } from "./c5i-model";
import { danglingReferences, exportIfc, importIfc, readIfcSource, readStep } from "../src";
import { ofType, ref, refs, text } from "./a13a-ifc-support";

const target: ModelState = { modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const input = { model: target, referenceId: "flex", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["architecture", "structure", "mechanical", "electrical", "plumbing", "civil"] };
let file: ReturnType<typeof exportIfc>;
let flex: RunSegment[];

beforeAll(() => {
  const model = createShowcaseDemoModel("ifc-flex-axis");
  flex = Object.values(model.elements).filter((r): r is RunSegment => r.kind === "run_segment" && !!r.flex);
  file = exportIfc({ model, project: { id: "4abd7448-3d25-4c73-b154-8ec2e9bf9f35", name: "Synthetic Showcase" }, timeStamp: "2026-12-06T00:00:00" });
}, 120_000);

it("lands all native flex centreline samples, dimensions and reciprocal joins from IFC", () => {
  const plan = importIfc(file.text, input);
  const landed = withUpgradePolicy(() => true, () => landImport(target, plan.records));
  expect(landed.dropped).toEqual([]);
  expect(flex.length).toBeGreaterThan(0);
  for (const piece of flex) {
    const revived = Object.values(landed.model.elements).find((r) =>
      r.kind === "run_segment" && r.provenance?.ifcGlobalId === file.report.globalIds[piece.id]);
    if (revived?.kind !== "run_segment") throw new Error("Missing flex record for " + piece.id);
    expect(revived.flex).toBeDefined();
    if (revived.size.shape !== "round" || piece.size.shape !== "round") throw new Error("Missing round section for " + piece.id);
    expect(revived.size.diameter).toBeCloseTo(piece.size.diameter, 6);
    const original = flexPoints(piece);
    const readBack = flexPoints(revived);
    expect(readBack).toHaveLength(original.length);
    original.forEach((p, i) => {
      expect(readBack[i]?.x).toBeCloseTo(p.x, 5);
      expect(readBack[i]?.y).toBeCloseTo(p.y, 5);
      expect(readBack[i]?.z).toBeCloseTo(p.z, 5);
    });
    for (const end of ["start", "end"] as const) {
      // An end left open in the model (M-720's flex into its diffuser neck) stays open.
      if (!piece.links[end]) {
        expect(revived.links[end]).toBeUndefined();
        continue;
      }
      const mate = revived.links[end];
      const other = mate && portInfo(landed.model.elements, mate);
      expect(other?.link).toEqual({ elementId: revived.id, port: end });
    }
  }
}, 120_000);

it("drops a failed first flex and still writes the next run's Axis context", () => {
  const sample = flex[0]!;
  const run = { ...sample, links: {}, levelId: asElementId("lvl-1"), systemId: asElementId("sys-sa") };
  const broken = { ...run, id: asElementId("aa-broken"), insulation: { kind: "wrap" as const, thicknessMm: 20, material: "synthetic" } };
  Reflect.set(broken.insulation, "material", 12);
  const good = { ...run, id: asElementId("zz-good") };
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const out = exportIfc({ model: syntheticModel([broken, good]), project: { id: PROJECT_ID, name: "Rollback" }, timeStamp: TIME_STAMP });
    expect(out.report.globalIds[broken.id]).toBeUndefined();
    expect(out.report.globalIds[good.id]).toBeDefined();
    expect(danglingReferences(readStep(out.text))).toEqual([]);
    expect(readIfcSource(out.text, input).products.find((p) => p.sourceId === out.report.globalIds[good.id])?.geometry.axis).toHaveLength(flexPoints(good).length);
  } finally {
    log.mockRestore();
  }
});

function firstFlex() {
  const parsed = readStep(file.text);
  const product = ofType(parsed, "IFCDUCTSEGMENT").find((e) => text(e, 0) === file.report.globalIds[flex[0]?.id ?? ""]);
  if (!product) throw new Error("Missing IFC flex");
  const definition = parsed.entities.get(ref(product, 6));
  if (!definition) throw new Error("Missing IFC shape");
  const axis = refs(definition, 2).map((id) => parsed.entities.get(id)).find((r) => r && text(r, 1) === "Axis");
  if (!axis) throw new Error("Missing IFC axis");
  const points = refs(parsed.entities.get(refs(axis, 3)[0] ?? 0) ?? axis, 0);
  return { gid: text(product, 0), axis, points, parsed };
}

it("reads the declared transformed 3D centreline, not a local untransformed chord", () => {
  const gid = firstFlex().gid;
  const baseline = readIfcSource(file.text, input).products.find((p) => p.sourceId === gid)?.geometry.axis;
  const moved = readIfcSource(file.text, { ...input, placement: { rotationDeg: 90, dx: 120, dy: -45, dz: 240 } }).products.find((p) => p.sourceId === gid)?.geometry.axis;
  expect(baseline?.length).toBeGreaterThan(2);
  expect(moved).toHaveLength(baseline?.length ?? 0);
  baseline?.forEach((p, i) => {
    expect(moved?.[i]?.x).toBeCloseTo(120 - p.y, 5);
    expect(moved?.[i]?.y).toBeCloseTo(p.x - 45, 5);
    expect(moved?.[i]?.z).toBeCloseTo(p.z + 240, 5);
  });
}, 120_000);

it("keeps a marked flex linked when the file lacks a supported axis or contradicts the body", () => {
  const { gid, axis, points, parsed } = firstFlex();
  const [first, second] = points;
  if (!first || !second) throw new Error("Missing axis samples");
  const values = (id: number) => {
    const xyz = parsed.entities.get(id)?.args[0];
    if (xyz?.kind !== "list") throw new Error("Missing sample coordinates");
    return xyz.items.map((n) => {
      if (n.kind !== "number") throw new Error("Unreadable sample");
      return n.value;
    });
  };
  const nudge = values(first).map((v, i) => (v + (values(second)[i] ?? NaN)) / 2);
  const replaceSample = (id: number, xyz: readonly number[]) => file.text.replace(
    new RegExp("^#" + id + "=IFCCARTESIANPOINT[^\\n]+", "m"),
    "#" + id + "=IFCCARTESIANPOINT((" + xyz.map((v) => v.toFixed(8)).join(",") + "));",
  );
  const variants = [
    [file.text.replace(new RegExp("^#" + axis.id + "=IFCSHAPEREPRESENTATION[^\\n]+", "m"), (line) => line.replace("'Axis'", "'FootPrint'")), /no readable three-dimensional axis/],
    [replaceSample(second, [9999999, 9999999, 9999999]), /axis leaves the body/],
    [replaceSample(first, nudge), /axis does not meet the two port centres/],
  ] as const;
  for (const [changed, reason] of variants) {
    expect(changed).not.toEqual(file.text);
    const plan = importIfc(changed, input);
    expect(plan.records.some((r) => "provenance" in r && r.provenance?.ifcGlobalId === gid)).toBe(false);
    expect(plan.report.classes.flatMap((c) => c.linked.map((r) => r.reason)).join("\n")).toMatch(reason);
  }
}, 120_000);
