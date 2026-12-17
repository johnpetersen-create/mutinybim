/**
 * Typical bath groups on a soil stack: apartments modelled as typical load
 * points instead of drawn fixtures, with the stack and building drain sized
 * by the plumbing code and held at 3 in. below the water closets.
 *
 * A load template is the unit: here a bath group (water closet, lavatory and
 * tub) worth 5 drainage fixture units. Fixture units add up, but a template
 * also says what is in it. Either write its waste connection size on an item
 * (`values: { dfu: 5, sizes: { w: '3"' } }`), or build it from connection
 * types (`{ connectionType: "WC-FT" }`), whose records carry the size and the
 * words "water closet". The sizer reads both: no drain below such a load
 * point is proposed smaller than 3 in., the same as below a drawn water
 * closet (a drain is not reduced in the direction of flow).
 *
 * The drains are laid at the nominal slopes (1/8 in per ft for 3 in. and
 * larger, 1/4 in per ft for the 3 in. branches here). Pipe ends are stored to
 * the thousandth of a millimetre, so a slope read back from a pipe can be a
 * hair under the one asked for; the sizing reads it as that slope's column.
 *
 * `sizeSystem` only proposes here (`apply` is off): the report lists what each
 * pipe carries, the size it needs and what governs it.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- typical-bath-group-stack`.
 */
import { defineScript, units, routes, building, plumbing } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const pipe = (inches: number) => routes.pipe(inch(inches), "pvc");
const MM_PER_FT = 304.8;

export default defineScript({
  kind: "route",
  notes: { publicNote: "Size a soil stack below typical bath-group load points and show that it stays 3 in." },
  reads: { levels: true, calc: ["plumbing.size_system"] },
  parameters: {},
  run(ctx) {
    // Reuse the project's elevations. Only a fresh model needs example storeys.
    const levels = ctx.model.levels();
    const first = levels.find((l) => l.name === "Level 1") ?? levels[0];
    const ground = first?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const baseMm = first?.elevationMm ?? 0;
    const second = levels.find((l) => l.name === "Level 2");
    const third = levels.find((l) => l.name === "Level 3");
    const secondMm = second?.elevationMm ?? baseMm + 10 * MM_PER_FT;
    const topMm = third?.elevationMm ?? secondMm + 10 * MM_PER_FT;
    if (levels.length <= 1 && !second && !third) {
      building.level(ctx, { name: "Level 2", elevation: units.mm(secondMm) });
      building.level(ctx, { name: "Level 3", elevation: units.mm(topMm) });
    }
    const sanitary = { id: ctx.id("san-typ"), kind: "sanitary", name: "Sanitary, typical units" } as const;

    // The unit: one bath group with a 3 in. waste connection (its water closet's). 5 DFU is the drainage fixture unit
    // value the plumbing code's fixture table (IPC Table 709.1) lists for a bathroom group with a 1.6 gpf water closet;
    // check it against the adopted code for permit work.
    const template = building.loadTemplate(ctx, {
      key: ctx.id("SAN-BATH-GROUP"),
      name: "Typical bath group",
      description: "Water closet, lavatory and tub: 5 DFU, 3 in. waste connection",
      items: [{ label: "Bath group (water closet, lavatory, tub)", service: "sanitary", values: { dfu: 5, sizes: { w: '3"' } } }],
    });

    // The building drain under Level 1, falling west to the street at 1/8 in per ft: 4 in., then 3 in. to the stack's foot.
    const outfall = routes.along(ctx, { level: ground, domain: "pipe", size: pipe(4), system: sanitary, height: ft(-3), slope: { rise: inch(0.125), per: ft(1) }, flow: "with_points", points: [{ x: ft(0), y: ft(10) }, { x: ft(-11.3), y: ft(10) }] });
    // 1/8 in per ft is the code's least slope for 3 in. and larger; the model's built-in rule is steeper, so say so before laying 3 in. pipe at it.
    plumbing.setSystemDesign(ctx, sanitary.id, {
      slopes: [
        { maxNominalIn: 2.5, inPerFt: 0.25 },
        { maxNominalIn: 12, inPerFt: 0.125 },
      ],
    });
    const drain = routes.along(ctx, { level: ground, domain: "pipe", size: pipe(3), system: sanitary, slope: { rise: inch(0.125), per: ft(1) }, flow: "against_points", from: routes.atRunEnd(outfall.segment(1), "start"), points: [{ x: ft(10), y: ft(10) }] });

    // The stack, from the drain's end (an elbow turns it up) to the top floor, where its stack vent would carry on.
    const stack = routes.along(ctx, { level: ground, domain: "pipe", size: pipe(3), system: sanitary, from: routes.atRunEnd(drain.segment(1), "end"), turnAtStart: true, points: [{ x: ft(10), y: ft(10), height: units.mm(topMm - baseMm) }] });

    // A ceiling datum can split a riser too. Find the actual piece 1 ft below
    // each floor. All pieces retain the route's ground-level height frame.
    const maxPieces = ctx.model.levels().length + 1;
    const branches = [secondMm, topMm].map((floorMm) => {
      const heightMm = floorMm - baseMm - MM_PER_FT;
      for (let i = 1; i <= maxPieces; i++) {
        const piece = ctx.model.find(stack.segment(i));
        if (piece?.kind !== "run_segment") break;
        const start = piece.start as { z: number };
        const end = piece.end as { z: number };
        if (start.z < heightMm && heightMm < end.z) {
          return routes.branch(ctx, { level: ground, domain: "pipe", size: pipe(3), system: sanitary, trunk: piece.id, height: units.mm(heightMm), slope: { rise: inch(0.25), per: ft(1) }, points: [{ x: ft(10), y: ft(10) }, { x: ft(16), y: ft(10) }] });
        }
      }
      throw new Error("No stack segment at the bath group branch height.");
    });
    const loads = building.placeTemplateLoads(ctx, {
      template: template.key,
      instances: branches.map((branch, i) => ({ anchor: { kind: "run_end", hostId: branch.segment(1), port: "end" }, service: "sanitary", mark: `UNIT-${i + 2}01`, note: "Typical bath group" })),
    });

    // Size it by the plumbing code. Proposes only; pass apply: true to write the sizes.
    const sized = plumbing.sizeSystem(ctx, { system: sanitary.id, plumbingEdition: "2021" });
    if (!sized.ok) throw new Error(sized.reason ?? "Sanitary sizing failed.");
    const smallest = Math.min(...sized.proposals.map((p) => p.proposedIn));
    ctx.report("Typical bath-group stack", {
      template: { key: template.key, perInstance: template.perInstance },
      loadPoints: loads.instances.map((l) => ({ id: l.id, mark: l.mark, dfu: l.bag.dfu })),
      dfuAtOutfall: sized.totalLoad ?? null,
      smallestProposedIn: smallest,
      errors: sized.issues.filter((i) => i.severity === "error").map((i) => i.message),
      pipes: sized.proposals.map((p) => ({ pipe: p.segmentId, drawnIn: p.currentIn, neededIn: p.proposedIn, change: p.change, governs: p.governs })),
    });
    ctx.label(`Typical bath-group stack: ${loads.instances.length} units, ${sized.totalLoad ?? "?"} DFU at the outfall, no drain proposed under ${smallest} in.`);
  },
});
