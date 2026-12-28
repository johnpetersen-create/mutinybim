import { z } from "zod";
import { DEFAULT_PARTITION, type ModelElementBase, geometryAt, packElementRecord, lengthText, asElementId, type ElementId, type KindSolidShape, type RunPoint, type Vec2 } from "@permitzip/bim-kernel";
import {
  completeSolidSweeps, solidCylinder, sweptDiskPathLengthMm,
  sampleSweptDiskCenterline,
  type BimElement,
  type ClassSolidPart,
  type ClassSolidsRow,
  type ElementKindItem,
  type IfcRelationRow,
  type ImportProduct,
  type ImportRuleContext,
  type ImportRuleDef,
  type PackClass,
  type PlanGraphic,
  type SectionGraphic,
  type SectionGraphicsContext,
  type SweptDiskPath,
} from "@permitzip/bim-pack/runtime";
import {
  buildConcreteStructureMesh,
  hasOpeningSize,
  computeConcreteVolumeSummary,
  concreteStructurePlanOutline,
  regionTopZAt,
  type ConcreteRegion,
  type ConcreteStructureSpec,
  type RcConstructionJointSpec,
  type RcPenetrationSpec,
} from "./concrete";
import { recoverLayout, writeLayout } from "./rebar-layout";
import { RC_CLASS, RC_KIND, RC_PARAM } from "./ids";
import {
  expandRebarSetBars,
  expandRebarSetPaths,
  REBAR_LAYERS,
  REBAR_SHAPE_CODES,
  summarizeRebarSet,
  type RebarLayer,
  type RebarSetSpec,
  type RebarShapeCode,
} from "./shapes";

type Elements = Readonly<Record<string, BimElement>>;

/** Stored record for an `rc.concrete_structure`. */
export interface ConcreteStructureRecord extends ModelElementBase {
  readonly kind: typeof RC_KIND.concreteStructure;
  readonly levelId: string;
  readonly classId: typeof RC_CLASS.concreteStructure;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly rcSpec: ConcreteStructureSpec;
}

/** Stored record for an `rc.construction_joint` (kicker / pour break). */
export interface ConstructionJointRecord extends ModelElementBase {
  readonly kind: typeof RC_KIND.constructionJoint;
  readonly levelId: string;
  readonly classId: typeof RC_CLASS.constructionJoint;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly rcJoint: RcConstructionJointSpec;
}

/** Stored record for an `rc.penetration` (spigot / pipe opening). */
export interface PenetrationRecord extends ModelElementBase {
  readonly kind: typeof RC_KIND.penetration;
  readonly levelId: string;
  readonly classId: typeof RC_CLASS.penetration;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly rcPenetration: RcPenetrationSpec;
}

/** Stored record for an `rc.rebar_set`. */
export interface RebarSetRecord extends ModelElementBase {
  readonly kind: typeof RC_KIND.rebarSet;
  readonly levelId: string;
  readonly classId: typeof RC_CLASS.rebarSet;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly rcRebar: RebarSetSpec;
  /** Optional explicit swept-disk paths preserved verbatim on external IFC imports (e.g. multi-bar Allplan groups). */
  readonly importedPaths?: readonly SweptDiskPath[];
}

export function isConcreteStructureRecord(el: object | undefined): el is ConcreteStructureRecord {
  return !!el && "kind" in el && el.kind === RC_KIND.concreteStructure && "rcSpec" in el && typeof el.rcSpec === "object" && el.rcSpec !== null;
}

export function isConstructionJointRecord(el: object | undefined): el is ConstructionJointRecord {
  return !!el && "kind" in el && el.kind === RC_KIND.constructionJoint && "rcJoint" in el && typeof el.rcJoint === "object" && el.rcJoint !== null;
}

export function isPenetrationRecord(el: object | undefined): el is PenetrationRecord {
  return !!el && "kind" in el && el.kind === RC_KIND.penetration && "rcPenetration" in el && typeof el.rcPenetration === "object" && el.rcPenetration !== null;
}

export function isRebarSetRecord(el: object | undefined): el is RebarSetRecord {
  return !!el && "kind" in el && el.kind === RC_KIND.rebarSet && "rcRebar" in el && typeof el.rcRebar === "object" && el.rcRebar !== null;
}

export function decodeConcreteStructure(el: object | undefined): ConcreteStructureSpec | null {
  if (!isConcreteStructureRecord(el)) return null;
  const s = el.rcSpec;
  if (!s || typeof s.name !== "string" || !Array.isArray(s.regions) || s.regions.length === 0) return null;
  return s;
}

export function decodeConstructionJoint(el: object | undefined): RcConstructionJointSpec | null {
  if (!isConstructionJointRecord(el)) return null;
  const j = el.rcJoint;
  if (!j || typeof j.hostId !== "string" || !Number.isFinite(j.elevationMm)) return null;
  return j;
}

export function decodePenetration(el: object | undefined): RcPenetrationSpec | null {
  if (!isPenetrationRecord(el)) return null;
  const p = el.rcPenetration;
  if (!p || typeof p.hostId !== "string" || typeof p.regionId !== "string") return null;
  return p;
}

function drawableOpening(el: BimElement) {
  const p = decodePenetration(el);
  if (!p) return null;
  // Damaged openings have no usable dimensions for plan or section.
  return hasOpeningSize(p) ? p : null;
}

export function decodeRebarSet(el: object | undefined): { readonly spec: RebarSetSpec; readonly importedPaths?: readonly SweptDiskPath[] } | null {
  if (!isRebarSetRecord(el)) return null;
  const r = el.rcRebar;
  if (typeof r.barMark !== "string" || !Number.isFinite(r.diameterMm) || !(r.diameterMm > 0) ||
      !r.frame?.originMm || !r.frame.uAxis || !r.frame.vAxis || !r.dims || !Number.isSafeInteger(r.count) || r.count < 0) return null;
  return { spec: r, ...(el.importedPaths ? { importedPaths: el.importedPaths } : {}) };
}

/** Resolve all penetrations hosted on a concrete structure id. */
export function penetrationsForHost(elements: Elements, hostId: string): RcPenetrationSpec[] {
  const out: RcPenetrationSpec[] = [];
  for (const el of Object.values(elements)) {
    const pen = decodePenetration(el);
    if (pen && pen.hostId === hostId) out.push(pen);
  }
  return out;
}

