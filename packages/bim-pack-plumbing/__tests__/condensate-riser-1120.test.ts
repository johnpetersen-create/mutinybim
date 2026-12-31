/**
 * @jest-environment node
 *
 * #1120: catalog units mark their condensate connector as a source, so the
 * riser started at a unit and drew its drain flowing into it. It starts where
 * the condensate drains, with every unit at the end of its own branch.
 */
import { evaluateDiagram, withUpgradePolicy, type DiagramHints, type DiagramNode, type PartTypeDefinition, type ViewElement } from "@permitzip/bim-kernel";
import { plumbingDiagramGraph } from "../src";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { partType } from "../../bim-kernel/__tests__/fixtures/sample-market-risers";

const FT = 304.8;
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * 25.4, material: "pvc" as const });
const COND = { id: "sys-cd", kind: "condensate" as const, name: "Condensate" };
const HINTS: DiagramHints = { systemKinds: ["condensate"] };

/** An air handler whose condensate connector has this role. */
function airHandler(role: "source" | undefined): PartTypeDefinition {
  const base = partType("Air handler", "mechanical_equipment", [{ id: "c", kind: "sanitary" }]);
  return { ...base, connectors: base.connectors.map((c) => ({ ...c, systemKind: "condensate" as const, flowDirection: "out" as const, ...(role ? { role } : {}) })) };
}

/** Two air handlers above a main that falls to an open end at x = 0. */
function twoUnits(role: "source" | undefined): Building {
  const b = new Building();
  b.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: COND, elevationMm: 0, slopeInPerFt: 0.25, points: [{ x: 40 * FT, y: 0 }, { x: 0, y: 0 }] });
  for (const [i, xFt] of [10, 25].entries()) {
    const mark = `AH-${i + 1}`;
    withUpgradePolicy(() => true, () => b.ok({ type: "place_part", partId: mark, typeId: "t-ahu", ...(i ? {} : { partType: airHandler(role) }), levelId: "lvl-1", position: { x: (xFt + 6) * FT, y: 6 * FT }, offsetMm: 8 * FT, rotationDeg: 180, mark }));
    const onto = Object.values(b.head.elements).find((e) => e.kind === "run_segment" && e.id.startsWith("main-s") && Math.min(e.start.x, e.end.x) < xFt * FT && Math.max(e.start.x, e.end.x) > xFt * FT);
    if (onto?.kind !== "run_segment") throw new Error(`no main at ${xFt} ft`);
    const t = (xFt * FT - onto.start.x) / (onto.end.x - onto.start.x);
    const z = onto.start.z + t * (onto.end.z - onto.start.z);
    b.ok({
      type: "route_run", idPrefix: `drain-${i}`, levelId: "lvl-1", domain: "pipe", size: pvc(0.75), system: COND,
      from: { kind: "part", partId: mark, connectorId: "c" }, to: { kind: "run_branch", segmentId: onto.id },
      points: [{ x: xFt * FT, y: 6 * FT }, { x: xFt * FT, y: 6 * FT, elevationMm: z + 0.125 * FT }, { x: xFt * FT, y: 0, elevationMm: z }],
    });
  }
  return b;
}

const ends = (n: DiagramNode): string[] => [...(n.role === "terminal" ? [n.name] : []), ...n.children.flatMap(ends)];

describe("#1120 where a condensate riser starts", () => {
  it.each([["source"], [undefined]] as const)("starts at the drain and ends at every unit, with a connector role of %s", (role) => {
    const b = twoUnits(role);
    const { roots } = plumbingDiagramGraph(b.head.elements, HINTS);
    expect(roots.map((r) => r.name)).toEqual(["TO RECEPTOR"]);
    const [root] = roots as [DiagramNode];
    const drain = root.elementId ? b.head.elements[root.elementId] : undefined;
    if (drain?.kind !== "run_segment") throw new Error("the riser doesn't start on a pipe");
    expect(Math.min(drain.start.x, drain.end.x)).toBeCloseTo(0, 3);
    expect(ends(root)).toEqual(expect.arrayContaining(["AH-1", "AH-2"]));

    const riser = evaluateDiagram(b.head.elements, { id: "v" as ViewElement["id"], props: { diagram: { kind: "plumbing_riser", hints: HINTS } } }, "imperial");
    expect(riser?.texts.map((t) => t.text)).toEqual(expect.arrayContaining(["CONDENSATE", "AH-1", "AH-2"]));
  });
});
