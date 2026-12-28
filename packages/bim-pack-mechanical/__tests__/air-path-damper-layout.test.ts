// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The air path diagram of a unit with volume dampers on its ducts: one line for each duct, no line
 * through a damper, no line on another branch's line, and no words on other words or under a duct.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { composePartSchematic, sheetProof, emForCapHeight, ONE_LINE_TEXT_MM, textWidth, type DiagramLinkEdge, type ModelState, type OneLineItem, type PartTypeDefinition, type Vec2 } from "@permitzip/bim-kernel";
import { hvacSystemSchematicGraph, layoutHvacSystemSchematic } from "../src/diagrams/hvac-system-schematic";
import { airPathModel, dualReturnModel, type AirPathSpec } from "./air-path-damper-fixtures";

installFirstPartyAddOns();

type Stretch = readonly [Vec2, Vec2];

function drawn(model: ModelState) {
  const { elements } = model;
  const graph = hvacSystemSchematicGraph(elements, { showControls: false });
  const { items } = layoutHvacSystemSchematic({ elements, graph, roots: graph.roots, hints: { showControls: false } });
  const nameOf = (id: string): string => graph.roots.find((r) => r.id === id)?.name ?? id;
  const edges = graph.edges ?? [];
  return { graph, items, edges, nameOf, lines: edges.map((e) => `${nameOf(e.fromNodeId)} → ${nameOf(e.toNodeId)}${e.load ? ` ${e.load}` : ""}`).sort() };
}

/** A line's straight stretches. Its flow arrow is the piece's other polyline, drawn on the slant. */
const stretchesOf = (items: readonly OneLineItem[], edge: DiagramLinkEdge): Stretch[] =>
  items
    .flatMap((i) => (i.shape === "polyline" && i.nodeId === `piece:${edge.id}` ? i.points.slice(1).map((p, k): Stretch => [i.points[k] ?? p, p]) : []))
    .filter(([a, b]) => a.x === b.x || a.y === b.y);

/** Lines through a damper's box. */
function struck({ graph, items, edges, nameOf }: ReturnType<typeof drawn>): string[] {
  const dampers = new Set(graph.roots.filter((r) => r.kind === "air_zone").map((r) => r.id));
  const boxes = items.flatMap((i) => (i.shape === "polyline" && i.closed && dampers.has(i.nodeId ?? "") ? [{ xs: i.points.map((p) => p.x), ys: i.points.map((p) => p.y) }] : []));
  const through = ([a, b]: Stretch): boolean =>
    boxes.some(({ xs, ys }) =>
      Math.max(a.x, b.x) > Math.min(...xs) + 0.1 && Math.min(a.x, b.x) < Math.max(...xs) - 0.1 &&
      Math.max(a.y, b.y) > Math.min(...ys) + 0.1 && Math.min(a.y, b.y) < Math.max(...ys) - 0.1);
  return edges.filter((e) => stretchesOf(items, e).some(through)).map((e) => `${nameOf(e.fromNodeId)} → ${nameOf(e.toNodeId)}`);
}

/** Two stretches that run along each other. */
function along([a, b]: Stretch, [c, d]: Stretch): boolean {
  for (const [u, v] of [["x", "y"], ["y", "x"]] as const) {
    if (a[u] !== b[u] || c[u] !== d[u] || Math.abs(a[u] - c[u]) > 0.9) continue;
    if (Math.min(Math.max(a[v], b[v]), Math.max(c[v], d[v])) - Math.max(Math.min(a[v], b[v]), Math.min(c[v], d[v])) > 0.5) return true;
  }
  return false;
}

/** Lines with no port in common that run along each other. Two lines of one port share its main. */
function doubled({ items, edges, nameOf }: ReturnType<typeof drawn>): string[] {
  const ends = (e: DiagramLinkEdge) => [`${e.fromNodeId}#${e.fromPortId}`, `${e.toNodeId}#${e.toPortId}`];
  return edges.flatMap((e, i) =>
    edges
      .slice(i + 1)
      .filter((o) => !ends(e).some((p) => ends(o).includes(p)) && stretchesOf(items, e).some((s) => stretchesOf(items, o).some((t) => along(s, t))))
      .map((o) => `${nameOf(e.fromNodeId)} → ${nameOf(e.toNodeId)} on ${nameOf(o.fromNodeId)} → ${nameOf(o.toNodeId)}`));
}

/** Every line of text, as the box it prints in. */
const wordsOf = (items: readonly OneLineItem[]) =>
  items.flatMap((i) => (i.shape === "text" ? i.lines.map((line, k) => {
    const wide = textWidth(line.bold ? "bold" : "regular", line.text, emForCapHeight(ONE_LINE_TEXT_MM));
    const x = i.at.x + (i.align === "center" ? (i.widthMm - wide) / 2 : 0);
    const top = i.at.y - k * ONE_LINE_TEXT_MM * 1.75;
    return { text: line.text, x1: x, x2: x + wide, y1: top - ONE_LINE_TEXT_MM, y2: top };
  }) : []));

