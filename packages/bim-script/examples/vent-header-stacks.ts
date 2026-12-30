/**
 * Three bath stacks whose stack vents join one vent header to a single roof
 * terminal, sized by the plumbing code (VPC / IPC 2021):
 *
 * - 906.1: each stack vent is sized from Table 906.1 on the DFU connected to
 *   its stack (the total at the stack's base, the number
 *   `plumbing.manageStack` lists, not just the fixtures above the vent
 *   connection) and its developed length from the vent connection to the open
 *   air (note a). Never less than half the stack, never under 1-1/4 in.
 * - 904.5: the header, where the stack vents join and run to the open air at
 *   one point, is sized per 906.1 on the sum of the DFU of every stack
 *   connected and the longest developed length from the base of the most
 *   distant stack to the terminal, as a direct extension of one stack.
 *
 * `plumbing.sizeSystem` says what each vent pipe is sized as (`ventKind`:
 * stack_vent, vent_stack, vent_header, or a 906.2 individual, branch or
 * relief vent) and the DFU and developed length it read. It only proposes
 * here (`apply` is off), and it never offers a size below 906.1 / 906.2.
 *
 * A vent schedule reads the same classification live through `stack.vented_dfu`
 * and the `vents_stacks` relationship (to list, count or sum the drainage stacks
 * each stack vent, vent header or VTR serves).
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- vent-header-stacks`.
 */
import { defineScript, units, routes, building, plumbing, documents } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const pipe = (inches: number) => routes.pipe(inch(inches), "pvc");
const MM_PER_FT = 304.8;

/** A route's pieces in order: the kernel names them `<prefix>-s1`, `-s2`, … */
function piecesOf(ctx: { readonly model: { find(id: string): { readonly kind: string } | null | undefined } }, run: { segment(n: number): string }): string[] {
  const out: string[] = [];
  for (let i = 1; i <= 64 && ctx.model.find(run.segment(i))?.kind === "run_segment"; i++) out.push(run.segment(i));
  return out;
}

