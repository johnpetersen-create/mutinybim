/**
 * @jest-environment node
 *
 * Labels on a piping isometric. Each is printed on a solid backing, so one
 * that lies over a pipe hides it and the pipe reads as broken. From any of the
 * four corners a label stands clear of the pipes and of the other labels.
 */
import { ISOMETRIC_AZIMUTHS, ONE_LINE_TEXT_MM, asElementId, layoutNote, oneLineTextHeight, oneLineTextWidth, pointSegmentDistanceMm, segmentOutlineDistance, type DiagramNode, type DiagramPipe, type OneLineItem } from "@permitzip/bim-kernel";
import { layoutPipingIsometric, projectIsometric } from "../src/diagrams/isometric-layout";

const FT = 304.8;
type P3 = readonly [x: number, y: number, z: number];
type Line = Extract<OneLineItem, { shape: "line" }>;
type Text = Extract<OneLineItem, { shape: "text" }>;
type Leader = Extract<OneLineItem, { shape: "polyline" }>;
interface Box { readonly name: string; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }

const at = ([x, y, z]: P3) => ({ x: x * FT, y: y * FT, z: z * FT });
const pipe = (id: string, a: P3, b: P3): DiagramPipe => ({ elementId: asElementId(id), systemKind: "sanitary", a: at(a), b: at(b) });
/** Something on the pipework, with the pipe that leads to it. */
const station = (id: string, role: "source" | "terminal" | "device", text: string, where: P3, on?: string): DiagramNode => ({
  id, elementId: asElementId(id), kind: "load", labelKind: "equipment", name: text, lines: [{ text, bold: true }], levelId: null, service: "sanitary", role, at: at(where), children: [],
  ...(on ? { feed: { linkId: asElementId(on), device: "none", label: '3"', load: "4 DFU", elementIds: [asElementId(on)] } } : {}),
});

/** Where a label's backing lies, as the drawing paints it: as wide as its longest printed line at least. */
const backing = (t: Text): Box => {
  const printed = layoutNote(t.lines.map((l) => ({ runs: [l] })), { width: t.widthMm, height: null, size: ONE_LINE_TEXT_MM });
  const tight = Math.min(t.widthMm, Math.max(4, ...t.lines.map((l) => l.text.length * ONE_LINE_TEXT_MM * 0.62)));
  return { name: t.lines.map((l) => l.text).join(" "), x0: t.at.x, x1: t.at.x + Math.max(tight, ...printed.lines.map((l) => l.right)), y0: t.at.y - oneLineTextHeight(t.lines, t.widthMm), y1: t.at.y };
};
/** Whether a drawn pipe passes under a label, looked at every 0.05 mm along it. */
const under = (box: Box, { points: [a, b] }: Line): boolean => {
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.05);
  return Array.from({ length: steps + 1 }, (_, i) => i / steps).some((t) => {
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    return x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1;
  });
};
const labels = (items: readonly OneLineItem[]) => items.filter((i): i is Text => i.shape === "text").map(backing);
const pipes = (items: readonly OneLineItem[]) => items.filter((i): i is Line => i.shape === "line" && i.nodeId.startsWith("pipe:") && i.weight !== "thin");
const leaders = (items: readonly OneLineItem[]) => items.filter((i): i is Leader => i.shape === "polyline" && i.endDot === true);
const covered = (items: readonly OneLineItem[]) => labels(items).flatMap((box) => pipes(items).filter((p) => under(box, p)).map((p) => `${box.name} over ${p.nodeId}`));
const overlapping = (items: readonly OneLineItem[]) => {
  const all = labels(items);
  return all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1).map((b) => `${a.name} on ${b.name}`));
};

/** How far the nearest piece of a pipe, or of every other pipe, is from something. */
const nearest = (items: readonly OneLineItem[], id: string, own: boolean, to: (p: Line["points"]) => number) => Math.min(...pipes(items).filter((p) => (p.nodeId === id) === own).map((p) => to(p.points)));

