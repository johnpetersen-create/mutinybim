// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { qty, to } from "@permitzip/bim-units";
import {
  asElementId, DEFAULT_PHASE_ID, draftElements, elementsOfKind, ELEMENT_ID_MAX_LENGTH, finish, guard, isLiveElement,
  organizationOf, ORGANIZATION_SETTINGS_ID, partFootprint, phaseStatusAt, refuse, runOuterSize, TrackedReader, unitSystemOf,
  type BimElement, type ModelState, type RunInsulation, type RunSize, type Vec2,
} from "@permitzip/bim-kernel";
import { OUTER_DIAMETER_KEY, type PackCommandDef } from "@permitzip/bim-pack/runtime";
import { MAX_TIN_FACES } from "./landxml";
import { decodeGradingRecord, type GradingSurface, type StoredTinPoint, type TinFace } from "./surfaces";
import { leftOf, vertex, type ValuedPt } from "./tin-clip";
import { intactBucketMesh } from "./bucket-topology";
import { splitBucketFace } from "./bucket-mesh";

/**
 * `civil.bucket_cut` takes one bucket bite out of a proposed grading surface.
 * The bite is a rectangle square to the model axes, tapering from nothing at
 * its rim to full depth at its centre, so it holds width × length × depth / 3.
 * The surface keeps a record of each bite for the haul totals. This is a
 * quantity, not a check of soil strength, a trench or a machine.
 */

const positive = z.number().min(0.001).max(1e7);
const haul = z.strictObject({
  swellLow: z.number().min(1).max(2), swellHigh: z.number().min(1).max(2),
  bankKgPerM3: positive, payloadKg: positive, bodyM3: positive,
}).refine(v => v.swellLow <= v.swellHigh, "Put the smaller swell factor first.");

export const bucketCutSchema = z.strictObject({
  type: z.literal("civil.bucket_cut"),
  surfaceId: z.string().trim().min(1).max(200).describe("a proposed grading surface"),
  expectedVersion: z.number().int().nonnegative().describe("the surface's version when you read it; a bite aimed at older ground is refused"),
  label: z.string().trim().min(1).max(100).describe("your name for this work; the haul totals are grouped by it"),
  phaseId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH).optional().describe("the model phase of the cut; leave it out only while New construction is the active phase"),
  eastMm: z.number().finite().describe("centre of the bite, model x"),
  northMm: z.number().finite().describe("centre of the bite, model y"),
  widthMm: z.number().min(10).max(20000).describe("along model x"),
  lengthMm: z.number().min(10).max(20000).describe("along model y"),
  depthMm: z.number().min(1).max(5000).describe("at the centre, tapering to zero at the rim: volume is width × length × depth / 3"),
  haul: haul.describe("your site's figures, none are assumed: loose volume per in-place volume, in-place density, and one truck's payload and body volume"),
});
type Bite = z.output<typeof bucketCutSchema>;

// A saved receipt carries redundant quantities. Check their arithmetic before
// pooling or adding another bite; valid positive numbers alone do not suffice.
function receiptQuantityMatches(actual: number, expected: number): boolean {
  return Number.isFinite(expected) && Math.abs(actual - expected) <= Math.abs(expected) * 8 * Number.EPSILON;
}

// Loose, so what a newer version saves with a bite is kept, not dropped.
const receipt = z.looseObject({
  label: bucketCutSchema.shape.label, phaseId: z.string().min(1).max(ELEMENT_ID_MAX_LENGTH), bankM3: z.number().positive(),
  looseLowM3: z.number().positive(), looseHighM3: z.number().positive(),
  massKg: z.number().positive(), loadsLow: z.number().int().positive(), loadsHigh: z.number().int().positive(), haul: haul.loose(),
}).refine((row) => {
  const { bankM3, haul } = row;
  const mass = bankM3 * haul.bankKgPerM3;
  const low = bankM3 * haul.swellLow, high = bankM3 * haul.swellHigh;
  return receiptQuantityMatches(row.massKg, mass) &&
    receiptQuantityMatches(row.looseLowM3, low) && receiptQuantityMatches(row.looseHighM3, high) &&
    row.looseLowM3 <= row.looseHighM3 && row.loadsLow <= row.loadsHigh &&
    row.loadsLow === haulTrips(low, mass, haul.bodyM3, haul.payloadKg) &&
    row.loadsHigh === haulTrips(high, mass, haul.bodyM3, haul.payloadKg);
}, "The saved bite quantities do not match its haul figures.");
const ledger = z.array(receipt).max(2000);

