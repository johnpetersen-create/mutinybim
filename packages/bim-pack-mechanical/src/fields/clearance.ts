// SPDX-License-Identifier: Apache-2.0
import { bodyReadKinds, clearanceEvidence, clearanceReadings, type ClearanceEvidenceBody } from "@permitzip/bim-lint";
import { fineLengthText, lengthText, locked, type FieldProvider, type UnitSystem } from "@permitzip/bim-kernel";

/** How one body was measured, in words. */
function bodyWords(b: ClearanceEvidenceBody, units: UnitSystem): string {
  switch (b.read) {
    case "exact": return `${b.name} exact`;
    case "sampled": return `${b.name} on 12 corners (its curve up to ${fineLengthText(b.facetMm ?? 0, units)} outside them)`;
    case "mesh": return `${b.name} on mesh hulls`;
    case "envelope": return `${b.name} on an envelope round its lofts`;
    case "box": return `${b.name} by its box only`;
    case "unread": return `${b.name} not read`;
    case "none": return `${b.name} has no body`;
  }
}

/**
 * `clearance.nearest`: the nearest thing a duct comes within its clearance of,
 * read live as the soft clash check reads it, at the check's own default
 * clearances (1 in. between services, 2 in. to structure). A round or oval
 * duct is measured on 12 corners that sit on its curve, so where those
 * corners clear and the real surface may not, the reading is a range.
 */
export const CLEARANCE_FIELD_PROVIDER: FieldProvider = {
  id: "mechanical.clearance",
  fields: [{
    path: "clearance.nearest",
    label: "Nearest clearance reading",
    classes: ["mep.duct"],
    valueType: "text",
    group: "Coordination",
    description: "The nearest thing within the duct's clearance, at the clash check's default clearances. A round section near the clearance reads as a range: the least the real gap can be, to the gap on its 12 corners. So does wall that a recess leaves thin, which the check takes as thicker than it is.",
    writer: locked("Measured from the model."),
    deps: { get elementKinds() { return bodyReadKinds(); } },
    read: (el, { elements, unitSystem }) => {
      if (el.kind !== "run_segment") return null;
      const units = unitSystem ?? "imperial";
      const { readings, unread } = clearanceReadings(elements, el.id, { unitSystem: units });
      const near = readings[0];
      if (!near) return unread.length ? `Not known: ${unread.length} element${unread.length === 1 ? "" : "s"} couldn't be measured` : "Nothing within the clearance";
      const clearance = lengthText(near.clearanceMm, units);
      if (near.gapMm <= 0) return `Meets ${near.name} (clearance ${clearance})`;
      if (near.gapMm >= near.clearanceMm) {
        return `May be too close to ${near.name}: ${fineLengthText(near.leastMm, units)} to ${fineLengthText(near.gapMm, units)} (clearance ${clearance}; ${near.thinWall ? "wall at a recess counts as thicker" : "round sections measured as 12-sided"})`;
      }
      return `${fineLengthText(near.gapMm, units)} from ${near.name} (clearance ${clearance})`;
    },
  }, {
    path: "clearance.evidence",
    label: "Why the nearest clearance passed or failed",
    classes: ["mep.duct"],
    valueType: "text",
    group: "Coordination",
    description: "The numbers behind the nearest clearance reading (checks.clearanceEvidence): how each body was measured, the least and the measured gap, and the clearance, at the clash check's default clearances.",
    writer: locked("Measured from the model."),
    deps: { get elementKinds() { return bodyReadKinds(); } },
    read: (el, { elements, unitSystem }) => {
      if (el.kind !== "run_segment") return null;
      const units = unitSystem ?? "imperial";
      const near = clearanceReadings(elements, el.id, { unitSystem: units }).readings[0];
      if (!near) return null;
      const e = clearanceEvidence(elements, el.id, near.id, { unitSystem: units });
      const how = `${bodyWords(e.first, units)}; ${bodyWords(e.second, units)}`;
      if (e.status !== "measured" || e.clearanceMm === null || e.leastMm === undefined || e.gapMm === undefined) return `${e.note} ${how}.`;
      const clearance = lengthText(e.clearanceMm, units);
      if (e.gapMm <= 0) return `Fails: the solids ${e.overlapMm ? "overlap" : "touch"} (clearance ${clearance}). ${how}.`;
      const verdict = e.leastMm < e.clearanceMm ? "Reported" : "Passes";
      const why = e.leastMm === e.gapMm
        ? `the gap, ${fineLengthText(e.gapMm, units)}, is ${e.leastMm < e.clearanceMm ? "inside" : "clear of"} the clearance, ${clearance}`
        : `the least gap, ${fineLengthText(e.leastMm, units)}, is ${e.leastMm < e.clearanceMm ? "inside" : "clear of"} the clearance, ${clearance}, ${e.thinWall ? "as the check takes the wall at a recess as a little thicker than it is. The gap to the wall as it is measures" : "though the corners measure"} ${fineLengthText(e.gapMm, units)}`;
      return `${verdict}: ${why}. ${how}.`;
    },
  }],
};
