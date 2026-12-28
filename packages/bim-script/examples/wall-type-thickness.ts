// SPDX-License-Identifier: Apache-2.0
// A wall whose thickness differs from its type's: the `wall-thickness-differs-from-type` check.
//
// Picking a type sets a wall to the type's thickness. A wall drawn at its own size keeps that size, and a type whose
// thickness changes later leaves its walls behind. The IFC export then writes the type beside a body of another
// thickness. The coordination check warns on each typed wall whose thickness is not its type's, naming the wall,
// the type, both thicknesses and the difference. Walls with no type, and types with no thickness, are not checked.
// The check reports only; `fix` puts the wall back on its type's thickness with `building.setType`.
//
// Showcase sheet A-1108 shows both tees. Run with `bim_run_script` or `npm run example -- wall-type-thickness`.
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
const RULE = "wall-thickness-differs-from-type";
const TYPE = "example-partition-p6";

export default defineScript({
  kind: "layout",
  // The check reads each wall and its type.
  reads: { levels: true, kinds: ["wall", "element_type"] },
  parameters: { fix: { type: "boolean", label: "Give the thinner wall its type's thickness", default: false } },
  run(ctx, { fix }) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // Well clear of the Showcase building.
    const at = (xFt: number, yFt: number) => ({ x: units.mm(262_000 + Math.round(xFt * 304.8)), y: units.mm(380_000 + Math.round(yFt * 304.8)) });

    // A 6 in. partition type: its size is the thickness every wall of the type should have.
    ctx.edit({ type: "create_element_type", typeId: TYPE, name: "Partition P6", forKinds: ["wall"], size: { thicknessMm: 152.4 } });
    // This wall takes the type's thickness.
    const matchesId = building.wall(ctx, { level, from: at(0, 6), to: at(6, 6), typeId: TYPE, height: ft(9) });
    // This one is drawn at its own 4 1/2 in.
    const differsId = building.wall(ctx, { level, from: at(6, 6), to: at(12, 6), typeId: TYPE, thickness: inch(4.5), height: ft(9) });

    // Draw all three ends to the same point. The thicker wall spans the return and the thinner wall stops there.
    const returnId = building.wall(ctx, { level, from: at(6, 0), to: at(6, 6), thickness: inch(4), height: ft(9) });

    // At a shallow bend, three equal walls also meet on their axes.
    // The two arms stop on opposite faces of the 6 in. return.
    const bendIds = [at(16, 6.5), at(28, 6.5), at(22, 0)].map(from =>
      building.wall(ctx, { level, from, to: at(22, 6), typeId: TYPE, height: ft(9) }));

    const rule = checks.rules(ctx, { ids: [RULE] })[0];
    const found = checks.clashes(ctx, { onlyRules: [RULE], scope: "touched" });
    if (found.length !== 1 || !found[0]!.elementIds.includes(differsId) || found.some((f) => f.elementIds.includes(matchesId) || f.elementIds.includes(returnId))) {
      throw new Error(`Expected one warning, on the 4 1/2 in. wall only; got ${JSON.stringify(found.map((f) => f.message))}`);
    }
    // Picking the type again sets the wall to the type's 6 in. and the warning clears. Setting the type it already has
    // changes nothing, so clear the type first (clearing keeps the size), then give it back.
    if (fix) {
      building.setType(ctx, differsId, null);
      building.setType(ctx, differsId, TYPE);
    }
    const after = fix ? checks.clashes(ctx, { onlyRules: [RULE], scope: "touched" }) : found;

    ctx.report("Wall thickness against its type", {
      bendIds,
      rule: rule ? { id: rule.id, title: rule.title, severity: rule.severity, pack: rule.pack } : null,
      findings: found.map((f) => ({ severity: f.severity, elements: f.elementIds, message: f.message })),
      afterFix: fix ? after.map((f) => f.message) : null,
    });
    ctx.note({ publicNote: "Compare a straight partition tee with a shallow bend. Only the 4 1/2 in. wall differs from its type." });
    ctx.label(fix ? `Thinner wall set to its type: ${after.length} finding(s) left` : "1 wall differs from its type: 4 1/2 in. wall, 6 in. type (the report has the message)");
  },
});
