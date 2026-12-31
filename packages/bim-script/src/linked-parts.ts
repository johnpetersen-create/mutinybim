import {
  existingLinkedCopy,
  extractLinkedWalls,
  linkedCopyDeltas as kernelLinkedCopyDeltas,
  linkedElementPose,
  linkedSurfaceCopyStampOf,
  linkedWallFrame,
  withLinkedWallMount,
  resolveLinkedWallHost,
  snapToLinkedWallFace,
  unitSystemOf,
  type Level,
  type LinkedCopyChangeKind,
  type LinkedCopyDeltaStatus,
  type LinkedCopyStamp,
  type LinkedSurfaceElement,
  type LinkedSurfaceSource,
  type LinkedWallSegment,
  type PartInstance,
} from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { units } from "./define";
import { equipment, type PlaceSpec } from "./kit-building";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

/**
 * 1-for-1 Linked IFC -> Native Part converter and revision delta tracking.
 *
 * Composes the kernel's linked-copy provenance (`set_element_linked_copy` + `linkedCopyDeltas`),
 * `equipment.place` (including `onLinkedWall` snapping), and `documents.hideLinkedElements` so
 * scripts, lint checks, and the editor share one source of truth.
 */

export interface LinkedPartRule {
  /** Match linked elements by IFC occurrence class (e.g. `"IfcSanitaryTerminal"`, `"IfcLightFixture"`, or a list). */
  readonly ifcClass?: string | readonly string[];
  /** Optional case-insensitive substring or regex matched against the linked element's `typeName` or `name`. */
  readonly match?: string | RegExp;
  /** Native part type id to place (e.g. `"builtin:water-closet-floor@1"`, `"builtin:troffer-2x4-led-em@1"`). */
  readonly partType: string;
  /** Optional discipline override for placed parts. */
  readonly discipline?: PlaceSpec["discipline"];
  /** Optional mark prefix numbered sequentially (e.g. `"WC-"` -> `"WC-1"`, `"WC-2"`). */
  readonly markPrefix?: string;
  /** Optional plan rotation offset in degrees added on top of the linked element's orientation. */
  readonly rotationOffsetDeg?: number;
  /** Optional fixed mounting height above the level (overrides the linked element's base elevation). */
  readonly height?: Measure;
  /** Optional instance parameter values applied to each converted part. */
  readonly values?: PlaceSpec["values"];
  /**
   * When true (or options), snap and orient each converted part perpendicular to the nearest linked IFC
   * wall finish face (`linked_wall_face` host).
   */
  readonly hostOnLinkedWall?: boolean | { readonly maxDistance?: Measure; readonly offset?: Measure };
}

export interface ConvertLinkedPartsSpec {
  /** Linked model placement id or modelId from `ctx.model.linkedModels()`. Omit to match all loaded linked models. */
  readonly linkedModelId?: string;
  /** Target level id or name to filter linked elements and place parts on. Omit to pick the level at or below each element. */
  readonly level?: string;
  /** Optional subset of linked IFC GlobalIds to convert. */
  readonly globalIds?: readonly string[];
  /** Ordered conversion rules (the first matching rule wins for each linked element). */
  readonly rules: readonly LinkedPartRule[];
  /** Behaviour when a linked element already has a converted native part: `"skip"` (default, idempotent) or `"update"`. */
  readonly onExisting?: "skip" | "update";
  /** Optional views (by id or name) where converted linked IFC elements are hidden so native parts replace them cleanly. */
  readonly hideInViews?: readonly string[];
}

export interface ConvertedLinkedPart {
  readonly partId: string;
  readonly typeId: string;
  readonly mark: string | null;
  readonly levelId: string;
  readonly linkedModelId: string;
  readonly globalId: string;
  readonly ifcClass: string;
  readonly typeName: string | null;
  readonly name: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly offsetMm: number;
  readonly rotationDeg: number;
  readonly hostedOnLinkedWall: { readonly globalId: string; readonly side: 1 | -1; readonly stationMm: number } | null;
  readonly action: "created" | "updated";
}

