// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

/** Synthetic cooling, cable tray and busway coordination paths with declared open ends. */
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    ctx.label("Review independent data hall cooling and electrical paths");
    ctx.note({ publicNote: "Synthetic routes demonstrate continuity only. There are no equipment, capacity or fabrication assumptions." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const runs = [
      { kind: "chilled_water_supply", name: "Cooling supply", y: 8, prefix: "hall-supply", domain: "pipe", size: routes.pipe(units.in(2), "steel") },
      { kind: "chilled_water_return", name: "Cooling return", y: 24, prefix: "hall-return", domain: "pipe", size: routes.pipe(units.in(2), "steel") },
      { kind: "electrical.data_tray", name: "Data cable tray", y: 40, prefix: "hall-tray", domain: "profile", size: routes.openRect(units.in(18), units.in(4), units.mm(2)) },
      { kind: "electrical.busway_path", name: "Busway coordination envelope", y: 56, prefix: "hall-busway", domain: "profile", size: routes.rect(units.in(8), units.in(5)) },
    ] as const;
    for (const spec of runs) {
      const system = `${spec.prefix}-system`;
      const route = routes.along(ctx, { id: spec.prefix, level, domain: spec.domain, size: spec.size,
        system: { id: system, kind: spec.kind, name: spec.name }, height: units.ft(11),
        points: [{ x: units.ft(60), y: units.ft(spec.y) }, { x: units.ft(80), y: units.ft(spec.y) }, { x: units.ft(80), y: units.ft(spec.y + 12) }],
      });
      const review = routes.reviewSelection(ctx, { system, members: [route.segment(1), `${route.prefix}-f1`, route.segment(2)],
        expectedOpen: [{ elementId: route.segment(1), port: "start" }, { elementId: route.segment(2), port: "end" }] });
      ctx.report(`${spec.name} · ${review.system.reviewDiscipline}`, review);
    }
    const sheet = documents.sheet(ctx, { number: "M-151", name: "DATA HALL ROUTING — SYNTHETIC", discipline: "mechanical" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("route-proof"), ownerId: sheet, at: { x: 41, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC DATA HALL ROUTING", bold: true }] },
        { runs: [{ text: "Four distinct native paths: supply, return, open data tray and enclosed busway envelope." }] },
        { runs: [{ text: "Two open ends per route are intentional review boundaries." }] },
        { runs: [{ text: "Continuity does not establish clearance, performance, manufacturability, or readback." }] },
      ],
    });
  },
});