export default defineScript({
  kind: "route",
  notes: { publicNote: "Size three stack vents and the vent header that joins them (VPC 906.1, 904.5)." },
  reads: { all: true, calc: ["plumbing.size_system"] },
  parameters: {},
  run(ctx) {
    // Reuse the project's floors; only a fresh model needs example ones.
    const levels = ctx.model.levels();
    const first = levels.find((l) => l.name === "Level 1") ?? levels[0];
    const ground = first?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const baseMm = first?.elevationMm ?? 0;
    const floorsMm = [baseMm, baseMm + 10 * MM_PER_FT, baseMm + 20 * MM_PER_FT];
    for (const [i, mm] of floorsMm.entries()) {
      if (i > 0 && !levels.some((l) => Math.abs(l.elevationMm - mm) < 1)) building.level(ctx, { name: `Vent header demo ${i + 1}`, elevation: units.mm(mm) });
    }
    const topMm = floorsMm[2]! + 10 * MM_PER_FT; // the stacks' tops, at the roof framing
    const x0 = 0;
    const y0 = 0;

    const sanitary = { id: ctx.id("san-hdr"), kind: "sanitary", name: "Sanitary, bath stacks" } as const;
    const vent = { id: ctx.id("vent-hdr"), kind: "vent", name: "Vent, bath stacks" } as const;

    // One bath group per floor on each stack: 5 DFU (IPC Table 709.1 bathroom group, 1.6 gpf closet), 3 in. waste.
    const template = building.loadTemplate(ctx, {
      key: ctx.id("SAN-BATH-HDR"),
      name: "Bath group",
      description: "Water closet, lavatory and tub: 5 DFU, 3 in. waste connection",
      items: [{ label: "Bath group", service: "sanitary", values: { dfu: 5, sizes: { w: '3"' } } }],
    });

    // The 6 in. building drain falls west to the street. Size the vent header on the three 4 in. stacks.
    const drain = routes.along(ctx, { level: ground, domain: "pipe", size: pipe(6), system: sanitary, height: ft(-3), slope: { rise: inch(0.125), per: ft(1) }, flow: "against_points", points: [{ x: ft(x0 - 10), y: ft(y0) }, { x: ft(x0 + 32), y: ft(y0) }] });
    // 1/8 in per ft is the code's least slope for 3 in. and larger: say so before laying 4 in. pipe at it.
    plumbing.setSystemDesign(ctx, sanitary.id, { slopes: [{ maxNominalIn: 2.5, inPerFt: 0.25 }, { maxNominalIn: 12, inPerFt: 0.125 }] });
    const stackXs = [0, 15, 30];
    const stacks = stackXs.map((sx, i) => {
      // A short lateral off the drain to the stack's foot, then the stack up to the roof framing.
      const lateral = routes.branch(ctx, { level: ground, domain: "pipe", size: pipe(4), system: sanitary, trunk: drain.segment(1), slope: { rise: inch(0.125), per: ft(1) }, points: [{ x: ft(x0 + sx), y: ft(y0) }, { x: ft(x0 + sx), y: ft(y0 + 4) }] });
      const riser = routes.along(ctx, { level: ground, domain: "pipe", size: pipe(4), system: sanitary, from: routes.atRunEnd(piecesOf(ctx, lateral).at(-1) ?? lateral.segment(1), "end"), turnAtStart: true, points: [{ x: ft(x0 + sx), y: ft(y0 + 4), height: units.mm(topMm - baseMm) }] });
      return { name: String.fromCharCode(65 + i), x: x0 + sx, y: y0 + 4, riser };
    });

    // A bath group's 3 in. branch 1 ft below each floor above the first, and one on the first floor.
    const anchors: Array<{ hostId: string; mark: string }> = [];
    for (const s of stacks) {
      for (const [f, floorMm] of floorsMm.entries()) {
        const heightMm = floorMm - baseMm + 4 * MM_PER_FT;
        const piece = piecesOf(ctx, s.riser).find((id) => {
          const seg = ctx.model.find(id);
          if (seg?.kind !== "run_segment") return false;
          const start = seg.start as { x: number; z: number };
          const end = seg.end as { x: number; z: number };
          const lo = Math.min(start.z, end.z);
          const hi = Math.max(start.z, end.z);
          return lo < heightMm && heightMm < hi && Math.abs(start.x - end.x) < 1;
        });
        if (!piece) throw new Error(`No piece of stack ${s.name} at ${Math.round(heightMm / MM_PER_FT)} ft.`);
        const branch = routes.branch(ctx, { level: ground, domain: "pipe", size: pipe(3), system: sanitary, trunk: piece, height: units.mm(heightMm), slope: { rise: inch(0.25), per: ft(1) }, points: [{ x: ft(s.x), y: ft(s.y) }, { x: ft(s.x + 6), y: ft(s.y) }] });
        anchors.push({ hostId: branch.segment(1), mark: `${s.name}-${f + 1}01` });
      }
    }
    building.placeTemplateLoads(ctx, { template: template.key, instances: anchors.map((a) => ({ anchor: { kind: "run_end", hostId: a.hostId, port: "end" }, service: "sanitary", mark: a.mark, note: "Bath group" })) });

    // Name the stacks in the catalog (VH-1..3, clear of a project's own numbers); its DFU at the base is what 906.1 sizes each stack vent on.
    plumbing.manageStack(ctx, { action: "name", stacks: stacks.map((s, i) => ({ pipeId: s.riser.segment(1), number: `VH-${i + 1}`, name: `Bath stack ${s.name}` })) });

    // Stack vents: each stack carries on above its top as vent, drawn 1-1/2 in. (too small, on purpose).
    // The middle one, B, rises to the single roof terminal; A and C stop under the header.
    const ventIn = 1.5;
    const topOf = (s: (typeof stacks)[number]) => piecesOf(ctx, s.riser).at(-1) ?? s.riser.segment(1);
    const ventHeight = (feetAboveTop: number) => units.mm(topMm - baseMm + feetAboveTop * MM_PER_FT);
    const [stackA, stackB, stackC] = stacks as [(typeof stacks)[number], (typeof stacks)[number], (typeof stacks)[number]];
    const ventA = routes.along(ctx, { level: ground, domain: "pipe", size: pipe(ventIn), system: vent, height: ventHeight(9), from: routes.atRunEnd(topOf(stackA), "end"), points: [{ x: ft(stackA.x), y: ft(stackA.y) }] });
    const ventB = routes.along(ctx, { level: ground, domain: "pipe", size: pipe(ventIn), system: vent, height: ventHeight(14), from: routes.atRunEnd(topOf(stackB), "end"), points: [{ x: ft(stackB.x), y: ft(stackB.y) }] });
    const ventC = routes.along(ctx, { level: ground, domain: "pipe", size: pipe(ventIn), system: vent, height: ventHeight(9), from: routes.atRunEnd(topOf(stackC), "end"), points: [{ x: ft(stackC.x), y: ft(stackC.y) }] });
    // The header (904.5): off B's riser at 10 ft above the stacks, over to A's and C's stack vents.
    for (const [s, v] of [[stackA, ventA], [stackC, ventC]] as const) {
      routes.branch(ctx, { level: ground, domain: "pipe", size: pipe(ventIn), system: vent, trunk: ventB.segment(1), height: ventHeight(10), points: [{ x: ft(stackB.x), y: ft(stackB.y) }, { x: ft(s.x), y: ft(s.y) }], to: routes.atRunEnd(v.segment(1), "end") });
    }

    // Size the vent system. Proposes only; pass apply: true to write the sizes.
    const sized = plumbing.sizeSystem(ctx, { system: vent.id, plumbingEdition: "2021" });
    if (!sized.ok) throw new Error(sized.reason ?? "Vent sizing failed.");
    const header = sized.proposals.filter((p) => p.ventKind === "vent_header");
    const stackVents = sized.proposals.filter((p) => p.ventKind === "stack_vent");

    // Schedule the vent stacks and 904.5 vent header using stack.vented_dfu and the vents_stacks relationship.
    const ventSchedule = documents.schedule(ctx, {
      name: "Vent stacks & header",
      classes: ["mep.pipe"],
      columns: [
        { id: "served_stacks", kind: "aggregate", fn: "list", relationship: "vents_stacks", path: "stack.number", heading: "SERVES STACKS" },
        { id: "stack_count", kind: "aggregate", fn: "count", relationship: "vents_stacks", heading: "STACKS" },
        { id: "vented_dfu", kind: "field", path: "stack.vented_dfu", heading: "VENTED DFU" },
      ],
      filters: [
        { path: "system", op: "equals", value: vent.name },
        { path: "stack.vented_dfu", op: "present" },
      ],
      sort: [{ path: "stack.vented_dfu", direction: "desc" }],
      itemize: false,
      showAutoCount: false,
    });
    const scheduled = documents.scheduleRows(ctx, ventSchedule, { units: "display" });

    ctx.report("Vent header joining three stacks", {
      dfuVented: sized.totalLoad ?? null,
      errors: sized.issues.filter((i) => i.severity === "error").map((i) => i.message),
      vents: sized.proposals.map((p) => ({ pipe: p.segmentId, kind: p.ventKind, dfu: p.dfu, developedFt: p.developedLengthFt, stacks: p.stacks, drawn: p.currentLabel, needed: p.proposedLabel, change: p.change, governs: p.governs })),
      schedule: scheduled.rows.map((r) => r.display),
    });
    ctx.label(`Vent header: ${stackVents.length} stack vent pipes and ${header.length} header pipe(s); header sized on ${header[0]?.dfu ?? "?"} DFU from ${header[0]?.stacks?.length ?? 0} stacks.`);
  },
});