/** Resolve all construction joints hosted on a concrete structure id. */
export function constructionJointsForHost(elements: Elements, hostId: string): RcConstructionJointSpec[] {
  const out: RcConstructionJointSpec[] = [];
  for (const el of Object.values(elements)) {
    const j = decodeConstructionJoint(el);
    if (j && j.hostId === hostId) out.push(j);
  }
  return out;
}

/** Resolve all rebar sets hosted on a concrete structure id (or all sets when hostId is omitted). */
export function rebarSetsInModel(elements: Elements, hostId?: string): Array<{ readonly id: ElementId; readonly spec: RebarSetSpec; readonly importedPaths?: readonly SweptDiskPath[] }> {
  const out: Array<{ readonly id: ElementId; readonly spec: RebarSetSpec; readonly importedPaths?: readonly SweptDiskPath[] }> = [];
  for (const el of Object.values(elements)) {
    const dec = decodeRebarSet(el);
    if (!dec) continue;
    if (hostId !== undefined && dec.spec.hostId !== hostId) continue;
    out.push({ id: el.id, spec: dec.spec, ...(dec.importedPaths ? { importedPaths: dec.importedPaths } : {}) });
  }
  return out;
}

/** Paths for a rebar record: preserves verbatim imported IFC paths when present, otherwise expands parametric spec. */
export function rebarPathsOf(record: { readonly spec: RebarSetSpec; readonly importedPaths?: readonly SweptDiskPath[] }): readonly SweptDiskPath[] {
  if (record.importedPaths && record.importedPaths.length > 0) return record.importedPaths;
  return expandRebarSetPaths(record.spec);
}

/** Create a canonical stored `ConcreteStructureRecord`. */
export function concreteStructureRecord(
  spec: ConcreteStructureSpec,
  levelName = "L1",
  version = 1,
): BimElement {
  const vol = computeConcreteVolumeSummary(spec);
  return packElementRecord<ConcreteStructureRecord>(RC_ELEMENT_KINDS, {
    id: asElementId(spec.id),
    kind: RC_KIND.concreteStructure,
    version,
    authoredRev: {},
    levelId: spec.levelId,
    classId: RC_CLASS.concreteStructure,
    partition: { ...DEFAULT_PARTITION, level: levelName, discipline: "structure" },
    values: {
      name: spec.name,
      "mutiny.host_key": spec.id,
      "rc.regions_v1": JSON.stringify(spec.regions),
      ...(spec.note ? { "rc.note": spec.note } : {}),
      [RC_PARAM.concreteGrade]: spec.concreteGrade,
      [RC_PARAM.nominalCoverMm]: spec.nominalCoverMm,
      [RC_PARAM.translucent]: Boolean(spec.translucent),
      gross_volume_m3: Math.round(vol.grossVolumeM3 * 1000) / 1000,
    },
    rcSpec: spec,
  });
}

/** Create a canonical stored `ConstructionJointRecord`. */
export function constructionJointRecord(
  joint: RcConstructionJointSpec,
  levelName = "L1",
  version = 1,
): BimElement {
  const kickerMm = joint.elevationMm - joint.baseSlabTopZMm;
  return packElementRecord<ConstructionJointRecord>(RC_ELEMENT_KINDS, {
    id: asElementId(joint.id),
    kind: RC_KIND.constructionJoint,
    version,
    authoredRev: {},
    levelId: joint.levelId,
    classId: RC_CLASS.constructionJoint,
    partition: { ...DEFAULT_PARTITION, level: levelName, discipline: "structure" },
    values: {
      label: joint.label,
      "rc.base_slab_top_z_mm": joint.baseSlabTopZMm,
      ...(joint.regionIds ? { "rc.region_ids": JSON.stringify(joint.regionIds) } : {}),
      ...(joint.note ? { "rc.note": joint.note } : {}),
      host_id: joint.hostId,
      elevation_mm: joint.elevationMm,
      [RC_PARAM.kickerHeightMm]: kickerMm,
    },
    rcJoint: joint,
  });
}

/** Create a canonical stored `PenetrationRecord`. */
export function penetrationRecord(
  pen: RcPenetrationSpec,
  levelName = "L1",
  version = 1,
): BimElement {
  return packElementRecord<PenetrationRecord>(RC_ELEMENT_KINDS, {
    id: asElementId(pen.id),
    kind: RC_KIND.penetration,
    version,
    authoredRev: {},
    levelId: pen.levelId,
    classId: RC_CLASS.penetration,
    partition: { ...DEFAULT_PARTITION, level: levelName, discipline: "structure" },
    values: {
      name: pen.name,
      host_id: pen.hostId,
      region_id: pen.regionId,
      shape: pen.shape,
      "rc.through_axis": pen.throughAxis,
      "rc.center_u_mm": pen.centerUMm,
      "rc.center_z_mm": pen.centerZMm,
      ...(pen.note ? { "rc.note": pen.note } : {}),
      ...(pen.diameterMm !== undefined ? { diameter_mm: pen.diameterMm } : {}),
      ...(pen.widthMm !== undefined ? { width_mm: pen.widthMm } : {}),
      ...(pen.heightMm !== undefined ? { height_mm: pen.heightMm } : {}),
    },
    rcPenetration: pen,
  });
}

// A stepped suffix or a layer override belongs to one cut. Preserve the
// schedule only if the IFC still contains the corresponding cut lengths.
const cutLayout = z.array(z.tuple([z.string().regex(/^[a-z]{0,3}$/), z.enum(REBAR_LAYERS).nullable(), z.number().finite().positive()]));

function readCutLayout(value: unknown, paths: readonly SweptDiskPath[]) {
  if (typeof value !== "string" || value.length > 200_000) return null;
  try {
    const cuts = cutLayout.parse(JSON.parse(value));
    return cuts.length === paths.length &&
      cuts.every((cut, i) => Math.abs(cut[2] - sweptDiskPathLengthMm(geometryAt(paths, i))) <= 0.01) ? cuts : null;
  } catch {
    return null;
  }
}

