/**
 * @jest-environment node
 *
 * #2332 item 4: a fitting's insulation shell in the IFC file. A conical tap on a flat face of a bare rectangular trunk
 * gets a closed shell between its own trim planes, the cone offset normally to its surface. Any fitting that gets none
 * keeps its thickness and material, and the report names it and why, one line each, where it used to give one summary
 * line for all of them.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, fittingInsulationShell, hostedPoints, TAP_ON_WRAPPED_TRUNK_REASON, type BimElement, type RunFitting, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { danglingReferences, exportIfc, readStep, type ReadEntity } from "../src";
import { ofType, ref, refs, text } from "./a13a-ifc-support";
import { PROJECT_ID, syntheticModel, TIME_STAMP } from "./c5i-model";

const base = { version: 1, authoredRev: {} };
const system = { ...base, id: asElementId("ducts"), kind: "mep_system", name: "Ducts", systemKind: "supply_air", domain: "duct" } as BimElement;
const PROJECT = { id: PROJECT_ID, name: "Synthetic insulated elbow" };
const RECT = { shape: "rect", width: 400, height: 300 } as const;
const ROUND = { shape: "round", diameter: 200 } as const;

function elbow(name: string, size: RunSize, kind: "wrap" | "liner", t: number, plumb: boolean, family = size.shape === "round" ? "duct.elbow.round_smooth" : "duct.elbow.radius"): RunFitting {
  const pos = { x: 4000, y: 1200, z: 2500 };
  return {
    ...base, id: asElementId(name), kind: "run_fitting", fittingType: "elbow", label: name, domain: "duct",
    systemId: asElementId("ducts"), levelId: asElementId("lvl-1"), position: pos,
    family, params: { r_over_w: 1 },
    ports: [
      { id: "a", position: pos, direction: { x: -1, y: 0, z: 0 }, size },
      { id: "b", position: pos, direction: plumb ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 }, size },
    ],
    insulation: { kind, thicknessMm: t, material: "Synthetic insulation" },
  };
}

function examine(out: ReturnType<typeof exportIfc>) {
  const file = readStep(out.text);
  const get = (n: number): ReadEntity => {
    const e = file.entities.get(n);
    if (!e) throw new Error(`No STEP entity #${n}`);
    return e;
  };
  const lookup = (id: string) => {
    const guid = out.report.globalIds[id];
    const host = [...file.entities.values()].find((e) => text(e, 0) === guid);
    if (!host) throw new Error(`No fitting ${id}`);
    const rel = ofType(file, "IFCRELCOVERSBLDGELEMENTS").filter((r) => ref(r, 4) === host.id);
    expect(rel).toHaveLength(1);
    const covers = refs(rel[0]!, 5).map(get);
    expect(covers).toHaveLength(1);
    const cover = covers[0]!;
    expect(cover.args[8]).toEqual({ kind: "enum", value: "INSULATION" });
    return { host, cover };
  };
  const faceSet = (product: ReadEntity) => {
    const rep = get(refs(get(ref(product, 6)), 2)[0] ?? -1);
    const face = get(refs(rep, 3)[0] ?? -1);
    expect(face.type).toBe("IFCTRIANGULATEDFACESET");
    const matrix = (arg: ReadEntity["args"][number] | undefined) => {
      if (arg?.kind !== "list") throw new Error("Missing row data");
      return arg.items.map((row) => {
        if (row.kind !== "list") throw new Error("Missing column data");
        const values = row.items.map((v) => v.kind === "number" ? v.value : NaN);
        expect(values).toHaveLength(3);
        if (!values.every(Number.isFinite)) throw new Error("Nonfinite mesh value");
        return values as [number, number, number];
      });
    };
    return { closed: face.args[2], points: matrix(get(ref(face, 0)).args[0]), faces: matrix(face.args[3]).map((v) => v.map((n) => n - 1)) };
  };
  return { file, get, lookup, faceSet };
}

const exportModel = (records: readonly BimElement[]) => exportIfc({ model: syntheticModel([system, ...records]), project: PROJECT, timeStamp: TIME_STAMP });
const warningFor = (out: ReturnType<typeof exportIfc>, id: string) => out.report.warnings.some((w) => w.startsWith(`${id}: its fitting insulation`) && w.includes("no shape"));
const reasonFor = (out: ReturnType<typeof exportIfc>, id: string) => {
  const lines = out.report.warnings.filter((w) => w.startsWith(`${id}: its fitting insulation is in the file with its thickness but no shape: `));
  expect(lines.length).toBeLessThanOrEqual(1);
  return lines[0]?.slice(`${id}: its fitting insulation is in the file with its thickness but no shape: `.length, -1) ?? null;
};

function expectClosed(mesh: ReturnType<ReturnType<typeof examine>["faceSet"]>) {
  expect(mesh.closed).toEqual({ kind: "enum", value: "T" });
  expect(new Set(mesh.points.map((p) => p.join(","))).size).toBe(mesh.points.length);
  const edges = new Map<string, number>();
  let volume6 = 0;
  for (const [i, j, k] of mesh.faces) {
    if (i === undefined || j === undefined || k === undefined) throw new Error("Incomplete triangle");
    const a = mesh.points[i]!, b = mesh.points[j]!, c = mesh.points[k]!;
    volume6 += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    for (const [u, v] of [[i, j], [j, k], [k, i]] as const) {
      const key = `${u}/${v}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  expect(volume6).toBeGreaterThan(0);
  expect([...edges].every(([key, count]) => count === 1 && edges.get(key.split("/").reverse().join("/")) === 1)).toBe(true);
}

it("keeps covering metadata but no shell for unsupported, pinched or collapsed elbows, and says why for each", () => {
  const fittings = [
    [elbow("mitred", RECT, "wrap", 25, false, "duct.elbow.mitred"), "only a smooth radius elbow or a conical tap gets an insulation shell so far"],
    [elbow("pinched-wrap", RECT, "wrap", 200, false), "the layer would fold over the inside of this bend"],
    [elbow("blocked-liner", ROUND, "liner", 100, true), "the liner would close the opening"],
  ] as const;
  const out = exportModel(fittings.map(([f]) => f));
  const { file, lookup } = examine(out);
  for (const [f, reason] of fittings) {
    const { host, cover } = lookup(f.id);
    expect(host.args[6]?.kind).toBe("ref");
    expect(cover.args[6]).toEqual({ kind: "null" });
    expect(reasonFor(out, f.id)).toBe(reason);
    // The script read and the export say the same thing.
    expect(fittingInsulationShell(syntheticModel([system, ...fittings.map(([g]) => g)]).elements, f)?.reason).toBe(reason);
  }
  expect(out.report.warnings.some((w) => w.includes("a shape around a fitting"))).toBe(false);
  expect(ofType(file, "IFCQUANTITYLENGTH").filter((e) => text(e, 0) === "Width").map((e) => e.args[3]?.kind === "number" ? e.args[3].value : null)).toEqual(expect.arrayContaining([25, 200, 100]));
  expect(ofType(file, "IFCMATERIAL").some((e) => text(e, 0) === "Synthetic insulation")).toBe(true);
  expect(danglingReferences(file)).toEqual([]);
});

it("writes a smooth elbow's shell as before and gives no warning for it", () => {
  const f = elbow("smooth", RECT, "wrap", 25.4, false);
  const out = exportModel([f]);
  const { lookup, faceSet } = examine(out);
  expectClosed(faceSet(lookup(f.id).cover));
  expect(warningFor(out, f.id)).toBe(false);
  expect(fittingInsulationShell(syntheticModel([system, f]).elements, f)?.shape).toBe("radius_elbow");
});

it("on the Showcase, writes a shell for each smooth elbow and G-939's bare-trunk tap, and names every other insulated fitting and why", () => {
  const model = createShowcaseDemoModel("showcase-fitting-insulation");
  const out = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP });
  const { file, lookup, faceSet, get } = examine(out);
  const fittings = Object.values(model.elements).filter((f): f is RunFitting => f.kind === "run_fitting" && f.insulation !== undefined);
  const shells: string[] = [];
  const reasons = new Map<string, string>();
  for (const f of fittings) {
    const { cover } = lookup(f.id);
    const shell = fittingInsulationShell(model.elements, f);
    if (shell?.shape) {
      expectClosed(faceSet(cover));
      expect(warningFor(out, f.id)).toBe(false);
      shells.push(`${shell.shape}:${f.family}`);
    } else {
      expect(cover.args[6]).toEqual({ kind: "null" });
      expect(reasonFor(out, f.id)).toBe(shell?.reason);
      reasons.set(f.id, shell?.reason ?? "");
    }
  }
  // Every smooth radius elbow gets its tube; the conical taps include liners whose rims fit exactly.
  expect(new Set(shells)).toEqual(new Set(["radius_elbow:duct.elbow.radius", "radius_elbow:duct.elbow.round_smooth", "conical_tap:duct.tap.conical"]));
  expect(shells.filter((s) => s.startsWith("conical_tap"))).toHaveLength(5);
  // From the trunk centreline, deduct its 12 inch half-width and the cone and collar depth.
  const branch = lookup("g939-bare-t-s1").cover;
  const rep = get(refs(get(ref(branch, 6)), 2)[0] ?? -1);
  const extrusion = get(refs(rep, 3)[0] ?? -1);
  expect(extrusion.type).toBe("IFCEXTRUDEDAREASOLID");
  expect(extrusion.args[3]).toMatchObject({ kind: "number", value: expect.closeTo(6 * 304.8 - 12 * 25.4 - 101.6, 4) });
  expect(fittings.filter((f) => f.family === "duct.elbow.radius").every((f) => fittingInsulationShell(model.elements, f)?.shape === "radius_elbow")).toBe(true);
  // A 10 inch mouth with an inward liner seats exactly on a 10 inch face.
  for (const id of ["hvac-flex-studio-f1", "hvac-flex-1-f1", "hvac-flex-2-f1", "hvac-flex-3-f1"]) expect(reasons.has(id)).toBe(false);
  expect([...reasons.values()]).toContain(TAP_ON_WRAPPED_TRUNK_REASON);
  expect([...reasons.values()]).toContain("only a smooth radius elbow or a conical tap gets an insulation shell so far");
  expect(out.report.warnings.some((w) => w.includes("a shape around a fitting"))).toBe(false);
  expect(danglingReferences(file)).toEqual([]);
});

/** One raw native record pair with a reciprocal, face-bound conical tap. */
function tapFixture(label: string, kind: "wrap" | "liner", t: number, top: boolean) {
  const pos = { x: 2000, y: 2000, z: 2500 };
  const hostId = asElementId(`${label}-host`);
  const tapId = asElementId(label);
  const fitting: RunFitting = {
    ...base, id: tapId, kind: "run_fitting", fittingType: "tap", label, domain: "duct",
    systemId: asElementId("ducts"), levelId: asElementId("lvl-1"), position: pos, family: "duct.tap.conical",
    host: { segmentId: hostId, s: 1000, side: 1, ...(top ? { face: "top" } : {}) },
    ports: [{ id: "branch", size: { shape: "round", diameter: 203.2 },
      position: top ? { ...pos, z: 2750 } : { ...pos, y: 2250 },
      direction: top ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 } }],
    insulation: { kind, thicknessMm: t, material: "Synthetic insulation" },
  };
  const host: RunSegment = {
    ...base, kind: "run_segment", id: hostId, domain: "duct", systemId: fitting.systemId, levelId: fitting.levelId,
    start: { ...pos, x: 1000 }, end: { ...pos, x: 3000 }, size: { shape: "rect", width: 500, height: 500 },
    branches: [tapId], links: {}, flow: 0,
  };
  return { host, fitting };
}