export interface ConvertLinkedPartsResult {
  readonly converted: readonly ConvertedLinkedPart[];
  readonly skippedExisting: readonly { readonly partId: string; readonly linkedModelId: string; readonly globalId: string; readonly name: string }[];
  readonly unmatched: readonly { readonly linkedModelId: string; readonly globalId: string; readonly ifcClass: string; readonly typeName: string | null; readonly name: string }[];
  readonly counts: {
    readonly created: number;
    readonly updated: number;
    readonly skippedExisting: number;
    readonly unmatched: number;
    readonly hostedOnWall: number;
  };
}

export interface LinkedCopyDeltasOptions {
  /** Filter to one linked model placement id or modelId. */
  readonly linkedModelId?: string;
  /** Filter to specific native element kinds (e.g. `["part"]`). */
  readonly kinds?: readonly string[];
  /** Linear move tolerance (default 2 mm). */
  readonly moveTolerance?: Measure;
  /** Angular rotation tolerance in degrees (default 1°). */
  readonly rotateToleranceDeg?: number;
  /** When true, return only rows whose linked source moved, rotated, changed type/geometry, or was deleted. */
  readonly onlyChanged?: boolean;
}

export interface LinkedCopyDeltaEntry {
  readonly elementId: string;
  readonly kind: string;
  readonly mark: string | null;
  readonly typeId: string | null;
  readonly linkedModelId: string;
  readonly sourceLabel: string;
  readonly globalId: string;
  readonly recordedVersion: string;
  readonly currentVersion: string;
  readonly status: LinkedCopyDeltaStatus;
  readonly changes: readonly LinkedCopyChangeKind[];
  readonly shiftMm: number | null;
  readonly elevationShiftMm: number | null;
  readonly rotationDeltaDeg: number | null;
  readonly previousIfcClass: string | null;
  readonly currentIfcClass: string | null;
  readonly previousTypeName: string | null;
  readonly currentTypeName: string | null;
  readonly currentName: string | null;
  readonly words: string;
}

export interface LinkedCopyDeltasRead {
  readonly summary: {
    readonly total: number;
    readonly current: number;
    readonly moved: number;
    readonly rotated: number;
    readonly typeChanged: number;
    readonly changed: number;
    readonly deleted: number;
    readonly notLoaded: number;
  };
  readonly rows: readonly LinkedCopyDeltaEntry[];
}

export interface SyncLinkedPartsSpec {
  /** Filter to one linked model placement id or modelId. */
  readonly linkedModelId?: string;
  /** Optional subset of converted native element ids to sync. */
  readonly elementIds?: readonly string[];
  /** `"update"` (default): move/rotate/re-seat native parts to match the revised linked IFC and refresh stamps. `"keep"`: keep native parts as-is and acknowledge the new linked revision. */
  readonly action?: "update" | "keep";
  /** When true with `action: "update"`, delete converted parts whose source IFC element was removed in the new linked revision. Default false (flags them in `removed` without deleting). */
  readonly deleteRemoved?: boolean;
  /** Linear move tolerance (default 2 mm). */
  readonly moveTolerance?: Measure;
  /** Angular rotation tolerance in degrees (default 1°). */
  readonly rotateToleranceDeg?: number;
  /** Maximum snap distance when re-hosting linked-wall-mounted parts onto moved linked walls (default 1500 mm). */
  readonly wallSnapMaxDistance?: Measure;
}

export interface SyncLinkedPartsResult {
  readonly action: "update" | "keep";
  readonly updated: readonly { readonly elementId: string; readonly globalId: string; readonly changes: readonly LinkedCopyChangeKind[]; readonly rehosted: boolean }[];
  readonly kept: readonly { readonly elementId: string; readonly globalId: string; readonly status: LinkedCopyDeltaStatus }[];
  readonly deleted: readonly { readonly elementId: string; readonly globalId: string }[];
  readonly removed: readonly { readonly elementId: string; readonly globalId: string; readonly words: string }[];
  readonly typeChanged: readonly { readonly elementId: string; readonly globalId: string; readonly previousTypeName: string | null; readonly currentTypeName: string | null; readonly previousIfcClass: string | null; readonly currentIfcClass: string | null }[];
  readonly unchanged: number;
  readonly notLoaded: number;
}

