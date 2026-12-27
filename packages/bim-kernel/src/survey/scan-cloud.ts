/**
 * A linked point cloud (issue #2272, first slice): a survey scan a host links as a reference, read on the host into a
 * bounded, decimated sample in model millimetres. The points never enter the model: a host keeps the file (named by
 * its content digest) and hands a script's run the sample, the way it hands a linked IFC model's index.
 *
 * What it trusts: nothing it would have to guess. A LAS file's coordinates are numbers in whatever unit its coordinate
 * system uses, and a file need not say which, so the person linking it states the unit and how the file sits in the
 * model (`ScanBasis`). Any coordinate system the file carries is cited (which records, and the WKT text if there is
 * one), never read for a unit, datum or transformation. A link without a stated unit is refused.
 *
 * Read here: uncompressed LAS 1.2–1.4, point formats 0–10, at most 10 million points and 250 MB. LAZ and E57 are not
 * read; a host converts them outside and links the uncompressed copy.
 */

export const SCAN_LIMITS = {
  /** The most bytes a linked file may have. */
  bytes: 250_000_000,
  /** The most points a linked file may hold. */
  points: 10_000_000,
  /** The most points a run's sample holds: the voxel grows until the sample fits. */
  samplePoints: 60_000,
  /** The finest sample spacing, mm. */
  minVoxelMm: 5,
  /** Model coordinates further than this from the origin (100 km) are refused: state a translation that brings the scan near the model. */
  extentMm: 100_000_000,
} as const;

/** The linear unit a scan's coordinates are in, as the person linking it states it. */
export type ScanUnit = "m" | "mm" | "ft" | "us_ft";
export const SCAN_UNITS: readonly ScanUnit[] = ["m", "mm", "ft", "us_ft"];
const MM_PER_UNIT: Readonly<Record<ScanUnit, number>> = { m: 1000, mm: 1, ft: 304.8, us_ft: 1_200_000 / 3937 };

/**
 * How the file sits in the model, as the person linking it states it: model = turn(file × unit, rotationDeg about the
 * origin) + translation. `file_origin` is no turn and no translation (the file's origin is the model's).
 */
export type ScanBasis =
  | { readonly kind: "file_origin" }
  | { readonly kind: "stated"; readonly translationMm: { readonly x: number; readonly y: number; readonly z: number }; readonly rotationDeg: number };

/** A point cloud a host links to a model: the file by digest, and what the person stated about it. */
export interface ScanLink {
  /** The link's id, as a script names it (`reads.pointClouds`). */
  readonly id: string;
  readonly label: string;
  /** The file's content digest (`sha384:<hex>`). A host checks the bytes against it before reading. */
  readonly digest: string;
  readonly format: "las";
  readonly units: ScanUnit;
  readonly basis: ScanBasis;
  /** Says the cloud is made up (a demo), so nothing reads it as a survey of a real building. */
  readonly synthetic?: boolean;
}

/** Coordinate system records the file carries: cited, never interpreted. */
export interface ScanCrsCitation {
  /** LASF_Projection records found: 2112 is WKT, 34735 GeoKeys, 34736 and 34737 their values, 2111 WKT math. */
  readonly records: readonly { readonly where: "vlr" | "evlr"; readonly recordId: number; readonly bytes: number }[];
  /** The WKT text as written (first 400 characters), or null. Shown to the person; nothing reads a unit or datum from it. */
  readonly wkt: string | null;
  readonly interpreted: false;
}

/** A linked cloud as a run reads it: what the file says, what the person stated, and a bounded sample in model mm. */
export interface ScanCloud {
  readonly linkId: string;
  readonly label: string;
  readonly digest: string;
  readonly format: "las";
  readonly version: string;
  readonly pointFormat: number;
  readonly units: ScanUnit;
  readonly basis: ScanBasis;
  readonly synthetic: boolean;
  readonly crs: ScanCrsCitation;
  /** Points in the file. */
  readonly pointCount: number;
  /** The file header's box, in the file's own unit and frame. */
  readonly headerBounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  /** Sample spacing: one point kept per cube of this size, mm. */
  readonly voxelMm: number;
  /** The sample's box in model mm. */
  readonly boundsMm: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  /** The sample, x y z in model mm, three numbers a point. */
  readonly points: readonly number[];
}

const MIN_RECORD = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67];

/** Why a link can't be read, in words for the person. */
export class ScanReadError extends Error {
  override readonly name = "ScanReadError";
}

