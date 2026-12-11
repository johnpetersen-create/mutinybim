/**
 * @jest-environment node
 *
 * #829: the plumbing riser walks every port of a tee whichever port the pipe
 * comes in by, and draws below-grade service equipment on the lowest floor
 * (or the basement), never on the floor above.
 *
 * The model: a water meter below Level 1, a ball valve on the service, the
 * service rising into the middle of a horizontal header through the branch
 * port of a tee, the header running both ways to two risers, and a lavatory
 * on each riser on Level 1 and on the Second Floor.
 */
import { riserLevels, type BimElement, type DiagramNode, type OneLineItem, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";
import { layoutPipingRiser, plumbingDiagramGraph } from "../src";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { attach, partType } from "../../bim-kernel/__tests__/fixtures/sample-market-risers";

const FT = 304.8;
const IN = 25.4;
const CW = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "Domestic Cold Water" };
const copper = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "copper" as const });
const MARKS = ["L-11", "L-12", "L-21", "L-22"];

interface Options {
  /** The meter's height above Level 1 (negative: below grade). */
  readonly meterZ?: number;
  readonly basement?: boolean;
}

function waterNetwork(opts: Options = {}): Building {
  const meterZ = opts.meterZ ?? -228.6;
  const b = new Building();
  if (opts.basement) b.ok({ type: "create_level", levelId: "lvl-b", name: "Basement", elevationMm: -12 * FT });
  b.ok({ type: "create_level", levelId: "lvl-2", name: "Second Floor", elevationMm: 12 * FT });
  // The header: level at 1 ft, capped at its far end.
  b.ok({ type: "route_run", idPrefix: "hdr", levelId: "lvl-1", domain: "pipe", size: copper(2), elevationMm: 1 * FT, system: CW, points: [{ x: 0, y: 10 * FT }, { x: 40 * FT, y: 10 * FT }], capEnd: true });
  const meter = partType("Water meter", "pipe_accessory", [
    { id: "in", kind: "domestic_cold_water", dir: [-1, 0, 0] },
    { id: "out", kind: "domestic_cold_water" },
  ]);
  const inline = { ...meter, connectors: meter.connectors.map((c) => ({ ...c, flowDirection: c.id === "in" ? ("in" as const) : ("out" as const) })) };
  b.ok({ type: "place_part", partId: "cw-meter", typeId: "t-meter", partType: inline, levelId: "lvl-1", position: { x: 16 * FT, y: 4 * FT }, offsetMm: meterZ, mark: "WM-1" });
  b.ok({ type: "route_run", idPrefix: "street", levelId: "lvl-1", domain: "pipe", size: copper(2), elevationMm: meterZ, system: CW, points: [{ x: 10 * FT, y: 4 * FT }], from: { kind: "part", partId: "cw-meter", connectorId: "in" } });
  // The service: up from the meter into the middle of the header, through the tee's branch port.
  b.ok({
    type: "route_run",
    idPrefix: "svc",
    levelId: "lvl-1",
    domain: "pipe",
    size: copper(2),
    elevationMm: meterZ,
    system: CW,
    points: [{ x: 20 * FT, y: 4 * FT, elevationMm: meterZ }, { x: 20 * FT, y: 4 * FT, elevationMm: 1 * FT }, { x: 20 * FT, y: 10 * FT, elevationMm: 1 * FT }],
    from: { kind: "part", partId: "cw-meter", connectorId: "out" },
    to: { kind: "run_branch", segmentId: "hdr-s1" },
  });
  b.ok({ type: "place_run_accessory", accessoryId: "svc-sov", segmentId: "svc-s1", atMm: 1 * FT, family: "pipe.valve.ball" });
  const lav = partType("Lavatory", "plumbing_fixture", [{ id: "c", kind: "domestic_cold_water", flow: 1 }]);
  for (const [i, x] of [[1, 8], [2, 32]] as const) {
    // A riser off the header up to a lavatory on the Second Floor, and a branch off it to a lavatory on Level 1.
    b.ok({
      type: "route_run",
      idPrefix: `r${i}`,
      levelId: "lvl-1",
      domain: "pipe",
      size: copper(1),
      elevationMm: 13 * FT,
      system: CW,
      points: [{ x: (x - 4) * FT, y: 14 * FT, elevationMm: 13 * FT }, { x: x * FT, y: 14 * FT, elevationMm: 13 * FT }, { x: x * FT, y: 14 * FT, elevationMm: 1 * FT }, { x: x * FT, y: 10 * FT, elevationMm: 1 * FT }],
      to: { kind: "run_branch", segmentId: "hdr-s1" },
    });
    attach(b, `r${i}-s1`, "start", `fx-${i}-2`, "t-lav", lav, `L-${i}2`);
    b.ok({ type: "route_run", idPrefix: `b${i}`, levelId: "lvl-1", domain: "pipe", size: copper(0.5), elevationMm: 4 * FT, system: CW, points: [{ x: (x + 4) * FT, y: 14 * FT, elevationMm: 4 * FT }, { x: x * FT, y: 14 * FT, elevationMm: 4 * FT }], to: { kind: "run_branch", segmentId: `r${i}-s3` } });
    attach(b, `b${i}-s1`, "start", `fx-${i}-1`, "t-lav", lav, `L-${i}1`);
  }
  return b;
}

/**
 * The same network with the header cut in two at the service tee and the tee
 * standing on its own, its run ports joined to the two halves only from the
 * header's side (the tee names its branch pipe and nothing else).
 */
