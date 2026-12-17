// SPDX-License-Identifier: Apache-2.0
/**
 * One bay of a precast parking structure, drawn with the precast catalogue,
 * then measured and priced.
 *
 * Four 24 x 24 in. precast columns on pad footings carry an L-beam on the
 * exterior line and an inverted tee on the interior line, 62 ft apart. Three
 * 12 ft x 30 in. double tees span the 60 ft between the beams' webs and bear
 * on their 6 x 12 in. ledges, so the tees' tops are flush with the beams'.
 * Flat 8 in. spandrels close the two sides at barrier height. Each member is
 * drawn with its real cross-section in 3D, plans and sections; an unknown
 * section name is refused with the list of what the catalogue has.
 *
 * The report gives the concrete volume of each kind of member in cubic yards
 * (true section area x length), its weight in tons where known, and a price from a
 * private, synthetic estimator's book: the model holds quantities only.
 *
 * The catalogue's outlines are typical PCI Design Handbook proportions,
 * entered by hand and not checked against the handbook (`verified: false`).
 * A precast producer's shop drawings govern.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- precast-parking-bay`.
 */
import { building, cost, defineScript, units, type CostSourceDef } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
// Far outside the Showcase campus, so it runs on an empty model or the demo.
const X0 = 700;
const Y0 = 700;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });

const BAY = 36; // column bay along the beams, ft
const SPAN = 62; // beam line to beam line, ft: the tees are 60 ft between the 24 in. webs
const DECK = 11; // Level 2 deck, ft
const M3_PER_YD3 = 0.764554857984;

const ESTIMATOR = "estimator-1";
// Synthetic installed rates for this example, never real pricing.
const book: CostSourceDef = {
  id: "precast-estimate",
  party: { kind: "gc", id: ESTIMATOR, label: "Example estimator" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-16",
  visibility: { kind: "party_only" },
  rates: () =>
    ([
      ["struct.beam_precast", 1_150_00, "Precast beams and tees, furnished and erected"],
      ["struct.column_precast", 1_350_00, "Precast columns, furnished and erected"],
      ["struct.footing_pad", 650_00, "Cast-in-place pad footings, formed, reinforced and placed"],
    ] as const).map(([classId, minor, description]) => ({
      classId,
      measure: "qto.volume",
      per: "yd3",
      unitRate: { minor, currency: "USD" },
      description,
      provenance: { ownedBy: { party: ESTIMATOR }, source: "precast-estimate", date: "2026-12-16" },
    })),
};

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {
    tee: { type: "text", label: "Double tee section", default: "12DT30", maxLength: 12 },
  },
  run(ctx, v) {
    // The model's own Level 1 and Level 2 when it has them; otherwise new ones, the deck 11 ft up.
    const named = (name: string) => ctx.model.levels().find((l) => l.kind === "level" && l.name === name)?.id;
    const l1 = named("Level 1") ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const l2 = named("Level 2") ?? building.level(ctx, { name: "Level 2", elevation: ft(DECK) });

    // Columns on pad footings; their tops stop under the 42 in. beams.
    for (const [x, y, mark] of [[0, 0, "C1"], [BAY, 0, "C2"], [0, SPAN, "C3"], [BAY, SPAN, "C4"]] as const) {
      building.footing(ctx, { level: l1, at: at(x, y), width: ft(8), thickness: inch(30), mark: `F${mark.slice(1)}` });
      building.column(ctx, { level: l1, at: at(x, y), topLevel: l2, topOffset: inch(-42), section: "PC24X24", mark });
    }

    // Exterior L-beam: drawn west to east, its ledge is on its left (north), under the tees.
    building.beam(ctx, { level: l2, from: at(0, 0), to: at(BAY, 0), section: "L42/24", mark: "LB-1" });
    // Interior inverted tee: a ledge each side, one for this bay's tees and one for the next bay's.
    building.beam(ctx, { level: l2, from: at(0, SPAN), to: at(BAY, SPAN), section: "IT42/24", mark: "IT-1" });

    // Three double tees side by side, each 60 ft between the beams' web faces.
    const tees = [6, 18, 30].map((x, i) =>
      building.beam(ctx, { level: l2, from: at(x, 1), to: at(x, SPAN - 1), section: v.tee, mark: `DT-${i + 1}` }),
    );

    // Flat spandrels outside the columns, their tops at 42 in. above the deck.
    for (const [x, mark] of [[-16 / 12, "SP-1"], [BAY + 16 / 12, "SP-2"]] as const) {
      building.beam(ctx, { level: l2, from: at(x, 0), to: at(x, SPAN), section: "SP72/8", baseOffset: inch(42), mark });
    }

    // Concrete by kind of member: true section area x length, in cubic yards; weight in tons.
    const lines = cost.takeoff(ctx).filter((t) => t.classId === "struct.beam_precast" || t.classId === "struct.column_precast" || t.classId === "struct.footing_pad");
    const sum = (classId: string, key: string) => lines.filter((t) => t.classId === classId && t.measure.key === key).reduce((s, t) => s + t.value, 0);
    const quantities = ["struct.beam_precast", "struct.column_precast", "struct.footing_pad"].map((classId) => ({
      classId,
      cubicYards: Math.round((sum(classId, "qto.volume") / M3_PER_YD3) * 10) / 10,
      // A footing without a supplied unit mass has no weight estimate.
      tons: lines.some((t) => t.classId === classId && t.measure.key === "qto.mass")
        ? Math.round((sum(classId, "qto.mass") / 907.18474) * 10) / 10
        : null,
    }));

    // Priced in this script's process with the estimator's private book; no money is saved to the model.
    const priced = cost.price(ctx, "precast-estimate", ESTIMATOR, { sources: [book] });
    const ours = priced.lines.filter((l) => l.classId === "struct.beam_precast" || l.classId === "struct.column_precast" || l.classId === "struct.footing_pad");

    ctx.report("Precast parking bay", {
      tees: tees.length,
      teeSection: v.tee,
      quantities,
      priced: ours.map((l) => ({ classId: l.classId, quantity: l.quantity, per: l.per, amount: l.amount })),
      coverage: priced.coverage.status,
    });
    ctx.note({ publicNote: "Draw one precast parking bay from the precast catalogue and price its concrete." });
    ctx.label("Precast parking bay: columns, L-beam, inverted tee, double tees and spandrels");
  },
});