/** Checks a link's stated fields; returns the problem in words, or null. */
export function scanLinkProblem(link: ScanLink): string | null {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(link.id)) return "A point cloud link id is 1 to 64 lowercase letters, digits, dots, dashes or underscores.";
  if (!/^sha384:[0-9a-f]{96}$/.test(link.digest)) return `Point cloud ${link.id}: give the file's digest as sha384:<96 hex digits>.`;
  if (link.format !== "las") return `Point cloud ${link.id}: only uncompressed LAS is read. Convert LAZ or E57 outside MutinyBIM and link the LAS copy.`;
  if (!SCAN_UNITS.includes(link.units)) return `Point cloud ${link.id}: state the unit its coordinates are in (m, mm, ft or us_ft). It is never guessed from the file.`;
  const b = link.basis;
  if (!b || (b.kind !== "file_origin" && b.kind !== "stated")) return `Point cloud ${link.id}: state how it sits in the model: file_origin, or a translation and rotation.`;
  if (b.kind === "stated") {
    const t = b.translationMm;
    if (!t || ![t.x, t.y, t.z, b.rotationDeg].every((n) => typeof n === "number" && Number.isFinite(n))) return `Point cloud ${link.id}: the stated translation and rotation must be finite numbers.`;
  }
  return null;
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/**
 * Reads a linked LAS file into a bounded sample in model mm. The caller checked the bytes against `link.digest`.
 * Throws `ScanReadError` with the reason in words.
 */