function scheduleLayout(spec: RebarSetSpec) {
  if (spec.importedCuts) return spec.importedCuts;
  if (!spec.dimsEnd && !spec.extraBars?.length && !spec.barOverrides?.length) return;
  return expandRebarSetBars(spec).map(bar => [
    bar.label.slice(spec.barMark.length), bar.layer === spec.layer ? null : bar.layer, bar.cutLengthMm,
  ]);
}

/** Create a canonical stored `RebarSetRecord`. */
export function rebarSetRecord(
  spec: RebarSetSpec,
  levelName = "L1",
  version = 1,
  importedPaths?: readonly SweptDiskPath[],
): BimElement {
  return packElementRecord(RC_ELEMENT_KINDS, rebarSetData(spec, levelName, version, importedPaths));
}

export function rebarSetData(spec: RebarSetSpec, levelName = "L1", version = 1, importedPaths?: readonly SweptDiskPath[]): RebarSetRecord {
  const { barCount, totalMassKg, uniformCutLengthMm } = summarizeRebarSet(spec, importedPaths);
  const layout = scheduleLayout(spec);
  return {
    id: asElementId(spec.id),
    kind: RC_KIND.rebarSet,
    version,
    authoredRev: {},
    levelId: spec.levelId,
    classId: RC_CLASS.rebarSet,
    partition: { ...DEFAULT_PARTITION, level: levelName, discipline: "structure" },
    values: {
      mark: spec.barMark,
      [RC_PARAM.barMark]: spec.barMark,
      [RC_PARAM.shapeCode]: spec.shapeCode,
      [RC_PARAM.diameterMm]: spec.diameterMm,
      ...(spec.steelGrade ? { [RC_PARAM.steelGrade]: spec.steelGrade } : {}),
      ...(spec.barSurface ? { [RC_PARAM.barSurface]: spec.barSurface } : {}),
      ...(uniformCutLengthMm !== null ? { [RC_PARAM.cutLengthMm]: uniformCutLengthMm } : {}),
      [RC_PARAM.barCount]: barCount,
      [RC_PARAM.spacingMm]: spec.spacingMm,
      [RC_PARAM.layer]: spec.layer,
      [RC_PARAM.nominalCoverMm]: spec.coverMm,
      "rc.inverted": Boolean(spec.inverted),
      ...(!importedPaths ? { "rc.layout_v1": writeLayout(spec) } : {}),
      ...(layout ? { "rc.cut_layout_v1": JSON.stringify(layout) } : {}),
      ...(spec.markRange ? { "rc.mark_range": spec.markRange } : {}),
      ...(spec.regionId ? { "rc.region_id": spec.regionId } : {}),
      ...(spec.lapWithMark ? { "rc.lap_with_mark": spec.lapWithMark } : {}),
      ...(spec.note ? { "rc.note": spec.note } : {}),
      [RC_PARAM.totalMassKg]: Math.round(totalMassKg * 1000) / 1000,
    },
    rcRebar: spec,
    ...(importedPaths && importedPaths.length > 0 ? { importedPaths } : {}),
  };
}

function projectToSection(pt: RunPoint, ctx: SectionGraphicsContext): { readonly u: number; readonly z: number; readonly depth: number } {
  const dx = pt.x - ctx.cutStart.x;
  const dy = pt.y - ctx.cutStart.y;
  return {
    u: dx * ctx.axis.x + dy * ctx.axis.y,
    z: pt.z,
    depth: dx * ctx.look.x + dy * ctx.look.y,
  };
}

function concreteAnchor(el: BimElement): Vec2 | null {
  const spec = decodeConcreteStructure(el);
  if (!spec) return null;
  const outline = concreteStructurePlanOutline(spec);
  if (!outline || outline.length < 4) return null;
  const [min, , max] = outline;
  return min && max ? { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 } : null;
}

function concretePlanGraphics(el: BimElement): readonly PlanGraphic[] | null {
  const spec = decodeConcreteStructure(el);
  if (!spec) return null;
  const out: PlanGraphic[] = [];
  for (const r of spec.regions) {
    const pts: Vec2[] = [
      { x: r.minXMm, y: r.minYMm },
      { x: r.maxXMm, y: r.minYMm },
      { x: r.maxXMm, y: r.maxYMm },
      { x: r.minXMm, y: r.maxYMm },
    ];
    const isWall = r.role === "back_wall" || r.role === "wingwall" || r.role === "culvert_wall";
    out.push({
      form: "polyline",
      points: pts,
      closed: true,
      pen: isWall ? "cut" : "medium",
      ...(r.role === "cutoff_toe" ? { dash: "dashed" } : {}),
    });
  }
  return out;
}

function concreteSectionGraphics(el: BimElement, ctx: SectionGraphicsContext): readonly SectionGraphic[] | null {
  const spec = decodeConcreteStructure(el);
  if (!spec) return null;
  const out: SectionGraphic[] = [];
  for (const r of spec.regions) {
    const corners: RunPoint[] = [
      { x: r.minXMm, y: r.minYMm, z: r.baseZMm },
      { x: r.maxXMm, y: r.minYMm, z: r.baseZMm },
      { x: r.maxXMm, y: r.maxYMm, z: r.baseZMm },
      { x: r.minXMm, y: r.maxYMm, z: r.baseZMm },
    ];
    const proj = corners.map((c) => projectToSection(c, ctx));
    const minDepth = Math.min(...proj.map((p) => p.depth));
    const maxDepth = Math.max(...proj.map((p) => p.depth));
    if (maxDepth < -50 || minDepth > ctx.depthMm + 50) continue;

    // Build section profile polygon along cut u-axis, respecting topSlope accurately!
    const topCorners: RunPoint[] = [
      { x: r.minXMm, y: r.minYMm, z: regionTopZAt(r, r.minXMm, r.minYMm) },
      { x: r.maxXMm, y: r.minYMm, z: regionTopZAt(r, r.maxXMm, r.minYMm) },
      { x: r.maxXMm, y: r.maxYMm, z: regionTopZAt(r, r.maxXMm, r.maxYMm) },
      { x: r.minXMm, y: r.maxYMm, z: regionTopZAt(r, r.minXMm, r.maxYMm) },
    ];
    const projTop = topCorners.map((c) => projectToSection(c, ctx));
    const minU = Math.min(...proj.map((p) => p.u));
    const maxU = Math.max(...proj.map((p) => p.u));
    // Find max top z at minU and at maxU for crisp sloped elevation/section outline.
    const zAtMinU = Math.max(...projTop.filter((p) => Math.abs(p.u - minU) <= Math.max(10, (maxU - minU) * 0.05)).map((p) => p.z));
    const zAtMaxU = Math.max(...projTop.filter((p) => Math.abs(p.u - maxU) <= Math.max(10, (maxU - minU) * 0.05)).map((p) => p.z));
    const isCut = minDepth <= 0 && maxDepth >= 0;
    out.push({
      depthMm: Math.max(0, minDepth),
      graphic: {
        form: "polyline",
        points: [
          { x: minU, y: r.baseZMm },
          { x: maxU, y: r.baseZMm },
          { x: maxU, y: Number.isFinite(zAtMaxU) ? zAtMaxU : r.topZMm },
          { x: minU, y: Number.isFinite(zAtMinU) ? zAtMinU : r.topZMm },
        ],
        closed: true,
        pen: isCut ? "cut" : "medium",
      },
    });
  }
  return out;
}

