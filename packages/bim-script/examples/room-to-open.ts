// SPDX-License-Identifier: Apache-2.0
/**
 * Can anyone open the panels once the screen is up?
 *
 * Two of the same rooftop unit stand behind one screen. Each has an access
 * panel on hinges and a filter rack that pulls out. The script tries both
 * where they stand and says how much room each needs and how much there is.
 *
 * Move the screen, or give the units a hinge on the other side, and run it
 * again. Run it: `npm run example -- room-to-open`.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const { mm } = units, inches = units.in;
const IN = 25.4;

/** 84 in. long, 48 in. deep, 42 in. high. The panel and the filters are on its long south side. */
function rooftopUnit() {
  const unit = parts.part("Rooftop unit", { type: "Side access", category: "mechanical_equipment" });
  unit.instanceParam("panel", { label: "Access panel angle", kind: "angle", min: 0, max: 120, default: 0 });
  unit.instanceParam("filters", { label: "Filter rack pulled out", kind: "length", min: 0, max: 22 * IN, default: 0 });
  unit.box({ length: inches(84), width: inches(47), height: inches(42) }, { y: inches(0.5), id: "case" });
  unit.box({ length: inches(30), width: inches(1), height: inches(36) }, { x: inches(-22), y: inches(-23.5), base: inches(3), id: "panel" });
  unit.box({ length: inches(24), width: inches(22), height: inches(20) }, { x: inches(24), y: inches(-13), base: inches(10), id: "rack" });
  unit.mechanism({
    bodies: [{ id: "panel", name: "Access panel", features: ["panel"] }, { id: "rack", name: "Filter rack", features: ["rack"] }],
    joints: [
      { kind: "revolute", id: "hinge", name: "Panel hinge", parent: "ground", child: "panel", axis: { at: { x: -37 * IN, y: -24 * IN, z: 0 }, along: "z" }, value: { formula: "-panel" } },
      { kind: "prismatic", id: "rails", name: "Filter rails", parent: "ground", child: "rack", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" }, value: { formula: "-filters" } },
    ],
    closures: [],
  });
  const between = (param: string, open: number) => [{ name: "Shut", action: "Shut", values: { [param]: 0 } }, { name: "Open", action: "Open", values: { [param]: open } }];
  unit.interaction({ id: "panel", name: "The access panel", trigger: "use", body: "panel", seconds: 0.8, states: between("panel", 90) });
  unit.interaction({ id: "filters", name: "The filter rack", trigger: "use", body: "rack", seconds: 0.8, states: between("filters", 22 * IN) });
  return unit;
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Tried the access panel and the filter rack of two rooftop units behind a screen, and measured the room each needs." },
  // Anything in the model could be in the way.
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const roof = building.level(ctx, { name: "Service roof", elevation: units.ft(60) });
    const at = (x: number, y: number) => ({ x: inches(x), y: inches(y) });
    const screen = parts.part("Roof screen", { type: "24 ft x 6 ft", category: "generic" });
    screen.box({ length: units.ft(24), width: inches(4), height: units.ft(6) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.service-unit", definition: rooftopUnit().build() }, { typeId: "example.roof-screen", definition: screen.build() }] });

    // The screen's near face is at y = 0. The first unit stands 40 in. off it, the second 14 in.
    equipment.place(ctx, { level: roof, type: "example.roof-screen", mark: "the screen", at: at(120, -2) });
    const placed = [["RTU-1", 50, 40], ["RTU-2", 180, 14]].map(([mark, x, gap]) =>
      equipment.place(ctx, { level: roof, type: "example.service-unit", mark: String(mark), at: at(Number(x), Number(gap) + 24) }));

    // One list, one reading of the model.
    const answers = await checks.uses(ctx, placed.flatMap((unit) => [{ part: unit, use: "panel" }, { part: unit, use: "filters" }]));
    for (const { partId, use, state, needsMm, hasMm, inTheWay, notChecked, says } of answers) {
      ctx.report(`${partId === placed[0]?.id ? "RTU-1" : "RTU-2"} ${use}`, {
        // "blocked" and "clear" are proven. "not-proven" is neither: notChecked says what couldn't be read.
        state, says, needsMm: Math.round(needsMm ?? 0), hasMm: hasMm === null ? null : Math.round(hasMm), inTheWay: inTheWay.map((o) => o.obstacleId), notChecked: [...notChecked],
      });
    }
    // Would someone fit between RTU-1 and the screen, and does the panel open onto them?
    const [person] = await checks.uses(ctx, [{ part: placed[0] ?? "", use: "panel", person: { at: { x: inches(20), y: mm(500) } } }]);
    ctx.report("Standing at RTU-1", { reaches: person?.person?.reaches ?? null, standsIn: [...person?.person?.standsIn ?? []], opensOntoThemAt: person?.person?.meetsAt ?? null });
    ctx.label("Room to open two rooftop units behind a screen");
  },
});