export function readScanCloud(bytes: Uint8Array, link: ScanLink, limits: { readonly samplePoints?: number; readonly voxelMm?: number } = {}): ScanCloud {
  const problem = scanLinkProblem(link);
  if (problem) throw new ScanReadError(problem);
  if (bytes.byteLength > SCAN_LIMITS.bytes) throw new ScanReadError(`Point cloud ${link.id} is over 250 MB. Thin it outside MutinyBIM and link the smaller copy.`);
  if (bytes.byteLength < 227 || String.fromCharCode((bytes[0] ?? 0), (bytes[1] ?? 0), (bytes[2] ?? 0), (bytes[3] ?? 0)) !== "LASF") throw new ScanReadError(`Point cloud ${link.id} is not a LAS file.`);
  const h = view(bytes);
  const minor = h.getUint8(25);
  const size = h.getUint16(94, true);
  const dataAt = h.getUint32(96, true);
  const vlrs = h.getUint32(100, true);
  const minHeader = minor === 2 ? 227 : minor === 3 ? 235 : minor === 4 ? 375 : 0;
  if (h.getUint8(24) !== 1 || !minHeader) throw new ScanReadError(`Point cloud ${link.id}: only uncompressed LAS 1.2 to 1.4 is read.`);
  if (size < minHeader || size > 4096 || dataAt < size || dataAt > bytes.byteLength || vlrs > 1024 || vlrs * 54 > dataAt - size) {
    throw new ScanReadError(`Point cloud ${link.id}: the LAS header, point offset or record count is out of bounds.`);
  }
  const rawFormat = h.getUint8(104);
  const wktFlag = (h.getUint16(6, true) & 16) !== 0;
  if (rawFormat & 0x80) throw new ScanReadError(`Point cloud ${link.id} is compressed (LAZ). Convert it to uncompressed LAS outside MutinyBIM and link that copy.`);
  const length = h.getUint16(105, true);
  const legacy = h.getUint32(107, true);
  const minimum = MIN_RECORD[rawFormat];
  if (!minimum || rawFormat > (minor === 2 ? 3 : minor === 3 ? 5 : 10) || length < minimum || length > 4096) {
    throw new ScanReadError(`Point cloud ${link.id}: LAS point format ${rawFormat} with ${length}-byte records is not read.`);
  }
  if (rawFormat >= 6 && !wktFlag) throw new ScanReadError(`Point cloud ${link.id}: LAS point formats 6 to 10 must set the WKT flag.`);
  const extCount = minor === 4 ? Number(h.getBigUint64(247, true)) : 0;
  if (minor === 4 && ((rawFormat >= 6 && legacy !== 0) || (extCount !== 0 && legacy !== 0 && extCount !== legacy))) {
    throw new ScanReadError(`Point cloud ${link.id}: the file's two point counts disagree.`);
  }
  const pointCount = extCount || legacy;
  if (pointCount < 1 || pointCount > SCAN_LIMITS.points) throw new ScanReadError(`Point cloud ${link.id}: link a file with 1 to 10,000,000 points.`);
  if (dataAt + pointCount * length > bytes.byteLength) throw new ScanReadError(`Point cloud ${link.id} ends before its last point.`);
  const scale = [131, 139, 147].map((at) => h.getFloat64(at, true));
  const offset = [155, 163, 171].map((at) => h.getFloat64(at, true));
  const headerMax = [179, 195, 211].map((at) => h.getFloat64(at, true)) as [number, number, number];
  const headerMin = [187, 203, 219].map((at) => h.getFloat64(at, true)) as [number, number, number];
  if (scale.some((s) => !Number.isFinite(s) || s <= 0) || [...offset, ...headerMin, ...headerMax].some((v) => !Number.isFinite(v)) || headerMin.some((min, axis) => min > (headerMax[axis] ?? 0))) {
    throw new ScanReadError(`Point cloud ${link.id}: the LAS scale, offset or header box is invalid.`);
  }

  // Coordinate system records: cited, never interpreted.
  const records: { where: "vlr" | "evlr"; recordId: number; bytes: number }[] = [];
  let wkt: string | null = null;
  const metadata = (count: number, where: "vlr" | "evlr", from: number, end: number) => {
    let at = from;
    const headerBytes = where === "vlr" ? 54 : 60;
    for (let i = 0; i < count; i++) {
      if (at + headerBytes > end) throw new ScanReadError(`Point cloud ${link.id}: a LAS metadata record runs past its bounds.`);
      const user = new TextDecoder().decode(bytes.subarray(at + 2, at + 18)).split("\0", 1)[0]?.trimEnd() ?? "";
      const recordId = h.getUint16(at + 18, true);
      const n = where === "vlr" ? h.getUint16(at + 20, true) : Number(h.getBigUint64(at + 20, true));
      const body = at + headerBytes;
      if (!Number.isSafeInteger(n) || body + n > end) throw new ScanReadError(`Point cloud ${link.id}: a LAS metadata record runs past its bounds.`);
      if (user === "laszip encoded") throw new ScanReadError(`Point cloud ${link.id} is compressed (LAZ). Convert it to uncompressed LAS outside MutinyBIM and link that copy.`);
      if (user === "LASF_Projection" && [2111, 2112, 34735, 34736, 34737].includes(recordId) && records.length < 32) {
        records.push({ where, recordId, bytes: n });
        if (recordId === 2112 && wkt === null) wkt = new TextDecoder().decode(bytes.subarray(body, body + Math.min(n, 400))).split("\0", 1)[0]?.trim() || null;
      }
      at = body + n;
    }
  };
  metadata(vlrs, "vlr", size, dataAt);
  if (minor === 4) {
    const evlrAt = Number(h.getBigUint64(235, true));
    const evlrs = h.getUint32(243, true);
    if (evlrs > 0) {
      if (evlrs > 1024 || evlrAt < dataAt + pointCount * length || evlrAt > bytes.byteLength) throw new ScanReadError(`Point cloud ${link.id}: the extended LAS metadata is out of bounds.`);
      metadata(evlrs, "evlr", evlrAt, bytes.byteLength);
    }
  }

  // The sample: one point per voxel, the first the file lists; the voxel doubles until the sample fits.
  const unit = MM_PER_UNIT[link.units];
  const basis = link.basis;
  const turn = basis.kind === "stated" ? (basis.rotationDeg * Math.PI) / 180 : 0;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const tx = basis.kind === "stated" ? basis.translationMm.x : 0;
  const ty = basis.kind === "stated" ? basis.translationMm.y : 0;
  const tz = basis.kind === "stated" ? basis.translationMm.z : 0;
  const cap = Math.max(100, Math.min(SCAN_LIMITS.samplePoints, Math.floor(limits.samplePoints ?? SCAN_LIMITS.samplePoints)));
  let voxel = Math.max(SCAN_LIMITS.minVoxelMm, limits.voxelMm ?? 20);
  let kept = new Map<string, [number, number, number]>();
  const keyOf = (x: number, y: number, z: number) => `${Math.floor(x / voxel)},${Math.floor(y / voxel)},${Math.floor(z / voxel)}`;
  const rebucket = () => {
    voxel *= 2;
    const next = new Map<string, [number, number, number]>();
    for (const p of kept.values()) {
      const k = keyOf(p[0], p[1], p[2]);
      if (!next.has(k)) next.set(k, p);
    }
    kept = next;
  };
  for (let i = 0, at = dataAt; i < pointCount; i++, at += length) {
    const fx = (h.getInt32(at, true) * (scale[0] ?? 0) + (offset[0] ?? 0)) * unit;
    const fy = (h.getInt32(at + 4, true) * (scale[1] ?? 0) + (offset[1] ?? 0)) * unit;
    const fz = (h.getInt32(at + 8, true) * (scale[2] ?? 0) + (offset[2] ?? 0)) * unit;
    const x = fx * cos - fy * sin + tx;
    const y = fx * sin + fy * cos + ty;
    const z = fz + tz;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || Math.abs(x) > SCAN_LIMITS.extentMm || Math.abs(y) > SCAN_LIMITS.extentMm || Math.abs(z) > SCAN_LIMITS.extentMm) {
      throw new ScanReadError(`Point cloud ${link.id} lands more than 100 km from the model origin under the stated unit and basis. State a translation that brings it to the model.`);
    }
    const k = keyOf(x, y, z);
    if (!kept.has(k)) {
      kept.set(k, [x, y, z]);
      while (kept.size > cap) rebucket();
    }
  }
  const points: number[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of kept.values()) {
    for (let axis = 0; axis < 3; axis++) {
      const v = Math.round((p[axis] ?? 0) * 10) / 10;
      points.push(v);
      if (v < (min[axis] ?? 0)) min[axis] = v;
      if (v > (max[axis] ?? 0)) max[axis] = v;
    }
  }
  return {
    linkId: link.id, label: link.label, digest: link.digest, format: "las", version: `1.${minor}`, pointFormat: rawFormat,
    units: link.units, basis: link.basis, synthetic: link.synthetic === true,
    crs: { records, wkt, interpreted: false },
    pointCount, headerBounds: { min: headerMin, max: headerMax }, voxelMm: voxel, boundsMm: { min, max }, points,
  };
}