const RULE_OPTIONS = knownOptionKeys<LinkedPartRule>({
  ifcClass: true, match: true, partType: true, discipline: true, markPrefix: true, rotationOffsetDeg: true, height: true, values: true, hostOnLinkedWall: true,
});
const CONVERT_OPTIONS = knownOptionKeys<ConvertLinkedPartsSpec>({
  linkedModelId: true, level: true, globalIds: true, rules: true, onExisting: true, hideInViews: true,
});
const DELTAS_OPTIONS = knownOptionKeys<LinkedCopyDeltasOptions>({
  linkedModelId: true, kinds: true, moveTolerance: true, rotateToleranceDeg: true, onlyChanged: true,
});
const SYNC_OPTIONS = knownOptionKeys<SyncLinkedPartsSpec>({
  linkedModelId: true, elementIds: true, action: true, deleteRemoved: true, moveTolerance: true, rotateToleranceDeg: true, wallSnapMaxDistance: true,
});

function toMm(value: Measure, label: string): number {
  const n = measureIn(value, "mm");
  if (!Number.isFinite(n)) throw new ScriptRunError(`${label} must be a finite length.`);
  return n;
}

function normalizeAngleDeltaDeg(deg: number): number {
  let d = ((deg % 360) + 540) % 360 - 180;
  if (d <= -180) d += 360;
  return Math.round(d * 10) / 10;
}

function requireLinkedSources(ctx: ScriptContext, helper: string): readonly LinkedSurfaceSource[] {
  const slice = sliceOf(ctx);
  if (slice && !slice.reads.linked && !(slice.linkedSources && slice.linkedSources.length > 0)) {
    throw new ScriptReadError(`${helper} reads linked IFC models: set reads.linked to true.`);
  }
  return slice?.linkedSources ?? [];
}

function resolveLevelByRef(levels: readonly Level[], ref: string, helper: string): Level {
  const exact = levels.find((l) => l.id === ref);
  if (exact) return exact;
  const key = ref.trim().toLowerCase();
  const named = levels.find((l) => l.name.trim().toLowerCase() === key);
  if (named) return named;
  throw new ScriptRunError(`${helper}: level "${ref}" wasn't found. Include reads.levels: true and check the level id or name.`);
}

function pickLevelForElevation(levels: readonly Level[], baseMm: number): Level {
  let best: Level | null = null;
  for (const level of levels) {
    if (level.elevationMm <= baseMm + 150 && (!best || level.elevationMm > best.elevationMm)) best = level;
  }
  const fallback = best ?? levels[0];
  if (!fallback) throw new ScriptRunError("ifc.convertLinkedParts needs at least one level in the model.");
  return fallback;
}

function nextLevelElevation(levels: readonly Level[], level: Level): number | undefined {
  let upper: number | undefined;
  for (const other of levels) {
    if (other.elevationMm > level.elevationMm + 1 && (upper === undefined || other.elevationMm < upper)) {
      upper = other.elevationMm;
    }
  }
  return upper;
}

function inStoreyBand(el: LinkedSurfaceElement, baseMm: number, upperMm: number | undefined): boolean {
  const z0 = el.box[2];
  const z1 = el.box[5];
  const tol = 150;
  if (z1 - z0 <= tol) {
    if (z0 < baseMm - tol) return false;
    if (upperMm !== undefined && z0 >= upperMm - tol) return false;
    return true;
  }
  if (z1 <= baseMm + 1) return false;
  if (upperMm !== undefined && z0 >= upperMm - tol) return false;
  return true;
}

function ruleMatches(rule: LinkedPartRule, el: LinkedSurfaceElement): boolean {
  if (rule.ifcClass !== undefined) {
    const classes = (typeof rule.ifcClass === "string" ? [rule.ifcClass] : rule.ifcClass).map((c) => c.trim().toUpperCase());
    if (!classes.includes(el.ifcClass.toUpperCase())) return false;
  }
  if (rule.match !== undefined) {
    const haystack = `${el.typeName ?? ""} ${el.name ?? ""}`.trim();
    if (typeof rule.match === "string") {
      if (!haystack.toLowerCase().includes(rule.match.trim().toLowerCase())) return false;
    } else if (!rule.match.test(haystack)) {
      return false;
    }
  }
  return true;
}

function matchingSources(sources: readonly LinkedSurfaceSource[], linkedModelId: string | undefined): readonly LinkedSurfaceSource[] {
  if (!linkedModelId) return sources;
  const req = linkedModelId.trim();
  const exact = sources.filter((s) => (s.linkId ?? s.modelId) === req);
  if (exact.length > 0) return exact;
  return sources.filter((s) => s.modelId === req);
}

