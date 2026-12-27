/**
 * Sheet table graphics: a single mechanical sheet combining styled Plan
 * Reference Notes (hex key badges, column headers, box border, light header
 * fill, zebra striping), a styled equipment schedule, and a styled live
 * model legend using the shared `SheetTableGraphics` contract.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- sheet-table-graphics`.
 */
import { defineScript, units, building, equipment, routes, documents } from "@permitzip/bim-script";

const ft = units.ft;
const mm = units.mm;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "route",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Create styled mechanical sheet M-101 combining Plan Reference Notes, Equipment Schedule, and Legend." });
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // Simple 36 ft x 24 ft studio suite
    building.walls(ctx, {
      level,
      points: [at(0, 0), at(36, 0), at(36, 24), at(0, 24)],
      closed: true,
      thickness: units.in(8),
      height: ft(12),
    });
    building.spaceInWalls(ctx, { level, inside: at(18, 12), number: "101", name: "Studio" });

    // Equipment, air terminals, and a main supply duct so plan, schedule, keynotes, and legend all populate live
    const rtu = equipment.place(ctx, { level, type: "builtin:rtu-5-ton@1", at: at(6, 12), height: ft(0), mark: "RTU-1" });
    const sd1 = equipment.place(ctx, { level, type: "builtin:supply-diffuser-24@1", at: at(16, 12), height: ft(9), mark: "SD-1" });
    const sd2 = equipment.place(ctx, { level, type: "builtin:supply-diffuser-24@1", at: at(28, 12), height: ft(9), mark: "SD-2" });
    routes.along(ctx, {
      level,
      domain: "duct",
      size: routes.rect(units.in(18), units.in(10)),
      system: { id: "sa-1", kind: "supply_air", name: "Supply Air" },
      height: ft(10),
      points: [at(10, 12), at(28, 12)],
    });

    const plan = documents.planView(ctx, {
      level,
      name: "Level 1 - Mechanical Plan",
      scale: 48,
      cutHeight: ft(11),
      discipline: "mechanical",
    });

    // Assign plan reference note keys and place keynote callout tags
    documents.keynoteTag(ctx, { view: plan, element: rtu.id, key: "M1", at: at(6, 18) });
    documents.keynoteTag(ctx, { view: plan, element: sd1.id, key: "M2", at: at(16, 18) });
    documents.keynote(ctx, [sd2.id], "M2");

    const sheet = documents.sheet(ctx, {
      number: "M-101",
      name: "Mechanical Plan & Styled Tables",
      discipline: "mechanical",
    });
    documents.place(ctx, sheet, plan, { x: mm(230), y: mm(190) });

    // 1. Styled Plan Reference Notes with hex badges, column headers, light header tint, and zebra striping
    documents.keynoteList(
      ctx,
      sheet,
      { x: mm(45), y: mm(360) },
      {
        title: "PLAN REFERENCE NOTES (KEYNOTES)",
        keyBadge: "hex",
        showGroups: true,
        // Other lists on a shared plan can use their own dictionaries.
        keyScope: "all_defined",
        showColumnHeaders: true,
        graphics: {
          border: "box",
          rowDivider: "hairline",
          columnDivider: "hairline",
          headerFill: "light",
          zebraStripe: true,
          titleAlign: "left",
          maxWidthMm: 165,
        },
        keynotes: [
          {
            key: "M1",
            text: "Mount packaged unit on 14 in. insulated roof curb; coordinate structural framing and condensate trap.",
            group: "Equipment",
          },
          {
            key: "M2",
            text: "Provide manual balancing damper at branch takeoff; balance supply diffuser to scheduled CFM.",
            group: "Air Distribution",
          },
        ],
      },
    );

    // 2. Styled Equipment Schedule using the same shared SheetTableGraphics contract
    const equipmentSchedule = documents.schedule(ctx, {
      name: "Mechanical Equipment Schedule",
      category: "mechanical_equipment",
      columns: ["mark", "type_name", "level"],
      graphics: {
        border: "box",
        headerFill: "light",
        zebraStripe: true,
        titleAlign: "left",
      },
    });
    documents.place(ctx, sheet, equipmentSchedule, { x: mm(560), y: mm(150) });

    // 3. Styled Live Model Legend using the same shared SheetTableGraphics contract
    documents.placeLegend(
      ctx,
      sheet,
      { x: mm(420), y: mm(360) },
      {
        discipline: "mechanical",
        title: "MECHANICAL LEGEND",
        graphics: {
          border: "box",
          rowDivider: "hairline",
          headerFill: "light",
        },
      },
    );

    ctx.label("M-101 with styled hex-badge keynotes, zebra-striped equipment schedule, and live legend");
  },
});