/** The bites saved on a surface, or null when what is saved can't be read. */
export function bucketReceipts(surface: object) {
  if (!Object.hasOwn(surface, "bucketReceipts")) return [];
  const parsed = ledger.safeParse(Reflect.get(surface, "bucketReceipts"));
  return parsed.success ? parsed.data : null;
}

// Bound arithmetic noise for positive terms and cap the adjustment at a
// ten-millionth of a trip. Never round a positive quantity to zero.
function haulTrips(loose: number, mass: number, body: number, payload: number, bites = 1) {
  const ratio = Math.max(loose / body, mass / payload);
  const nearest = Math.round(ratio);
  const roundoff = Math.min(1e-7, (bites + 6) * Number.EPSILON * ratio);
  return nearest > 0 && Math.abs(ratio - nearest) <= roundoff ? nearest : Math.ceil(ratio);
}

/** Pool bites with the same label, phase and truck before rounding to trips.
 * Null when the saved bites can't be read. */
export function bucketHaulSummary(surface: object) {
  const receipts = bucketReceipts(surface);
  if (!receipts) return null;
  const groups = new Map<string, {
    label: string; phaseId: string; bodyM3: number; payloadKg: number; bankM3: number; massKg: number;
    looseLowM3: number; looseHighM3: number; bites: number;
  }>();
  for (const row of receipts) {
    const { label, phaseId, haul: { bodyM3, payloadKg } } = row;
    const key = JSON.stringify([phaseId, label, bodyM3, payloadKg]);
    const totals = groups.get(key) ?? {
      label, phaseId, bodyM3, payloadKg, bankM3: 0, massKg: 0, looseLowM3: 0, looseHighM3: 0, bites: 0,
    };
    totals.bankM3 += row.bankM3;
    totals.massKg += row.massKg;
    totals.looseLowM3 += row.looseLowM3;
    totals.looseHighM3 += row.looseHighM3;
    totals.bites++;
    groups.set(key, totals);
  }
  return Array.from(groups.values(), totals => {
    const loads = (loose: number) => haulTrips(loose, totals.massKg, totals.bodyM3, totals.payloadKg, totals.bites);
    return { ...totals, loadsLow: loads(totals.looseLowM3), loadsHigh: loads(totals.looseHighM3) };
  });
}

/**
 * A rectangular footprint tapering linearly to a single deepest point.
 * Intersect its four planar facets with each original triangle. Carry the
 * original elevation through each split, so even an entire bite inside one
 * survey triangle changes the surface. Work relative to the bucket in mm.
 */