/** Words that print on other words, and words a duct strikes through. */
function crowdedWords({ items, edges }: ReturnType<typeof drawn>): string[] {
  const words = wordsOf(items);
  const ducts = edges.flatMap((e) => stretchesOf(items, e));
  const crossed = words
    .filter((w) => ducts.some(([a, b]) => Math.max(a.x, b.x) > w.x1 + 0.1 && Math.min(a.x, b.x) < w.x2 - 0.1 && Math.max(a.y, b.y) > w.y1 + 0.1 && Math.min(a.y, b.y) < w.y2 - 0.1))
    .map((w) => `a duct on ${w.text}`);
  return [...crossed, ...words.flatMap((a, i) => words.slice(i + 1).filter((b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2).map((b) => `${a.text} on ${b.text}`))];
}

const CASES: readonly (readonly [string, AirPathSpec])[] = [
  ["one diffuser and no damper", { diffusers: 1 }],
  ["a damper on three of four branches", { diffusers: 4, branchDampers: [1, 2, 3], returns: 2, link: true }],
  ["three dampers in the main", { diffusers: 4, mainDampers: [1, 2, 3], returns: 2, link: true }],
  ["dampers in the main and on branches", { diffusers: 6, branchDampers: [2, 5], mainDampers: [3], returns: 3, link: true }],
];

describe("the air path diagram of a unit with volume dampers", () => {
  it.each(CASES)("keeps lines and words apart: %s", (_, spec) => {
    const d = drawn(airPathModel(spec));
    expect(d.edges.length).toBeGreaterThan(0);
    expect({ struck: struck(d), doubled: doubled(d), words: crowdedWords(d) }).toEqual({ struck: [], doubled: [], words: [] });
  });

  it("draws one path to a diffuser behind a damper, and counts its airflow once", () => {
    const spec = { diffusers: 4, branchDampers: [1, 2, 3] } as const;
    const linked = drawn(airPathModel({ ...spec, link: true }));
    expect(linked.lines).toEqual([
      "RTU-1 → SD-4 400 CFM", "RTU-1 → VD-1 400 CFM", "RTU-1 → VD-2 400 CFM", "RTU-1 → VD-3 400 CFM",
      "VD-1 → SD-1 400 CFM", "VD-2 → SD-2 400 CFM", "VD-3 → SD-3 400 CFM",
    ]);
    // The service link says what the ducts show: with and without it, the drawing is the same.
    expect(linked.lines).toEqual(drawn(airPathModel(spec)).lines);
    expect(linked.graph.roots.find((r) => r.name === "RTU-1")?.lines.map((l) => l.text)).toContain("1,600 CFM");
  });

  it("still draws a service link where no duct is routed", () => {
    const { elements, ...model } = airPathModel({ diffusers: 2, branchDampers: [1], link: true });
    const unrouted = Object.fromEntries(Object.entries(elements).filter(([, el]) => el.kind !== "run_segment" && el.kind !== "run_fitting"));
    expect(drawn({ ...model, elements: unrouted }).lines).toEqual(["RTU-1 → SD-1 400 CFM", "RTU-1 → SD-2 400 CFM"]);
  });
});

describe("ports a part type leaves to the drawing", () => {
  const part = (ports?: NonNullable<PartTypeDefinition["schematic"]>["ports"]): PartTypeDefinition => ({
    familyName: "Pump", typeName: "Made up", category: "mechanical_equipment", tagFields: [], source: { kind: "builtin", libraryVersion: "test" },
    typeParams: [], typeValues: {}, instanceParams: [], geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 300, 300] }], symbol: [],
    connectors: (["a", "b", "c"] as const).map((id) => ({ id, label: id, domain: "pipe", systemKind: "other", position: [0, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 25, flowDirection: "out" })),
    schematic: { mode: "auto", widthMm: 40, heightMm: 30, ...(ports ? { ports } : {}) },
  });
  const spots = (def: PartTypeDefinition) => [...composePartSchematic(def, { center: { x: 0, y: 0 }, nodeId: "n", title: "P" }).ports.values()].map((p) => p.point.y).sort((a, b) => a - b);

  it("stand clear of the ports it places, and keep their even spacing when it places none", () => {
    const placed = spots(part([{ connectorId: "a", side: "right", at: [20, 0] }]));
    expect(placed).toContain(0);
    expect(Math.min(...placed.slice(1).map((y, i) => y - (placed[i] ?? 0)))).toBeGreaterThanOrEqual(5.9);
    expect(spots(part())).toEqual([-5.4, 0, 5.4]);
  });
});

it("prints two routed returns over the air handler on separate clear rows", () => {
  const m = dualReturnModel();
  const d = drawn(m);
  expect(d.lines).toEqual(["D-a → AHU 450 CFM", "D-b → AHU 320 CFM"]);
  const unit = (graph: typeof d.graph) => graph.roots.find((n) => n.name === "AHU")?.lines.map((line) => line.text);
  expect(unit(d.graph)).toContain("770 CFM");
  expect(unit(hvacSystemSchematicGraph(m.elements, { hidden: ["air-a"] }))).toContain("320 CFM");
  const labels = wordsOf(d.items.filter(i => i.nodeId?.startsWith("piece:")));
  expect(labels.map(w => w.text).sort()).toEqual(["RA · 320 CFM", "RA · 450 CFM"]);
  expect({ struck: struck(d), doubled: doubled(d), words: crowdedWords(d) }).toEqual({ struck: [], doubled: [], words: [] });
  expect(sheetProof(m, "s").findings).toEqual([]);
});

it("counts shared trunks once and keeps supply and return separate", () => {
  const d = drawn(airPathModel({ diffusers: 4, returns: 2, link: true }));
  expect(d.graph.roots.find((r) => r.name === "RTU-1")?.lines.map((l) => l.text)).toContain("1,600 CFM");
});

it("counts one return load once when a tee feeds two inlets on the same unit", () => {
  const model = dualReturnModel(true);
  const d = drawn(model);
  expect(d.edges).toHaveLength(2);
  expect(d.edges.map((edge) => edge.load)).toEqual([undefined, undefined]);
  expect(d.graph.roots.find((r) => r.name === "D-a")?.lines.map((l) => l.text)).toContain("770 CFM");
  expect(d.graph.roots.find((r) => r.name === "AHU")?.lines.map((l) => l.text)).toContain("770 CFM");
});
