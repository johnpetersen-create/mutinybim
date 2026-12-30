import { refuse } from "../command-core";
import { familyMismatch, fittingFamily, resolveFitting, resolveParams } from "./fittings/library";
import { OPPOSITE_BRANCH_PORT, doubleFamilyFor } from "./hosted-double";
import { pipeFittingLabel } from "./pipe/families";
import { packFittingFamilyRow, type DoubleChoiceBranch } from "../registry/fitting-family-point";
import type { BimElement, PartInstance } from "../types";
import type { FittingChoice, MepSystem, RunFitting, RunPort, RunSegment } from "./types";

/** Routing's side of double fittings (`hosted-double.ts`): making one when a second branch arrives opposite the first. */

/**
 * `existing` with a second branch on its other side: the same fitting, now
 * its family's double (`preferred` when the route asked for one that is a
 * double of it), with `port` as its `branch_2`. Refused, saying why, when
 * no double is made for that family or the double can't take these sizes.
 */
export function withOppositeBranch(system: MepSystem, host: RunSegment, existing: RunFitting, port: RunPort, preferred?: FittingChoice, ends: readonly (PartInstance | null)[] = [], elements: Readonly<Record<string, BimElement>> = {}, branches?: readonly DoubleChoiceBranch[]): RunFitting {
  const current = resolveFitting(system, existing);
  const single = current?.family;
  const name = single?.name.toLowerCase() ?? existing.label.toLowerCase();
  if (!single) refuse("unsupported_geometry", `A branch already leaves the other side of the run here (${existing.id}), and its ${name} has no double fitting; move one branch along the run`, [existing.id]);
  const asked = preferred && preferred.family !== single.id ? fittingFamily(preferred.family) : null;
  if (preferred && preferred.family !== single.id && asked?.pipe?.doubleOf !== single.id) {
    refuse("profile_incompatible", `The requested ${asked?.name ?? preferred.family} is not a double of the existing ${name} (${existing.id}); choose a matching double or move one branch along the run`, [existing.id, host.id]);
  }
  // The add-on's own pick from the parts and lifted flags of each branch, else the first double.
  const picked = packFittingFamilyRow(single.id)?.doubleFor?.(single, ends, elements, branches) ?? undefined;
  const double = asked ?? doubleFamilyFor(single.id, picked);
  if (!double) {
    refuse("unsupported_geometry", `A branch already leaves the other side of the run here through a ${name} (${existing.id}), and no double ${name} is made to take a second branch at the same point; move one branch along the run`, [existing.id, host.id]);
  }
  const ports = [...existing.ports, { ...port, id: OPPOSITE_BRANCH_PORT }];
  const sizes = ports.map((p) => p.size);
  const why = familyMismatch(double, { fittingType: existing.fittingType, domain: existing.domain, sizes, systemKind: system.systemKind, ...(existing.angleDeg !== undefined ? { angleDeg: existing.angleDeg } : {}), main: host.size });
  if (why) refuse("profile_incompatible", `The branches on both sides here would share a ${double.name.toLowerCase()} (${existing.id}), but ${why.charAt(0).toLowerCase()}${why.slice(1)}`, [existing.id, host.id]);
  const params = resolveParams(double, { ...(existing.params ?? {}), ...(asked ? preferred?.params : {}) });
  const { coefficientOverride: _cleared, ...rest } = existing;
  return { ...rest, family: double.id, ...(Object.keys(params).length > 0 ? { params } : {}), label: pipeFittingLabel(double, sizes, host.size), ports };
}