function excavate(s: GradingSurface, b: Bite) {
  const w = b.widthMm / 2, l = b.lengthMm / 2;
  const corners = [{ x: -w, y: -l }, { x: w, y: -l }, { x: w, y: l }, { x: -w, y: l }] as const;
  const center = { x: 0, y: 0 };
  const cuts = corners.flatMap((p, i) => [[p, corners[i + 1] ?? corners[0]], [center, p]] as const);
  const depth = (p: ValuedPt) => b.depthMm * Math.max(0, 1 - Math.max(Math.abs(p.x) / w, Math.abs(p.y) / l));
  const unit = s.linearUnit;
  const convert = (mm: number) => to(qty("length", mm, "mm"), unit);
  const original = s.points.map(p => ({
    x: to(p.easting, "mm") - b.eastMm, y: to(p.northing, "mm") - b.northMm, h: to(p.elevation, "mm"),
  }));
  const points: StoredTinPoint[] = [], faces: TinFace[] = [];
  const keys = new Map<string, number>(), names = new Set(s.points.map(p => p.id));
  // Store every original survey vertex. New intersections closer than
  // 20 nm share a vertex when their cut heights agree to 0.0001 mm. Cache
  // the choice for both sides of an edge even as nearby cells fill up.
  const snap = 2e-5, cells = new Map<string, number[]>(), saved: { x: number; y: number }[] = [];
  // A point welded to a rim or the apex must take that endpoint's depth.
  // A tiny residual at the rim would tilt a whole exterior survey triangle.
  function storedDepth(p: ValuedPt) {
    if (Math.abs(p.x) >= w - snap || Math.abs(p.y) >= l - snap) return 0;
    return Math.hypot(p.x, p.y) < snap ? b.depthMm : depth(p);
  }
  function nearby(p: ValuedPt, x: number, y: number) {
    for (const i of [x - 1, x, x + 1]) {
      for (const j of [y - 1, y, y + 1]) {
        for (const id of cells.get(i + "," + j) ?? []) {
          const q = saved[id];
          if (q && Math.hypot(q.x - p.x, q.y - p.y) < snap) return id;
        }
      }
    }
    return undefined;
  }
  let next = 0;
  function index(p: ValuedPt, id?: string) {
    const key = p.x + "," + p.y, x = Math.round(p.x / snap), y = Math.round(p.y / snap);
    const known = keys.get(key) ?? (id ? undefined : nearby(p, x, y));
    if (known !== undefined) {
      if (id || Math.abs((points[known]?.elevation ?? Infinity) - convert(p.h - storedDepth(p))) > convert(0.0001)) {
        refuse("invalid_value", "The ground has duplicate or conflicting points. Check the survey.");
      }
      keys.set(key, known);
      return known;
    }
    if (!id) {
      do { id = "cut-" + (++next); } while (names.has(id));
    }
    keys.set(key, points.length);
    const cell = x + "," + y, ids = cells.get(cell) ?? [];
    ids.push(points.length);
    cells.set(cell, ids);
    const easting = convert(p.x + b.eastMm), northing = convert(p.y + b.northMm);
    saved.push({ x: to(qty("length", easting, unit), "mm") - b.eastMm, y: to(qty("length", northing, unit), "mm") - b.northMm });
    return points.push({ id, easting, northing, elevation: convert(p.h - storedDepth(p)) }) - 1;
  }
  original.forEach((p, i) => index(p, s.points[i]?.id));
  // Survey coordinates run to thousands of kilometres, where a number holds a
  // millimetre value to about 2 nm. Treat nothing finer than that as a gap.
  const eps = Math.max(1e-6, 3 * Number.EPSILON * Math.max(Math.abs(b.eastMm), Math.abs(b.northMm)));
  let volume = 0, covered = 0;
  function emit(a: ValuedPt, b: ValuedPt, c: ValuedPt) {
    const area = Math.abs(leftOf(c, a, b)) / 2;
    if (Math.abs(a.x + b.x + c.x) < 3 * w && Math.abs(a.y + b.y + c.y) < 3 * l) covered += area;
    // As stored: a trace of depth left at the rim adds up over a wide triangle.
    volume += area * (storedDepth(a) + storedDepth(b) + storedDepth(c)) / 3;
    const i = index(a), j = index(b), k = index(c);
    if (i !== j && j !== k && i !== k) faces.push({ a: i, b: j, c: k });
  }
  for (const f of s.faces) {
    const tri = [vertex(original, f.a), vertex(original, f.b), vertex(original, f.c)] as const;
    // An edge a few ulps outside the plan box may still contain a corner.
    // Both neighbouring faces must see it, including the exterior one.
    if (tri.every(p => p.x > w + snap) || tri.every(p => p.x < -w - snap) ||
        tri.every(p => p.y > l + snap) || tri.every(p => p.y < -l - snap)) {
      faces.push(f);
      continue;
    }
    splitBucketFace(...tri, cuts, emit, eps);
  }
  const expected = 4 * w * l;
  // The rim is as loose as the points on it. The mesh check finds any opening.
  const slack = expected * 1e-8 + 4 * (w + l) * eps;
  if (Math.abs(covered - expected) > slack || Math.abs(volume * 3 - expected * b.depthMm) > slack * b.depthMm) {
    refuse("outside_host", "Place the entire bucket on continuous ground without holes or overlapping triangles.");
  }
  const interior = { halfWidth: w - eps, halfLength: l - eps };
  if (!intactBucketMesh(s.faces, faces, saved, interior)) {
    refuse("invalid_value", intactBucketMesh(s.faces, s.faces, saved, interior)
      ? "The cut would break the ground mesh. Move the bucket and preview again."
      : "This ground already has triangles that overlap or have no area. Rebuild the surface before digging.");
  }
  // Use the analytic integral after verifying the clipped pyramid, to keep
  // small summation errors from adding a truck at an integer load boundary.
  return { points, faces, bankM3: expected * b.depthMm / 3e9 };
}