/** Use the converter's placement selection, retaining an unloaded id so it still counts as not loaded. */
function copyFilter(sources: readonly LinkedSurfaceSource[], id: string | undefined) {
  if (id === undefined) return {};
  const matches = id ? matchingSources(sources, id) : [];
  if (!matches.length) return { linkId: id };
  return { linkIds: new Set(matches.map(s => s.linkId ?? s.modelId)) };
}

/** 1-for-1 linked IFC element to native part converter with provenance stamping and optional linked-wall hosting. */
export function convertLinkedPartsImpl(ctx: ScriptContext, spec: ConvertLinkedPartsSpec): ConvertLinkedPartsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError("ifc.convertLinkedParts needs a spec object with `rules`.");
  }
  assertKnownOptions(spec, CONVERT_OPTIONS, "ifc.convertLinkedParts");
  if (!Array.isArray(spec.rules as unknown) || spec.rules.length === 0) {
    throw new ScriptRunError("ifc.convertLinkedParts needs at least one mapping rule in `rules`.");
  }
  const rules: readonly LinkedPartRule[] = spec.rules;
  for (const [i, rule] of rules.entries()) {
    assertKnownOptions(rule, RULE_OPTIONS, `ifc.convertLinkedParts rules[${i}]`);
    if (typeof rule.partType !== "string" || !rule.partType.trim()) {
      throw new ScriptRunError(`ifc.convertLinkedParts rules[${i}] needs a non-empty partType.`);
    }
    if (rule.ifcClass === undefined && rule.match === undefined) {
      throw new ScriptRunError(`ifc.convertLinkedParts rules[${i}] needs \`ifcClass\` or \`match\` to select linked IFC elements.`);
    }
  }
  const onExisting = spec.onExisting ?? "skip";
  if (onExisting !== "skip" && onExisting !== "update") {
    throw new ScriptRunError(`ifc.convertLinkedParts: onExisting must be "skip" or "update", not "${String(onExisting)}".`);
  }

  const slice = sliceOf(ctx);
  if (slice && !sliceHoldsAll(slice, "part")) {
    throw new ScriptReadError('ifc.convertLinkedParts checks existing converted parts: include "part" in reads.kinds (or set reads.all to true).');
  }
  const levels = ctx.model.levels();
  if (levels.length === 0) throw new ScriptRunError("ifc.convertLinkedParts needs at least one level in the model.");
  const targetLevel = spec.level !== undefined ? resolveLevelByRef(levels, spec.level, "ifc.convertLinkedParts") : null;
  const targetUpperMm = targetLevel ? nextLevelElevation(levels, targetLevel) : undefined;
  const sources = matchingSources(requireLinkedSources(ctx, "ifc.convertLinkedParts"), spec.linkedModelId);
  const globalFilter = spec.globalIds ? new Set(spec.globalIds) : null;

  const converted: ConvertedLinkedPart[] = [];
  const skippedExisting: { readonly partId: string; readonly linkedModelId: string; readonly globalId: string; readonly name: string }[] = [];
  const unmatched: { readonly linkedModelId: string; readonly globalId: string; readonly ifcClass: string; readonly typeName: string | null; readonly name: string }[] = [];
  const stampsToWrite: { elementId: string; stamp: LinkedCopyStamp }[] = [];
  const hiddenByLink = new Map<string, string[]>();
  const prefixCounters = new Map<string, number>();

  const existingMarks = onWorking(ctx, "ifc.convertLinkedParts", (model) => {
    const marks = new Set<string>();
    for (const el of Object.values(model.elements)) {
      if (el.kind === "part" && !("deleted" in el && el.deleted) && el.mark) marks.add(el.mark);
    }
    return marks;
  });

  const allocateMark = (prefix: string): string => {
    let n = (prefixCounters.get(prefix) ?? 0) + 1;
    while (existingMarks.has(`${prefix}${n}`)) n += 1;
    prefixCounters.set(prefix, n);
    const mark = `${prefix}${n}`;
    existingMarks.add(mark);
    return mark;
  };

  let created = 0;
  let updated = 0;
  let hostedOnWall = 0;

  for (const source of sources) {
    const linkId = source.linkId ?? source.modelId;
    const wallsByLevel = new Map<string, readonly LinkedWallSegment[]>();
    const wallsFor = (levelId: string): readonly LinkedWallSegment[] => {
      let cached = wallsByLevel.get(levelId);
      if (!cached) {
        const level = levels.find((l) => l.id === levelId);
        cached = extractLinkedWalls([source], level ? { elevationMm: level.elevationMm } : {});
        wallsByLevel.set(levelId, cached);
      }
      return cached;
    };

    for (const el of source.elements) {
      if (globalFilter && !globalFilter.has(el.globalId)) continue;
      if (targetLevel && !inStoreyBand(el, targetLevel.elevationMm, targetUpperMm)) continue;

      const rule = rules.find((r) => ruleMatches(r, el));
      if (!rule) {
        if (globalFilter) {
          unmatched.push({ linkedModelId: linkId, globalId: el.globalId, ifcClass: el.ifcClass, typeName: el.typeName ?? null, name: el.name || el.ifcClass });
        }
        continue;
      }

      const pose = linkedElementPose(el);
      const level = targetLevel ?? pickLevelForElevation(levels, pose.baseMm);
      const offsetMm = rule.height !== undefined ? Math.round(toMm(rule.height, "height")) : Math.max(0, Math.round(pose.baseMm - level.elevationMm));
      const baseRotationDeg = normalizeAngleDeltaDeg(pose.rotationDeg + (rule.rotationOffsetDeg ?? 0));
      const stamp = linkedSurfaceCopyStampOf(source, el);

      // Resolve optional linked-wall hosting.
      let wallSnap: ReturnType<typeof snapToLinkedWallFace> = null;
      let faceOffsetMm: number | undefined;
      if (rule.hostOnLinkedWall) {
        const wallOpts = typeof rule.hostOnLinkedWall === "object" ? rule.hostOnLinkedWall : {};
        const maxDistanceMm = wallOpts.maxDistance !== undefined ? toMm(wallOpts.maxDistance, "hostOnLinkedWall.maxDistance") : 1500;
        faceOffsetMm = wallOpts.offset !== undefined ? toMm(wallOpts.offset, "hostOnLinkedWall.offset") : undefined;
        const z = level.elevationMm + offsetMm;
        const levelWalls = wallsFor(level.id);
        const atZ = levelWalls.filter((w) => w.baseMm <= z && z < w.topMm);
        wallSnap = snapToLinkedWallFace(pose.center, atZ.length > 0 ? atZ : levelWalls, { maxDistanceMm });
      }

      const existing = onWorking(ctx, "ifc.convertLinkedParts", (model) => existingLinkedCopy(model.elements, linkId, el.globalId));
      if (existing) {
        if (onExisting === "skip") {
          skippedExisting.push({ partId: existing.id, linkedModelId: linkId, globalId: el.globalId, name: el.name || el.ifcClass });
          continue;
        }
        if (existing.kind === "part") {
          const previous = existing.host?.kind === "linked_wall_face" ? existing.host : undefined;
          const targetHost = wallSnap ? withLinkedWallMount(wallSnap.host, {
            frontAxis: previous?.frontAxis,
            faceOffsetMm: faceOffsetMm ?? previous?.faceOffsetMm,
          }) : null;
          const targetFrame = targetHost ? linkedWallFrame(targetHost) : null;
          const targetPos = targetFrame ? targetFrame.position : pose.center;
          const targetRot = targetFrame ? targetFrame.rotationDeg : baseRotationDeg;
          const dx = Math.round((targetPos.x - existing.position.x) * 10) / 10;
          const dy = Math.round((targetPos.y - existing.position.y) * 10) / 10;
          const dz = offsetMm - existing.offsetMm;
          if (targetHost) {
            ctx.edit({ type: "set_part_host", ids: [existing.id], host: targetHost, seat: true });
            if (Math.abs(dz) > 0.5) ctx.edit({ type: "move_elements", ids: [existing.id], delta: { x: 0, y: 0 }, dzMm: dz });
          } else {
            if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || Math.abs(dz) > 0.5) {
              ctx.edit({ type: "move_elements", ids: [existing.id], delta: { x: dx, y: dy }, ...(Math.abs(dz) > 0.5 ? { dzMm: dz } : {}) });
            }
            const dRot = normalizeAngleDeltaDeg(targetRot - existing.rotationDeg);
            if (Math.abs(dRot) > 0.5) ctx.edit({ type: "rotate_elements", ids: [existing.id], angleDeg: dRot });
          }
          stampsToWrite.push({ elementId: existing.id, stamp });
          updated += 1;
          if (targetHost) hostedOnWall += 1;
          converted.push({
            partId: existing.id,
            typeId: existing.typeId,
            mark: existing.mark || null,
            levelId: existing.levelId,
            linkedModelId: linkId,
            globalId: el.globalId,
            ifcClass: el.ifcClass.toUpperCase(),
            typeName: el.typeName ?? null,
            name: el.name || el.ifcClass,
            position: targetPos,
            offsetMm,
            rotationDeg: targetRot,
            hostedOnLinkedWall: targetHost ? { globalId: targetHost.globalId, side: targetHost.side, stationMm: targetHost.stationMm } : null,
            action: "updated",
          });
          let list = hiddenByLink.get(linkId);
          if (!list) hiddenByLink.set(linkId, (list = []));
          list.push(el.globalId);
          continue;
        }
      }

      const mark = rule.markPrefix ? allocateMark(rule.markPrefix) : undefined;
      const wallSpec = wallSnap
        ? {
            linkedModelId: wallSnap.host.linkedModelId,
            globalId: wallSnap.host.globalId,
            maxDistance: units.mm(Math.max(wallSnap.distanceMm + 50, 1500)),
            ...(faceOffsetMm !== undefined ? { offset: units.mm(faceOffsetMm) } : {}),
          }
        : undefined;

      const placed = equipment.place(ctx, {
        type: rule.partType,
        level: level.id,
        at: { x: units.mm(pose.center.x), y: units.mm(pose.center.y) },
        ...(offsetMm !== 0 ? { height: units.mm(offsetMm) } : {}),
        ...(wallSpec ? { onLinkedWall: wallSpec } : { rotationDeg: baseRotationDeg }),
        ...(mark ? { mark } : {}),
        ...(rule.discipline !== undefined ? { discipline: rule.discipline } : {}),
        ...(rule.values ? { values: rule.values } : {}),
      });

      const placedFrame = wallSnap ? linkedWallFrame(withLinkedWallMount(wallSnap.host, { faceOffsetMm })) : null;
      stampsToWrite.push({ elementId: placed.id, stamp });
      created += 1;
      if (wallSnap) hostedOnWall += 1;
      converted.push({
        partId: placed.id,
        typeId: rule.partType,
        mark: mark ?? null,
        levelId: level.id,
        linkedModelId: linkId,
        globalId: el.globalId,
        ifcClass: el.ifcClass.toUpperCase(),
        typeName: el.typeName ?? null,
        name: el.name || el.ifcClass,
        position: placedFrame ? placedFrame.position : pose.center,
        offsetMm,
        rotationDeg: placedFrame ? placedFrame.rotationDeg : baseRotationDeg,
        hostedOnLinkedWall: wallSnap ? { globalId: wallSnap.host.globalId, side: wallSnap.host.side, stationMm: wallSnap.host.stationMm } : null,
        action: "created",
      });

      let list = hiddenByLink.get(linkId);
      if (!list) hiddenByLink.set(linkId, (list = []));
      list.push(el.globalId);
    }
  }

  if (stampsToWrite.length > 0) {
    ctx.edit({ type: "set_element_linked_copy", stamps: stampsToWrite });
  }

  if (spec.hideInViews?.length) {
    for (const viewRef of spec.hideInViews) {
      for (const [link, ids] of hiddenByLink) {
        if (ids.length > 0) documents.hideLinkedElements(ctx, viewRef, { link, globalIds: ids });
      }
    }
  }

  return {
    converted,
    skippedExisting,
    unmatched,
    counts: {
      created,
      updated,
      skippedExisting: skippedExisting.length,
      unmatched: unmatched.length,
      hostedOnWall,
    },
  };
}