function constructionJointSectionGraphics(el: BimElement, ctx: SectionGraphicsContext): readonly SectionGraphic[] | null {
  const j = decodeConstructionJoint(el);
  if (!j) return null;
  const host = decodeConcreteStructure(ctx.elements[j.hostId]);
  if (!host) return null;
  const ids = j.regionIds;
  const targetRegions = ids?.length ? host.regions.filter((r) => ids.includes(r.id)) : host.regions;
  const us: number[] = [];
  let depth = Infinity;
  for (const r of targetRegions) {
    const corners = [
      { x: r.minXMm, y: r.minYMm }, { x: r.maxXMm, y: r.minYMm },
      { x: r.maxXMm, y: r.maxYMm }, { x: r.minXMm, y: r.maxYMm },
    ].map(p => projectToSection({ ...p, z: j.elevationMm }, ctx));
    const near = Math.min(...corners.map(p => p.depth));
    if (near > ctx.depthMm || corners.every(p => p.depth < 0)) continue;
    depth = Math.min(depth, Math.max(0, near));
    us.push(...corners.map(p => p.u));
  }
  if (us.length === 0) return [];
  const minU = Math.min(...us) - 120;
  const maxU = Math.max(...us) + 120;
  const kickerMm = Math.round(j.elevationMm - j.baseSlabTopZMm);
  return [
    {
      depthMm: depth,
      graphic: {
        form: "line",
        a: { x: minU, y: j.elevationMm },
        b: { x: maxU, y: j.elevationMm },
        pen: "medium",
        dash: "dashed",
      },
    },
    {
      depthMm: depth,
      graphic: {
        form: "text",
        at: { x: maxU + 40, y: j.elevationMm },
        text: `${j.label} (${lengthText(kickerMm, "metric")} kicker)`,
        heightMm: 2.2,
        rotationDeg: 0,
        anchor: "start",
      },
    },
  ];
}

function penetrationSectionGraphics(el: BimElement, ctx: SectionGraphicsContext): readonly SectionGraphic[] | null {
  const pen = drawableOpening(el);
  if (!pen) return null;
  const host = decodeConcreteStructure(ctx.elements[pen.hostId]);
  const reg = host?.regions.find((r) => r.id === pen.regionId);
  if (!reg) return null;
  const centerWorld: RunPoint =
    pen.throughAxis === "x"
      ? { x: (reg.minXMm + reg.maxXMm) / 2, y: pen.centerUMm, z: pen.centerZMm }
      : { x: pen.centerUMm, y: (reg.minYMm + reg.maxYMm) / 2, z: pen.centerZMm };
  const c = projectToSection(centerWorld, ctx);
  // Project the whole tunnel, including its width. Its centre may be well
  // outside a shallow view even when a long opening crosses the cut plane.
  const halfWidth = (pen.shape === "circle" ? pen.diameterMm : pen.widthMm) / 2;
  const halfDepth = pen.throughAxis === "x"
    ? Math.abs(ctx.look.x) * (reg.maxXMm - reg.minXMm) / 2 + Math.abs(ctx.look.y) * halfWidth
    : Math.abs(ctx.look.y) * (reg.maxYMm - reg.minYMm) / 2 + Math.abs(ctx.look.x) * halfWidth;
  if (c.depth + halfDepth < 0 || c.depth - halfDepth > ctx.depthMm) return [];
  // Check if view looks roughly along throughAxis (showing the circular/rect opening face-on).
  const lookAlongThrough = pen.throughAxis === "x" ? Math.abs(ctx.look.x) > 0.7 : Math.abs(ctx.look.y) > 0.7;
  if (lookAlongThrough) {
    if (pen.shape === "circle") {
      return [
        {
          depthMm: Math.max(0, c.depth - halfDepth),
          graphic: {
            form: "arc",
            center: { x: c.u, y: c.z },
            radiusMm: pen.diameterMm / 2,
            startDeg: 0,
            sweepDeg: 360,
            pen: "cut",
          },
        },
      ];
    }
    return [{
      depthMm: Math.max(0, c.depth - halfDepth),
      graphic: {
        form: "rect", center: { x: c.u, y: c.z },
        size: { x: pen.widthMm, y: pen.heightMm }, pen: "cut",
      },
    }];
  }
  // Cut perpendicular to opening: show dashed tunnel top & bottom lines across wall thickness.
  const halfH = pen.shape === "circle" ? pen.diameterMm / 2 : pen.heightMm / 2;
  const tStart: RunPoint = pen.throughAxis === "x" ? { x: reg.minXMm, y: pen.centerUMm, z: pen.centerZMm } : { x: pen.centerUMm, y: reg.minYMm, z: pen.centerZMm };
  const tEnd: RunPoint = pen.throughAxis === "x" ? { x: reg.maxXMm, y: pen.centerUMm, z: pen.centerZMm } : { x: pen.centerUMm, y: reg.maxYMm, z: pen.centerZMm };
  const p0 = projectToSection(tStart, ctx);
  const p1 = projectToSection(tEnd, ctx);
  return [
    { depthMm: Math.max(0, Math.min(p0.depth, p1.depth)), graphic: { form: "line", a: { x: p0.u, y: pen.centerZMm + halfH }, b: { x: p1.u, y: pen.centerZMm + halfH }, pen: "medium", dash: "dashed" } },
    { depthMm: Math.max(0, Math.min(p0.depth, p1.depth)), graphic: { form: "line", a: { x: p0.u, y: pen.centerZMm - halfH }, b: { x: p1.u, y: pen.centerZMm - halfH }, pen: "medium", dash: "dashed" } },
  ];
}

