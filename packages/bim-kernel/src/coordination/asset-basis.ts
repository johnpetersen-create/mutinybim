// SPDX-License-Identifier: Apache-2.0
import { convert, formatMeasure, measure, PROFILE_METRIC_MM } from "@permitzip/bim-units";
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { CONTENT_DIGEST_RE } from "../graph/document-evidence";
import { aabbOf } from "../math/point-bounds";
import {
  assetEnvelopeHeight, assetEnvelopeSection, assetEnvelopeWallSection, generateAssetEnvelope, generateAssetEnvelopeWall, planeCover,
  type AssetEnvelopeBody, type GeneratedAssetEnvelope, type GeneratedAssetEnvelopeWall,
} from "./asset-envelope";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const name = z.string().trim().min(1).max(64).refine((value) => [...value].every((c) => c.charCodeAt(0) >= 32), "Labels cannot contain control characters.");
const amount = z.number().finite().min(-10_000_000_000).max(10_000_000_000);
const point = z.object({ x: amount, y: amount, z: amount }).strict();
const hash = z.string().regex(CONTENT_DIGEST_RE);
const axis = z.object({ id, label: name, at: amount }).strict();
const grid = z.object({ x: z.array(axis).min(2).max(80), y: z.array(axis).min(2).max(80) }).strict();
const node = z.object({ x: id, y: id, height: amount }).strict();
const reference = z.discriminatedUnion("state", [
  z.object({ state: z.literal("specified"), basis: hash }).strict(),
  z.object({ state: z.literal("provisional"), why: name }).strict(),
]);
const zone = z.object({
  id, label: name, x0: id, x1: id, y0: id, y1: id,
  floor: amount, top: amount, reference,
}).strict();
const member = z.object({ id, label: name, a: node, b: node, reference,
  section: z.object({ width: amount.positive(), depth: amount.positive() }).strict().optional(),
}).strict();
const datum = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("local") }).strict(),
  z.object({ mode: z.literal("registered"), originMm: point, rotationDeg: z.number().finite().min(-360).max(360),
    toleranceMm: z.number().positive().max(1000), sourceDigest: hash,
    controls: z.array(z.object({ id, local: point, sharedMm: point }).strict()).min(3).max(30),
  }).strict(),
]);
const corner = z.object({ x: id, y: id }).strict();
const outline = z.array(corner).min(3).max(64);
const envelope = { id, label: name, outline, reference, thickness: amount.positive() };
const grade = z.object({ axis: z.enum(["x", "y"]), toward: z.enum(["positive", "negative"]), rise: z.number().finite().positive().max(10) }).strict();
const envelopes = z.array(z.discriminatedUnion("surface", [
  z.object({ ...envelope, surface: z.literal("floor"), top: amount }).strict(),
  z.object({ ...envelope, surface: z.literal("flat_cover"), underside: amount }).strict(),
  z.object({ ...envelope, surface: z.literal("shed_cover"), underside: amount, grade }).strict(),
  // Several roof planes, such as a gable or hip: convex planes that tile `outline`, each flat or graded from the same underside.
  z.object({ ...envelope, surface: z.literal("multi_plane_cover"), underside: amount,
    planes: z.array(z.object({ id, outline, grade: grade.optional() }).strict()).min(2).max(24) }).strict(),
])).max(40);
const wallEdge = z.union([z.number().int().min(0), z.object({ from: corner, to: corner }).strict()]);
const wallBase = z.union([amount, z.object({ envelope: id, offset: amount.optional() }).strict()]);
const wallTop = z.union([amount, z.object({ cover: id, offset: amount.optional() }).strict()]);
const wallTag = z.string().trim().min(1).max(64).refine((value) => [...value].every((c) => c.charCodeAt(0) >= 32), "Identifiers cannot contain control characters.");
const envelopeWalls = z.array(z.object({
  id, label: name, envelope: id,
  edges: z.union([z.literal("all"), z.array(wallEdge).min(1).max(64)]).optional(),
  thickness: amount.positive(),
  base: wallBase.optional(),
  height: amount.positive().optional(),
  top: wallTop.optional(),
  typeId: wallTag.optional(),
  material: wallTag.optional(),
  reference,
}).strict()).max(80);
const basisSchema = z.object({
  assetId: id, revision: id, name, unit: z.enum(["mm", "m", "in", "ft"]),
  datum, grid, zones: z.array(zone).min(1).max(200), members: z.array(member).max(800),
  /** Floors and flat, shed or multi-plane covers outlined by grid-station corners. Optional; a basis without it is unchanged. */
  envelopes: envelopes.optional(),
  /** Perimeter or selected edge walls along declared envelope outlines. Optional; a basis without it is unchanged. */
  envelopeWalls: envelopeWalls.optional(),
  sections: z.array(z.object({ id, axis: z.enum(["x", "y"]), station: id }).strict()).max(24),
}).strict();

