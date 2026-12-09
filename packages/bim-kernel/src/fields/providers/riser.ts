import type { FieldProvider } from "../../registry/types";
import { sizeLabel } from "../../routing/rules";
import { elementsOfKind } from "../../store";
import type { BimElement, Level, RiserSegment } from "../../types";
import { levelOf } from "./level-room";
import { locked, textOrNull, type ProviderField } from "./support";

/**
 * Native `mep.riser` schedule fields (`RiserSegment` records, `riser_segment`).
 * Every piece sharing `riserId` belongs to the same vertical riser through the
 * building, so `levels`, `level_range`, and `piece_count` summarize the full
 * riser stack from sibling `riser_segment` pieces while `riser_id`, `service`,
 * and `size` read the segment's own identity and profile.
 */

type Elements = Readonly<Record<string, BimElement>>;

const RISER = ["mep.riser"];

interface RiserGroupSummary {
  readonly pieces: readonly RiserSegment[];
  readonly levelNames: readonly string[];
  readonly levelRange: string | null;
}

const riserGroupCache = new WeakMap<Elements, ReadonlyMap<string, RiserGroupSummary>>();

function levelElevation(elements: Elements, level: Level | null): number {
  if (!level) return Number.POSITIVE_INFINITY;
  const stored = elements[level.id];
  return stored?.kind === "level" ? stored.elevationMm : level.elevationMm;
}

function riserGroupOf(elements: Elements, riserId: string): RiserGroupSummary | undefined {
  let index = riserGroupCache.get(elements);
  if (!index) {
    const byRiser = new Map<string, RiserSegment[]>();
    for (const seg of elementsOfKind(elements, "riser_segment")) {
      const list = byRiser.get(seg.riserId);
      if (list) list.push(seg);
      else byRiser.set(seg.riserId, [seg]);
    }
    const built = new Map<string, RiserGroupSummary>();
    for (const [id, pieces] of byRiser) {
      const levelEntries = new Map<string, { readonly name: string; readonly elevationMm: number }>();
      for (const seg of pieces) {
        const lvl = levelOf(elements, seg);
        const name = lvl?.name.trim() || seg.partition?.level?.trim() || "";
        if (!name) continue;
        const key = lvl?.id ?? name.toLowerCase();
        if (!levelEntries.has(key)) {
          levelEntries.set(key, { name, elevationMm: levelElevation(elements, lvl) });
        }
      }
      const ordered = [...levelEntries.values()].sort(
        (a, b) => a.elevationMm - b.elevationMm || a.name.localeCompare(b.name, undefined, { numeric: true }),
      );
      const levelNames = ordered.map((l) => l.name);
      const levelRange =
        levelNames.length === 0
          ? null
          : levelNames.length === 1
            ? (levelNames[0] ?? null)
            : `${levelNames[0]} – ${levelNames[levelNames.length - 1]}`;
      built.set(id, { pieces, levelNames, levelRange });
    }
    index = built;
    riserGroupCache.set(elements, index);
  }
  return index.get(riserId);
}

function riserSizeText(seg: RiserSegment): string {
  return sizeLabel(seg.profile);
}

const EDIT_RISER = "Edit the riser in the model to change this.";

const riserFields: ProviderField[] = [
  {
    path: "riser_id",
    label: "Riser ID",
    classes: RISER,
    valueType: "text",
    writer: locked(EDIT_RISER),
    group: "Identity",
    description: "Shared identifier grouping every storey segment of this vertical riser.",
    read: (el) => (el.kind === "riser_segment" ? textOrNull(el.riserId) : null),
  },
  {
    path: "service",
    label: "Service",
    classes: RISER,
    valueType: "text",
    writer: locked(EDIT_RISER),
    group: "Identity",
    description: "Network service carried by this riser (air, water, fire suppression, power, or add-on service).",
    read: (el) => (el.kind === "riser_segment" ? textOrNull(el.service) : null),
  },
  {
    path: "size",
    label: "Size",
    classes: RISER,
    valueType: "text",
    writer: locked("Resize the riser with resize_riser to change this."),
    group: "Dimensions",
    description: "Formatted cross-section size from the riser profile.",
    read: (el) => (el.kind === "riser_segment" ? textOrNull(riserSizeText(el)) : null),
  },
  {
    path: "levels",
    label: "Levels",
    classes: RISER,
    valueType: "text",
    writer: locked("Derived from the levels spanned by this riser's segments."),
    deps: { elementKinds: ["riser_segment", "level"] },
    group: "Location",
    description: "Ordered list of levels spanned by all segments sharing this riser ID.",
    read: (el, ctx) => {
      if (el.kind !== "riser_segment") return null;
      const group = riserGroupOf(ctx.elements, el.riserId);
      return group && group.levelNames.length > 0 ? group.levelNames.join(", ") : null;
    },
  },
  {
    path: "level_range",
    label: "Level range",
    classes: RISER,
    valueType: "text",
    writer: locked("Derived from the lowest and highest levels spanned by this riser."),
    deps: { elementKinds: ["riser_segment", "level"] },
    group: "Location",
    description: "Lowest to highest level spanned by this riser.",
    read: (el, ctx) => (el.kind === "riser_segment" ? (riserGroupOf(ctx.elements, el.riserId)?.levelRange ?? null) : null),
  },
  {
    path: "piece_count",
    label: "Pieces",
    classes: RISER,
    valueType: "quantity",
    kind: "count",
    unit: "ea",
    aggregation: "none",
    writer: locked("Counted from the riser segments sharing this riser ID."),
    deps: { elementKinds: ["riser_segment"] },
    group: "Quantities",
    description: "Number of riser segments sharing this riser ID.",
    read: (el, ctx) => (el.kind === "riser_segment" ? (riserGroupOf(ctx.elements, el.riserId)?.pieces.length ?? 0) : null),
  },
];

export const RISER_FIELDS: readonly ProviderField[] = riserFields;

export const RISER_FIELD_PROVIDER: FieldProvider = {
  id: "base.riser",
  fields: riserFields,
};