function penetrationPlanGraphics(el: BimElement): readonly PlanGraphic[] | null {
  const pen = drawableOpening(el);
  if (!pen || !pen.bounds2d) return null;
  const halfSpan = pen.shape === "circle" ? pen.diameterMm / 2 : pen.widthMm / 2;
  const b = pen.bounds2d;
  if (pen.throughAxis === "x") {
    return [
      { form: "line", a: { x: b.minXMm, y: pen.centerUMm - halfSpan }, b: { x: b.maxXMm, y: pen.centerUMm - halfSpan }, pen: "medium", dash: "dashed" },
      { form: "line", a: { x: b.minXMm, y: pen.centerUMm + halfSpan }, b: { x: b.maxXMm, y: pen.centerUMm + halfSpan }, pen: "medium", dash: "dashed" },
      { form: "line", a: { x: b.minXMm - 100, y: pen.centerUMm }, b: { x: b.maxXMm + 100, y: pen.centerUMm }, pen: "thin", dash: "dashed" },
    ];
  }
  return [
    { form: "line", a: { x: pen.centerUMm - halfSpan, y: b.minYMm }, b: { x: pen.centerUMm - halfSpan, y: b.maxYMm }, pen: "medium", dash: "dashed" },
    { form: "line", a: { x: pen.centerUMm + halfSpan, y: b.minYMm }, b: { x: pen.centerUMm + halfSpan, y: b.maxYMm }, pen: "medium", dash: "dashed" },
    { form: "line", a: { x: pen.centerUMm, y: b.minYMm - 100 }, b: { x: pen.centerUMm, y: b.maxYMm + 100 }, pen: "thin", dash: "dashed" },
  ];
}

function rebarPlanGraphics(el: BimElement): readonly PlanGraphic[] | null {
  const dec = decodeRebarSet(el);
  if (!dec) return null;
  const paths = rebarPathsOf(dec);
  const out: PlanGraphic[] = [];
  for (const p of paths) {
    const pts = sampleSweptDiskCenterline(p, 2);
    if (pts.length < 2) continue;
    out.push({
      form: "polyline",
      points: pts.map((q) => ({ x: q.x, y: q.y })),
      closed: Boolean(p.closed),
      pen: "thin",
    });
  }
  return out;
}

function rebarSectionGraphics(el: BimElement, ctx: SectionGraphicsContext): readonly SectionGraphic[] | null {
  const dec = decodeRebarSet(el);
  if (!dec) return null;
  const paths = rebarPathsOf(dec);
  const out: SectionGraphic[] = [];
  for (const p of paths) {
    const pts = sampleSweptDiskCenterline(p, 2);
    if (pts.length < 2) continue;
    const proj = pts.map((q) => projectToSection(q, ctx));
    const minD = Math.min(...proj.map((q) => q.depth));
    const maxD = Math.max(...proj.map((q) => q.depth));
    if (maxD < -50 || minD > ctx.depthMm + 50) continue;
    // Check if the bar crosses the cut plane (depth = 0) roughly perpendicular -> draw cut-bar circle!
    let drewCutDot = false;
    for (let i = 0; i + 1 < proj.length; i++) {
      const a = geometryAt(proj, i);
      const b = geometryAt(proj, i + 1);
      if ((a.depth <= 0 && b.depth >= 0) || (a.depth >= 0 && b.depth <= 0)) {
        const denom = b.depth - a.depth;
        const t = Math.abs(denom) > 1e-6 ? -a.depth / denom : 0.5;
        const u = a.u + (b.u - a.u) * t;
        const z = a.z + (b.z - a.z) * t;
        const spanU = Math.abs(b.u - a.u) + Math.abs(b.z - a.z);
        if (Math.abs(denom) > spanU * 0.5) {
          out.push({
            depthMm: 0,
            graphic: {
              form: "arc",
              center: { x: u, y: z },
              radiusMm: Math.max(p.radiusMm, 8),
              startDeg: 0,
              sweepDeg: 360,
              pen: "cut",
            },
          });
          drewCutDot = true;
        }
      }
    }
    if (!drewCutDot) {
      out.push({
        depthMm: Math.max(0, minD),
        graphic: {
          form: "polyline",
          points: proj.map((q) => ({ x: q.u, y: q.z })),
          closed: Boolean(p.closed),
          pen: "medium",
        },
      });
    }
  }
  return out;
}

function rebarAnchor(el: BimElement): Vec2 | null {
  const dec = decodeRebarSet(el);
  if (!dec) return null;
  const paths = rebarPathsOf(dec);
  const first = paths[0]?.pointsMm[0];
  return first ? { x: first.x, y: first.y } : { x: dec.spec.frame.originMm.x, y: dec.spec.frame.originMm.y };
}

export const RC_CLASSES: readonly PackClass[] = [
  {
    id: RC_CLASS.concreteStructure,
    label: "Cast-in-place concrete structure",
    discipline: "structure",
    ifc: { entity: "IfcCivilElement", objectType: "CONCRETE_STRUCTURE" },
    recognize: { elementKinds: [RC_KIND.concreteStructure] },
    drawsUnder: "structure",
    description: "Parametric cast-in-place reinforced concrete structure (headwall, culvert, retaining wall, slab, footing)",
  },
  {
    id: RC_CLASS.constructionJoint,
    label: "Construction joint (kicker)",
    discipline: "structure",
    ifc: { entity: "IfcSurfaceFeature", predefinedType: "USERDEFINED", objectType: "CONSTRUCTION_JOINT" },
    recognize: { elementKinds: [RC_KIND.constructionJoint] },
    drawsUnder: "structure",
    description: "Horizontal pour break / kicker joint in cast-in-place concrete",
  },
  {
    id: RC_CLASS.penetration,
    label: "Concrete penetration (spigot/opening)",
    discipline: "structure",
    ifc: { entity: "IfcVoidingFeature", predefinedType: "HOLE" },
    recognize: { elementKinds: [RC_KIND.penetration] },
    drawsUnder: "structure",
    description: "Circular or rectangular penetration cut through a concrete wall or slab",
  },
  {
    id: RC_CLASS.rebarSet,
    label: "Reinforcing bar set",
    discipline: "structure",
    ifc: { entity: "IfcReinforcingBar" },
    recognize: { elementKinds: [RC_KIND.rebarSet] },
    drawsUnder: "structure",
    description: "3D reinforcing bar set (BS 8666 / ISO 3766 shapes or imported IFC swept-disk bars)",
  },
];

