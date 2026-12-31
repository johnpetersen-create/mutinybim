// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { isDeterminationRecord } from "../graph/records";
import { spaceAt } from "../spaces/space-index";
import { wallFaceFrame } from "../spatial";
import { elementsOfKind } from "../store";
import type { ModelState, PartInstance } from "../types";

const name = z.string().trim().min(1).max(160);
const layout = z
  .strictObject({
    source: name,
    label: name,
    typeIds: z.array(name).min(1).max(64),
    count: z.number().int().min(0).max(10000),
    targets: z
      .array(
        z.strictObject({
          use: name,
          x: z.number().finite(),
          y: z.number().finite(),
          toleranceMm: z.number().positive().max(10000),
          wallId: name.optional(),
          heightMm: z.number().finite().optional(),
        }),
      )
      .max(64)
      .optional(),
  })
  .refine((v) => (v.targets?.length ?? 0) <= v.count, "Each use needs a separate location.");
const key = "client.layout.v1";

/** Model-visible labels only. Keep correspondence and confidential links in the source system. */
export function reviewedLayout(input: unknown) {
  const { spaceId, decidedBy, ...spec } = layout.safeExtend({ spaceId: name, decidedBy: name.max(120) }).parse(input);
  // Keep the count human-readable in the Storybook. A scalar is limited to
  // 400 characters and the record permits at most 50 individually named inputs.
  const inputs = [
    { key: "source", value: spec.source },
    ...spec.typeIds.map((value, i) => ({ key: "type." + i, value })),
    ...(spec.targets ?? []).map((t, i) => ({ key: "target." + i, value: JSON.stringify(t) })),
  ];
  if (inputs.length > 50) throw new Error("Split this review into smaller groups of parts.");
  if (inputs.some((i) => i.value.length > 400)) throw new Error("Shorten the reviewed use or wall identifier.");
  return {
    subject: { kind: "space" as const, id: spaceId },
    key,
    title: spec.label,
    value: spec.count,
    inputs,
    decidedBy,
    reasoning: "Reviewed layout from " + spec.source,
    publicNote:
      spec.label + " • " + spec.source + " • " + spec.count + (spec.count === 1 ? " reviewed location" : " reviewed locations"),
    status: "draft" as const,
  };
}

export interface LayoutReview {
  readonly decisionId: string;
  readonly spaceId: string;
  readonly room: string;
  readonly state: "matches" | "different" | "unverified";
  readonly label?: string;
  readonly source?: string;
  readonly expected?: number;
  readonly actual?: number;
  readonly uses?: readonly string[];
  readonly examplePartId?: string;
  readonly missingUses?: readonly string[];
  readonly message: string;
}

// One physical part may satisfy at most one reviewed use. Reassign earlier matches
// when a later target has fewer choices, independent of storage or target order.
function missingUses(spec: z.infer<typeof layout>, parts: PartInstance[]) {
  const targets = spec.targets ?? [];
  const assigned = new Map<string, number>();
  const options = targets.map((t) =>
    parts.filter(
      (p) =>
        Math.hypot(t.x - p.position.x, t.y - p.position.y) <= t.toleranceMm &&
        (!t.wallId || (p.host?.kind === "wall_face" && p.host.elementId === t.wallId)) &&
        (t.heightMm === undefined || Math.abs(t.heightMm - p.offsetMm) <= t.toleranceMm),
    ),
  );
  function match(i: number, seen: Set<string>): boolean {
    for (const p of options[i] ?? []) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const prior = assigned.get(p.id);
      if (prior === undefined || match(prior, seen)) {
        assigned.set(p.id, i);
        return true;
      }
    }
    return false;
  }
  return targets.filter((_, i) => !match(i, new Set())).map((t) => t.use);
}