export type AssetDesignBasis = z.input<typeof basisSchema>;
export type AssetBasisPoint = z.output<typeof point>;

const rounded = (n: number) => Number(n.toFixed(7));
const within = (value: number, min: number, max: number) => value >= min && value <= max;
const pointMm = (p: AssetBasisPoint, unit: AssetDesignBasis["unit"]): AssetBasisPoint => ({
  x: rounded(convert(p.x, unit, "mm")), y: rounded(convert(p.y, unit, "mm")), z: rounded(convert(p.z, unit, "mm")),
});

/** A closed rectangular sweep about its defined 3D axis; dimensions are normal to the axis. */
function rectangularSweep(a: AssetBasisPoint, b: AssetBasisPoint, runMm: number, section: { widthMm: number; depthMm: number }) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const horizontal = runMm === 0 ? 0 : Math.hypot(dx, dy), lengthMm = Math.hypot(dx, dy, dz);
  const w = horizontal === 0 ? { x: 1, y: 0, z: 0 } : { x: -dy / horizontal, y: dx / horizontal, z: 0 };
  const d = { x: -dz * w.y / lengthMm, y: dz * w.x / lengthMm, z: (dx * w.y - dy * w.x) / lengthMm };
  const corners = (p: AssetBasisPoint) => ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([u, v]) => {
    const across = u * section.widthMm / 2, deep = v * section.depthMm / 2;
    return { x: rounded(p.x + across * w.x + deep * d.x), y: rounded(p.y + across * w.y + deep * d.y), z: rounded(p.z + across * w.z + deep * d.z) };
  });
  return { lengthMm: rounded(lengthMm), verticesMm: [...corners(a), ...corners(b)], triangles: [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
  ] };
}

function unique<T extends { readonly id: string }>(members: readonly T[], label: string) {
  const found = new Map<string, T>();
  for (const value of members) {
    if (found.has(value.id)) throw new Error(`The design basis repeats ${label} ${value.id}.`);
    found.set(value.id, value);
  }
  return found;
}

function ordered(lines: z.output<typeof axis>[], label: string, unit: AssetDesignBasis["unit"]) {
  unique(lines, label);
  const inMm = lines.map((line) => ({ ...line, atMm: rounded(convert(line.at, unit, "mm")) }));
  if (inMm.some((line, i) => {
    const before = inMm[i - 1];
    return before !== undefined && line.atMm <= before.atMm;
  })) throw new Error(`The ${label} stations must be distinct and increase in declared order.`);
  return inMm;
}

function frameOf(basis: z.output<typeof basisSchema>) {
  const d = basis.datum;
  if (d.mode === "local") return { mode: d.mode, registered: false as const, controls: [] as readonly never[] };
  unique(d.controls, "control point");
  const [first, ...others] = d.controls;
  if (!first) throw new Error("Provide independent, non-collinear registered control points.");
  const origin = pointMm(first.local, basis.unit);
  const offsets = others.map((control) => {
    const p = pointMm(control.local, basis.unit);
    return { x: p.x - origin.x, y: p.y - origin.y };
  });
  if (!offsets.some((a) => offsets.some((b) => Math.abs(a.x * b.y - a.y * b.x) > Math.max(0.01, d.toleranceMm ** 2)))) {
    throw new Error("Provide independent, non-collinear registered control points.");
  }
  const angle = d.rotationDeg * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  const controls = d.controls.map((control) => {
    const p = pointMm(control.local, basis.unit);
    const actualSharedMm = {
      x: rounded(d.originMm.x + cos * p.x - sin * p.y),
      y: rounded(d.originMm.y + sin * p.x + cos * p.y),
      z: rounded(d.originMm.z + p.z),
    };
    const residualMm = Math.hypot(actualSharedMm.x - control.sharedMm.x, actualSharedMm.y - control.sharedMm.y, actualSharedMm.z - control.sharedMm.z);
    if (residualMm > d.toleranceMm) {
      const displayed = formatMeasure(measure("length", residualMm, "mm"), PROFILE_METRIC_MM,
        { unit: basis.unit, precision: { kind: "decimals", digits: 9 }, trimZeros: true });
      throw new Error(`Registered control ${control.id} differs by ${displayed}. Review the datum before generating geometry.`);
    }
    return { id: control.id, actualSharedMm, expectedSharedMm: control.sharedMm, residualMm: rounded(residualMm) };
  });
  return { mode: d.mode, registered: true as const, sourceDigest: d.sourceDigest,
    originMm: d.originMm, rotationDeg: d.rotationDeg, toleranceMm: d.toleranceMm, controls };
}