function boxCorners2d(b: { readonly minXMm: number; readonly maxXMm: number; readonly minYMm: number; readonly maxYMm: number }): Vec2[] {
  return [
    { x: b.minXMm, y: b.minYMm },
    { x: b.maxXMm, y: b.minYMm },
    { x: b.maxXMm, y: b.maxYMm },
    { x: b.minXMm, y: b.maxYMm },
  ];
}

export const RC_ELEMENT_KINDS: readonly ElementKindItem[] = [
  {
    kind: RC_KIND.concreteStructure,
    label: "Concrete structure",
    nature: "physical",
    classId: RC_CLASS.concreteStructure,
    viewCategory: "structure",
    upgrade: { newForOlderPeers: true },
    shape: {
      fields: [
        { name: "levelId", form: "text", authored: true },
        { name: "rcSpec", form: "rc.concrete_structure_spec", authored: true },
      ],
      accepts: (record) => decodeConcreteStructure(record) !== null,
      points: (el) => {
        const s = decodeConcreteStructure(el);
        return s ? [...(concreteStructurePlanOutline(s) ?? [])] : [];
      },
    },
    anchor: concreteAnchor,
    read: (record) => (decodeConcreteStructure(record) ? { ok: true } : { ok: false, reason: "Invalid rc.concrete_structure record" }),
    tagText: (el) => {
      const s = decodeConcreteStructure(el);
      return s ? `${s.name} (${s.concreteGrade})` : null;
    },
    pickShape: (el) => {
      const s = decodeConcreteStructure(el);
      const outline = s ? concreteStructurePlanOutline(s) : null;
      return outline ? { form: "outline", points: outline } : null;
    },
    planGraphics: (el) => concretePlanGraphics(el),
    sectionGraphics: (el, ctx) => concreteSectionGraphics(el, ctx),
    solid: (el, ctx): KindSolidShape | null => {
      const s = decodeConcreteStructure(el);
      if (!s) return null;
      const pens = penetrationsForHost(ctx.elements, s.id);
      const mesh = buildConcreteStructureMesh(s, pens);
      if (mesh.positionsMm.length < 9 || mesh.indices.length < 3) return null;
      return {
        form: "mesh",
        positionsMm: Array.from(mesh.positionsMm),
        indices: Array.from(mesh.indices),
        category: "structure",
        role: "architecture",
      };
    },
  },
  {
    kind: RC_KIND.constructionJoint,
    label: "Construction joint",
    nature: "physical",
    classId: RC_CLASS.constructionJoint,
    viewCategory: "structure",
    upgrade: { newForOlderPeers: true },
    shape: {
      fields: [
        { name: "levelId", form: "text", authored: true },
        { name: "rcJoint", form: "rc.construction_joint_spec", authored: true },
      ],
      accepts: (record) => decodeConstructionJoint(record) !== null,
      points: (el) => {
        const j = decodeConstructionJoint(el);
        return j?.bounds2d ? boxCorners2d(j.bounds2d) : [];
      },
    },
    anchor: (el) => {
      const j = decodeConstructionJoint(el);
      return j?.bounds2d ? { x: (j.bounds2d.minXMm + j.bounds2d.maxXMm) / 2, y: (j.bounds2d.minYMm + j.bounds2d.maxYMm) / 2 } : null;
    },
    read: (record) => (decodeConstructionJoint(record) ? { ok: true } : { ok: false, reason: "Invalid rc.construction_joint record" }),
    tagText: (el) => {
      const j = decodeConstructionJoint(el);
      return j ? `${j.label} (${lengthText(j.elevationMm - j.baseSlabTopZMm, "metric")} kicker)` : null;
    },
    sectionGraphics: (el, ctx) => constructionJointSectionGraphics(el, ctx),
  },
  {
    kind: RC_KIND.penetration,
    label: "Concrete penetration",
    nature: "physical",
    classId: RC_CLASS.penetration,
    viewCategory: "structure",
    upgrade: { newForOlderPeers: true },
    shape: {
      fields: [
        { name: "levelId", form: "text", authored: true },
        { name: "rcPenetration", form: "rc.penetration_spec", authored: true },
      ],
      accepts: (record) => decodePenetration(record) !== null,
      points: (el) => {
        const p = drawableOpening(el);
        if (!p) return [];
        if (p.bounds2d) return boxCorners2d(p.bounds2d);
        return [p.throughAxis === "x" ? { x: 0, y: p.centerUMm } : { x: p.centerUMm, y: 0 }];
      },
    },
    anchor: (el) => {
      const p = drawableOpening(el);
      if (!p) return null;
      if (p.bounds2d) {
        return p.throughAxis === "x"
          ? { x: (p.bounds2d.minXMm + p.bounds2d.maxXMm) / 2, y: p.centerUMm }
          : { x: p.centerUMm, y: (p.bounds2d.minYMm + p.bounds2d.maxYMm) / 2 };
      }
      return p.throughAxis === "x" ? { x: 0, y: p.centerUMm } : { x: p.centerUMm, y: 0 };
    },
    read: (record) => (decodePenetration(record) ? { ok: true } : { ok: false, reason: "Invalid rc.penetration record" }),
    tagText: (el) => {
      const p = drawableOpening(el);
      if (!p) return null;
      return p.shape === "circle" ? `${p.name} Ø${Math.round(p.diameterMm)}` : `${p.name} ${Math.round(p.widthMm)}×${Math.round(p.heightMm)}`;
    },
    planGraphics: (el) => penetrationPlanGraphics(el),
    sectionGraphics: (el, ctx) => penetrationSectionGraphics(el, ctx),
  },
  {
    kind: RC_KIND.rebarSet,
    label: "Reinforcing bar set",
    nature: "physical",
    classId: RC_CLASS.rebarSet,
    viewCategory: "structure",
    upgrade: { newForOlderPeers: true },
    ifcPredefinedType: (el) => {
      const dec = decodeRebarSet(el);
      return { entity: "IfcReinforcingBar", predefinedType: dec?.spec.shapeCode === "51" ? "LIGATURE" : "MAIN" };
    },
    ifcAttributes: (el, entity) => {
      if (entity !== "IfcReinforcingBar") return null;
      const dec = decodeRebarSet(el);
      if (!dec) return null;
      const { uniformCutLengthMm } = summarizeRebarSet(dec.spec, dec.importedPaths);
      return {
        NominalDiameter: dec.spec.diameterMm,
        ...(uniformCutLengthMm !== null ? { BarLength: uniformCutLengthMm } : {}),
        ...(dec.spec.steelGrade ? { SteelGrade: dec.spec.steelGrade } : {}),
        ...(dec.spec.barSurface ? { BarSurface: dec.spec.barSurface } : {}),
      };
    },
    shape: {
      fields: [
        { name: "levelId", form: "text", authored: true },
        { name: "rcRebar", form: "rc.rebar_set_spec", authored: true },
        { name: "importedPaths", form: "rc.swept_disk_paths", optional: true, authored: true },
      ],
      accepts: (record) => decodeRebarSet(record) !== null,
      points: (el) => {
        const dec = decodeRebarSet(el);
        if (!dec) return [];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of rebarPathsOf(dec)) {
          for (const q of p.pointsMm) {
            if (q.x < minX) minX = q.x;
            if (q.x > maxX) maxX = q.x;
            if (q.y < minY) minY = q.y;
            if (q.y > maxY) maxY = q.y;
          }
        }
        if (Number.isFinite(minX)) return boxCorners2d({ minXMm: minX, maxXMm: maxX, minYMm: minY, maxYMm: maxY });
        return [];
      },
    },
    anchor: rebarAnchor,
    read: (record) => (decodeRebarSet(record) ? { ok: true } : { ok: false, reason: "Invalid rc.rebar_set record" }),
    tagText: (el) => {
      const dec = decodeRebarSet(el);
      if (!dec) return null;
      const count = dec.importedPaths ? dec.importedPaths.length : expandRebarSetBars(dec.spec).length;
      const range = dec.spec.markRange ? `(${dec.spec.markRange})` : "";
      return `${count} B${Math.round(dec.spec.diameterMm)} ${dec.spec.barMark}${range}-${Math.round(dec.spec.spacingMm)} ${dec.spec.layer}`;
    },
    planGraphics: (el) => rebarPlanGraphics(el),
    sectionGraphics: (el, ctx) => rebarSectionGraphics(el, ctx),
    solid: (el): KindSolidShape | null => {
      const dec = decodeRebarSet(el);
      if (!dec) return null;
      const paths = rebarPathsOf(dec);
      if (paths.length === 0) return null;
      return {
        form: "swept_disk",
        paths,
        radialSegments: 8,
        category: "structure",
        role: "equipment",
      };
    },
  },
];

