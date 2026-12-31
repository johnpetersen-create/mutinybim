/**
 * @jest-environment node
 *
 * "Show capacity" on the drainage riser: each drain prints its load beside the most
 * fixture units its size may carry. Limits are IPC 2021 Table 710.1(1) for the
 * building drain, by slope, and Table 710.1(2) for floor branches and stacks.
 */
import { asElementId, type DiagramEdge, type DiagramNode, type OneLineItem, type RiserLevel } from "@permitzip/bim-kernel";
import { layoutDwvRiser, layoutPipingRiser } from "../src";

const FT = 304.8;
const texts = (items: readonly OneLineItem[]) => items.flatMap((i) => (i.shape === "text" ? i.lines.map((l) => l.text) : []));

const edge = (id: string, label: string, dfu: number, slope?: { inPerFt: number; text: string }): DiagramEdge => ({
  linkId: asElementId(id), device: "none", label, load: `${dfu} DFU`, elementIds: [asElementId(id)],
  ...(slope ? { slope: slope.text, slopeInPerFt: slope.inPerFt } : {}),
});
const at = (inPerFt: number) => ({ inPerFt, text: `${inPerFt}"/FT` });

const node = (id: string, role: NonNullable<DiagramNode["role"]>, level: number, o: Partial<DiagramNode>): DiagramNode => ({
  id, elementId: asElementId(id), kind: "equipment", labelKind: "equipment", name: id, lines: [{ text: id }, { text: "4 DFU" }],
  levelId: asElementId(`L${level}`), service: "sanitary", role, at: { x: 0, y: 0, z: (level - 1) * 12 * FT }, children: [], ...o,
});

/** Levels 1..n, one fixture on each, on one building drain. */
function riser(o: { floors?: number; drain?: string; slope?: ReturnType<typeof at>; branch?: string; verticalFirst?: boolean }): readonly string[] {
  const n = o.floors ?? 1;
  const levels: RiserLevel[] = Array.from({ length: n }, (_, i) => ({ id: asElementId(`L${n - i}`), name: `Level ${n - i}`, elevationMm: (n - 1 - i) * 12 * FT }));
  const fixture = (level: number) => node(`wc-${level}`, "terminal", level, { feed: edge(`br-${level}`, level === 1 ? '3"' : (o.branch ?? '3"'), 4, at(0.25)) });
  // The stack is a chain of tees: each floor's tee feeds that floor's fixture and the tee above.
  let above: DiagramNode[] = [];
  for (let level = n; level > 1; level--) {
    above = [node(`tee-${level}`, "branch", level, { feed: edge(`st-${level}`, '4"', 4 * (n - level + 1)), children: o.verticalFirst ? [...above, fixture(level)] : [fixture(level), ...above] })];
  }
  const drain = node("bd", "branch", 1, { feed: edge("bd", o.drain ?? '4"', 4 * n, o.slope), children: o.verticalFirst ? [...above, fixture(1)] : [fixture(1), ...above] });
  const root = node("root", "source", 1, { children: [drain] });
  return texts(layoutDwvRiser([root], levels, { labels: ["size", "load", "slope"], showCapacity: true }).items).filter((t) => t.includes("DFU"));
}