/**
 * Writes a LAS 1.2 file (point format 0) from points in metres: for tests and the Showcase's synthetic scan. The
 * coordinates are kept to the millimetre (scale 0.001). No coordinate system record is written.
 */
export function writeLas12(pointsM: readonly (readonly [number, number, number])[], options: { readonly generator?: string } = {}): Uint8Array {
  const header = 227;
  const record = 20;
  const out = new Uint8Array(header + pointsM.length * record);
  const v = new DataView(out.buffer);
  out.set([76, 65, 83, 70], 0); // LASF
  v.setUint8(24, 1);
  v.setUint8(25, 2);
  const ascii = (at: number, text: string, width: number) => { for (let i = 0; i < Math.min(width, text.length); i++) out[at + i] = text.charCodeAt(i) & 0x7f; };
  ascii(26, "MutinyBIM", 32);
  ascii(58, options.generator ?? "MutinyBIM writeLas12", 32);
  v.setUint16(94, header, true);
  v.setUint32(96, header, true);
  v.setUint32(100, 0, true);
  v.setUint8(104, 0);
  v.setUint16(105, record, true);
  v.setUint32(107, pointsM.length, true);
  v.setUint32(111, pointsM.length, true);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of pointsM) for (let a = 0; a < 3; a++) { min[a] = Math.min((min[a] ?? 0), (p[a] ?? 0)); max[a] = Math.max((max[a] ?? 0), (p[a] ?? 0)); }
  if (!pointsM.length) { min.fill(0); max.fill(0); }
  [131, 139, 147].forEach((at) => v.setFloat64(at, 0.001, true));
  [155, 163, 171].forEach((at) => v.setFloat64(at, 0, true));
  v.setFloat64(179, (max[0] ?? 0), true); v.setFloat64(187, (min[0] ?? 0), true);
  v.setFloat64(195, (max[1] ?? 0), true); v.setFloat64(203, (min[1] ?? 0), true);
  v.setFloat64(211, (max[2] ?? 0), true); v.setFloat64(219, (min[2] ?? 0), true);
  pointsM.forEach((p, i) => {
    const at = header + i * record;
    v.setInt32(at, Math.round(p[0] * 1000), true);
    v.setInt32(at + 4, Math.round(p[1] * 1000), true);
    v.setInt32(at + 8, Math.round(p[2] * 1000), true);
  });
  return out;
}