/** Read revision deltas for all converted/copied linked elements against the currently loaded linked IFC sources. */
export function linkedCopyDeltasImpl(ctx: ScriptContext, options: LinkedCopyDeltasOptions = {}): LinkedCopyDeltasRead {
  assertKnownOptions(options, DELTAS_OPTIONS, "ifc.linkedCopyDeltas");
  const sources = requireLinkedSources(ctx, "ifc.linkedCopyDeltas");
  const moveToleranceMm = options.moveTolerance !== undefined ? toMm(options.moveTolerance, "moveTolerance") : undefined;
  const report = onWorking(ctx, "ifc.linkedCopyDeltas", (model) =>
    kernelLinkedCopyDeltas(model.elements, sources, {
      ...copyFilter(sources, options.linkedModelId),
      ...(options.kinds !== undefined ? { kinds: options.kinds } : {}),
      ...(moveToleranceMm !== undefined ? { moveToleranceMm } : {}),
      ...(options.rotateToleranceDeg !== undefined ? { rotateToleranceDeg: options.rotateToleranceDeg } : {}),
      units: unitSystemOf(model),
    }),
  );
  const filtered = options.onlyChanged ? report.rows.filter((r) => r.status !== "current") : report.rows;
  return {
    summary: {
      total: report.total,
      current: report.current,
      moved: report.moved,
      rotated: report.rotated,
      typeChanged: report.typeChanged,
      changed: report.changed,
      deleted: report.deleted,
      notLoaded: report.notLoaded,
    },
    rows: filtered.map((r) => ({
      elementId: r.elementId,
      kind: r.kind,
      mark: r.mark ?? null,
      typeId: r.typeId ?? null,
      linkedModelId: r.linkId,
      sourceLabel: r.sourceLabel,
      globalId: r.globalId,
      recordedVersion: r.recordedVersion,
      currentVersion: r.currentVersion,
      status: r.status,
      changes: r.changes,
      shiftMm: r.shiftMm,
      elevationShiftMm: r.elevationShiftMm,
      rotationDeltaDeg: r.rotationDeltaDeg,
      previousIfcClass: r.previousIfcClass,
      currentIfcClass: r.currentIfcClass,
      previousTypeName: r.previousTypeName,
      currentTypeName: r.currentTypeName,
      currentName: r.currentName,
      words: r.words,
    })),
  };
}