/**
 * Generate a model-space candidate from one explicit, asset-neutral grid and vertical basis.
 * The same identifiers remain stable across revisions. Registered controls reject a bad
 * transform before geometry is returned. Neither real member sections nor strength are inferred.
 */
export function generateAssetBasis(input: unknown) {
  const basis = basisSchema.parse(input);
  unique(basis.zones, "zone"); unique(basis.members, "member"); unique(basis.sections, "section");
  unique(basis.envelopes ?? [], "envelope"); unique(basis.envelopeWalls ?? [], "envelope wall");
  const frame = frameOf(basis), key = basis.assetId;
  const mm = (value: number) => rounded(convert(value, basis.unit, "mm"));
  const p = (x: number, y: number, z = 0): AssetBasisPoint => ({ x, y, z });
  const axes = { x: ordered(basis.grid.x, "x-axis", basis.unit), y: ordered(basis.grid.y, "y-axis", basis.unit) };
  const stations = {
    x: new Map(axes.x.map((line, index) => [line.id, { ...line, index }])),
    y: new Map(axes.y.map((line, index) => [line.id, { ...line, index }])),
  };
  const lookup = (axis: "x" | "y", name: string) => {
    const stored = stations[axis].get(name);
    if (!stored) throw new Error(`Unrecognized ${axis} station ${name} in the design basis.`);
    return stored;
  };
  const [west] = axes.x, [south] = axes.y, east = axes.x.at(-1), north = axes.y.at(-1);
  if (!west || !south || !east || !north) throw new Error("The design basis needs stations on both grid axes.");
  const planBounds = { min: p(west.atMm, south.atMm), max: p(east.atMm, north.atMm) };
  const grids = [
    ...axes.x.map((line) => ({ id: `${key}-axis-x-${line.id}`, axis: "x" as const, label: line.label, a: p(line.atMm, planBounds.min.y), b: p(line.atMm, planBounds.max.y) })),
    ...axes.y.map((line) => ({ id: `${key}-axis-y-${line.id}`, axis: "y" as const, label: line.label, a: p(planBounds.min.x, line.atMm), b: p(planBounds.max.x, line.atMm) })),
  ];
  const placedZones = basis.zones.map((item) => {
    const x0 = lookup("x", item.x0), y0 = lookup("y", item.y0);
    const min = p(x0.atMm, y0.atMm, mm(item.floor));
    const x1 = lookup("x", item.x1), y1 = lookup("y", item.y1);
    const max = p(x1.atMm, y1.atMm, mm(item.top));
    if (!(min.x < max.x && min.y < max.y && min.z < max.z)) throw new Error(`Zone ${item.id} needs positive width, length and height.`);
    const zone = { id: `${key}-zone-${item.id}`, label: item.label, min, max, reference: item.reference,
      footprint: [p(min.x, min.y, min.z), p(max.x, min.y, min.z), p(max.x, max.y, min.z), p(min.x, max.y, min.z)] };
    return { zone, x0: x0.index, x1: x1.index, y0: y0.index, y1: y1.index };
  });
  const zones = placedZones.map(({ zone }) => zone);
  // Zone edges lie on grid lines. Sweep upwards, tracking the last volume above each
  // occupied cell (at most 79 by 79). Half-open ranges allow shared faces and edges.
  const tops = new Map<number, (typeof zones)[number]>();
  for (const { zone: current, x0, x1, y0, y1 } of [...placedZones].sort((a, b) => a.zone.min.z - b.zone.min.z)) {
    for (let x = x0; x < x1; x++) {
      for (let y = y0; y < y1; y++) {
        const cell = x * axes.y.length + y;
        const previous = tops.get(cell);
        if (previous && previous.max.z > current.min.z) {
          throw new Error(`The extents of zones ${previous.label} and ${current.label} overlap in three dimensions.`);
        }
        tops.set(cell, current);
      }
    }
  }
  const members = basis.members.map((item) => {
    const a = p(lookup("x", item.a.x).atMm, lookup("y", item.a.y).atMm, mm(item.a.height));
    const b = p(lookup("x", item.b.x).atMm, lookup("y", item.b.y).atMm, mm(item.b.height));
    const runMm = rounded(Math.hypot(b.x - a.x, b.y - a.y)), riseMm = rounded(b.z - a.z);
    if (runMm === 0 && riseMm === 0) throw new Error(`Member ${item.id} has no length.`);
    const section = item.section ? { widthMm: mm(item.section.width), depthMm: mm(item.section.depth) } : null;
    if (section && (section.widthMm <= 0 || section.depthMm <= 0)) throw new Error(`Member ${item.id} has a section too small to represent in the design basis.`);
    const geometry = section && item.reference.state === "specified" ? rectangularSweep(a, b, runMm, section) : null;
    return { id: `${key}-member-${item.id}`, label: item.label, a, b, runMm, riseMm,
      slope: runMm === 0 ? null : riseMm / runMm, section,
      reference: item.reference, geometry, body: geometry ? "specified" as const : "reference-line-only" as const };
  });
  const envelopeRows = (basis.envelopes ?? []).map((row) => generateAssetEnvelope(key, row, (axis, name) => lookup(axis, name).atMm, mm));
  const envelopesByRawId = new Map<string, GeneratedAssetEnvelope>();
  for (const [index, row] of (basis.envelopes ?? []).entries()) {
    const generated = envelopeRows[index];
    if (generated) envelopesByRawId.set(row.id, generated);
  }
  const wallRows: GeneratedAssetEnvelopeWall[] = (basis.envelopeWalls ?? []).map((row) =>
    generateAssetEnvelopeWall(key, row, envelopesByRawId, (axis, name) => lookup(axis, name).atMm, mm)
  );
  function* corners(body: AssetEnvelopeBody, outline: GeneratedAssetEnvelope["outlineMm"]) {
    for (const corner of outline) {
      const height = assetEnvelopeHeight(body, corner);
      yield p(corner.x, corner.y, height.bottomMm);
      yield p(corner.x, corner.y, height.topMm);
    }
  }
  function* extents() {
    for (const zone of zones) {
      yield zone.min;
      yield zone.max;
    }
    for (const member of members) {
      if (member.geometry) yield* member.geometry.verticesMm;
      else {
        yield member.a;
        yield member.b;
      }
    }
    for (const { body, outlineMm } of envelopeRows) {
      if (!body) continue;
      if (body.kind === "planes") {
        // Include ridge ends at each plane's own grade, even inside the join tolerance.
        for (const plane of body.planes) yield* corners(planeCover(body, plane), plane.outlineMm);
      } else yield* corners(body, outlineMm);
    }
    for (const { body } of wallRows) {
      if (!body) continue;
      const half = body.thicknessMm / 2;
      for (const seg of body.segments) {
        const dx = seg.endMm.x - seg.startMm.x, dy = seg.endMm.y - seg.startMm.y;
        const nx = -dy / seg.lengthMm, ny = dx / seg.lengthMm;
        for (const st of seg.profileMm) {
          const t = st.alongMm / seg.lengthMm;
          const cx = seg.startMm.x + dx * t, cy = seg.startMm.y + dy * t;
          for (const side of [-1, 1] as const) {
            const wx = rounded(cx + side * half * nx), wy = rounded(cy + side * half * ny);
            yield p(wx, wy, st.baseMm);
            yield p(wx, wy, st.topMm);
          }
        }
      }
    }
  }
  const { min, max } = aabbOf(extents());
  // The grid limits the plan, but its station markers at z=0 do not extend the body.
  const bounds = {
    min: p(Math.min(planBounds.min.x, min.x), Math.min(planBounds.min.y, min.y), min.z),
    max: p(Math.max(planBounds.max.x, max.x), Math.max(planBounds.max.y, max.y), max.z),
  };
  const sections = basis.sections.map((cut) => {
    const { atMm } = lookup(cut.axis, cut.station), along = cut.axis === "x" ? "y" : "x";
    return {
      id: `${key}-section-${cut.id}`, axis: cut.axis, atMm,
      // Only a basis with envelopes or envelope walls carries their cuts, so an earlier basis keeps its proof.
      ...(basis.envelopes ? { envelopeCuts: envelopeRows.flatMap((row) => assetEnvelopeSection(row, cut.axis, atMm)) } : {}),
      ...(basis.envelopeWalls ? { envelopeWallCuts: wallRows.flatMap((row) => assetEnvelopeWallSection(row, cut.axis, atMm)) } : {}),
      outlines: zones.filter((zone) => within(atMm, zone.min[cut.axis], zone.max[cut.axis])).map((zone) => ({
        zoneId: zone.id, leftMm: zone.min[along], rightMm: zone.max[along], floorMm: zone.min.z, topMm: zone.max.z,
      })),
      intersections: members.flatMap((line) => {
        const x0 = line.a[cut.axis], x1 = line.b[cut.axis];
        if (!within(atMm, Math.min(x0, x1), Math.max(x0, x1))) return [];
        if (x0 === x1) return [{ memberId: line.id, points: [{ alongMm: line.a[along], elevationMm: line.a.z }, { alongMm: line.b[along], elevationMm: line.b.z }] }];
        const t = (atMm - x0) / (x1 - x0);
        return [{ memberId: line.id, points: [{
          alongMm: rounded(line.a[along] + t * (line.b[along] - line.a[along])), elevationMm: rounded(line.a.z + t * (line.b.z - line.a.z)),
        }] }];
      }),
    };
  });
  const body = { schema: "reusable-asset-basis/v1" as const, key, revision: basis.revision, name: basis.name,
    basisSha256: payloadDigest(canonicalBytes(basis)), sourceUnit: basis.unit, modelUnit: "mm" as const, frame, planBounds, bounds, grids, zones, members, sections,
    ...(basis.envelopes ? { envelopes: envelopeRows } : {}),
    ...(basis.envelopeWalls ? { envelopeWalls: wallRows } : {}),
    provisional: [...zones, ...members, ...envelopeRows, ...wallRows].filter((item) => item.reference.state === "provisional").map(({ id, reference }) => ({ id, reference })),
    missingMemberSectionIds: members.filter((item) => item.section === null).map((item) => item.id),
  };
  return { ...body, sha256: payloadDigest(canonicalBytes(body)) };
}