it.each([
  ["wrap", false],
  ["liner", true],
] as const)("offsets a conical tap's %s normally along the cone and cylinder with both original trim planes", (kind, top) => {
  const t = 25.4;
  const { host, fitting } = tapFixture("conical", kind, t, top);
  const out = exportModel([top ? { ...host, insulation: { kind: "liner", thicknessMm: 15 } } : host, fitting]);
  const { file, get, lookup, faceSet } = examine(out);
  const { host: tap, cover } = lookup(fitting.id);
  const shell = faceSet(cover), original = faceSet(tap);
  expectClosed(shell);
  expect(ref(get(ref(cover, 5)), 0)).toBe(ref(tap, 5));
  expect(warningFor(out, fitting.id)).toBe(false);
  expect(danglingReferences(file)).toEqual([]);

  const axis = top ? 2 : 1;
  const originalMouth = original.points[0]![axis];
  const rad = (p: [number, number, number]) => top ? Math.hypot(p[0], p[1]) : Math.hypot(p[0], p[2]);
  const point = (station: number, inner: boolean) => shell.points[(station * 2 + Number(inner)) * 32]!;
  const unaffected = kind === "wrap";
  const delta = kind === "wrap" ? t : -t;
  const m = (101.6 - 127) / 71.12;
  const perpendicular = (p: [number, number, number]) => (rad(p) - 127 - m * (p[axis] - originalMouth)) / Math.hypot(1, m);
  expect(originalMouth).toBe(250);
  expect(point(0, !unaffected)[axis]).toBe(originalMouth);
  expect(point(0, unaffected)[axis]).toBe(originalMouth);
  expect(point(2, !unaffected)[axis]).toBeCloseTo(originalMouth + 101.6, 2);
  expect(point(2, unaffected)[axis]).toBeCloseTo(originalMouth + 101.6, 2);
  expect(shell.points.every((p) => p[axis] >= originalMouth)).toBe(true);
  for (const ring of [point(0, !unaffected), point(1, !unaffected)]) {
    expect(Math.abs(perpendicular(ring) - delta)).toBeLessThan(0.01);
  }
  expect(point(1, unaffected)[axis]).toBeCloseTo(originalMouth + 71.12, 2);
  expect(Math.abs(point(1, !unaffected)[axis] - (originalMouth + 71.12 + (delta - delta * Math.hypot(1, m)) / m))).toBeLessThan(0.01);
  expect(rad(point(2, !unaffected))).toBeCloseTo(101.6 + delta, 2);
  expect(rad(point(2, unaffected))).toBeCloseTo(101.6, 2);
});

