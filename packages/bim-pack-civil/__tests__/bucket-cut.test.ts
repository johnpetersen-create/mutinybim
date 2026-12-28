// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyChangeset, asElementId, commandRequestSchema, commandSchema, executeCommand, planCommit, querySurfaceElevation, withUpgradePolicy, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { CIVIL_GRADING_SURFACES_READ, GRADING_SURFACE_KIND_ROW, MAX_TIN_FACES, bucketHaulSummary, bucketReceipts, cutFillBetween, decodeGradingRecord, gradingSurfaceRecord, readGradingSurfaces, type GradingSurface } from "../src";
import { splitBucketFace } from "../src/bucket-mesh";
import { MANHOLE_TYPE } from "../src/structures";
import { intactBucketMesh } from "../src/bucket-topology";
import { commit, syntheticSiteModel } from "./fixtures/synthetic-site";

const landXml = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>
<Surface name="Proposed"><Definition surfType="TIN"><Pnts>
<P id="1">-10 -10 6</P><P id="2">-10 50 12</P><P id="3">50 50 16</P><P id="4">50 -10 8</P>
</Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces></LandXML>`;
const receipts = (el: object) => bucketReceipts(el)!;
const haulOf = (el: object) => bucketHaulSummary(el)!;
const surface = (m: ModelState) => readGradingSurfaces(m.elements).surfaces[0]!;
const site = commit(syntheticSiteModel("bucket"), { type: "civil.import_landxml_surfaces", landXml, roles: { Proposed: "proposed" } });
const surfaceId = surface(site).id;
const bite = {
  type: "civil.bucket_cut", surfaceId, expectedVersion: site.elements[surfaceId]!.version,
  label: "North pad", eastMm: 10000, northMm: 10000, widthMm: 2000, lengthMm: 3000, depthMm: 500,
  haul: { swellLow: 1.1, swellHigh: 1.35, bodyM3: 5, payloadKg: 900, bankKgPerM3: 1600 },
};
let submission = 0;
function run(m: ModelState, command: unknown, log: Changeset[] = [], actorId = "agent:soil:bucket") {
  const d = withUpgradePolicy(() => true, () => planCommit(m, [], commandRequestSchema.parse({
    actor: { id: actorId, name: "Test", kind: "agent" }, baseRevision: m.revision,
    // A refusal consumes its submission key without advancing the model.
    idempotencyKey: "bucket-submission-" + ++submission, command,
  }), () => "2026-10-29T00:00:00.000Z", log));
  if (!d.ok) throw new Error(d.error.message);
  return d;
}

test("one cubic metre on a slope, weight-limited trucks, peer replay and undo", () => {
  const made = run(site, bite);
  const peer = applyChangeset(site, made.changeset);
  expect(surface(peer)).toEqual(surface(made.model));
  const balance = cutFillBetween(surface(site), surface(peer));
  expect(to(balance.cut, "m3")).toBeCloseTo(1, 8);
  expect(to(balance.fill, "m3")).toBeCloseTo(0, 8);
  const entry = receipts(peer.elements[surfaceId]!)[0]!;
  expect(entry).toMatchObject({ label: "North pad", loadsLow: 2, loadsHigh: 2 });
  expect(entry.looseHighM3).toBeCloseTo(1.35, 8);
  const restored = run(peer, { type: "undo", revision: made.changeset.revision }, [made.changeset]).model;
  expect(surface(restored)).toEqual(surface(site));
  expect(receipts(restored.elements[surfaceId]!)).toEqual([]);
});

test("keeps new haul fields in saved receipts when another bite is added", () => {
  const first = commit(site, bite);
  const stored = first.elements[surfaceId]!;
  const row = receipts(stored)[0]!;
  const newer = { ...row, haul: { ...row.haul, fleet: "B" } };
  const model = { ...first, elements: { ...first.elements, [surfaceId]: Object.assign({}, stored, { bucketReceipts: [newer] }) } };
  const second = commit(model, { ...bite, expectedVersion: stored.version, eastMm: 10400 });
  expect(receipts(second.elements[surfaceId]!)[0]).toEqual(newer);
  expect(bucketReceipts({ bucketReceipts: [{ ...row, haul: { ...newer.haul, swellHigh: 1 } }] })).toBeNull();
  expect(commandSchema.safeParse({ ...bite, haul: newer.haul }).success).toBe(false);
});

test("successive bites preserve the previous cut, counts and label", () => {
  const m = commit(site, bite);
  expect(() => commit(m, bite)).toThrow(/changed/);
  const next = commit(m, { ...bite, expectedVersion: m.elements[surfaceId]!.version, label: "Later", eastMm: 10400,
    haul: { ...bite.haul, bodyM3: 1.2, payloadKg: 5000 } });
  expect(to(cutFillBetween(surface(site), surface(next)).cut, "m3")).toBeCloseTo(2, 8);
  expect(receipts(next.elements[surfaceId]!)).toMatchObject([{ label: "North pad" }, { label: "Later", loadsLow: 1, loadsHigh: 2 }]);
});

test("refuses a named pipe and an incomplete footprint", () => {
  expect(() => commit(site, { ...bite, northMm: 0 })).toThrow(/pipe P103/);
  expect(() => commit(site, { ...bite, northMm: 50000 })).toThrow(/entire bucket/);
  expect(receipts(site.elements[surfaceId]!)).toEqual([]);
});

test("two small bites with one label fit one truck and preserve the saved volume", () => {
  const small = { ...bite, depthMm: 125, eastMm: 34000 };
  const first = commit(site, small);
  const next = commit(first, { ...small, expectedVersion: first.elements[surfaceId]!.version });
  expect(haulOf(next.elements[surfaceId]!)).toMatchObject([
    { label: "North pad", bites: 2, bankM3: 0.5, massKg: 800, loadsLow: 1, loadsHigh: 1 },
  ]);
  expect(to(cutFillBetween(surface(site), surface(next)).cut, "m3")).toBeCloseTo(0.5, 8);
});

test.each([
  [3, 0.3, 480, 1], [3, 0.299999, 500, 2], [3, 0.300001, 479.999, 2],
  [2000, 10, 16000, 20], [2000, 9.999999, 16000, 21],
])("rounds %i tenths after pooling against %f m³ and %f kg", (count, bodyM3, payloadKg, trips) => {
  const haul = { ...bite.haul, bodyM3, payloadKg, swellLow: 1, swellHigh: 1 };
  const row = { label: "A", phaseId: "phase-new", haul, bankM3: 0.1, massKg: 160, looseLowM3: 0.1, looseHighM3: 0.1, loadsLow: 1, loadsHigh: 1 };
  const [total] = haulOf({ bucketReceipts: Array.from({ length: count }, () => row) });
  expect(total).toMatchObject({ loadsLow: trips, loadsHigh: trips });
});

test("an exactly full swollen bite still fits one body", () => {
  const haul = { ...bite.haul, swellLow: 1.5, swellHigh: 1.5, bodyM3: 0.15 };
  const next = commit(site, { ...bite, haul, depthMm: 50 });
  expect(receipts(next.elements[surfaceId]!)[0]).toMatchObject({ loadsLow: 1, loadsHigh: 1 });
});

test("leaves the survey alone and stops at 2,000 bites", () => {
  const using = (over: object) => ({ ...site, elements: { ...site.elements, [surfaceId]: Object.assign({}, site.elements[surfaceId], over) } });
  expect(() => commit(using({ role: "existing" }), bite)).toThrow(/Dig a proposed surface/);
  // Legacy haul rows may repeat. Copying a modern cut would repeat its id.
  const row = { ...receipts(commit(site, bite).elements[surfaceId]!)[0]! };
  delete row.replay;
  const held = (count: number) => using({ bucketReceipts: Array.from({ length: count }, () => row) });
  expect(receipts(commit(held(1999), bite).elements[surfaceId]!)).toHaveLength(2000);
  expect(() => commit(held(2000), bite)).toThrow(/already holds 2,000 bites/);
});

test("refuses a soft-deleted surface even with its current version", () => {
  const gone = { ...site.elements[surfaceId]!, deleted: true };
  const m = { ...site, elements: { ...site.elements, [surfaceId]: gone } };
  expect(() => commit(m, bite)).toThrow(/removed/);
  expect(receipts(gone)).toEqual([]);
});

test("rebasing a preview after another actor changes phase never moves the bite to that phase", () => {
  const base = commit(site, { type: "create_phase", name: "Finish", phaseId: "ph-finish" });
  const preview = run(base, bite);
  const [row] = receipts(preview.model.elements[surfaceId]!);
  expect(row?.phaseId).toBe("phase-new");
  const switched = run(base, { type: "set_active_phase", phaseId: "ph-finish" }, [], "agent:supervisor:phase");
  expect(switched.model.elements[surfaceId]!.version).toBe(bite.expectedVersion);
  const rebase = (command: unknown) => withUpgradePolicy(() => true, () => planCommit(
    switched.model, [switched.changeset], {
      actor: preview.changeset.actor,
      baseRevision: base.revision, idempotencyKey: "rebase-bite", command: commandSchema.parse(command),
    },
  ));
  expect(rebase(bite)).toMatchObject({ ok: false, error: { message: expect.stringContaining("phaseId") } });
  expect(rebase({ type: "batch_edits", commands: [bite] }).ok).toBe(false);
  expect(receipts(switched.model.elements[surfaceId]!)).toEqual([]);
  const pinned = rebase({ ...bite, phaseId: row?.phaseId });
  if (!pinned.ok) throw new Error(pinned.error.message);
  expect(pinned.changeset.rebased).toBe(true);
  const peer = applyChangeset(switched.model, pinned.changeset);
  expect(receipts(peer.elements[surfaceId]!)).toEqual([row]);
  expect(surface(peer)).toEqual(surface(preview.model));
});

test("saves the selected model phase and separates identical work labels across phases through undo", () => {
  const later = commit(site, { type: "create_phase", name: "Finish", phaseId: "ph-finish" });
  const active = commit(later, { type: "set_active_phase", phaseId: "ph-finish" });
  expect(() => commit(active, bite)).toThrow(/phaseId/);
  const first = commit(active, { ...bite, phaseId: "ph-finish", depthMm: 125 });
  const next = run(first, { ...bite, depthMm: 125, phaseId: "phase-new", expectedVersion: first.elements[surfaceId]!.version });
  const peer = applyChangeset(first, next.changeset);
  expect(haulOf(peer.elements[surfaceId]!)).toMatchObject([
    { phaseId: "ph-finish", label: "North pad", bites: 1, loadsLow: 1 },
    { phaseId: "phase-new", label: "North pad", bites: 1, loadsLow: 1 },
  ]);
  const restored = run(peer, { type: "undo", revision: next.model.revision }, [next.changeset]).model;
  expect(receipts(restored.elements[surfaceId]!)).toMatchObject([{ phaseId: "ph-finish" }]);
  expect(surface(restored)).toEqual(surface(first));
});

test("refuses absent phases and ground outside its construction lifetime", () => {
  expect(() => commit(site, { ...bite, phaseId: "missing-phase" })).toThrow(/Choose a model phase/);
  expect(() => commit(site, { ...bite, phaseId: "phase-existing" })).toThrow(/ground.*phase/i);
  const later = commit(site, { type: "create_phase", name: "Finish", phaseId: "ph-finish" });
  const demolished = commit(later, { type: "demolish_elements", ids: [surfaceId], phaseId: "ph-finish" });
  expect(() => commit(demolished, { ...bite, phaseId: "ph-finish", expectedVersion: demolished.elements[surfaceId]!.version })).toThrow(/ground.*phase/i);
  const deleted = commit(later, { type: "delete_phase", phaseId: "ph-finish" });
  expect(() => commit(deleted, { ...bite, phaseId: "ph-finish" })).toThrow(/Choose a model phase/);
});

// Integrate the saved TIN over a flat datum, independent of clipping and cutFillBetween.
function volumeM3(s: GradingSurface) {
  const points = s.points.map(p => ({ x: to(p.easting, "m"), y: to(p.northing, "m"), z: to(p.elevation, "m") }));
  return s.faces.reduce((volume, face) => {
    const a = points[face.a]!, b = points[face.b]!, c = points[face.c]!;
    const area = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
    return volume + area * (a.z + b.z + c.z) / 3;
  }, 0);
}

test.each(["m", "ft", "mm"] as const)("serialized cut on a shared edge at survey offsets in %s", linearUnit => {
  const length = (metres: number) => qty("length", to(qty("length", metres, "m"), linearUnit), linearUnit);
  for (const offset of [0, 567890.5, -567890.5]) {
    const corners = [[0, 0, 6], [6, 0, 7], [6, 6, 8], [0, 6, 5]] as const;
    const ground = { ...surface(site), linearUnit, sourceLinearUnit: linearUnit, points: corners.map(([x, y, z], i) => ({
      id: String(i + 1), easting: length(offset + x), northing: length(offset + y), elevation: length(z),
    })) };
    const record = gradingSurfaceRecord(site.elements[surfaceId]!.id, ground);
    const m = { ...site, elements: { ...site.elements, [surfaceId]: record } };
    const center = (offset + 3) * 1000;
    // 2.3 × 2 × 0.75 / 3 = 1.15 m³ at 1800 kg/m³, exactly 2070 kg.
    for (const [payloadKg, trips] of [[2070, 1], [2069.9999, 2]] as const) {
      const haul = { ...bite.haul, bankKgPerM3: 1800, bodyM3: 2, payloadKg };
      const next = commit(m, { ...bite, eastMm: center, northMm: center, widthMm: 2300, lengthMm: 2000,
        depthMm: 750, expectedVersion: record.version, haul });
      const saved = z.looseObject({ id: z.string() }).parse(JSON.parse(JSON.stringify(next.elements[surfaceId])));
      const decoded = decodeGradingRecord(saved);
      if (!decoded.ok) throw new Error(decoded.reason);
      expect(Math.abs(volumeM3(ground) - volumeM3(decoded.surface) - 1.15)).toBeLessThan(1e-8);
      expect(receipts(saved)).toMatchObject([{ bankM3: 1.15, loadsLow: trips, loadsHigh: trips }]);
      expect(haulOf(saved)).toMatchObject([{ loadsLow: trips, loadsHigh: trips }]);
    }
  }
});

// Count actual shared edge indices. Coincident geometry with a hanging vertex
// still opens a seam in the mesh and draws spurious boundaries on civil plans.
function checkBorders(m: ModelState) {
  const s = surface(m);
  const edges = new Map<string, number>();
  for (const { a, b, c } of s.faces) {
    for (const [i, j] of [[a, b], [b, c], [c, a]] as const) {
      const key = [Math.min(i, j), Math.max(i, j)].join("-");
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  const border = [...edges].filter(([, n]) => n === 1).map(([key]) => key).sort();
  const ctx = { elements: m.elements, scale: 120, levelId: "lvl-site", detail: "medium" as const,
    drawing: "view" as const, lookingUp: false, connectedTo: () => null, discipline: "civil" as const };
  const lines = GRADING_SURFACE_KIND_ROW.planGraphics?.(m.elements[surfaceId]!, ctx)?.filter(g => g.form === "line");
  const mesh = GRADING_SURFACE_KIND_ROW.solid?.(m.elements[surfaceId]!, { elements: m.elements, floorMm: 0 });
  expect(mesh?.form === "mesh" && mesh.indices.length).toBe(3 * s.faces.length);
  expect({ border, overused: [...edges.values()].filter(n => n > 2).length, lines: lines?.length })
    .toEqual({ border: ["0-1", "0-3", "1-2", "2-3"], overused: 0, lines: 4 });
}

test("overlapping cuts preserve shared edges and the four original site borders after 1, 12 and 200 bites", () => {
  let m = site;
  checkBorders(m);
  // Revisit a four-by-three grid to test both new cuts and repeated passes.
  for (let i = 0; i < 200; i++) {
    m = commit(m, { ...bite, expectedVersion: m.elements[surfaceId]!.version,
      eastMm: bite.eastMm + 1500 * (i % 4), northMm: bite.northMm + 2000 * Math.floor(i % 12 / 4) });
    if (i === 0 || i === 11 || i === 199) {
      checkBorders(m);
      expect(Math.abs(volumeM3(surface(site)) - volumeM3(surface(m)) - (i + 1))).toBeLessThan(1e-8);
      expect(receipts(m.elements[surfaceId]!)).toHaveLength(i + 1);
    }
  }
});

test("a closely spaced pass retains small, non-collinear faces in the rendered ground", () => {
  const first = commit(site, bite);
  const second = commit(first, { ...bite, expectedVersion: first.elements[surfaceId]!.version, eastMm: bite.eastMm + 0.25 });
  checkBorders(second);
  expect(Math.abs(volumeM3(surface(site)) - volumeM3(surface(second)) - 2)).toBeLessThan(1e-8);
});

// Inclined 64 m square, split on its north-west to south-east diagonal.
// Every 2.3 × 1.7 × 0.375 m pyramid takes 0.48875 m³, far from the perimeter.
test.each([0.00001, 0.01, 0.25, 1, 25, "grid"] as const)("close passes preserve the entire surface (%s)", step => {
  const length = (m: number) => qty("length", m, "m");
  const ground = { ...surface(site), points: [[-100, -100, 10], [-36, -100, 14], [-36, -36, 16], [-100, -36, 12]].map(([x, y, z], i) => ({
    id: String(i + 1), easting: length(x!), northing: length(y!), elevation: length(z!),
  })), faces: [{ a: 0, b: 1, c: 3 }, { a: 1, b: 2, c: 3 }] };
  const record = gradingSurfaceRecord(site.elements[surfaceId]!.id, ground);
  let m: ModelState = { ...site, elements: { ...site.elements, [surfaceId]: record } };
  const passes = step === "grid" ? 12 : step < 0.25 ? 2 : 8;
  for (let i = 0; i < passes; i++) {
    m = commit(m, { ...bite, expectedVersion: m.elements[surfaceId]!.version, widthMm: 2300, lengthMm: 1700, depthMm: 375,
      eastMm: -68000 + (step === "grid" ? 675 * (i % 3) : step * i),
      northMm: -68000 + (step === "grid" ? 1525 * Math.floor(i / 3) : -step * i / 2) });
    checkBorders(m);
  }
  expect(Math.abs(volumeM3(ground) - volumeM3(surface(m)) - 0.48875 * passes)).toBeLessThan(1e-7);
});

test("a hanging vertex fails the mesh guard even when both halves exactly cover the square", () => {
  const points = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }, { x: 4, y: 4 }, { x: 4, y: 0 }];
  const before = [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }];
  const split = [{ a: 0, b: 1, c: 4 }, { a: 4, b: 1, c: 2 }];
  expect(intactBucketMesh(before, [...split, before[1]!], points)).toBe(false);
  expect(intactBucketMesh(before, [...split, { a: 0, b: 4, c: 3 }, { a: 4, b: 2, c: 3 }], points)).toBe(true);
  // A continuous subdivision of an actual site edge is legitimate.
  expect(intactBucketMesh(before, [{ a: 0, b: 5, c: 2 }, { a: 5, b: 1, c: 2 }, before[1]!], points)).toBe(true);
});

test.each([1.46e-11, 2e-7])("a stored corner %g mm from the rim remains one vertex", offset => {
  // The exterior triangle at the 118th placement of a translated grid.
  const a = { x: 1000, y: -1500 + offset, h: 12300 };
  const b = { x: 500, y: -2500, h: 12183 };
  const c = { x: 571.43, y: -2500, h: 12190 };
  const rim = { x: 1000, y: -1500 };
  const emit = jest.fn();
  splitBucketFace(a, b, c, [[rim, { x: 1000, y: 1500 }], [{ x: 0, y: 0 }, rim]], emit);
  expect(emit).toHaveBeenCalledTimes(1);
  expect(emit).toHaveBeenCalledWith(a, b, c);
});

/** The site with its surface replaced by these points (metres) and faces. */
function groundOf(points: readonly (readonly [number, number, number])[], faces: GradingSurface["faces"]): ModelState {
  const m = (value: number) => qty("length", value, "m");
  const record = gradingSurfaceRecord(asElementId(surfaceId), { ...surface(site), faces, points: points.map(([x, y, h], i) => ({
    id: String(i + 1), easting: m(x), northing: m(y), elevation: m(h),
  })) });
  return { ...site, elements: { ...site.elements, [surfaceId]: record } };
}
const cut = (m: ModelState, over: object) => commit(m, { ...bite, expectedVersion: m.elements[surfaceId]!.version, ...over });

test.each([1e-12, -1e-12, 1e-7, -1e-7])("a bite centred or cornered %d mm off a survey point is still cut", off => {
  const m = groundOf([[-100, -100, 5], [-90, -100, 6], [-80, -100, 5], [-100, -90, 6], [-90.4, -90.7, 8], [-80, -90, 6], [-100, -80, 5], [-90, -80, 7], [-80, -80, 5]],
    [0, 1, 3, 4].flatMap(i => [{ a: i, b: i + 1, c: i + 4 }, { a: i, b: i + 4, c: i + 3 }]));
  for (const [dx, dy] of [[0, 0], [1000, 1500], [-1000, 1500], [0, 1500]] as const) {
    const next = cut(m, { eastMm: -90400 + dx + off, northMm: -90700 + dy - off });
    expect(Math.abs(volumeM3(surface(m)) - volumeM3(surface(next)) - 1)).toBeLessThan(1e-8);
  }
});

test("bites with a corner on a survey point still fit 10,000 km from the origin", () => {
  // Here a stored millimetre value is only good to about 2 nm.
  const [east, north, n] = [700000, 9900000, 8];
  const points = Array.from({ length: n * n }, (_, i) => [east + (i % n) * 5 + (i * 0.377) % 1, north + Math.floor(i / n) * 5 + (i * 0.713) % 1, 5 + (i * 0.291) % 2] as const);
  const m = groundOf(points, points.flatMap((_, a) => a % n === n - 1 || a >= n * (n - 1) ? [] : [{ a, b: a + 1, c: a + n + 1 }, { a, b: a + n + 1, c: a + n }]));
  for (const [i, [x, y]] of points.entries()) {
    // The outer points are the uneven edge of the ground.
    if (i % n < 1 || i % n > n - 3 || i < n || i >= n * (n - 2)) continue;
    for (const [widthMm, lengthMm] of [[25 + i / 7, 40 + i / 3], [100 + i, 130 + i / 3], [3950.7 + i, 3464.1 - i]] as const) {
      const next = cut(m, { eastMm: x * 1000 + widthMm / 2, northMm: y * 1000 + lengthMm / 2, widthMm, lengthMm });
      expect(receipts(next.elements[surfaceId]!)).toHaveLength(1);
    }
  }
});

test("a bite may touch the edge of the ground but not cross it", () => {
  expect(receipts(cut(site, { eastMm: -9000, northMm: 40000 }).elements[surfaceId]!)).toHaveLength(1);
  expect(() => cut(site, { eastMm: -9000.001, northMm: 40000 })).toThrow(/entire bucket/);
});

test("refuses a bite over a hole, and ground whose triangles overlap", () => {
  const square = [[-100, -100, 5], [-90, -100, 5], [-90, -90, 5], [-100, -90, 5]] as const;
  const inner = [[-96, -96, 5], [-94, -96, 5], [-94, -94, 5], [-96, -94, 5]] as const;
  const ring = [0, 1, 2, 3].flatMap(i => [{ a: i, b: (i + 1) % 4, c: 4 + (i + 1) % 4 }, { a: i, b: 4 + (i + 1) % 4, c: 4 + i }]);
  const holed = groundOf([...square, ...inner], ring);
  expect(() => cut(holed, { eastMm: -95000, northMm: -95000 })).toThrow(/without holes/);
  expect(() => cut(holed, { eastMm: -96500, northMm: -95000 })).toThrow(/without holes/);
  expect(receipts(cut(holed, { eastMm: -98000, northMm: -95000 }).elements[surfaceId]!)).toHaveLength(1);
  const doubled = groundOf([...square, [-99, -91, 9]], [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }, { a: 0, b: 2, c: 4 }]);
  expect(() => cut(doubled, { eastMm: -92000, northMm: -98000, widthMm: 500, lengthMm: 500 })).toThrow(/already has triangles that overlap/);
});

test("refuses a hole even when a mirrored overlap cancels its missing area and volume", () => {
  // A flat four-metre square. Leave out one triangle of the inner rectangle
  // and put its mirror over the opposite taper facet, on separate indices.
  const corners = [[-97, -97, 5], [-93, -97, 5], [-93, -93, 5], [-97, -93, 5]] as const;
  const inner = [[-96.5, -95.25, 5], [-96, -95.25, 5], [-96, -94.75, 5], [-96.5, -94.75, 5]] as const;
  const mirror = [[-93.5, -95.25, 5], [-94, -95.25, 5], [-94, -94.75, 5]] as const;
  const ring = [0, 1, 2, 3].flatMap(i => [{ a: i, b: (i + 1) % 4, c: 4 + (i + 1) % 4 }, { a: i, b: 4 + (i + 1) % 4, c: 4 + i }]);
  const faces = [...ring, { a: 4, b: 6, c: 7 }];
  const full = groundOf([...corners, ...inner], [...faces, { a: 4, b: 5, c: 6 }]);
  const broken = groundOf([...corners, ...inner, ...mirror], [...faces, { a: 8, b: 10, c: 9 }]);
  const footprint = { eastMm: -95000, northMm: -95000, widthMm: 4000, lengthMm: 4000 };
  expect(() => cut(full, footprint)).not.toThrow();
  expect(() => cut(broken, footprint)).toThrow(/overlap/);
});

describe("pipes", () => {
  // Clear of the site's own pipes, on ground 200 m across.
  const field = groundOf([[-300, -300, 5], [-100, -300, 5], [-100, -100, 5], [-300, -100, 5]], [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }]);
  const pipe = (points: readonly { x: number; y: number }[], size: object = { shape: "pipe", nominalMm: 300, material: "pe", materialId: "civil.rcp" }) =>
    commit(field, { type: "route_run", idPrefix: "T", levelId: "lvl-site", domain: "pipe", elevationMm: -3000, size, system: { id: "sys-storm", kind: "civil.storm", name: "Storm 1" }, points });
  const at = (m: ModelState, eastMm: number, northMm: number) => () => cut(m, { eastMm, northMm });
  const straight = pipe([{ x: -250000, y: -200000 }, { x: -150000, y: -200000 }]);
  const run1 = Object.keys(straight.elements).find(id => id.startsWith("T-s"))!;

  test("stops over a pipe at any depth, with a pipe's width to spare when its outside size isn't given", () => {
    expect(at(straight, -200000, -200000)).toThrow(new RegExp(`pipe ${run1}`));
    expect(at(straight, -200000, -200000 + 1500 + 299)).toThrow(/Stop/);
    expect(at(straight, -200000, -200000 + 1500 + 301)).not.toThrow();
    const measured = commit(straight, { type: "set_element_values", elementIds: [run1], values: { "geometry.outer_diameter_mm": 400 } });
    expect(at(measured, -200000, -200000 + 1500 + 199)).toThrow(/Stop/);
    expect(at(measured, -200000, -200000 + 1500 + 201)).not.toThrow();
  });

  test("a diagonal pipe blocks only the ground along it", () => {
    const m = pipe([{ x: -250000, y: -250000 }, { x: -150000, y: -150000 }]);
    expect(at(m, -200000, -200000)).toThrow(/Stop/);
    expect(at(m, -240000, -160000)).not.toThrow();
  });

  test("a removed pipe no longer blocks", () => {
    const gone = { ...straight, elements: { ...straight.elements, [run1]: { ...straight.elements[run1]!, deleted: true } } };
    expect(at(gone, -200000, -200000)).not.toThrow();
  });

  test("a duct or a part that takes no pipe doesn't stop the bite", () => {
    const duct = commit(field, { type: "route_run", idPrefix: "D", levelId: "lvl-site", domain: "duct", elevationMm: -3000, size: { shape: "round", diameter: 300 },
      system: { id: "sys-air", kind: "supply_air", name: "SA-1" }, points: [{ x: -250000, y: -200000 }, { x: -150000, y: -200000 }] });
    expect(at(duct, -200000, -200000)).not.toThrow();
    const post = commit(field, { type: "place_part", partId: "B1", typeId: "pt-post", partType: { ...MANHOLE_TYPE, name: "Post", connectors: [] }, levelId: "lvl-site", position: { x: -200000, y: -200000 }, mark: "B1" });
    expect(at(post, -200000, -200000)).not.toThrow();
  });

  test("stops over a bend between two pipes, and over a manhole", () => {
    const bent = pipe([{ x: -250000, y: -200000 }, { x: -200000, y: -200000 }, { x: -200000, y: -150000 }], { shape: "pipe", nominalMm: 900, material: "pe", materialId: "civil.rcp" });
    const elbow = Object.values(bent.elements).find(el => el.kind === "run_fitting" && el.id.startsWith("T"))!;
    const only = { ...bent, elements: Object.fromEntries(Object.entries(bent.elements).filter(([, el]) => el.kind !== "run_segment")) };
    expect(() => cut(only, { eastMm: -200000, northMm: -200000, widthMm: 100, lengthMm: 100 })).toThrow(new RegExp(`pipe fitting ${elbow.id}`));
    const manhole = commit(field, { type: "place_part", partId: "MH9", typeId: "pt-manhole", levelId: "lvl-site", position: { x: -200000, y: -200000 }, mark: "MH9" });
    expect(() => cut(manhole, { eastMm: -200000, northMm: -200000, widthMm: 100, lengthMm: 100 })).toThrow(/part MH9/);
    expect(at(manhole, -190000, -200000)).not.toThrow();
  });
});

test("a surface stays within the triangle limit that imported ground has", () => {
  let m = site, refused = "";
  // Passes 25 mm apart cross each other's edges and split the ground finely.
  for (let i = 0; i < 20 && !refused; i++) {
    try { m = cut(m, { eastMm: bite.eastMm + 25 * i, northMm: bite.northMm - 12.5 * i }); } catch (error) { refused = String(error); }
  }
  expect(refused).toMatch(`Keep each surface to ${MAX_TIN_FACES}`);
  expect(surface(m).faces.length).toBeLessThanOrEqual(MAX_TIN_FACES);
});

test("ground nobody has cut keeps leaving out faces under half a square millimetre", () => {
  // The last face is 1 mm by 0.5 mm: too small before this command, and still too small.
  const points = [[-100, -100, 5], [-90, -100, 5], [-90, -90, 5], [-80, -80, 5], [-79.999, -80, 5], [-80, -79.9995, 5]] as const;
  const m = groundOf(points, [{ a: 0, b: 1, c: 2 }, { a: 3, b: 4, c: 5 }]);
  const drawn = (model: ModelState) => {
    const mesh = GRADING_SURFACE_KIND_ROW.solid?.(model.elements[surfaceId]!, { elements: model.elements, floorMm: 0 });
    return mesh?.form === "mesh" ? mesh.indices.length / 3 : null;
  };
  const inside = (model: ModelState) => querySurfaceElevation(model.elements, -79999.8, -79999.9, { elementId: asElementId(surfaceId) });
  expect(drawn(m)).toBe(1);
  expect(inside(m)).toBeNull();
  const dug = cut(m, { eastMm: -92000, northMm: -97000, widthMm: 500, lengthMm: 500 });
  expect(drawn(dug)).toBe(surface(dug).faces.length);
  expect(inside(dug)).not.toBeNull();
});

test("the grading surfaces read totals the haul, and only for ground that was cut", () => {
  const read = (m: ModelState) => CIVIL_GRADING_SURFACES_READ.run(m, {}, WHOLE_MODEL_READ_SCOPE) as { surfaces: Record<string, unknown>[]; problems: string[] };
  expect(read(site).surfaces[0]).not.toHaveProperty("haul");
  const next = commit(site, bite);
  expect(read(next)).toMatchObject({ problems: [], surfaces: [{ haul: [{ label: "North pad", phaseId: "phase-new", bites: 1, bankM3: 1, massKg: 1600, loadsLow: 2, loadsHigh: 2 }] }] });
  const missing = { ...next, elements: { ...next.elements, [surfaceId]: Object.assign({}, next.elements[surfaceId], { bucketReceipts: null }) } };
  expect(read(missing).problems).toEqual([expect.stringContaining("can't be read")]);
  expect(() => cut(missing, {})).toThrow(/can't be read/);
  const damaged = { ...next, elements: { ...next.elements, [surfaceId]: Object.assign({}, next.elements[surfaceId], { bucketReceipts: [{ label: "North pad" }] }) } };
  expect(read(damaged).problems).toEqual([expect.stringContaining("can't be read")]);
  expect(() => cut(damaged, {})).toThrow(/can't be read/);
});

test("says what was cut in the model's own units", () => {
  const said = (m: ModelState) => {
    const done = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(bite)));
    return done.ok ? done.summary : done.error.message;
  };
  expect(said(site)).toEqual(["Cut 1.308 yd³ in place from Proposed for North pad: 2 loads."]);
  expect(said({ ...site, settings: { ...site.settings, unitSystem: "metric" } })).toEqual(["Cut 1 m³ in place from Proposed for North pad: 2 loads."]);
});

test("refuses a corrupt receipt even if every field is a positive finite number", () => {
  const first = commit(site, bite);
  const stored = first.elements[surfaceId]!;
  const row = receipts(stored)[0]!;
  // Only one number was changed: the 1.1 m³ low estimate becomes 12 m³.
  const poisoned = { ...row, looseLowM3: 12 };
  const m = { ...first, elements: { ...first.elements, [surfaceId]: Object.assign({}, stored, { bucketReceipts: [poisoned] }) } };
  const read = (model: ModelState) => CIVIL_GRADING_SURFACES_READ.run(model, {}, WHOLE_MODEL_READ_SCOPE) as { surfaces: Record<string, unknown>[]; problems: string[] };
  const attempt = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse({ ...bite, expectedVersion: stored.version, eastMm: 10400 })));
  expect(attempt.ok).toBe(false);
  expect(m.elements[surfaceId]).toEqual(Object.assign({}, stored, { bucketReceipts: [poisoned] }));
  expect(read(m).problems).toEqual([expect.stringContaining("can't be read")]);
  expect(read(m).surfaces[0]).not.toHaveProperty("haul");
  expect(() => commit(m, { ...bite, expectedVersion: stored.version, eastMm: 10400 })).toThrow(/can't be read/);
});

test("corrupt receipt quantities and counts cannot survive the read", () => {
  const row = receipts(commit(site, bite).elements[surfaceId]!)[0]!;
  for (const patch of [{ bankM3: 2 }, { massKg: 1 }, { looseLowM3: 12 }, { looseHighM3: 0.001 }, { loadsLow: 1 }, { loadsHigh: 3 }]) {
    expect(bucketReceipts({ bucketReceipts: [{ ...row, ...patch }] })).toBeNull();
  }
  expect(bucketReceipts({ bucketReceipts: [JSON.parse(JSON.stringify({ ...row, future: { rev: 2 }, haul: { ...row.haul, fleet: "B" } }))] })).toEqual([{ ...row, future: { rev: 2 }, haul: { ...row.haul, fleet: "B" } }]);
});

test("receipt arithmetic preserves separately generated plausible positive haul values and refuses a one-field corruption", () => {
  let seed = 0x49aa17d;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let i = 0; i < 1000; i++) {
    const bankM3 = 0.01 + 100 * rand();
    const low = 1 + 0.4 * rand(), high = low + (2 - low) * rand();
    const h = { swellLow: low, swellHigh: high, bankKgPerM3: 800 + 1600 * rand(), bodyM3: 1 + 19 * rand(), payloadKg: 1000 + 14000 * rand() };
    const massKg = bankM3 * h.bankKgPerM3, looseLowM3 = bankM3 * low, looseHighM3 = bankM3 * high;
    const row = { label: "A", phaseId: "phase-new", bankM3, massKg, looseLowM3, looseHighM3, haul: h,
      loadsLow: Math.ceil(Math.max(looseLowM3 / h.bodyM3, massKg / h.payloadKg)),
      loadsHigh: Math.ceil(Math.max(looseHighM3 / h.bodyM3, massKg / h.payloadKg)) };
    expect(bucketReceipts(JSON.parse(JSON.stringify({ bucketReceipts: [row] })))).toEqual([row]);
    expect(bucketReceipts({ bucketReceipts: [{ ...row, massKg: massKg * 1.001 }] })).toBeNull();
  }
});

test("two diggers race on one slope, reopen the saved ground and undo only the latest bite", () => {
  const history: Changeset[] = [];
  let head = site, peer = site;
  const read = (m: ModelState) => ({ ...bite, expectedVersion: m.elements[surfaceId]!.version });
  const disk = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
  const accept = (actor: string, command: unknown, count: number) => {
    const d = run(head, command, history, actor);
    history.push(d.changeset);
    head = d.model;
    peer = applyChangeset(peer, disk(d.changeset));
    expect(peer.elements[surfaceId]).toEqual(head.elements[surfaceId]);
    expect(haulOf(peer.elements[surfaceId]!)).toEqual(haulOf(head.elements[surfaceId]!));
    expect(receipts(peer.elements[surfaceId]!)).toHaveLength(count);
    expect(to(cutFillBetween(surface(site), surface(peer)).cut, "m3")).toBeCloseTo(count, 7);
  };
  const a = "agent:first:dig", b = "agent:second:dig";
  for (let i = 0; i < 4; i++) {
    const actor = i % 2 ? b : a, other = i % 2 ? a : b;
    const stale = read(peer), baseRevision = peer.revision;
    accept(actor, { ...read(head), label: "bite-" + i }, i + 1);
    const late = planCommit(head, history.slice(-1), commandRequestSchema.parse({
      actor: { id: other, name: "Peer", kind: "agent" }, baseRevision,
      idempotencyKey: "bucket-late-" + i, command: stale,
    }));
    expect(late).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Ground changed/) } });
    expect(() => run(head, stale, history, other)).toThrow(/Ground changed/);
    if (i === 1) {
      const dir = mkdtempSync(join(tmpdir(), "bucket-")), file = join(dir, "site.json");
      try {
        writeFileSync(file, JSON.stringify({ head, history }));
        const saved = JSON.parse(readFileSync(file, "utf8"));
        head = saved.head;
        history.splice(0, history.length, ...saved.history);
      } finally {
        unlinkSync(file);
        rmdirSync(dir);
      }
    }
  }
  const pending = read(peer);
  expect(() => run(head, { type: "undo", revision: history[2]!.revision }, history, a)).toThrow();
  accept(b, { type: "undo", revision: history[3]!.revision }, 3);
  expect(receipts(peer.elements[surfaceId]!).map(r => r.label)).toEqual(["bite-0", "bite-1", "bite-2"]);
  expect(() => run(head, pending, history, a)).toThrow(/Ground changed/);
  // Undo restores the old shape but must not reuse its version.
  expect(() => run(head, { ...bite, expectedVersion: history[2]!.elements.find(e => e.id === surfaceId)!.version }, history, a)).toThrow(/Ground changed/);
  accept(a, read(peer), 4);
});
