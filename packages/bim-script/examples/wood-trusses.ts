// SPDX-License-Identifier: Apache-2.0
/**
 * Prefabricated wood trusses from their shop drawings.
 *
 * Truss suppliers send one drawing per mark: panel points, member sizes and
 * grades, plates, bearings, reactions and design loads. This enters two:
 *
 * - T1, a 28 ft fink at 6/12 with a 9 in. heel, as a named configuration
 *   (`building.woodTruss({ configuration: "fink", ... })`), nine at 24 in.;
 * - T2, a two-ply flat girder entered point by point, as any drawing can be:
 *   its panel points, chords and webs with their own sizes.
 *
 * Every member is cut where it meets the next, on each ply, with the plates
 * on both faces. The reactions, uplift and loads are the supplier's, kept
 * with the drawing they came from: nothing here is calculated. T1 is then
 * read back, one web is made a 2x6, and all nine placed trusses follow.
 *
 * All values are invented. Run it: paste it to an assistant connected to the
 * MutinyBIM tool server ("run this script"), or
 * `npm run example -- wood-trusses`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const lbf = (n: number) => units.of("force", n, "lbf");
const psf = (n: number) => units.of("area_load", n, "psf");
// Far outside the Showcase campus and the other examples.
const X0 = 2600;
const Y0 = 2300;
const at = (xFt: number, yFt: number) => ({ x: ft(X0 + xFt), y: ft(Y0 + yFt) });
const SPAN = 28;
const PLATE_HEIGHT = 9;
const JOB = "EX-2001";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "part", "part_type"] },
  parameters: {},
  notes: { publicNote: "Enter two synthetic wood truss shop drawings, place them, and list them in a schedule." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // The two bearing walls: 2x4 plates, their outside faces at the ends of the span.
    for (const x of [1.75 / 12, SPAN - 1.75 / 12]) building.wall(ctx, { level, from: at(x, -1), to: at(x, 19), thickness: inch(3.5), height: ft(PLATE_HEIGHT) });

    const plate = (point: string, lengthIn: number, widthIn: number, angleDeg = 0) => ({ at: point, length: inch(lengthIn), width: inch(widthIn), angleDeg, type: "20 ga" });
    const roofLoads = { topLive: psf(20), topDead: psf(10), bottomDead: psf(10), wind: units.of("velocity", 115, "mph") };
    const t1 = building.woodTruss(ctx, {
      mark: "T1", configuration: "fink", span: ft(SPAN), pitch: 6, heel: inch(9), overhang: inch(16), spacing: inch(24), quantity: 9,
      lumber: { topChord: { size: "2x6", grade: "SP No.2" }, bottomChord: { size: "2x4", grade: "SP No.2" }, webs: { size: "2x4", grade: "SP No.3" } },
      plates: [
        // The heel plate laps both chords.
        { ...plate("HL", 8, 5), offset: { x: inch(7), z: inch(1.5) } }, { ...plate("HR", 8, 5), offset: { x: inch(-7), z: inch(1.5) } },
        plate("PK", 8, 7), plate("B1", 7, 5), plate("B2", 7, 5),
        // Down from the middle of the top chord, so it laps the web too.
        { ...plate("T1", 5, 4, 26.57), offset: { x: inch(1), z: inch(-2.25) } }, { ...plate("T2", 5, 4, -26.57), offset: { x: inch(-1), z: inch(-2.25) } },
      ],
      bearings: [
        { from: inch(0), width: inch(3.5), support: "2x4 wall", down: lbf(1240), uplift: lbf(310) },
        { from: ft(SPAN - 3.5 / 12), width: inch(3.5), support: "2x4 wall", down: lbf(1240), uplift: lbf(310) },
      ],
      designLoads: roofLoads,
      supplier: { name: "Example Truss Co.", job: JOB, drawing: "T1" },
      source: "Example Truss Co. drawing T1",
    });
    const trusses = building.placeWoodTrusses(ctx, { truss: t1.type, level, at: at(0, 1), height: ft(PLATE_HEIGHT), count: 9 });

    // T2 point by point: x from the left end, z up from the underside of the bottom chord.
    const p = (xFt: number, zIn: number) => ({ x: ft(xFt), z: inch(zIn) });
    const t2 = building.woodTruss(ctx, {
      mark: "T2", span: ft(SPAN), plies: 2, quantity: 1,
      points: { BL: p(0, 0), B1: p(7, 0), B2: p(14, 0), B3: p(21, 0), BR: p(SPAN, 0), TL: p(0, 30), T1: p(7, 30), T2: p(14, 30), T3: p(21, 30), TR: p(SPAN, 30) },
      chords: [{ id: "TC1", kind: "top", from: "TL", to: "TR" }, { id: "BC1", kind: "bottom", from: "BL", to: "BR", lumber: { size: "2x8", grade: "SP No.1" } }],
      webs: [
        { id: "V1", from: "BL", to: "TL", line: "left", lumber: { size: "2x6", grade: "SP No.2" } }, { id: "D1", from: "TL", to: "B1" }, { id: "V2", from: "B1", to: "T1" },
        { id: "D2", from: "T1", to: "B2" }, { id: "V3", from: "B2", to: "T2" }, { id: "D3", from: "B2", to: "T3" }, { id: "V4", from: "B3", to: "T3" }, { id: "D4", from: "B3", to: "TR" },
        { id: "V5", from: "BR", to: "TR", line: "right", lumber: { size: "2x6", grade: "SP No.2" } },
      ],
      lumber: { topChord: { size: "2x6", grade: "SP No.2" }, bottomChord: "2x8", webs: { size: "2x4", grade: "SP No.3" } },
      bearings: [{ from: inch(0), width: inch(3.5), down: lbf(4850) }, { from: ft(SPAN - 3.5 / 12), width: inch(3.5), down: lbf(4850) }],
      supplier: { name: "Example Truss Co.", job: JOB, drawing: "T2" },
      source: "Example Truss Co. drawing T2",
    });
    const girder = building.placeWoodTrusses(ctx, { truss: t2.type, level, at: at(0, 18.5), height: ft(PLATE_HEIGHT) });

    // The drawing's next revision has a bigger W2. Change it once: every T1 is cut again.
    const { data } = building.woodTrussData(ctx, trusses[0] ?? t1.type);
    const revised = building.setWoodTrussData(ctx, t1.type, {
      ...data, webs: data.webs.map((w) => (w.id === "W2" ? { ...w, size: "2x6", depthMm: units.in_(inch(5.5), "mm") } : w)),
    });

    // The supplier's loads are values with units, so a script can hold them against the engineer of record's criteria.
    const criteria = { topLive: 20, topDead: 15, bottomDead: 10 };
    const stated = { topLive: data.designLoads?.topLivePa, topDead: data.designLoads?.topDeadPa, bottomDead: data.designLoads?.bottomDeadPa };
    const psfOf = (pa: number | undefined) => (pa === undefined ? null : Math.round(units.in_(units.of("area_load", pa, "Pa"), "psf") * 10) / 10);
    ctx.report("T1 loads against the engineer's criteria (psf)", (["topLive", "topDead", "bottomDead"] as const).map((k) => ({
      load: k, criterion: criteria[k], supplier: psfOf(stated[k]), short: (psfOf(stated[k]) ?? 0) < criteria[k],
    })));

    // Only this job's trusses, whatever else is in the model.
    const schedule = documents.schedule(ctx, {
      template: "struct:schedule_template:wood_truss_schedule", name: "Example truss schedule", filters: [{ path: "param.truss_job", op: "equals", value: JOB }],
    });
    const lengths = (members: typeof t1.members) => Object.fromEntries(members.map((m) => [m.id, `${m.size}, ${Math.round(units.in_(m.length, "in") * 10) / 10} in.`]));
    ctx.report("T1", { placed: trusses.length, members: lengths(revised.members), check: revised.warnings });
    ctx.report("T2", { placed: girder.length, plies: 2, members: lengths(t2.members), check: t2.warnings });
    ctx.report("Schedule", { view: schedule });
    ctx.label(`${trusses.length} trusses T1 and one two-ply girder T2 from their shop drawings`);
  },
});