/** A drain along x with its end named, and two stacks beside it, each on a lateral with a cleanout and a fixture above. */
const drain = pipe("drain", [0, 0, 0], [40, 0, 0.5]);
const stacks = [12, 26].flatMap((x, i) => [
  pipe(`lateral-${i}`, [x, 0, 0.2], [x, 6, 0.3]),
  pipe(`stack-${i}`, [x, 6, 0.3], [x, 6, 14]),
  pipe(`arm-${i}`, [x, 6, 10], [x + 6, 6, 10.1]),
]);
const roots: readonly DiagramNode[] = [{
  ...station("end", "source", "BUILDING DRAIN TO SEWER", [0, 0, 0]),
  children: [12, 26].flatMap((x, i) => [
    station(`co-${i}`, "device", "CO", [x, 3, 0.25], `lateral-${i}`),
    station(`wc-${i}`, "terminal", `WC-${i + 1}`, [x + 6, 6, 10.1], `stack-${i}`),
  ]),
}];

describe("labels on a piping isometric", () => {
  it.each(ISOMETRIC_AZIMUTHS)("stand clear of every pipe and of each other, seen from the %s", (azimuth) => {
    const { items } = layoutPipingIsometric(roots, [drain, ...stacks], { azimuth });
    expect(labels(items).map((l) => l.name).sort()).toEqual(['3" 4 DFU', '3" 4 DFU', '3"', '3"', "BUILDING DRAIN TO SEWER", "CO", "CO", "WC-1", "WC-2"].sort());
    expect(covered(items)).toEqual([]);
    expect(overlapping(items)).toEqual([]);
  });

  it.each(ISOMETRIC_AZIMUTHS)("names a drain's end beside it, on the side the drain leaves clear, seen from the %s", (azimuth) => {
    const { items, nodes } = layoutPipingIsometric([station("end", "source", "SEWER", [0, 0, 0])], [drain], { azimuth });
    const [name] = labels(items);
    const end = nodes[0]?.center;
    if (!name || !end) throw new Error("The drain's end isn't drawn");
    expect(covered(items)).toEqual([]);
    // Level with the symbol, so it needs no leader.
    expect((name.y0 + name.y1) / 2).toBeCloseTo(end.y, 1);
    expect(Math.min(Math.abs(name.x0 - end.x), Math.abs(name.x1 - end.x))).toBeLessThan(4);
    expect(leaders(items)).toEqual([]);
  });

  it.each(ISOMETRIC_AZIMUTHS)("leads a valve label clear of parallel risers seen from the %s", (azimuth) => {
    // The inner pair blocks both sides on every row. The outer pair is beyond the original label's reach.
    const risers = [-2, -0.6, 0, 0.6, 2].map((y) => ({
      ...pipe(`rise${y}`, [0, y, 0], [0, y, 12]),
      systemKind: y === 0 ? "domestic_hot_water" : "domestic_cold_water",
    }));
    const valve = { ...station("valve", "device", "SOV", [0, 0, 6]), service: "domestic_hot_water" };
    const { items, nodes } = layoutPipingIsometric([valve], risers, { azimuth });
    expect(pipes(items)).toHaveLength(risers.length);
    expect(labels(items).map((l) => l.name)).toEqual(["SOV"]);
    expect(covered(items)).toEqual([]);
    const [leader] = leaders(items);
    const tip = leader?.points[1];
    const center = nodes[0]?.center;
    if (!leader || !tip || !center) throw new Error("The valve has no leader");
    expect(leader.nodeId).toBe(valve.id);
    expect(Math.hypot(tip.x - center.x, tip.y - center.y)).toBeLessThan(1.5);
  });

  it("keeps a wrapped pipe tag's full backing off the pipe beside another stack", () => {
    const first = pipe("named", [0, 0, 0], [0, 0, 20]);
    const second = pipe("parallel", [8 / 12, -8 / 12, 0], [8 / 12, -8 / 12, 20]);
    const wc = station("wc", "terminal", "WC-1", [0, 0, 20], "named");
    if (!wc.feed) throw new Error("Missing connection");
    const label = '3" PVC SAN';
    const { items } = layoutPipingIsometric([{ ...wc, feed: { ...wc.feed, label } }], [first, second]);
    expect(labels(items).map((l) => l.name)).toContain(label);
    expect(covered(items)).toEqual([]);
  });

  it.each(ISOMETRIC_AZIMUTHS)("keeps a branch's size clearly nearer the branch than the stacks beside it, seen from the %s", (azimuth) => {
    // The first spots clear of every pipe are between the branch and a stack, as near one as the other.
    const branch = pipe("branch", [0, 0, 0], [8, 0, 0.1]);
    const beside = [1, -1].map((y) => pipe(`stack${y}`, [5, y, -4], [5, y, 14]));
    const { items } = layoutPipingIsometric([station("KS-1", "terminal", "KS-1", [8, 0, 0.1], "branch")], [branch, ...beside], { azimuth });
    const size = items.find((i): i is Text => i.shape === "text" && i.nodeId === "pipe:branch");
    if (!size) throw new Error("The branch has no size");
    expect(covered(items)).toEqual([]);
    const { x, y } = size.at;
    const right = x + oneLineTextWidth(size.lines, size.widthMm, ONE_LINE_TEXT_MM);
    const top = y - oneLineTextHeight(size.lines, size.widthMm, ONE_LINE_TEXT_MM);
    const words = [{ x, y: top }, { x: right, y: top }, { x: right, y }, { x, y }];
    const away = (own: boolean) => nearest(items, "pipe:branch", own, ([a, b]) => segmentOutlineDistance(a, b, words));
    expect(leaders(items)).toEqual([]);
    expect(away(true)).toBeLessThan(2.5);
    expect(away(false)).toBeGreaterThan(away(true) + 0.45);
  });

  it.each(ISOMETRIC_AZIMUTHS)("starts a size's leader away from the pipes that cross its own, seen from the %s", (azimuth) => {
    // Five risers cross a short branch, one of them at its middle, and leave no room beside it.
    const branch = pipe("branch", [0, 0, 0], [6, 0, 0]);
    const risers = [-2, -1, 0, 1, 2].map((y) => pipe(`riser${y}`, [3, y, -8], [3, y, 8]));
    const { items } = layoutPipingIsometric([station("KS-1", "terminal", "KS-1", [6, 0, 0], "branch")], [branch, ...risers], { azimuth });
    const tip = leaders(items).find((l) => l.nodeId === "pipe:branch")?.points[1];
    if (!tip) throw new Error("The branch's size has no leader");
    const away = (own: boolean) => nearest(items, "pipe:branch", own, ([a, b]) => pointSegmentDistanceMm(tip, a, b));
    // A pipe behind another breaks for it, so the start can be just off the drawn line.
    expect(away(true)).toBeLessThan(0.2);
    expect(away(false)).toBeGreaterThan(1);
  });

  it("joins a label moved up or down to what it names with a leader", () => {
    // A pipe passes on through the cleanout, level across the sheet: there is no room on either side.
    const level = pipe("level", [-10, 10, 0], [10, -10, 0]);
    const { items, nodes } = layoutPipingIsometric([station("co", "device", "CO", [0, 0, 0])], [level], { azimuth: "sw" });
    expect(covered(items)).toEqual([]);
    const at0 = nodes[0]?.center;
    const [leader] = leaders(items);
    const [from, to] = leader?.points ?? [];
    if (!at0 || !leader || !from || !to) throw new Error("The cleanout has no leader");
    expect(Math.hypot(to.x - at0.x, to.y - at0.y)).toBeLessThan(1.5);
    expect(Math.abs(from.y - at0.y)).toBeGreaterThan(3);
    // Right after its label and under the same id, which is how the editor knows to move it with the label.
    const name = items[items.indexOf(leader) - 1];
    expect(name).toMatchObject({ shape: "text", nodeId: leader.nodeId });
  });

  it("keeps a floor's mark where a fixture's name would take its room", () => {
    // A stack between two others that set the drawing's size, and a fixture level with its floor on each side of it.
    const pipework = [-30, 0, 30].map((x) => pipe(`stack${x}`, [x, -x, -5], [x, -x, 15]));
    const options = { levels: [{ id: asElementId("l1"), name: "Level 1", elevationMm: 0 }], showFloorDatums: true };
    const perFoot = projectIsometric({ x: FT, y: -FT, z: 0 }).x * layoutPipingIsometric([], pipework, options).scale;
    const beside = (id: string, mm: number) => station(id, "terminal", id, [mm / perFoot, -mm / perFoot, 0]);
    const { items } = layoutPipingIsometric([beside("WC-1", -36), beside("WC-2", 12)], pipework, options);
    const middle = pipes(items).find((p) => p.nodeId === "pipe:stack0")?.points[0].x ?? NaN;
    expect(items.filter((i): i is Line => i.shape === "line" && i.nodeId === "floors" && i.points[0].x < middle && i.points[1].x > middle)).toHaveLength(1);
    expect(labels(items).map((l) => l.name).sort()).toEqual(["LEVEL 1 (0'-0\")", "LEVEL 1 (0'-0\")", "LEVEL 1 (0'-0\")", "WC-1", "WC-2"]);
    expect(overlapping(items)).toEqual([]);
  });
});
