/**
 * Propose schedule column headings and a symbol legend from a cited linked vector PDF page,
 * review the proposal and source citations, then stage both the cited schedule table and
 * cited legend table (and place them on a sheet) as one atomic reviewable edit.
 */
import { defineScript, building, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay", "sheet", "view"] },
  parameters: {},
  run(ctx) {
    ctx.label("Propose and stage cited PDF schedule headings and legend");
    ctx.note({
      publicNote:
        "Linked a synthetic vector PDF schedule and legend page, proposed cited schedule headings and legend entries, and staged both native static tables onto sheet G-234 as one atomic edit.",
    });

    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const pdf = documents.linkCad(ctx, {
      id: "pdf-cited-m601",
      name: "M-601-Schedules.pdf",
      format: "pdf",
      page: 2,
      paperScale: "1:50",
      host: { kind: "level", level },
      vectors: {
        layers: [{ name: "TEXT" }, { name: "GRID" }],
        segments: [
          // Schedule header bottom rule and vertical column dividers
          { x1: 35, y1: 448, x2: 530, y2: 448, layer: "GRID" },
          { x1: 110, y1: 448, x2: 110, y2: 486, layer: "GRID" },
          { x1: 270, y1: 448, x2: 270, y2: 486, layer: "GRID" },
          { x1: 390, y1: 448, x2: 390, y2: 486, layer: "GRID" },
        ],
        texts: [
          // Schedule title + header band + sample body row
          { x: 40, y: 500, text: "EQUIPMENT SCHEDULE", height: 12, layer: "TEXT" },
          { x: 42, y: 468, text: "MARK", height: 9, layer: "TEXT" },
          { x: 118, y: 468, text: "DESCRIPTION", height: 9, layer: "TEXT" },
          { x: 278, y: 468, text: "CAPACITY", height: 9, layer: "TEXT" },
          { x: 398, y: 468, text: "NOTES", height: 9, layer: "TEXT" },
          { x: 42, y: 432, text: "EQ-1", height: 8, layer: "TEXT" },
          { x: 118, y: 432, text: "Primary Unit", height: 8, layer: "TEXT" },
          { x: 278, y: 432, text: "100", height: 8, layer: "TEXT" },
          { x: 398, y: 432, text: "Roof mounted", height: 8, layer: "TEXT" },
          // Legend block below the schedule
          { x: 40, y: 260, text: "SYMBOL LEGEND", height: 11, layer: "TEXT" },
          { x: 40, y: 238, text: "CODE", height: 8, layer: "TEXT" },
          { x: 120, y: 238, text: "DESCRIPTION", height: 8, layer: "TEXT" },
          { x: 40, y: 218, text: "SD", height: 8, layer: "TEXT" },
          { x: 120, y: 218, text: "Supply Diffuser", height: 8, layer: "TEXT" },
          { x: 40, y: 198, text: "RG", height: 8, layer: "TEXT" },
          { x: 120, y: 198, text: "Return Grille", height: 8, layer: "TEXT" },
          { x: 40, y: 178, text: "EF — Exhaust Fan", height: 8, layer: "TEXT" },
        ],
      },
    });

    const scheduleRegion = { minX: 35, minY: 420, maxX: 530, maxY: 515 };
    const legendRegion = { minX: 35, minY: 165, maxX: 360, maxY: 275 };

    // 1. Read-only proposal with exact page citations and coordinates.
    const proposal = documents.proposeCitedPdfHeadings(ctx, {
      underlayId: pdf,
      scheduleRegion,
      legendRegion,
    });
    if (proposal.status !== "proposed") {
      ctx.report("Proposal unavailable", proposal);
      return;
    }

    // 2. Stage both the cited schedule table and cited legend onto a sheet as one atomic edit.
    const sheet = documents.sheet(ctx, {
      id: "sheet-g234",
      number: "G-234",
      name: "CITED PDF SCHEDULE & LEGEND",
      discipline: "general",
    });

    const staged = documents.applyCitedPdfHeadings(ctx, {
      underlayId: pdf,
      scheduleRegion,
      legendRegion,
      schedule: {
        id: "sched-cited-m601",
        name: "CITED EQUIPMENT SCHEDULE (P.2)",
        graphics: { border: "box", headerFill: "light" },
      },
      legend: {
        id: "legend-cited-m601",
        name: "CITED SYMBOL LEGEND (P.2)",
        includeCitationColumn: true,
        graphics: { border: "box", headerFill: "light", zebraStripe: true },
      },
      sheet,
      scheduleAt: { x: units.mm(240), y: units.mm(140) },
      legendAt: { x: units.mm(240), y: units.mm(300) },
    });

    ctx.report("Cited PDF proposal", {
      summary: proposal.summary,
      citation: proposal.citation,
      headings: proposal.schedule.headings.map((h) => ({ key: h.key, label: h.label, confidence: h.confidence })),
      legendEntries: proposal.legend.entries.map((e) => ({ code: e.code, description: e.description })),
      staged: {
        scheduleViewId: staged.scheduleViewId,
        legendViewId: staged.legendViewId,
        scheduleHeadingCount: staged.scheduleHeadingCount,
        legendEntryCount: staged.legendEntryCount,
      },
    });
  },
});