/** Class solids row: gives `rc.concrete_structure` a translucent envelope in 3D when `translucent: true`. */
export const RC_CLASS_SOLIDS: readonly ClassSolidsRow[] = [
  {
    classId: RC_CLASS.concreteStructure,
    label: "Translucent or solid cast-in-place concrete body",
    solids(el, ctx): readonly ClassSolidPart[] | null {
      const s = decodeConcreteStructure(el);
      if (!s) return null;
      const pens = penetrationsForHost(ctx.elements, s.id);
      const mesh = buildConcreteStructureMesh(s, pens);
      if (mesh.positionsMm.length < 9 || mesh.indices.length < 3) return null;
      return [
        {
          look: s.translucent ? "translucent" : "solid",
          shape: {
            form: "mesh",
            positionsMm: Array.from(mesh.positionsMm),
            indices: Array.from(mesh.indices),
            category: "structure",
            role: "architecture",
          },
        },
      ];
    },
  },
];

function inferShapeCode(val: unknown): RebarShapeCode {
  if (typeof val === "string" && (REBAR_SHAPE_CODES as readonly string[]).includes(val)) return val as RebarShapeCode;
  return "99";
}

function inferLayer(val: unknown): RebarLayer {
  if (typeof val === "string" && (REBAR_LAYERS as readonly string[]).includes(val)) return val as RebarLayer;
  return "NF1";
}

/** Structural mats export one straight circular extrusion per bar. Preserve the
 * world-space centreline so edits and scheduling use the same path as sweeps. */
function reinforcementPaths(p: ImportProduct): readonly SweptDiskPath[] | null {
  const sweeps = completeSolidSweeps(p);
  if (sweeps) return sweeps;
  if (p.entity !== "IfcReinforcingBar" || p.openings || p.geometry.extrusions.length !== 1) return null;
  const cylinder = solidCylinder(p.geometry);
  if (!cylinder) return null;
  const { start, end, diameter } = cylinder;
  const length = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
  const stated = p.properties.IfcReinforcingBar?.BarLength;
  if (!Number.isFinite(length) || length <= 1e-3) return null;
  // Allow STEP decimal rounding, but never schedule a conflicting cut length.
  if (stated !== undefined && (typeof stated !== "number" || !Number.isFinite(stated) ||
      stated <= 0 || Math.abs(stated - length) > 0.01)) return null;
  return [{ pointsMm: [start, end], radiusMm: diameter / 2 }];
}