function roomFor(model: ModelState, p: PartInstance) {
  const point = p.position;
  // Sample the occupied side of a wall face. Never trust the family mark or a room number.
  if (p.host?.kind === "wall_face") {
    const wall = model.elements[p.host.elementId];
    if (wall?.kind === "wall") {
      const { normal } = wallFaceFrame(wall, p.host.stationMm, p.host.side, 0, model.elements);
      return spaceAt(model.elements, p.levelId, { x: point.x + 25 * normal.x, y: point.y + 25 * normal.y });
    }
  }
  return spaceAt(model.elements, p.levelId, point);
}

const cache = new WeakMap<ModelState, ReadonlyMap<string, LayoutReview>>();

/** One physical room index per immutable revision. Empty projects do no part scan. */
export function reviewLayouts(model: ModelState): ReadonlyMap<string, LayoutReview> {
  const found = cache.get(model);
  if (found) return found;
  const results = new Map<string, LayoutReview>();
  const decisions = elementsOfKind(model.elements, "determination").filter(isDeterminationRecord);
  const replaced = new Set(decisions.map((d) => d.determination.supersedes));
  const active = decisions.filter(
    (d) => d.determination.key === key && d.determination.status !== "superseded" && !replaced.has(d.id),
  );
  const rooms = new Map<string, PartInstance[]>();
  for (const d of active) rooms.set(d.determination.subject.id ?? "", []);
  if (rooms.size) {
    for (const part of elementsOfKind(model.elements, "part")) {
      if (!part.planned) rooms.get(roomFor(model, part)?.id ?? "")?.push(part);
    }
  }
  for (const { id, determination: d } of active) {
    const spaceId = d.subject.id ?? "";
    const space = model.elements[spaceId];
    const room = space?.kind === "space" ? space.number || space.name : spaceId;
    const base = { decisionId: id, spaceId, room };
    const spec = parseLayout(d);
    if (
      !spec ||
      d.inputs.some((i) => i.evidence?.reading === "ocr_pending") ||
      d.subject.kind !== "space" ||
      space?.kind !== "space" ||
      !space.levelId ||
      space.bounds.kind === "none" ||
      (space.bounds.kind === "bounded" && space.bounds.open) ||
      spec.typeIds.some((typeId) => model.elements[typeId]?.kind !== "part_type")
    ) {
      results.set(id, {
        ...base,
        state: "unverified",
        message: "Check the review record, room boundary and part types before relying on this layout.",
      });
      continue;
    }
    const types = new Set(spec.typeIds);
    const parts = (rooms.get(spaceId) ?? []).filter((p) => types.has(p.typeId));
    const missing = missingUses(spec, parts);
    const actual = parts.length,
      delta = actual - spec.count;
    results.set(id, {
      ...base,
      source: spec.source,
      label: spec.label,
      expected: spec.count,
      actual,
      uses: spec.targets?.map((t) => t.use) ?? [],
      ...(parts[0] ? { examplePartId: parts[0].id } : {}),
      missingUses: missing,
      state: delta || missing.length ? "different" : "matches",
      message:
        room +
        " • " +
        spec.label +
        " • " +
        spec.count +
        " reviewed, " +
        actual +
        " modeled" +
        (delta ? " (" + (delta > 0 ? "+" : "") + delta + ")" : "") +
        (missing.length ? " • Check " + missing.slice(0, 3).join(", ") : "") +
        " • " +
        spec.source,
    });
  }
  cache.set(model, results);
  return results;
}

function parseLayout(d: { value: unknown; title?: string; inputs: readonly { key: string; value?: unknown }[] }) {
  try {
    const targets = d.inputs
      .filter((i) => i.key.startsWith("target."))
      .map((i) => {
        if (typeof i.value !== "string" || i.value.length > 400) return null;
        const point: unknown = JSON.parse(i.value);
        return point;
      });
    const typeIds = d.inputs.filter((i) => i.key.startsWith("type.")).map((i) => i.value);
    const source = d.inputs.find((i) => i.key === "source")?.value;
    return layout.safeParse({ source, label: d.title, count: d.value, typeIds, targets }).data;
  } catch {
    return;
  }
}