/**
 * The first pipe, pipe fitting or part that takes a pipe (a manhole, inlet or
 * valve) the bite could touch, seen from above. Depth is not compared, so a
 * pipe well below still stops the bite. Concrete and clay sizes are the inside
 * of the pipe, so without an outer diameter a pipe counts as twice as wide.
 */
function pipeAt(model: ModelState, b: Bite) {
  // Does the line from p to q pass within `reach` of the footprint? Clip it to
  // the footprint grown by that much on every side.
  function near(p: Vec2, q: Vec2, reach: number) {
    let enter = 0, leave = 1;
    for (const [at, run, half] of [
      [p.x - b.eastMm, q.x - p.x, b.widthMm / 2 + reach], [p.y - b.northMm, q.y - p.y, b.lengthMm / 2 + reach],
    ] as const) {
      if (run === 0 && Math.abs(at) > half) return false;
      if (run === 0) continue;
      const u = (-half - at) / run, v = (half - at) / run;
      enter = Math.max(enter, Math.min(u, v));
      leave = Math.min(leave, Math.max(u, v));
    }
    return enter <= leave;
  }
  function reachOf(size: RunSize, insulation: RunInsulation | undefined, outer?: unknown) {
    const skin = runOuterSize(size, insulation);
    const across = skin.shape === "round" ? skin.diameter : skin.shape === "pipe" ? skin.nominalMm
      : skin.shape === "conduit" ? skin.tradeSizeMm : Math.max(skin.width, skin.height);
    const stated = typeof outer === "number" ? outer + 2 * (insulation?.thicknessMm ?? 0) : 0;
    return stated >= across ? stated / 2 : across;
  }
  for (const run of elementsOfKind(model.elements, "run_segment")) {
    if (run.domain !== "pipe" || !isLiveElement(run)) continue;
    if (near(run.start, run.end, reachOf(run.size, run.insulation, run.values?.[OUTER_DIAMETER_KEY]))) return { id: run.id, name: "pipe" };
  }
  for (const fitting of elementsOfKind(model.elements, "run_fitting")) {
    if (fitting.domain !== "pipe" || !isLiveElement(fitting)) continue;
    if (fitting.ports.some(port => near(fitting.position, port.position, reachOf(port.size, fitting.insulation)))) return { id: fitting.id, name: "pipe fitting" };
  }
  for (const part of elementsOfKind(model.elements, "part")) {
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type" || part.planned !== undefined || !isLiveElement(part)) continue;
    if (!type.definition.connectors.some(c => c.domain === "pipe")) continue;
    const { position } = part;
    const reach = Math.max(...partFootprint(type, part).map(p => Math.hypot(p.x - position.x, p.y - position.y)));
    if (near(position, position, Number.isFinite(reach) ? reach : 0)) return { id: part.id, name: "part" };
  }
  return null;
}