function oneSidedTee(elements: Readonly<Record<string, BimElement>>): Record<string, BimElement> {
  const els: Record<string, BimElement> = { ...elements };
  const hdr = els["hdr-s1"] as RunSegment;
  const tee = els["svc-f3"] as RunFitting;
  const r1 = els["r1-f3"] as RunFitting;
  const r2 = els["r2-f3"] as RunFitting;
  const cap = els["hdr-f1"] as RunFitting;
  if (!tee.host || !r1.host || !r2.host) throw new Error("expected hosted tees");
  const s = tee.host.s;
  const a: RunSegment = { ...hdr, id: "hdr-a" as RunSegment["id"], end: tee.position, links: { end: { elementId: tee.id, port: "run_a" } }, branches: [r1.id] };
  const b: RunSegment = { ...hdr, id: "hdr-b" as RunSegment["id"], start: tee.position, links: { start: { elementId: tee.id, port: "run_b" }, ...(hdr.links.end ? { end: hdr.links.end } : {}) }, branches: [r2.id] };
  delete els[hdr.id];
  els[a.id] = a;
  els[b.id] = b;
  const port = tee.ports[0];
  if (!port) throw new Error("expected the branch port");
  const { host: _host, ...free } = tee;
  els[tee.id] = { ...free, ports: [port, { id: "run_a", position: tee.position, direction: port.direction, size: hdr.size }, { id: "run_b", position: tee.position, direction: port.direction, size: hdr.size }] };
  els[r1.id] = { ...r1, host: { ...r1.host, segmentId: a.id } };
  els[r2.id] = { ...r2, host: { ...r2.host, segmentId: b.id, s: r2.host.s - s } };
  els[cap.id] = { ...cap, ports: cap.ports.map((p) => ({ ...p, link: { elementId: b.id, port: "end" } })) };
  return els;
}

function names(n: DiagramNode, out: string[] = []): string[] {
  out.push(n.name);
  for (const c of n.children) names(c, out);
  return out;
}

const textsOf = (items: readonly OneLineItem[]) => items.flatMap((i) => (i.shape === "text" ? i.lines.map((l) => l.text) : []));

/** The floor row a drawn point sits in: the level whose datum line is the nearest one below it (rows run top down, datum lines and their labels alike). */
function rowAt(items: readonly OneLineItem[], y: number): string {
  const datums = [...new Set(items.flatMap((i) => (i.shape === "line" && i.nodeId === "levels" ? [i.points[0]?.y ?? 0] : [])))].sort((a, b) => b - a);
  const labels = items.flatMap((i) => (i.shape === "text" && i.nodeId === "levels" ? [{ y: i.at.y, text: i.lines[0]?.text ?? "" }] : [])).sort((a, b) => b.y - a.y);
  const row = datums.findIndex((d) => d < y);
  return row >= 0 ? (labels[row]?.text ?? "") : "";
}

function riserOf(elements: Readonly<Record<string, BimElement>>) {
  const graph = plumbingDiagramGraph(elements, { systemKinds: ["domestic_cold_water"] });
  const layout = layoutPipingRiser(graph.roots, riserLevels(elements), { elements });
  const root = graph.roots[0] as DiagramNode;
  const rootAt = layout.nodes.find((n) => n.id === root.id)?.center;
  if (!rootAt) throw new Error("the riser drew no service entry");
  return { graph, layout, root, meterRow: rowAt(layout.items, rootAt.y), texts: textsOf(layout.items) };
}

describe("#829 plumbing riser: tees entered through the branch port, and below-grade service equipment", () => {
  it("walks both run ports of the tee the service enters through its branch port: both risers and every lavatory on both floors", () => {
    const { graph, root, texts } = riserOf(waterNetwork().head.elements);
    expect(graph.roots).toHaveLength(1);
    expect(root.name).toBe("WM-1");
    const drawn = names(root);
    for (const mark of MARKS) expect(drawn).toContain(mark);
    expect(drawn).toContain("Ball valve, full port");
    for (const mark of MARKS) expect(texts).toContain(mark);
    // The whole building load reaches the service: four lavatories at 1 WSFU each.
    expect(texts.some((t) => /4 WFU/.test(t))).toBe(true);
  });

  it("walks through a tee whose run ports hold no link back to the header halves (links written on one side only)", () => {
    const elements = oneSidedTee(waterNetwork().head.elements);
    const { graph, root, texts } = riserOf(elements);
    // One tree: the header halves are not split off as pieces of their own.
    expect(graph.roots).toHaveLength(1);
    const drawn = names(root);
    for (const mark of MARKS) expect(drawn).toContain(mark);
    for (const mark of MARKS) expect(texts).toContain(mark);
  });

  it("draws a meter 9 in. below Level 1 on the lowest row when the model has no basement", () => {
    const { root, meterRow } = riserOf(waterNetwork().head.elements);
    expect(root.at?.z).toBeCloseTo(-228.6, 1);
    expect(meterRow).toBe("LEVEL 1");
  });

  it("draws the same below-grade meter on the basement row when the model has a basement", () => {
    const { meterRow, texts } = riserOf(waterNetwork({ basement: true }).head.elements);
    expect(texts).toContain("BASEMENT");
    expect(meterRow).toBe("BASEMENT");
  });

  it("keeps a service entry hung in the Level 1 ceiling on Level 1, not on the floor above", () => {
    const { root, meterRow } = riserOf(waterNetwork({ meterZ: 9 * FT }).head.elements);
    expect(root.at?.z).toBeCloseTo(9 * FT, 1);
    expect(meterRow).toBe("LEVEL 1");
  });
});
