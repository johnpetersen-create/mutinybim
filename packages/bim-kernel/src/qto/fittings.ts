// SPDX-License-Identifier: Apache-2.0
import type { UnitSystem } from "../display-units";
import { fittingFamily, resolveFitting, type FittingGeometryKind, type ResolvedFitting } from "../routing/fittings/library";
import { sizeHeight, sizeLabel, sizeWidth } from "../routing/rules";
import { ELBOW_FITTING, RUN_FACE_PORT, TAP_FITTING, type RunDomain, type RunFitting, type RunSize } from "../routing/types";
import { isLiveElement } from "../store";
import type { BimElement } from "../types";
import type { MeasureRuleDef } from "./types";

/**
 * How run fittings are counted and what a list calls each one: its size, then
 * its type (`2" copper 90° elbow, short radius`). An add-on makes the rule for
 * its own domain with `fittingMeasureRule`, as it does for its runs.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** The library type a fitting is: its own, else its system's default. Null when neither resolves. */
export function resolvedFittingOf(elements: Elements, f: RunFitting): ResolvedFitting | null {
  const system = elements[f.systemId];
  return resolveFitting(system?.kind === "mep_system" ? system : null, f);
}

/** The larger opening first. A pipe goes by its nominal size, as people name it. */
function opening(size: RunSize): number {
  return sizeWidth(size) * sizeHeight(size);
}

/** Its sizes, largest first: a hosted tee or valve reads its host's size, then its outlet's. */
export function fittingSizeText(elements: Elements, f: RunFitting, units?: UnitSystem, options: { readonly outletOnly?: boolean } = {}): string {
  const host = f.host && !options.outletOnly ? elements[f.host.segmentId] : undefined;
  const sizes = [...(host?.kind === "run_segment" && isLiveElement(host) ? [host.size] : []), ...f.ports.map((p) => p.size)];
  const labels = sizes.map((size) => ({ area: opening(size), label: sizeLabel(size, units) })).sort((a, b) => b.area - a.area || a.label.localeCompare(b.label));
  return [...new Set(labels.map((s) => s.label))].join(" x ");
}

/** Takeoffs made to fit their branch and cut into a trunk of any size. A tee or a wye is made for both. */
const COLLARS: ReadonlySet<FittingGeometryKind> = new Set<FittingGeometryKind>(["collar_tap", "shoe_tap", "conical_tap", "bellmouth_tap", "boot_tap", "lateral_tap"]);

function typeText(f: RunFitting, fit: ResolvedFitting | null): string {
  if (!fit) return f.label.trim() || f.fittingType;
  const { name, angles } = fit.family;
  // A type made for one turn says so in its name. The others are told apart by their turn, to the half degree so 89.98° counts as 90°.
  const oneTurn = angles !== undefined && angles !== "any" && angles !== "45_90";
  return f.fittingType !== ELBOW_FITTING || oneTurn ? name : `${name}, ${Math.round((f.angleDeg ?? 90) * 2) / 2}°`;
}

/** Whether there is a piece to count: a field bend is part of its tube, and a terminal set straight on a run brings its own collar. */
function isSeparatePiece(f: RunFitting, fit: ResolvedFitting | null): boolean {
  return fit?.family.pipe?.continuousBend !== true && !(f.fittingType === TAP_FITTING && f.ports[0]?.id === RUN_FACE_PORT);
}

/** The rule that counts one domain's fittings by size and type. */
export function fittingMeasureRule(spec: { readonly id: string; readonly label: string; readonly domain: RunDomain }): MeasureRuleDef {
  return {
    ...spec,
    classes: ["mep.run_fitting"],
    appliesTo: (el) => el.kind === "run_fitting" && el.domain === spec.domain,
    measures: [{ key: "qto.count", kind: "count", unit: "ea", from: "one per fitting, by size and type", label: "Count", primary: true }],
    // Its size can come from the run it is cut into, and its type from its system.
    reads: (el) => (el.kind !== "run_fitting" ? [] : [...(el.host ? [el.host.segmentId] : []), ...(el.family && fittingFamily(el.family) ? [] : [el.systemId])]),
    measure: (el, elements): Readonly<Record<string, number>> => (el.kind === "run_fitting" && isSeparatePiece(el, resolvedFittingOf(elements, el)) ? { "qto.count": 1 } : {}),
    sizeGroup(el, elements) {
      if (el.kind !== "run_fitting") return null;
      const fit = resolvedFittingOf(elements, el);
      const outletOnly = fit !== null && COLLARS.has(fit.family.geometry);
      return `${fittingSizeText(elements, el, undefined, { outletOnly })} ${typeText(el, fit)}`.trim();
    },
  };
}