it("accepts a rotated side tap at the rounded authored face and rejects a displaced mouth", () => {
  const { host, fitting } = tapFixture("diagonal", "wrap", 25.4, false);
  const diagonal = { ...host, start: { x: 0, y: 0, z: 2500 }, end: { x: 2000, y: 2000, z: 2500 } };
  const { onAxis, branch, outward } = hostedPoints(diagonal, 1000, 1);
  const shell = (offset: number) => fittingInsulationShell({ [diagonal.id]: diagonal }, {
    ...fitting, position: onAxis, ports: fitting.ports.map((p) => ({ ...p, direction: outward, position: { ...branch, x: branch.x + offset } })),
  });
  expect(shell(0)?.shape).toBe("conical_tap");
  expect(shell(1)?.shape).toBeNull();
});

it("holds an exact conical loft when the host surface, opening or insulation cannot support it", () => {
  const make = (name: string) => tapFixture(name, "wrap", 25.4, false);
  const wrapped = make("wrapped-trunk");
  const curved = make("round-trunk");
  const oversize = make("overhung-mouth");
  const noBacklink = make("detached");
  const displaced = make("inside-trunk");
  const liner = tapFixture("blocked-conical-liner", "liner", 110, false);
  const out = exportModel([
    { ...wrapped.host, insulation: { kind: "wrap", thicknessMm: 51 } }, wrapped.fitting,
    { ...curved.host, size: { shape: "round", diameter: 500 } }, curved.fitting,
    { ...oversize.host, size: { shape: "rect", width: 500, height: 300 } }, oversize.fitting,
    { ...noBacklink.host, branches: [] }, noBacklink.fitting,
    displaced.host, { ...displaced.fitting, ports: displaced.fitting.ports.map((p) => ({ ...p, position: { ...p.position, y: p.position.y - 1 } })) },
    liner.host, liner.fitting,
  ]);
  const { lookup } = examine(out);
  const reasons: Record<string, string> = {
    "wrapped-trunk": TAP_ON_WRAPPED_TRUNK_REASON,
    "round-trunk": "the tap's trunk is not a closed rectangular run with a flat face",
    "overhung-mouth": "the insulated mouth would overhang its trunk's flat face",
    "detached": "the tap and its trunk do not name each other on one level and system",
    "inside-trunk": "the tap's mouth is not where its trunk face puts it",
    "blocked-conical-liner": "the liner would close the opening",
  };
  for (const { fitting } of [wrapped, curved, oversize, noBacklink, displaced, liner]) {
    expect(lookup(fitting.id).cover.args[6]).toEqual({ kind: "null" });
    expect(reasonFor(out, fitting.id)).toBe(reasons[fitting.id]);
  }
});