function cutPhase(reader: TrackedReader, ground: BimElement, requested?: string) {
  const org = organizationOf(reader.model);
  // The command runs again when someone else saved first. Without a phase of its
  // own, their change of the active phase would quietly move this bite.
  if (requested === undefined) {
    reader.find(asElementId(ORGANIZATION_SETTINGS_ID));
    if (org.activePhaseId !== DEFAULT_PHASE_ID) {
      refuse("invalid_value", "Choose the model phase with phaseId and preview the cut again.", [ground.id]);
    }
  }
  const phaseId = requested ?? DEFAULT_PHASE_ID;
  const at = org.phaseIndex.get(phaseId);
  if (at === undefined) refuse("invalid_value", "Choose a model phase that still exists.", [ground.id]);
  // Built-in phases may not have stored records. Track each stored phase that
  // decides whether the ground exists during this cut.
  for (const id of [phaseId, ground.phaseCreated, ground.phaseDemolished]) {
    if (id !== undefined) reader.find(asElementId(id));
  }
  const status = phaseStatusAt(org, ground, at);
  if (status === "future" || status === "gone" || status === "demolished") {
    refuse("invalid_value", "This ground is unavailable in the selected phase. Choose a phase when it exists.", [ground.id]);
  }
  return phaseId;
}

export const BUCKET_CUT_COMMAND: PackCommandDef = {
  type: "civil.bucket_cut", schema: bucketCutSchema,
  execute(model, command) {
    return guard(() => {
      const parsed = bucketCutSchema.safeParse(command);
      if (!parsed.success) refuse("invalid_value", "Check the bite's size, label and phase, and the haul figures.");
      const b = parsed.data, reader = new TrackedReader(model), id = asElementId(b.surfaceId);
      const stored = reader.get(id);
      if (!isLiveElement(stored)) refuse("invalid_value", "This ground was removed. Select a live proposed surface.", [id]);
      const decoded = decodeGradingRecord(stored);
      if (!decoded.ok) refuse("invalid_value", decoded.reason, [id]);
      if (stored.version !== b.expectedVersion) refuse("invalid_value", "Ground changed. Read the latest surface before digging again.", [id]);
      if (decoded.surface.role !== "proposed") refuse("invalid_value", "Dig a proposed surface so the survey stays intact.", [id]);
      const phaseId = cutPhase(reader, stored, b.phaseId);
      const pipe = pipeAt(model, b);
      if (pipe) refuse("invalid_value", `Stop. The bucket is over or beside ${pipe.name} ${pipe.id}. Depth is not compared. Move the bucket.`, [pipe.id]);
      const prior = bucketReceipts(stored);
      if (!prior) refuse("invalid_value", "The bites saved on this surface can't be read. Restore the surface before digging further.", [id]);
      if (prior.length >= 2000) refuse("invalid_value", "This surface already holds 2,000 bites.", [id]);
      const { points, faces, bankM3 } = excavate(decoded.surface, b);
      if (faces.length > MAX_TIN_FACES) refuse("invalid_value", `This bite would leave ${faces.length} triangles in ${decoded.surface.name}. Keep each surface to ${MAX_TIN_FACES}.`, [id]);
      const h = b.haul, massKg = bankM3 * h.bankKgPerM3;
      const loads = (factor: number) => haulTrips(bankM3 * factor, massKg, h.bodyM3, h.payloadKg);
      const row = receipt.safeParse({ label: b.label, phaseId, bankM3, massKg, haul: h, looseLowM3: bankM3 * h.swellLow,
        looseHighM3: bankM3 * h.swellHigh, loadsLow: loads(h.swellLow), loadsHigh: loads(h.swellHigh) });
      if (!row.success) refuse("invalid_value", "Check truck capacity and density.");
      const working = draftElements(model.elements);
      const changed = Object.assign({}, stored, { points, faces, bucketReceipts: [...prior, row.data] });
      if (!decodeGradingRecord(changed).ok) refuse("invalid_value", "The cut would damage the surface. Move the bucket.");
      working[id] = changed;
      const { loadsLow, loadsHigh } = row.data;
      const trucks = loadsLow === loadsHigh ? loadsLow : `${loadsLow} to ${loadsHigh}`;
      const unit = unitSystemOf(model) === "metric" ? "m3" : "yd3";
      const inPlace = Number(to(qty("volume", bankM3, "m3"), unit).toPrecision(4));
      return finish(reader, working, [id], [], () => [], {
        summary: [`Cut ${inPlace} ${unit.replace("3", "³")} in place from ${decoded.surface.name} for ${b.label}: ${trucks} ${trucks === 1 ? "load" : "loads"}.`],
      });
    });
  },
};
