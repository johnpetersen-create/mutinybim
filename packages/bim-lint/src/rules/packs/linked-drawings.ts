import { canonicalBytes, elementLevel, payloadDigest, elementsOfKind, prepareUnderlayAlignment, resolveUnderlayFrame, resolveUnderlayVectors, underlayHasVectorSource, underlayHostLevelId, underlayTruncationOf, underlayVectorsOf, visibleUnderlayLayerSet, fineLengthText, isCalibrated, unitSystemOf, type DrawingUnderlay } from "@permitzip/bim-kernel";
import { clip, feet } from "../format";
import { emitNotChecked } from "../not-checked";
import type { RuleContext, RuleDef } from "../registry";

/**
 * Coordination against linked discipline drawings (DWG, DXF, vector PDF
 * underlays): a wall or column that sits off the line the drawing shows for
 * it. The measurement is the Spaces panel's Check alignment
 * (`checkUnderlayAlignment`, its default 50 mm tolerance and 600 mm search),
 * so the panel and Manage › Coordination agree. Only "shifted" counts: an
 * element the drawing doesn't show ("unmatched") is not a finding. A plan
 * drawing linked on a level is compared with that level's elements only (the
 * check's plane band would otherwise reach the floor above), and beams are
 * left out: a plan draws them dashed or not at all, and their width is a
 * guess, so a beam over a wall reads as off the wall's face.
 *
 * The finding names the element and the drawing, and its subject is the
 * drawing's revision (its file or content digest, else a fingerprint of its
 * linework), so an acceptance covers that revision only and the finding
 * comes back when a new revision is linked.
 */

const KINDS = ["wall", "column"] as const;

/** Underlays the check can read: calibrated, visible, with vector linework (inline or by digest). */
function checkable(elements: RuleContext["model"]["elements"]): DrawingUnderlay[] {
  return elementsOfKind(elements, "drawing_underlay").filter((u) => isCalibrated(u) && underlayHasVectorSource(u) && u.hidden !== true);
}

/** Whether there is anything to compare against: its host plane is there, and a layer that is on holds linework (or a damaged line). Reads every line, so it is asked only after a comparison failed. */
function drawsLines(elements: RuleContext["model"]["elements"], underlay: DrawingUnderlay): boolean {
  const vectors = underlayVectorsOf(elements, underlay);
  if (!vectors || !resolveUnderlayFrame(elements, underlay)) return false;
  if (vectors.layers.length === 0) return true;
  const visible = visibleUnderlayLayerSet(underlay, elements);
  return vectors.segments.some((s) => !s || visible.has(s[4])) || (vectors.segments3d ?? []).some((s) => !s || visible.has(s[6]));
}

const fingerprints = new WeakMap<object, string>();

/** The drawing revision a finding is about: the original file digest or content digest when the host recorded one, else a hash of its linework. */
function revisionOf(elements: RuleContext["model"]["elements"], u: DrawingUnderlay): string {
  const page = u.source.page ? `#p${u.source.page}` : "";
  // The original file's bytes name the revision best; else the host's content digest or vector record digest.
  const digest = u.source.sourceFileDigest ?? u.source.sourceDigest ?? u.vectorsDigest;
  if (digest) return `${u.source.ref}${page}@${digest}`;
  const vectors = underlayVectorsOf(elements, u);
  if (!vectors) return `${u.source.ref}${page}`;
  let hash = fingerprints.get(vectors);
  if (hash === undefined) {
    // Alignment projects both 2D and 3D linework. Preserve the existing fingerprint for a 2D-only link.
    hash = payloadDigest(canonicalBytes(vectors.segments3d?.length ? [vectors.segments, vectors.segments3d] : vectors.segments));
    fingerprints.set(vectors, hash);
  }
  return `${u.source.ref}${page}@${hash}`;
}

/** The host is part of edit scope, independent of the drawing's own revision. */
function frameInputs(ctx: RuleContext, underlay: DrawingUnderlay): readonly string[] {
  const placement = underlay.placement;
  if (placement?.kind === "view_plane") return [placement.viewId];
  if (placement?.kind === "reference_plane") {
    const plane = ctx.model.elements[placement.referencePlaneId];
    return plane?.kind === "reference_plane" && placement.baseElevationMm === undefined
      ? [plane.id, plane.levelId] : [placement.referencePlaneId];
  }
  const levelId = underlayHostLevelId(underlay);
  return levelId ? [levelId] : [];
}

