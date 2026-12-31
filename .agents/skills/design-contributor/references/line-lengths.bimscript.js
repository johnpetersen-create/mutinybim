// SPDX-License-Identifier: Apache-2.0
// Read one unbranched refrigerant line, starting on an end segment.
// Opt into the field bend assumption only after checking the installation detail.
import { defineScript, routes } from "@permitzip/bim-script";

// Suction, liquid and discharge are separate lines. Plain refrigerant doesn't say which.
const REFRIGERANT_LINES = new Set(["refrigerant", "mechanical.refrigerant_suction", "mechanical.refrigerant_liquid", "mechanical.refrigerant_discharge"]);

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["level", "run_segment", "run_fitting", "part", "part_type", "mep_system"] },
  parameters: {
    first: { type: "text", label: "First pipe segment ID at either unit", default: "", maxLength: 150 },
    radiusMm: { type: "number", label: "Assumed centreline radius for all turns (mm, 0 if unknown)", min: 0, default: 0 },
    fieldBends: { type: "boolean", label: "All turns are continuous bends at that radius", default: false },
    openStudy: { type: "boolean", label: "Allow open study ends", default: false },
    limitM: { type: "number", label: "Comparison length (m, 0 to omit)", min: 0, default: 0 },
    uncertaintyMm: { type: "number", label: "Length uncertainty either way (mm)", min: 0, default: 0 },
  },
  run(ctx, v) {
    const report = data => ctx.report("Refrigerant line length", data);
    const stop = (reason, id = v.first) => report({ status: "unverified", reason, id });
    const first = v.first.trim() && ctx.model.find(v.first.trim());
    if (!first || first.kind !== "run_segment") return stop("Choose a routed segment at an end. A service link alone has no measurable path.");
    const system = ctx.model.find(first.systemId);
    if (system?.kind !== "mep_system" || !REFRIGERANT_LINES.has(system.systemKind)) return stop("Select a refrigerant line.");
    const members = [], ends = [], open = [];
    const seen = new Set();
    const turns = new Map();
    const delta = (a, b) => ({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z });
    const cornerZ = (segment, point) => ctx.model.find(segment.levelId)?.elevationMm + point.z;
    const isEnd = link => !link || ctx.model.find(link.elementId)?.kind === "part";
    let leg = first;
    let entry = isEnd(leg.links.start) ? "start" : "end";
    if (!isEnd(leg.links[entry])) return stop("Start at an equipment port or an open study end.");
    const endpoint = (segment, port) => {
      const link = segment.links[port];
      if (!link) {
        open.push({ elementId: segment.id, port });
        ends.push({ open: true, elementId: segment.id, port });
        return v.openStudy;
      }
      const part = ctx.model.find(link.elementId);
      const back = part?.kind === "part" && part.links?.[link.port];
      if (!back || back.elementId !== segment.id || back.port !== port) return false;
      ends.push({ elementId: link.elementId, port: link.port });
      return true;
    };
    if (!endpoint(first, entry)) return stop("Verify the starting port or declare an open study.");
    for (;;) {
      if (seen.size >= 64 || seen.has(leg.id)) return stop("Check for a loop or a route longer than 64 legs.", leg.id);
      if (leg.domain !== "pipe" || leg.flex || leg.branches.length || leg.systemId !== system.id)
        return stop("Follow one rigid, unbranched line on a single system.", leg.id);
      seen.add(leg.id);
      members.push(leg.id);
      const exit = entry === "start" ? "end" : "start";
      const link = leg.links[exit];
      if (isEnd(link)) {
        if (!endpoint(leg, exit)) return stop("Verify the far port or declare an open study.", leg.id);
        break;
      }
      const bend = ctx.model.find(link.elementId);
      if (bend?.kind !== "run_fitting" || bend.fittingType !== "elbow" || bend.ports.length !== 2 || bend.host || bend.systemId !== system.id)
        return stop("Check the fitting. Only two-port elbows between legs are supported.", link.elementId);
      const back = bend.ports.find(p => p.id === link.port)?.link;
      const out = bend.ports.find(p => p.id !== link.port);
      const to = out?.link;
      const next = to && ctx.model.find(to.elementId);
      if (back?.elementId !== leg.id || back.port !== exit || next?.kind !== "run_segment" ||
          (to.port !== "start" && to.port !== "end") || next.links[to.port]?.elementId !== bend.id ||
          next.links[to.port]?.port !== out.id) return stop("Check both links at the elbow.", bend.id);
      // The fitting angle can be nominal. Measure the actual 3D turn in traversal order.
      const here = leg[exit], there = next[to.port];
      const gap = Math.hypot(here.x - there.x, here.y - there.y, cornerZ(leg, here) - cornerZ(next, there));
      if (!Number.isFinite(gap) || gap > 1e-6) return stop("Verify that the straight axes meet at a common corner.", bend.id);
      const a = delta(leg[entry], here);
      const b = delta(there, next[to.port === "start" ? "end" : "start"]);
      const cross = Math.hypot(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
      turns.set(bend.id, Math.atan2(cross, a.x * b.x + a.y * b.y + a.z * b.z));
      members.push(bend.id);
      entry = to.port;
      leg = next;
    }

    const review = routes.reviewSelection(ctx, { system: system.id, members, expectedOpen: open });
    if (review.components.length !== 1 || review.issues.length || review.excluded.length || review.unexpectedOpen.length ||
        review.expectedOpenNotFound.length || review.outside.length !== 2 - open.length)
      return stop("Review the route connections and model issues before comparing lengths.");
    // Member rows are sorted by ID. Use the traversal order to assign both setbacks to each shared leg.
    const rows = new Map(review.members.map(m => [m.id, m]));
    const bends = [];
    let axisM = 0, deductionM = 0, previousM = 0;
    const radiusM = v.radiusMm / 1000;
    for (let i = 0; i < members.length; i += 2) {
      const id = members[i];
      const length = rows.get(id)?.axisLength;
      if (length?.unit !== "m" || !Number.isFinite(length.value) || length.value <= 0) return stop("Check the leg length.", id);
      axisM += length.value;
      let setbackM = 0;
      if (i + 1 < members.length) {
        const bend = rows.get(members[i + 1]);
        const nominalDegrees = bend?.turnDegrees;
        const radians = turns.get(members[i + 1]);
        if (!v.fieldBends || !(radiusM > 0) || !Number.isFinite(radiusM) ||
            !Number.isFinite(nominalDegrees) || nominalDegrees <= 0 || nominalDegrees >= 180 ||
            !Number.isFinite(radians) || radians <= 0 || radians >= Math.PI)
          return stop("Verify a common field bend radius and the change of direction at each turn.", members[i + 1]);
        const angle = radians * 180 / Math.PI;
        setbackM = radiusM * Math.tan(radians / 2);
        const arcM = radiusM * radians;
        deductionM += 2 * setbackM - arcM;
        bends.push({ id: bend.id, angle, nominalDegrees, setbackM, arcM });
      }
      if (length.value < previousM + setbackM - 1e-9) return stop("Bend setbacks overlap on this leg. Move a turn and recheck.", id);
      previousM = setbackM;
    }
    const developedM = axisM - deductionM;
    const differenceM = developedM - v.limitM;
    const comparison = !v.limitM ? "no limit supplied" : Math.abs(differenceM) <= v.uncertaintyMm / 1000 + 1e-9
      ? "at or within uncertainty of limit" : differenceM > 0 ? "above" : "below";
    report({
      status: "design estimate", revision: review.revision, system: system.id, ends, legs: seen.size, bends,
      radiusMm: bends.length ? v.radiusMm : null, axisM, deductionM, developedM, comparison,
      ...(v.limitM ? { limitM: v.limitM, differenceM, uncertaintyMm: v.uncertaintyMm } : {}),
      next: "Verify end allowances, required straights, installed length and manufacturer instructions before determining charge.",
    });
  },
});
