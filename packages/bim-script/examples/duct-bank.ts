// SPDX-License-Identifier: Apache-2.0
/**
 * Site conduit and a buried duct bank (synthetic "Sample Warehouse" site).
 *
 * The script reads the Electrical add-on's conduit table (trade sizes, outside
 * diameters, full internal areas and NEC Chapter 9 Table 2 bend radii), then routes:
 * - a 2 x 3 duct bank of 4" PVC, 3 ft below grade, from a pad-mounted
 *   transformer location to the building, turning 60° and 30° on the way;
 *   every way bends at its own minimum radius;
 * - one way's 90° stub-up into the building's electrical room;
 * - a 3/4" EMT branch circuit run overhead inside, bent with a one-shot
 *   bender, with a 30° kick around a column.
 * It puts a site power plan of the routes on sheet E-105.
 *
 * Built-in values (trade sizes, bend radii, 360° between pull points) need
 * checking for permit work. Run it: `npm run example -- duct-bank`.
 */
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // The route stores generic PVC. Compare both internal areas before specifying a schedule.
    const table = ctx.read<{ products: readonly {
      outsideDiameterSource: string | null; internalAreaSource: string | null;
      sizes: readonly { trade: string; outsideDiameterMm: number | null; internalAreas: readonly { type: string; totalIn2: number }[] }[];
    }[] }>("electrical.conduit_products", { type: "pvc" });
    const pvc = table.products[0];
    const pvc4 = pvc?.sizes.find((s) => s.trade === '4"');
    ctx.report("4 in. PVC", { size: pvc4, outsideDiameterSource: pvc?.outsideDiameterSource, internalAreaSource: pvc?.internalAreaSource });

    // The duct bank: 2 rows x 3 columns of 4" PVC at 7.5 in. centres, its centre 3 ft below grade.
    const service = { id: "site-power", kind: "power", name: "Site power" } as const;
    const bank = routes.ductBank(ctx, {
      id: "db-2", level, size: routes.conduit(units.in(4), "pvc"), system: service,
      rows: 2, columns: 3, spacing: units.in(7.5), height: ft(-3),
      points: [at(-60, -40), at(-60, -10), at(-30, 7.32), at(-10, 7.32)],
    });
    ctx.report("Duct bank DB-2", { ways: bank.ways.length, width: bank.width, depth: bank.depth });

    // Way r1c2 rises into the electrical room: a 90° bend up to 1 ft above the floor.
    const riser = bank.ways.find((w) => w.row === 1 && w.column === 2);
    if (riser) {
      routes.along(ctx, { id: "db-2-stub", level, domain: "conduit", size: routes.conduit(units.in(4), "pvc"), system: service,
        from: routes.atRunEnd(riser.segment(3), "end"), points: [at(-4, 7.32), { ...at(-4, 7.32), height: ft(1) }] });
    }

    // Inside: a 3/4" EMT run at 10 ft, one-shot bends, with a 30° kick around a column.
    routes.along(ctx, {
      id: "emt-1", level, domain: "conduit", size: routes.conduit(units.in(0.75), "emt"),
      system: { id: "lp-1-ckt-3", kind: "power", name: "LP-1 circuit 3" }, height: ft(10),
      fittings: { elbow_round: { family: "conduit.bend", params: { method: "one_shot" } } },
      points: [at(2, 10), at(14, 10), at(20, 10 + 6 * Math.tan(Math.PI / 6)), at(32, 10 + 6 * Math.tan(Math.PI / 6)), at(32, 24)],
    });

    const plan = documents.planView(ctx, { level, name: "Site power plan", scale: 96, discipline: "electrical" });
    const sheet = documents.sheet(ctx, { number: "E-105", name: "Site power and duct bank" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(280) });
    ctx.note({ publicNote: "Compare Schedule 40 and 80 internal areas and demonstrate 4-inch PVC spacing in the sample warehouse duct bank." });
    ctx.label(`Duct bank DB-2 (${bank.ways.length} ways of 4" PVC), a stub-up and a 3/4" EMT run`);
  },
});