describe("drain capacity on the DWV riser", () => {
  it.each([
    ['2-1/2"', 0.25, 24], ['3"', 0.125, 36], ['3"', 0.25, 42], ['3"', 0.5, 50], ['4"', 0.125, 180], ['6"', 0.25, 840],
    ['8"', 0.0625, "1,400"], ['8"', 0.125, "1,600"], ['8"', 0.25, "1,920"], ['10"', 0.25, "3,500"], ['12"', 0.25, "5,600"], ['15"', 0.5, "12,000"],
    ["DN65", 0.25, 24], ["DN80", 0.25, 42], ["DN200", 0.25, "1,920"],
  ])("a %s building drain at %s in/ft carries up to %s DFU", (drain, slope, max) => {
    expect(riser({ drain, slope: at(slope) })).toContainEqual(expect.stringContaining(` 4 / ${max} DFU`));
  });

  it.each([['2"', 0.125], ['2-1/2"', 0.125], ['3"', 0.0625], ['6"', 0.0625]])("a %s building drain at %s in/ft says it is too flat, with no limit", (drain, slope) => {
    const lines = riser({ drain, slope: at(slope) });
    expect(lines).toContainEqual(expect.stringContaining("4 DFU (TOO FLAT)"));
    expect(lines.join()).not.toMatch(/\d \/ \d/);
  });

  it.each([[undefined, '4"'], [at(0.25), '3-1/2"']])("prints the load alone when the slope isn't known or the table has no such size", (slope, drain) => {
    const lines = riser({ drain, ...(slope ? { slope } : {}) });
    expect(lines).toContainEqual(expect.stringMatching(/4 DFU$/));
    expect(lines.join()).not.toMatch(/\/ \d|TOO FLAT/);
  });

  it.each([['1-1/2"', 3], ['2"', 6], ['2-1/2"', 12], ['3"', 20], ['4"', 160], ['5"', 360], ['6"', 620], ['8"', "1,400"]])("a %s floor branch carries up to %s DFU", (branch, max) => {
    expect(riser({ floors: 2, branch, slope: at(0.25) })).toContainEqual(expect.stringMatching(new RegExp(`^${branch}.* 4 / ${max} DFU`)));
  });

  it.each([[2, 4, 240], [5, 16, 240], [6, 20, 500]])("a 4 in. stack in a %s-storey building reads %s DFU against the stack limit of %s", (floors, load, max) => {
    expect(riser({ floors, branch: '4"', slope: at(0.25) })).toContainEqual(expect.stringMatching(new RegExp(`^(STACK )?${load} / ${max} DFU`)));
  });
});

it.each([true, false])("uses the actual 4-inch stack and 3-inch branch regardless of outlet order (stack first %s)", (verticalFirst) => {
  const lines = riser({ floors: 3, verticalFirst, slope: at(0.25) });
  expect(lines).toContainEqual(expect.stringMatching(/^(STACK )?8 \/ 240 DFU/));
  expect(lines.filter((t) => t.includes('3"') && t.includes('4 / 20 DFU'))).toHaveLength(2);
});

it.each(['3.9"', 'DN105', 'DN127', '4 1/2" PVC', 'DN80.5'])("does not assign a table limit to an ambiguous or unlisted %s label", (drain) => {
  expect(riser({ drain, slope: at(0.25) }).join()).not.toMatch(/\/ [\d,]+ DFU/);
});

it.each([[true, false], [false, false], [true, true], [false, true]])("keeps fixture marks separate from pipe loads (compact %s, merged %s)", (compact, merged) => {
  const basin = node("BASIN-42", "terminal", 1, { feed: edge("trap", '2"', 4) });
  const main = node("main", "branch", 1, { feed: edge("main", '4"', 4), children: [basin] });
  const root = node("root", "source", 1, { children: [main] });
  const levels = [{ id: asElementId("L1"), name: "Ground", elevationMm: 0 }];
  function fixture(showFixtureLoads?: boolean) {
    const { items } = (merged ? layoutDwvRiser : layoutPipingRiser)([root], levels, { compact, ...(showFixtureLoads === undefined ? {} : { showFixtureLoads }), labels: ["size", "load"] });
    expect(texts(items).some(t => t.includes("4 DFU"))).toBe(true);
    return texts(items.filter(i => i.shape === "text" && i.role === "equipment" && i.nodeId === basin.id));
  }
  expect(fixture()).toEqual(["BASIN-42", "4 DFU"]);
  expect(fixture(true)).toEqual(fixture());
  expect(fixture(false)).toEqual(["BASIN-42"]);
});
