// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { codeRecordFor } from "../code-record";
import { inputDigest } from "../json-parts";
import type { LateralSystemRead } from "../lateral/lateral-from-model";
import { runWoodAnchorage, WOOD_ANCHORAGE_CALC_ID, WOOD_ANCHORAGE_RULES, type AnchorDemand, type WoodAnchorageInput, type WoodAnchorageResult } from "../wood-anchorage/anchorage-calc";
import type { ConnectorDemand } from "./connector-design";
import type { AnchorageSetting } from "./connector-settings";

/**
 * The anchors in the concrete under a connection of a connector set, or under
 * the sill of its lateral system's shear walls, by `struct.wood_anchorage`.
 * The engineer states the anchors and the concrete; the edition is the
 * project's ACI 318 Code of Record and the loads are the set's. ACI 318 wants
 * strength-level loads: from a lateral system at ASD they can't be read, so
 * they are stated, and still go stale when the model's own load changes.
 */

const LB_N = 4.4482216152605;

export interface AnchorageRead {
  readonly id: string;
  /** The connection, or the shear wall segments whose sill it is. */
  readonly connection: string | null;
  readonly segments: readonly string[];
  readonly status: "passes" | "fails" | "incomplete";
  readonly state: "unrecorded" | "current" | "stale";
  readonly result: WoodAnchorageResult | null;
  readonly open: readonly string[];
  readonly signature: string;
  readonly input: WoodAnchorageInput | null;
}
/** The anchors and concrete, as a set stores them: the calc's input less what the model gives. */
export type AnchorageSpec = Omit<WoodAnchorageInput, "aci" | "load_level" | "demands" | "mark">;

interface Load { readonly name: string; readonly kind: AnchorDemand["kind"] | null; readonly basis: "asd" | "lrfd"; tension_lb: number; along_lb: number; across_lb: number; readonly source: string }

// One row must cover the entire simultaneous demand. Taking a scalar maximum
// per direction would discard tension + shear interaction and the seismic case.
function covers(row: AnchorDemand, load: Pick<Load, "kind" | "tension_lb" | "along_lb" | "across_lb">): boolean {
  return row.kind === load.kind && row.tension_lb >= load.tension_lb && row.along_lb >= load.along_lb && row.across_lb >= load.across_lb;
}

export function anchorageOf(elements: Readonly<Record<string, BimElement>>, s: AnchorageSetting, points: readonly { readonly id: string; readonly demands: readonly ConnectorDemand[]; readonly to: { readonly kind: string } }[], lateral: LateralSystemRead | null): AnchorageRead {
  const open: string[] = [];
  const loads: Load[] = [];
  const kindOf = (id: string) => lateral?.cases.find((c) => c.id === id)?.kind ?? null;
  if ("connection" in s.at) {
    if (!points.length) open.push("its connection is not in the set, or has no place in the model");
    for (const p of points) {
      const by = new Map<string, Load>();
      for (const d of p.demands) {
        // What presses down goes into the concrete by bearing, not through the anchor.
        if (d.direction === "down") continue;
        const l = by.get(d.combination) ?? { name: d.combination, kind: kindOf(d.combination) ?? s.kind ?? null, basis: d.basis, tension_lb: 0, along_lb: 0, across_lb: 0, source: d.source };
        if (l.basis !== d.basis) open.push(`${d.combination} is part ASD and part strength level`);
        l[d.direction === "up" ? "tension_lb" : d.direction === "along" ? "along_lb" : "across_lb"] += d.lb;
        by.set(d.combination, l);
      }
      loads.push(...by.values());
    }
  } else {
    if (!lateral) open.push("the set names no lateral system to read its sill's shear from");
    for (const id of s.at.sill) {
      const seg = lateral?.segments.find((x) => x.id === id);
      if (lateral && !seg) open.push(`${id} is not a shear wall segment of ${lateral.id}`);
      else if (seg && !seg.base.some((b) => b.on.kind === "foundation")) open.push(`${id} does not stand on a foundation`);
      for (const d of lateral?.demands.filter((x) => x.segmentId === id) ?? []) if (d.shear > LB_N / 2) loads.push({ name: `${id} ${d.caseId}`, kind: kindOf(d.caseId), basis: lateral?.settings.basis?.basis === "strength" ? "lrfd" : "asd", tension_lb: 0, along_lb: d.shear / LB_N, across_lb: 0, source: `lateral system ${lateral?.id ?? ""}` });
    }
  }
  const code = codeRecordFor(elements, "aci318", WOOD_ANCHORAGE_CALC_ID, WOOD_ANCHORAGE_RULES);
  if (!code.ok) open.push(code.reason);
  const r = Math.round;
  const signature = inputDigest([s.anchorage, s.at, s.kind ?? null, s.demands ?? null, code.ok ? code.record.edition : null, loads.map((l) => [l.name, l.kind, l.basis, l.tension_lb, l.along_lb, l.across_lb])]);
  let demands: AnchorDemand[] = [];
  if (s.demands) {
    demands = [...s.demands];
    for (const l of loads) {
      if (!l.kind) {
        open.push(`say what kind of load ${l.name} is: gravity, wind or seismic (kind)`);
        break;
      }
      if (demands.some((d) => covers(d, l))) continue;
      const same = demands.filter((d) => d.kind === l.kind);
      const short = ([["tension_lb", "uplift"], ["along_lb", "shear along"], ["across_lb", "shear across"]] as const).find(([k]) => same.every((d) => d[k] < l[k]));
      const reason = short && same.length ? `${r(Math.max(...same.map((d) => d[short[0]])))} lb of ${short[1]}, less than the ${r(l[short[0]])} lb in the model. ` : "";
      open.push(`${reason}State one strength-level ${l.kind} load covering ${l.name} with its uplift and both shears together.`);
      break;
    }
  }
  else if (!loads.length) open.push("nothing in the model lifts it or pushes it sideways: state the strength-level loads in demands");
  else if (loads.some((l) => l.basis === "asd")) open.push("its loads are ASD, and ACI 318 anchors take strength-level loads. None is converted: state the strength-level loads in demands");
  else for (const l of loads) {
    if (!l.kind) { open.push(`say what kind of load ${l.name} is: gravity, wind or seismic (kind)`); break; }
    demands.push({ name: l.name, kind: l.kind, tension_lb: l.tension_lb, along_lb: l.along_lb, across_lb: l.across_lb, source: l.source });
  }
  // The calc takes 60. Retain every non-dominated demand, preferring the
  // first of any duplicates.
  demands = demands.filter((d, k) => d.off_center || d.earthquake || d.sustained_lb !== undefined || !demands.some((o, j) => j !== k && covers(o, d) && (j < k || !covers(d, o))));
  const base = { id: s.id, connection: "connection" in s.at ? s.at.connection : null, segments: "sill" in s.at ? s.at.sill : [], signature, state: !s.checkedFor ? "unrecorded" : s.checkedFor === signature ? "current" : "stale" } as const;
  if (open.length || !code.ok) return { ...base, status: "incomplete", result: null, open, input: null };
  const input = { ...s.anchorage, mark: s.id, aci: { edition: code.record.edition, source_reference: code.record.source }, load_level: "strength", demands } as WoodAnchorageInput;
  const out = runWoodAnchorage(input);
  if (!out.detail) return { ...base, status: "incomplete", result: null, open: out.issues.filter((x) => x.severity === "error").map((x) => x.message), input };
  return { ...base, status: out.detail.status, result: out.detail, open: out.detail.open, input };
}
