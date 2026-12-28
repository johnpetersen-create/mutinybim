// SPDX-License-Identifier: Apache-2.0
/**
 * Where the design is weakest: open clashes and open questions put in the
 * room they are in, counted and divided by the room's area, then hatched on a
 * plan. Three 20 x 20 ft rooms on a level of their own: the plant room has two
 * duct crossings and a question, the corridor a question pinned to a point,
 * the office nothing. A third crossing sits on the level but in no room: it
 * is counted on the level, with no area, so no density. There is no score:
 * the plan hatches by density and the table lists counts side by side; which
 * room to fix first is the reader's call.
 *
 * The plan hatches each room: crosshatch for the densest, then diagonal, then
 * dots. Line hatches let the ducts show through, and the sheet prints black
 * on white.
 *
 * Run locally with `npm run example -- design-risk-report`.
 */
import { building, checks, defineScript, documents, drafting, routes, units, type RiskBucket } from "@permitzip/bim-script";

const { ft, mm } = units;
const X0 = 900;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(y) });
const square = (x: number, y: number) => [at(x, y), at(x + 20, y), at(x + 20, y + 20), at(x, y + 20)];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["room", "space", "question", "run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    ctx.label("Show where clashes and open questions cluster, by room");
    ctx.note({ publicNote: "Counted clashes and open questions by room on a sample level and hatched the plan by density." });
    // A level of its own, so the report reads only this sample on a model that has others (the Showcase).
    const level = building.level(ctx, { id: "risk-sample-level", name: "Risk sample level", elevation: ft(400) });
    const rooms = {
      plant: building.room(ctx, { level, number: "R-1", name: "Plant", outline: square(0, 0) }),
      corridor: building.room(ctx, { level, number: "R-2", name: "Corridor", outline: square(20, 0) }),
      office: building.room(ctx, { level, number: "R-3", name: "Office", outline: square(40, 0) }),
    };

    const size = routes.rect(units.in(20), units.in(12));
    const cross = (tag: string, x: number, y: number) => {
      const supply = routes.along(ctx, { level, domain: "duct", size, system: { id: `risk-supply-${tag}`, kind: "supply_air", name: `Supply ${tag}` }, height: ft(9), points: [at(x - 4, y), at(x + 4, y)] });
      routes.along(ctx, { level, domain: "duct", size, system: { id: `risk-return-${tag}`, kind: "return_air", name: `Return ${tag}` }, height: ft(9), points: [at(x, y - 4), at(x, y + 4)] });
      return supply.segment(1);
    };
    const plantDuct = cross("a", 6, 6);
    cross("b", 14, 14);
    cross("c", 30, 32);
    documents.addQuestion(ctx, { text: "Can the supply duct drop 6 in. in the plant room?", askOf: "Mechanical", elementIds: [plantDuct] });
    // A question's pin is plain millimetres.
    documents.addQuestion(ctx, { text: "Is the corridor ceiling at 9 ft?", askOf: "Architect", point: { levelId: level, position: { x: (X0 + 30) * 304.8, y: 10 * 304.8 } } });

    const risk = checks.riskReport(ctx, { levels: [level], clashes: { types: ["hard"] } });
    ctx.report("Where findings cluster", risk);

    // Plan and sheet: each room hatched by its density, crosshatch for the densest.
    const plan = documents.planView(ctx, { level, name: "Risk sample level - findings by room", scale: 96, crop: { from: at(-4, -4), to: at(64, 40) } });
    const densest = Math.max(0, ...risk.buckets.map((b) => b.density?.total ?? 0));
    const hatchOf = (b: RiskBucket) => {
      const d = b.density?.total ?? 0;
      return d === 0 || densest === 0 ? null : d / densest > 2 / 3 ? "crosshatch" : d / densest > 1 / 3 ? "diagonal" : "dots";
    };
    const outlines: Record<string, ReturnType<typeof square>> = { [rooms.plant]: square(0, 0), [rooms.corridor]: square(20, 0), [rooms.office]: square(40, 0) };
    const hatched: Record<string, string | null> = {};
    for (const b of risk.buckets) {
      const outline = b.roomId ? outlines[b.roomId] : undefined;
      const hatch = hatchOf(b);
      hatched[b.roomNumber ?? b.levelName] = hatch;
      if (outline && hatch !== null) drafting.region(ctx, { view: plan, points: outline, hatch });
    }
    ctx.report("Hatch by room", hatched);

    const sheet = documents.sheet(ctx, { number: "G-994", name: "DESIGN RISK BY ROOM (SAMPLE)", discipline: "general" });
    documents.place(ctx, sheet, plan, { x: mm(200), y: mm(130) });
    const row = (b: RiskBucket) => `${b.roomNumber ? `${b.roomNumber} ${b.roomName}` : `${b.levelName} (no room)`}: ${b.counts.clashes ?? 0} clashes, ${b.counts["questions:open"] ?? 0} open questions, ${b.density ? `${b.density.total} per ${risk.densityPer}` : "no area"}`;
    drafting.note(ctx, {
      view: sheet, at: { x: mm(30), y: mm(220) }, width: mm(300),
      text: ["FINDINGS BY ROOM, MOST FIRST (COUNTS, NOT A SCORE)", ...risk.buckets.map(row), "Crosshatch: the most findings per floor area; diagonal, then dots, fewer."].join("\n"),
    });
  },
});