export const RC_IFC_IMPORT_RULES: readonly ImportRuleDef[] = [
  {
    id: RC_CLASS.rebarSet,
    label: "Reinforcing bar sets",
    forKinds: [RC_KIND.rebarSet],
    convert(p: ImportProduct, ctx: ImportRuleContext) {
      const disks = reinforcementPaths(p);
      const firstDisk = disks?.[0];
      if (!disks || !firstDisk) {
        return { ok: false, reason: p.openings
          ? "the file cuts openings in the bars that the bar schedule cannot represent"
          : "the bar schedule requires a complete set of solid circular sweeps" };
      }
      const level = ctx.level(p);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const reinf = p.properties.IfcReinforcingBar ?? p.properties.IfcReinforcingMesh ?? {};
      // One mark and lap check use one diameter, while mass comes from each
      // actual sweep. Never silently schedule a different size or a mixed set.
      const diameterMm = reinf.NominalDiameter ?? firstDisk.radiusMm * 2;
      if (typeof diameterMm !== "number" || !Number.isFinite(diameterMm) || diameterMm <= 0 ||
          !disks.every(disk => Math.abs(disk.radiusMm * 2 - diameterMm) <= 1e-6)) {
        return { ok: false, reason: "the swept bars and their stated size do not agree on one diameter for this mark" };
      }
      const steelGrade = typeof reinf.SteelGrade === "string" && reinf.SteelGrade.trim() ? reinf.SteelGrade.trim() : undefined;
      const barSurface = reinf.BarSurface === "PLAIN" || reinf.BarSurface === "TEXTURED" ? reinf.BarSurface : undefined;
      const barMark = p.tag?.trim() || p.name?.trim() || p.sourceId.slice(0, 12);
      const params = p.properties.MutinyBIM_Parameters ?? {};
      const count = params[RC_PARAM.barCount];
      const size = params[RC_PARAM.diameterMm];
      const coverMm = params[RC_PARAM.nominalCoverMm] ?? 55;
      const spacingMm = params[RC_PARAM.spacingMm] ?? 0;
      if ((count !== undefined && count !== disks.length) || (size !== undefined && size !== diameterMm) ||
          typeof coverMm !== "number" || !(coverMm >= 10 && coverMm <= 250) ||
          typeof spacingMm !== "number" || !(spacingMm >= 0 && spacingMm <= 5000)) {
        return { ok: false, reason: "the bar set parameters are invalid or disagree with its sweeps" };
      }
      const regionId = params["rc.region_id"];
      if (p.aggregateParentId && ctx.product?.(p.aggregateParentId)?.objectType === "CONCRETE_STRUCTURE") {
        const owner = decodeConcreteStructure(ctx.converted(p.aggregateParentId) ?? undefined);
        if (!owner || (regionId !== undefined && !owner.regions.some(r => r.id === regionId))) {
          return { ok: false, reason: "the concrete host or reinforcement region could not be verified" };
        }
      }
      const rawLayout = params["rc.cut_layout_v1"];
      const importedCuts = rawLayout === undefined ? undefined : readCutLayout(rawLayout, disks);
      if (importedCuts === null) return { ok: false, reason: "the per-bar schedule does not match the imported paths" };
      const inverted = params["rc.inverted"];
      if (inverted !== undefined && typeof inverted !== "boolean") {
        return { ok: false, reason: "invalid bar inversion flag" };
      }
      const markRange = params["rc.mark_range"];
      const note = params["rc.note"];
      const lapWithMark = params["rc.lap_with_mark"];
      const id = ctx.idFor(p.sourceId);
      const spec: RebarSetSpec = {
        id,
        levelId: level.id,
        ...(p.aggregateParentId ? { hostId: ctx.idFor(p.aggregateParentId) } : {}),
        barMark,
        ...(importedCuts ? { importedCuts } : {}),
        inverted: inverted === true,
        shapeCode: inferShapeCode(reinf.BendingShapeCode ?? params[RC_PARAM.shapeCode]),
        diameterMm,
        ...(steelGrade ? { steelGrade } : {}),
        ...(barSurface ? { barSurface } : {}),
        layer: inferLayer(params[RC_PARAM.layer] ?? p.properties.MutinyBIM_Element?.Layer),
        ...(typeof regionId === "string" && regionId ? { regionId } : {}),
        ...(typeof markRange === "string" && markRange ? { markRange } : {}),
        ...(typeof note === "string" && note ? { note } : {}),
        ...(typeof lapWithMark === "string" && lapWithMark ? { lapWithMark } : {}),
        coverMm,
        dims: { pointsMm: firstDisk.pointsMm, ...(firstDisk.closed ? { closed: true } : {}) },
        frame: {
          originMm: { x: 0, y: 0, z: 0 },
          uAxis: { x: 1, y: 0, z: 0 },
          vAxis: { x: 0, y: 1, z: 0 },
        },
        count: disks.length,
        spacingMm,
      };
      const native = recoverLayout(params["rc.layout_v1"], spec, disks);
      const el = native ? rebarSetRecord(native, level.name, 0) : rebarSetRecord(spec, level.name, 0, disks);
      const withProv = {
        ...el,
        partition: ctx.partition(level),
        provenance: ctx.provenance(p),
      };
      return { ok: true, records: [withProv] };
    },
  },
];

/** Map reinforcement and dependent features to their own concrete host. */
export const RC_IFC_RELATIONS: readonly IfcRelationRow[] = [
  {
    id: "rc.hosted_features",
    label: "Construction joints and penetrations belong to their concrete host",
    kinds: [RC_KIND.constructionJoint, RC_KIND.penetration],
    relations(el) {
      const joint = decodeConstructionJoint(el);
      const feature = joint ?? decodePenetration(el);
      if (!feature) return { objects: [], relations: [] };
      return {
        objects: [],
        relations: [{
          entity: joint ? "IfcRelAdheresToElement" : "IfcRelVoidsElement",
          relating: feature.hostId,
          related: [el.id],
        }],
      };
    },
  },
  {
    id: "rc.rebar_aggregates_host",
    label: "Concrete host aggregates its reinforcing bar sets",
    kinds: [RC_KIND.concreteStructure],
    relations(el, elements) {
      const barIds = rebarSetsInModel(elements, el.id)
        .map((r) => r.id)
        .sort();
      if (barIds.length === 0) return { objects: [], relations: [] };
      return {
        objects: [],
        relations: [{ entity: "IfcRelAggregates", relating: el.id, related: barIds }],
      };
    },
  },
];

/** Helper to check if a region has valid positive extents. */
export function isValidConcreteRegion(r: ConcreteRegion): boolean {
  if (!(r.maxXMm > r.minXMm && r.maxYMm > r.minYMm)) return false;
  if (r.topSlope) {
    return r.topSlope.startZMm > r.baseZMm && r.topSlope.endZMm > r.baseZMm;
  }
  return r.topZMm > r.baseZMm;
}