/** Prepare once per run. The lint engine chooses the candidate walls and columns. */
function drawingChecks(ctx: RuleContext) {
  const out = [];
  for (const underlay of checkable(ctx.model.elements)) {
    const resolvedVectors = resolveUnderlayVectors(ctx.model.elements, underlay);
    if (resolvedVectors.status === "missing") {
      emitNotChecked(ctx, "off-linked-drawing", underlay.id, `Walls and columns not checked against ${clip(underlay.source.name, 60)}`, resolvedVectors.reason);
      continue;
    }
    if (resolvedVectors.status !== "ready") continue;
    let query: ReturnType<typeof prepareUnderlayAlignment>;
    try {
      query = prepareUnderlayAlignment(ctx.model, underlay.id);
    } catch (err) {
      // not skipped: with no plane or no visible line there is nothing to compare, and anything else is reported
      if (!drawsLines(ctx.model.elements, underlay)) continue;
      console.error("[bim-lint] a linked drawing could not be compared", { underlayId: underlay.id, err });
      emitNotChecked(ctx, "off-linked-drawing", underlay.id, `Walls and columns not checked against ${clip(underlay.source.name, 60)}`, err);
      continue;
    }
    const { frame, measure } = query;
    const vectors = resolvedVectors.vectors;
    const truncation = underlayTruncationOf(vectors);
    // Reviewing the source bytes does not cover a different alignment of those bytes.
    // Delay hashing a large file until there is a finding to identify.
    let subject: string | undefined;
    const subjectOf = () => {
      if (subject !== undefined) return subject;
      const basis = payloadDigest(canonicalBytes({
        origin: frame.origin, u: frame.uAxis, v: frame.vAxis, calibration: underlay.calibration,
        hidden: [...(underlay.hiddenLayers ?? [])].sort(),
        layers: vectors.layers.map(layer => [layer.name, layer.visible !== false]),
      }));
      subject = `drawing:${revisionOf(ctx.model.elements, underlay)}@frame:${basis}`;
      return subject;
    };
    const dependencyIds = frameInputs(ctx, underlay);
    if (truncation.truncated && truncation.note) {
      ctx.emit({
        rule: "off-linked-drawing",
        severity: "warning",
        elementIds: [underlay.id],
        dependencyIds,
        subject: `${subjectOf()}:partial`,
        at: { level: frame.hostLabel, x_ft: feet(frame.origin.x), y_ft: feet(frame.origin.y), z_ft: feet(frame.origin.z) },
        message: clip(`${underlay.source.name} was checked as a partial drawing. ${truncation.note}`),
        fix: {
          tool: "bim_run_script",
          hint: "Lines or text omitted at import were not checked. Split or filter the source drawing before linking, or verify omitted layers manually.",
        },
      });
    }
    out.push({ underlay, measure, subjectOf, levelId: underlayHostLevelId(underlay), dependencyIds, partial: truncation.truncated });
  }
  return out;
}

export const linkedDrawingRules: readonly RuleDef[] = [
  {
    id: "off-linked-drawing",
    version: 1,
    pack: "coordination",
    severity: "warning",
    title: "A wall or column off the line a linked CAD or PDF drawing shows for it",
    scope: "element",
    kinds: [...KINDS],
    // A section cut, reference plane or level can move a linked drawing without editing its record.
    reads: ["drawing_underlay", "underlay_vectors", "level", "view", "reference_plane"],
    available: (a) => (checkable(a.model.elements).length > 0 ? null : "No scaled CAD or vector PDF drawing is linked"),
    run: (ctx, el) => {
      const checks = ctx.once("off-linked-drawing", () => drawingChecks(ctx));
      const level = elementLevel(ctx.model.elements, el);
      for (const { underlay, measure, subjectOf, levelId, dependencyIds, partial } of checks) {
        if (levelId !== undefined && level?.id !== levelId) continue;
        const item = measure(el);
        if (item?.status !== "shifted" || item.offsetMm === null) continue;
        const units = unitSystemOf(ctx.model);
        const name = ctx.name(el.id);
        const box = ctx.body(el.id)?.box;
        const layer = item.nearestLayer ? ` (${item.nearestLayer})` : "";
        const partialSuffix = partial ? " [partial drawing]" : "";
        ctx.emit({
          rule: "off-linked-drawing",
          severity: "warning",
          elementIds: [el.id, underlay.id],
          dependencyIds,
          subject: subjectOf(),
          at: box
            ? { level: level?.name ?? ctx.levelNameOf(el), x_ft: feet((box.min.x + box.max.x) / 2), y_ft: feet((box.min.y + box.max.y) / 2), z_ft: feet((box.min.z + box.max.z) / 2) }
            : { level: level?.name ?? ctx.levelNameOf(el), x_ft: 0, y_ft: 0, z_ft: 0 },
          message: clip(`${name} is ${fineLengthText(item.offsetMm, units)} off ${underlay.source.name}${layer}${partialSuffix}`),
          fix: {
            tool: "bim_move_elements",
            hint: "Check the layer, matching faces and drawing alignment before moving anything. The nearest line may be a grid.",
          },
        });
      }
    },
  },
];
