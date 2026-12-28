// SPDX-License-Identifier: Apache-2.0
import { qty, to } from "@permitzip/bim-units";
import {
  asElementId, DEFAULT_PHASE_ID, draftElements, elementsOfKind, finish, guard, isLiveElement,
  organizationOf, ORGANIZATION_SETTINGS_ID, partFootprint, phaseStatusAt, refuse, runOuterSize, TrackedReader, unitSystemOf,
  type BimElement, type ModelState, type RunInsulation, type RunSize, type Vec2,
} from "@permitzip/bim-kernel";
import { OUTER_DIAMETER_KEY, type PackCommandDef } from "@permitzip/bim-pack/runtime";
import { decodeGradingRecord } from "./surfaces";
import { excavate } from "./bucket-mesh";
import { bucketCutSchema, bucketReceipts, makeBucketReceipt, MAX_BUCKET_RECEIPTS, type Bite } from "./bucket-receipts";

export { bucketCutSchema, bucketHaulSummary, bucketReceipts } from "./bucket-receipts";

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

/**
 * Take one axis-aligned pyramidal bite from a proposed surface and save a
 * receipt for replay and haul totals. This is a quantity study only.
 */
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
      if (prior.length >= MAX_BUCKET_RECEIPTS) refuse("invalid_value", "This surface already holds 2,000 bites.", [id]);
      const { points, faces } = excavate(decoded.surface, b);
      const row = makeBucketReceipt(b, phaseId, prior.length + 1);
      if (!row.success) refuse("invalid_value", "Check truck capacity and density.");
      const working = draftElements(model.elements);
      const changed = Object.assign({}, stored, { points, faces, bucketReceipts: [...prior, row.data] });
      if (!decodeGradingRecord(changed).ok) refuse("invalid_value", "The cut would damage the surface. Move the bucket.");
      working[id] = changed;
      const { loadsLow, loadsHigh, bankM3 } = row.data;
      const trucks = loadsLow === loadsHigh ? loadsLow : `${loadsLow} to ${loadsHigh}`;
      const unit = unitSystemOf(model) === "metric" ? "m3" : "yd3";
      const inPlace = Number(to(qty("volume", bankM3, "m3"), unit).toPrecision(4));
      return finish(reader, working, [id], [], () => [], {
        summary: [`Cut ${inPlace} ${unit.replace("3", "³")} in place from ${decoded.surface.name} for ${b.label}: ${trucks} ${trucks === 1 ? "load" : "loads"}.`],
      });
    });
  },
};
