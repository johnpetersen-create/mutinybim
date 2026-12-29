// SPDX-License-Identifier: Apache-2.0
/**
 * On P-101 compare adjacent cold takeoffs along the wet wall. This is a
 * routing review only. Verify capacity, pressure, shutoffs and access before
 * considering a common feed. The spacing and alignment limits are examples.
 */
import { defineScript, routes, schedule, units } from "@permitzip/bim-script";

type Ref = { elementId: string; port: string };

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["level", "space", "room", "part", "part_type", "run_segment", "run_fitting", "mep_system", "service_link"] },
  parameters: {
    spacing: { type: "quantity", kind: "length", unit: "mm", label: "Maximum adjacent spacing", default: units.mm(1500), min: units.mm(1), max: units.mm(5000) },
    offset: { type: "number", integer: true, label: "Pairs to skip", default: 0, min: 0, max: 1000000 },
    exempt: { type: "text", label: "Dedicated fixture or product type IDs, comma separated", default: "", maxLength: 400 },
  },
  run(ctx, { spacing, exempt, offset }) {
    const limit = units.in_(spacing, "mm");
    const keep = new Set(exempt.split(",").map(id => id.trim()));
    const cold = new Set(ctx.model.ofKind("mep_system").filter(s => s.systemKind === "domestic_cold_water").map(s => s.id));
    const assets = schedule.assetRegister(ctx, { categories: ["plumbing_fixture"] });
    const rooms = new Map(assets.rows.map(row => [row.elementId, row.space.value?.id]));

    // Follow only reciprocal, single-purpose paths. A valve on the fixture
    // branch excludes it. A valve on a shared feed leaves its parent tee upstream.
    const walk = (system: string, from: Ref, to: Ref | undefined, target: "fixture" | "parent") => {
      for (let n = 0; to && n < 32; n++) {
        const el = ctx.model.find(to.elementId);
        const port = to.port;
        const returns = (r?: Ref) => r?.elementId === from.elementId && r.port === from.port;
        if (el?.kind === "part") {
          if (returns(el.links?.[port])) return el;
          return;
        }
        if (el?.kind === "run_segment" && el.systemId === system && el.domain === "pipe") {
          if ((port !== "start" && port !== "end") || !returns(el.links[port])) return;
          for (const id of el.branches) {
            const fit = ctx.model.find(id);
            if (target === "fixture" || fit?.kind !== "run_fitting" || fit.host?.segmentId !== el.id ||
                fit.fittingType !== "accessory" || fit.ports.length !== 0) return;
          }
          const far = port === "start" ? "end" : "start";
          from = { elementId: el.id, port: far };
          to = el.links[far];
        } else if (el?.kind === "run_fitting" && el.systemId === system && el.domain === "pipe") {
          if (!returns(el.ports.find(p => p.id === port)?.link)) return;
          if (el.host) return el;
          if (el.ports.length !== 2 || (el.fittingType !== "elbow" && el.fittingType !== "transition")) return;
          const far = el.ports.find(p => p.id !== port);
          if (!far) return;
          from = { elementId: el.id, port: far.id };
          to = far.link;
        } else return;
      }
      return;
    };

    const pairs = [];
    let noRoom = 0;
    for (const main of ctx.model.ofKind("run_segment")) {
      if (!cold.has(main.systemId) || main.domain !== "pipe" || main.branches.length < 2 || Math.abs(main.start.z - main.end.z) > 0.01) continue;
      // A downstream header with just one connection to the parent is
      // already sharing a feed. Do not flag the outlets on that header.
      if (["start", "end"].some(port => walk(main.systemId, { elementId: main.id, port }, port === "start" ? main.links.start : main.links.end, "parent")?.kind === "run_fitting")) continue;
      const taps = routes.hostedOn(ctx, main.id).map(tap => {
        const tee = ctx.model.find(tap.id);
        const [opening] = tap.openings;
        if (tee?.kind !== "run_fitting" || tee.fittingType !== "tee" || tee.host?.segmentId !== main.id || tee.systemId !== main.systemId ||
            tap.openings.length !== 1 || !opening?.joinedTo) return;
        const part = walk(main.systemId, { elementId: tee.id, port: opening.port }, opening.joinedTo, "fixture");
        if (part?.kind !== "part" || part.levelId !== main.levelId || !rooms.has(part.id) || keep.has(part.id) || keep.has(part.typeId)) return;
        const space = rooms.get(part.id);
        if (!space) { noRoom++; return; }
        return { part, space, tap };
      });

      // Compare immediate neighbours only. Skipped taps and valves divide a row.
      for (let i = 1; i < taps.length; i++) {
        const a = taps[i - 1], b = taps[i];
        if (!a || !b || a.space !== b.space || a.part.id === b.part.id || b.tap.stationMm - a.tap.stationMm > limit) continue;
        const ah = a.part.host, bh = b.part.host;
        if ((ah?.kind === "wall_face" || bh?.kind === "wall_face") &&
            (ah?.kind !== "wall_face" || bh?.kind !== "wall_face" || ah.elementId !== bh.elementId || ah.side !== bh.side)) continue;
        const dx = b.part.position.x - a.part.position.x, dy = b.part.position.y - a.part.position.y;
        const angle = a.part.rotationDeg * Math.PI / 180;
        const mm = Math.hypot(dx, dy);
        if (mm <= 0 || mm > limit || Math.cos(angle - b.part.rotationDeg * Math.PI / 180) < 0.999 ||
            Math.abs(dy * Math.cos(angle) - dx * Math.sin(angle)) > 200) continue;
        pairs.push({ main: main.id, space: a.space, fixtures: [a.part.id, b.part.id], taps: [a.tap.id, b.tap.id], spacingMm: Math.round(mm) });
      }
    }
    ctx.report("Review cold water taps", pairs.slice(offset, offset + 20));
    ctx.report("Coverage", { pairs: pairs.length, nextOffset: pairs.length > offset + 20 ? offset + 20 : null, noRoom,
      advice: "Check wall alignment, demand, pressure, isolation and product requirements before sharing any feed. No changes made." });
  },
});