/** Sync or acknowledge converted native parts when a linked IFC model updates to a newer revision. */
export function syncLinkedPartsImpl(ctx: ScriptContext, spec: SyncLinkedPartsSpec = {}): SyncLinkedPartsResult {
  assertKnownOptions(spec, SYNC_OPTIONS, "ifc.syncLinkedParts");
  const action = spec.action ?? "update";
  if (action !== "update" && action !== "keep") {
    throw new ScriptRunError(`ifc.syncLinkedParts: action must be "update" or "keep", not "${String(action)}".`);
  }
  const sources = requireLinkedSources(ctx, "ifc.syncLinkedParts");
  const moveToleranceMm = spec.moveTolerance !== undefined ? toMm(spec.moveTolerance, "moveTolerance") : undefined;
  const wallSnapMaxMm = spec.wallSnapMaxDistance !== undefined ? toMm(spec.wallSnapMaxDistance, "wallSnapMaxDistance") : 1500;
  const idFilter = spec.elementIds ? new Set(spec.elementIds) : null;

  const report = onWorking(ctx, "ifc.syncLinkedParts", (model) =>
    kernelLinkedCopyDeltas(model.elements, sources, {
      ...copyFilter(sources, spec.linkedModelId),
      kinds: ["part"],
      ...(moveToleranceMm !== undefined ? { moveToleranceMm } : {}),
      ...(spec.rotateToleranceDeg !== undefined ? { rotateToleranceDeg: spec.rotateToleranceDeg } : {}),
      units: unitSystemOf(model),
    }),
  );

  const updated: { readonly elementId: string; readonly globalId: string; readonly changes: readonly LinkedCopyChangeKind[]; readonly rehosted: boolean }[] = [];
  const kept: { readonly elementId: string; readonly globalId: string; readonly status: LinkedCopyDeltaStatus }[] = [];
  const deleted: { readonly elementId: string; readonly globalId: string }[] = [];
  const removed: { readonly elementId: string; readonly globalId: string; readonly words: string }[] = [];
  const typeChanged: { readonly elementId: string; readonly globalId: string; readonly previousTypeName: string | null; readonly currentTypeName: string | null; readonly previousIfcClass: string | null; readonly currentIfcClass: string | null }[] = [];
  const stamps: { elementId: string; stamp: LinkedCopyStamp | null }[] = [];
  const toDelete: string[] = [];
  let unchanged = 0;

  for (const row of report.rows) {
    if (idFilter && !idFilter.has(row.elementId)) continue;
    if (row.status === "current") {
      unchanged += 1;
      continue;
    }
    const source = sources.find((s) => (s.linkId ?? s.modelId) === row.linkId) ?? sources.find((s) => s.modelId === row.linkId);
    if (action === "keep") {
      stamps.push({
        elementId: row.elementId,
        stamp: row.status === "deleted" || !row.sourceElement || !source ? null : linkedSurfaceCopyStampOf(source, row.sourceElement),
      });
      kept.push({ elementId: row.elementId, globalId: row.globalId, status: row.status });
      continue;
    }

    if (row.status === "deleted" || !row.sourceElement || !row.currentPose || !source) {
      if (spec.deleteRemoved) {
        toDelete.push(row.elementId);
        deleted.push({ elementId: row.elementId, globalId: row.globalId });
      } else {
        removed.push({ elementId: row.elementId, globalId: row.globalId, words: row.words });
      }
      continue;
    }

    const part = onWorking(ctx, "ifc.syncLinkedParts", (m) => m.elements[row.elementId] as PartInstance | undefined);
    if (!part || part.kind !== "part") continue;

    if (row.changes.includes("type_changed")) {
      typeChanged.push({
        elementId: row.elementId,
        globalId: row.globalId,
        previousTypeName: row.previousTypeName,
        currentTypeName: row.currentTypeName,
        previousIfcClass: row.previousIfcClass,
        currentIfcClass: row.currentIfcClass,
      });
    }

    let rehosted = false;
    const prevSnap = row.previousSnapshot;
    const dz = prevSnap ? Math.round(row.currentPose.baseMm - prevSnap.baseMm) : 0;

    if (part.host?.kind === "linked_wall_face") {
      const level = onWorking(ctx, "ifc.syncLinkedParts", (m) => m.elements[part.levelId]);
      const levelElev = level?.kind === "level" ? level.elevationMm : undefined;
      const walls = extractLinkedWalls([source], levelElev !== undefined ? { elevationMm: levelElev } : {});
      let nextHost = resolveLinkedWallHost(part.host, walls);
      if (!nextHost || row.changes.includes("moved")) {
        const snap = snapToLinkedWallFace(row.currentPose.center, walls, { maxDistanceMm: wallSnapMaxMm });
        if (snap) {
          nextHost = withLinkedWallMount(snap.host, part.host);
        }
      }
      if (nextHost) {
        ctx.edit({ type: "set_part_host", ids: [part.id], host: nextHost, seat: true });
        rehosted = true;
      }
      if (Math.abs(dz) > 0.5) {
        ctx.edit({ type: "move_elements", ids: [part.id], delta: { x: 0, y: 0 }, dzMm: dz });
      }
    } else {
      const dx = Math.round((row.currentPose.center.x - part.position.x) * 10) / 10;
      const dy = Math.round((row.currentPose.center.y - part.position.y) * 10) / 10;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || Math.abs(dz) > 0.5) {
        ctx.edit({ type: "move_elements", ids: [part.id], delta: { x: dx, y: dy }, ...(Math.abs(dz) > 0.5 ? { dzMm: dz } : {}) });
      }
      const dRot = prevSnap
        ? normalizeAngleDeltaDeg(row.currentPose.rotationDeg - prevSnap.rotationDeg)
        : normalizeAngleDeltaDeg(row.currentPose.rotationDeg - part.rotationDeg);
      if (Math.abs(dRot) > 0.5) {
        ctx.edit({ type: "rotate_elements", ids: [part.id], angleDeg: dRot });
      }
    }

    stamps.push({ elementId: part.id, stamp: linkedSurfaceCopyStampOf(source, row.sourceElement) });
    updated.push({ elementId: part.id, globalId: row.globalId, changes: row.changes, rehosted });
  }

  if (toDelete.length > 0) {
    ctx.edit({ type: "delete_elements", ids: toDelete, policy: "cascade" });
  }
  if (stamps.length > 0) {
    ctx.edit({ type: "set_element_linked_copy", stamps });
  }

  return {
    action,
    updated,
    kept,
    deleted,
    removed,
    typeChanged,
    unchanged,
    notLoaded: report.notLoaded,
  };
}