export type GeneratedAssetBasis = ReturnType<typeof generateAssetBasis>;

/** Which stable objects changed; a coordinate frame change is independent of local geometry. */
export function compareAssetBases(previous: AssetDesignBasis, revised: AssetDesignBasis) {
  return compareGeneratedAssetBases(generateAssetBasis(previous), generateAssetBasis(revised));
}

/** Compare the exact proofs already used to plan a native revision. */
export function compareGeneratedAssetBases(before: GeneratedAssetBasis, after: GeneratedAssetBasis) {
  if (before.key !== after.key) throw new Error("To compare revisions, both design bases must identify the same asset.");
  if (before.revision === after.revision && before.basisSha256 !== after.basisSha256) throw new Error("Changed inputs need a distinct revision ID.");
  const objects = (basis: GeneratedAssetBasis) => new Map([
    ...basis.grids, ...basis.zones, ...basis.members, ...basis.sections, ...(basis.envelopes ?? []), ...(basis.envelopeWalls ?? []),
  ].map((row) => [row.id, payloadDigest(canonicalBytes(row))]));
  const old = objects(before), next = objects(after);
  return { previous: before.sha256, revised: after.sha256,
    frameChanged: payloadDigest(canonicalBytes(before.frame)) !== payloadDigest(canonicalBytes(after.frame)),
    added: [...next.keys()].filter((id) => !old.has(id)).sort(),
    removed: [...old.keys()].filter((id) => !next.has(id)).sort(),
    changed: [...next.keys()].filter((id) => old.has(id) && next.get(id) !== old.get(id)).sort(),
    unchanged: [...next.keys()].filter((id) => next.get(id) === old.get(id)).sort(),
  };
}
