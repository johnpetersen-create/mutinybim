/**
 * @jest-environment node
 *
 * Issue #1120: Plumbing riser diagram — condensate fit hints, stack numbers,
 * typical load points (not OPEN END), no lines below the lowest level, no
 * 2-letter vertical label wrapping under compact/maxWidthMm, and stack-subset
 * filtering (`hints.roots`) + option validation + reference documentation.
 */
import {
  evaluateDiagram,
  layoutNote,
  ONE_LINE_TEXT_MM,
  type DiagramHints,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { plumbingDiagramGraph, stacksOf } from "../src";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { partType } from "../../bim-kernel/__tests__/fixtures/sample-market-risers";

installFirstPartyAddOns();

const FT = 304.8;
const IN = 25.4;
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const CD = { id: "sys-cd", kind: "condensate" as const, name: "Condensate" };

function evalRiser(b: Building, hints: DiagramHints) {
  const ev = evaluateDiagram(
    b.head.elements,
    { id: "v-1120" as ViewElement["id"], props: { diagram: { kind: "plumbing_riser", hints } } },
    "imperial",
  );
  if (!ev) throw new Error("expected plumbing_riser evaluation");
  return ev;
}

function textBlocks(b: Building, hints: DiagramHints): string[][] {
  return evalRiser(b, hints).items.flatMap((i) =>
    i.shape === "text" ? [(i.note?.paragraphs ?? []).map((p) => p.runs.map((r) => r.text).join(""))] : [],
  );
}

/**
 * Every rendered visual line after `layoutNote` word-wrapping, so tests catch
 * mid-word 2-letter vertical wrapping like `"OP" / "EN" / "EN" / "D"`.
 */
function wrappedVisualLines(b: Building, hints: DiagramHints): string[] {
  const out: string[] = [];
  for (const item of evalRiser(b, hints).items) {
    if (item.shape !== "text" || !item.note) continue;
    const widthMm = item.note.box.width;
    if (!widthMm || widthMm <= 0) continue;
    const laid = layoutNote(item.note.paragraphs, {
      width: widthMm,
      height: null,
      size: item.textSize ?? ONE_LINE_TEXT_MM,
      lineSpacing: item.note.lineSpacing ?? 1,
    });
    for (const line of laid.lines) {
      const s = line.pieces.map((p) => (p.printed ? p.printed.join("") : p.text)).join("").trim();
      if (s) out.push(s);
    }
  }
  return out;
}

/**
 * 4-storey residential condensate network modeled after Issue #1120:
 * 6 named stacks (`CD-01`..`CD-06`), 1 horizontal main, and 26 pumped branches
 * (air handler -> condensate pump -> 3/4" discharge -> stack).
 */
function fourStoreyCondensate(opts: { readonly basement?: boolean } = {}): Building {
  const b = new Building();
  if (opts.basement) b.ok({ type: "create_level", levelId: "lvl-b", name: "Basement", elevationMm: -12 * FT });
  b.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 10 * FT });
  b.ok({ type: "create_level", levelId: "lvl-3", name: "Level 3", elevationMm: 20 * FT });
  b.ok({ type: "create_level", levelId: "lvl-4", name: "Level 4", elevationMm: 30 * FT });
  b.ok({ type: "create_level", levelId: "lvl-roof", name: "Roof", elevationMm: 40 * FT });

  const run = (
    idPrefix: string,
    inches: number,
    points: readonly (readonly [number, number, number?])[],
    ends: object = {},
  ) =>
    b.ok({
      type: "route_run",
      idPrefix,
      levelId: "lvl-1",
      domain: "pipe",
      size: pvc(inches),
      system: CD,
      ...(points[0]?.[2] === undefined ? {} : { elevationMm: points[0][2] * FT }),
      points: points.map(([x, y, z]) => ({ x: x * FT, y: y * FT, ...(z === undefined ? {} : { elevationMm: z * FT }) })),
      ...ends,
    });

  const ahuBase = partType("Air Handler", "mechanical_equipment", [
    { id: "cd", kind: "sanitary", dir: [1, 0, 0], at: [300, 0, 0] },
  ]);
  const ahuType = {
    ...ahuBase,
    connectors: ahuBase.connectors.map((c) => ({ ...c, systemKind: "condensate" as const })),
  };
  const pumpBase = partType("Condensate Pump", "pipe_accessory", [
    { id: "in", kind: "sanitary", dir: [-1, 0, 0], at: [-150, 0, 0] },
    { id: "out", kind: "sanitary", dir: [0, 0, 1], at: [150, 0, 150] },
  ]);
  const pumpType = {
    ...pumpBase,
    connectors: pumpBase.connectors.map((c) => ({
      ...c,
      systemKind: "condensate" as const,
      flowDirection: c.id === "in" ? ("in" as const) : ("out" as const),
    })),
  };

  const pieceAt = (prefix: string, zFt: number) => {
    const el = Object.values(b.head.elements).find(
      (e) =>
        e.kind === "run_segment" &&
        e.id.startsWith(`${prefix}-s`) &&
        Math.min(e.start.z, e.end.z) < zFt * FT &&
        Math.max(e.start.z, e.end.z) > zFt * FT,
    );
    if (!el) throw new Error(`missing ${prefix} at ${zFt} ft`);
    return el.id;
  };

  // Building condensate main on Level 1 (sloping from +1 ft down to ~-1.9 ft, staying on Level 1).
  run("cd-main", 2, [[0, 0, 1], [140, 0, 1]]);
  const mainSeg = b.head.elements["cd-main-s1"];
  if (mainSeg?.kind !== "run_segment") throw new Error("missing cd-main-s1");
  const mainZFtAt = (xFt: number) => {
    const t = (xFt * FT - mainSeg.start.x) / (mainSeg.end.x - mainSeg.start.x);
    return (mainSeg.start.z + t * (mainSeg.end.z - mainSeg.start.z)) / FT;
  };

  const stackIds: { pipeId: string; number: string }[] = [];
  let branchCount = 0;
  for (let s = 1; s <= 6; s++) {
    const sx = s * 20;
    const mz = mainZFtAt(sx);
    run(`cd-stk-${s}`, 1.5, [[sx, 6, 39.5], [sx, 6, mz + 0.125], [sx, 0]], {
      to: { kind: "run_branch", segmentId: "cd-main-s1" },
    });
    stackIds.push({ pipeId: pieceAt(`cd-stk-${s}`, 15), number: `CD-0${s}` });

    // 4 pumped branches per stack + 2 extra on stacks 1 & 2 = 26 pumped branches total.
    const floors = s <= 2 ? [1, 2, 3, 4, 4] : [1, 2, 3, 4];
    floors.forEach((floor, fi) => {
      branchCount++;
      const z = (floor - 1) * 10 + 4 + (fi === 4 ? 3 : 0);
      const yOff = fi === 4 ? 14 : 10;
      const ahuId = `ahu-${branchCount}`;
      const pumpId = `cp-${branchCount}`;
      b.ok({
        type: "place_part",
        partId: ahuId,
        typeId: "t-ahu",
        ...(b.head.elements["t-ahu"] ? {} : { partType: ahuType }),
        levelId: "lvl-1",
        position: { x: (sx - 10) * FT, y: yOff * FT },
        offsetMm: z * FT,
        mark: `AHU-${branchCount}`,
      });
      b.ok({
        type: "place_part",
        partId: pumpId,
        typeId: "t-cp",
        ...(b.head.elements["t-cp"] ? {} : { partType: pumpType }),
        levelId: "lvl-1",
        position: { x: (sx - 6) * FT, y: yOff * FT },
        offsetMm: (z - 0.5) * FT,
        mark: `CP-${branchCount}`,
      });
      run(`cd-grav-${branchCount}`, 0.75, [[sx - 7, yOff, z], [sx - 7, yOff, z - 0.5]], {
        from: { kind: "part", partId: ahuId, connectorId: "cd" },
        to: { kind: "part", partId: pumpId, connectorId: "in" },
      });
      run(`cd-disch-${branchCount}`, 0.75, [[sx - 5.5, yOff, z + 1], [sx, yOff, z + 1], [sx, 6, z + 1]], {
        from: { kind: "part", partId: pumpId, connectorId: "out" },
        to: { kind: "run_branch", segmentId: pieceAt(`cd-stk-${s}`, z + 1) },
      });
    });
  }

  expect(branchCount).toBe(26);
  b.ok({
    type: "name_stacks",
    stacks: stackIds.map((st) => ({ stackId: `stk-${st.number}`, pipeId: st.pipeId, number: st.number })),
  });
  return b;
}

/**
 * Multi-stack sanitary + vent building with:
 * - named stacks B-01 / B-02 and V-01 / V-02,
 * - upper-floor typical load points (on segment end AND on a fitting),
 * - an optional empty Basement below Level 1,
 * - an optional intentional open end to check compact wrapping.
 */
function residentialDwv(opts: { readonly basement?: boolean; readonly includeOpenEnd?: boolean } = {}): Building {
  const b = new Building();
  if (opts.basement) b.ok({ type: "create_level", levelId: "lvl-b", name: "Basement", elevationMm: -12 * FT });
  b.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 10 * FT });
  b.ok({ type: "create_level", levelId: "lvl-3", name: "Level 3", elevationMm: 20 * FT });
  b.ok({ type: "create_level", levelId: "lvl-4", name: "Level 4", elevationMm: 30 * FT });
  b.ok({ type: "create_level", levelId: "lvl-roof", name: "Roof", elevationMm: 40 * FT });

  const run = (
    idPrefix: string,
    system: typeof SAN | typeof VENT,
    inches: number,
    points: readonly (readonly [number, number, number?])[],
    ends: object = {},
  ) =>
    b.ok({
      type: "route_run",
      idPrefix,
      levelId: "lvl-1",
      domain: "pipe",
      size: pvc(inches),
      system,
      ...(points[0]?.[2] === undefined ? {} : { elevationMm: points[0][2] * FT }),
      points: points.map(([x, y, z]) => ({ x: x * FT, y: y * FT, ...(z === undefined ? {} : { elevationMm: z * FT }) })),
      ...ends,
    });

  const pieceAt = (prefix: string, zFt: number) => {
    const el = Object.values(b.head.elements).find(
      (e) =>
        e.kind === "run_segment" &&
        e.id.startsWith(`${prefix}-s`) &&
        Math.min(e.start.z, e.end.z) < zFt * FT &&
        Math.max(e.start.z, e.end.z) > zFt * FT,
    );
    if (!el) throw new Error(`no ${prefix} at ${zFt} ft`);
    return el.id;
  };

  // Building drain hosted on Level 1 (under-slab at -2 ft), capped at upstream end.
  run("bd", SAN, 4, [[0, 0, -2], [80, 0, -2]], { capStart: true });
  const lav = partType("Lavatory", "plumbing_fixture", [
    { id: "s", kind: "sanitary", flow: 1 },
    { id: "v", kind: "vent", at: [0, 0, 300], dir: [0, 0, 1] },
  ]);

  for (const [idx, x] of [[1, 15], [2, 55]] as const) {
    run(`soil-${idx}`, SAN, 3, [[x, 6, 32], [x, 6, -2], [x, 0]], {
      to: { kind: "run_branch", segmentId: "bd-s1" },
      capStart: true,
    });
    run(`vent-${idx}`, VENT, 2, [[x + 2, 6, 12], [x + 2, 6, 42]]);

    // Level 2: modeled lavatory (shared by sanitary + vent so DWV merges cleanly).
    const lavId = `lav-${idx}-2`;
    b.ok({
      type: "place_part",
      partId: lavId,
      typeId: "t-lav",
      ...(b.head.elements["t-lav"] ? {} : { partType: lav }),
      levelId: "lvl-1",
      position: { x: (x + 8) * FT, y: 6 * FT },
      offsetMm: 11 * FT,
      rotationDeg: 180,
      mark: `L-${idx}2`,
    });
    run(`${lavId}-san`, SAN, 2, [[x, 6]], {
      from: { kind: "part", partId: lavId, connectorId: "s" },
      to: { kind: "run_branch", segmentId: pieceAt(`soil-${idx}`, 11) },
    });
    run(`${lavId}-vent`, VENT, 1.5, [[x + 8, 6, 15], [x + 2, 6, 15]], {
      from: { kind: "part", partId: lavId, connectorId: "v" },
      to: { kind: "run_branch", segmentId: pieceAt(`vent-${idx}`, 15) },
    });

    // Level 3: typical floor branch ending in a declared load point (NOT modeled fixtures!).
    run(`typ-${idx}-3`, SAN, 3, [[x + 10, 6, 21], [x, 6, 21]], {
      to: { kind: "run_branch", segmentId: pieceAt(`soil-${idx}`, 21) },
    });
    b.ok({
      type: "create_load_point",
      points: [{ hostId: `typ-${idx}-3-s1`, port: "start", mark: `TYP-${idx}3`, values: { dfu: 12 } }],
    });

    // Level 4: typical floor branch with an optional open stub or second load point.
    run(`typ-${idx}-4`, SAN, 3, [[x + 10, 6, 31], [x, 6, 31]], {
      to: { kind: "run_branch", segmentId: pieceAt(`soil-${idx}`, 31) },
    });
    if (!opts.includeOpenEnd || idx === 1) {
      b.ok({
        type: "create_load_point",
        points: [{ hostId: `typ-${idx}-4-s1`, port: "start", mark: `TYP-${idx}4`, values: { dfu: 8 } }],
      });
    }
  }

  const stacks = stacksOf(b.head.elements).stacks;
  const keyFor = (prefix: string) => {
    const s = stacks.find((st) => st.chain.pieces.some((id) => id.startsWith(`${prefix}-s`)));
    if (!s) throw new Error(`missing stack ${prefix}`);
    return s.key;
  };
  b.ok({
    type: "name_stacks",
    stacks: [
      { stackId: "stk-B-01", pipeId: keyFor("soil-1"), number: "B-01" },
      { stackId: "stk-B-02", pipeId: keyFor("soil-2"), number: "B-02" },
      { stackId: "stk-V-01", pipeId: keyFor("vent-1"), number: "V-01" },
      { stackId: "stk-V-02", pipeId: keyFor("vent-2"), number: "V-02" },
    ],
  });
  return b;
}

describe("Issue #1120 — Plumbing riser diagram fit, stack numbers, typical loads, levels, compact wrap, and roots", () => {
  it("Item 1 & 2: 4-storey condensate with 26 pumped branches + 6 named stacks renders within maxWidthMm and prints stack numbers", () => {
    const b = fourStoreyCondensate();
    const hints: DiagramHints = { systemKinds: ["condensate"], compact: true, maxWidthMm: 700 };
    const ev = evalRiser(b, hints);

    // Must actually draw the condensate system (never an empty 120" x 96" placeholder!).
    expect(ev.items.length).toBeGreaterThan(50);

    const widthMm = ev.extent.max.x - ev.extent.min.x;
    const heightMm = ev.extent.max.y - ev.extent.min.y;
    expect(widthMm).toBeLessThanOrEqual(700.5);
    // Fits comfortably inside a 24" ARCH D sheet's 22.5" (571.5 mm) drawing area.
    expect(heightMm).toBeLessThan(571.5);

    const allLines = textBlocks(b, hints).flat();
    for (const num of ["CD-01", "CD-02", "CD-03", "CD-04", "CD-05", "CD-06"]) {
      expect(allLines).toContain(num);
    }
    expect(allLines).toContain("AHU-1");
    expect(allLines).toContain("AHU-26");
    expect(allLines.some((t) => /NO LEVEL/i.test(t))).toBe(false);
  });

  it("Item 3: typical load points on upper floors print mark and DFU, never OPEN END", () => {
    const b = residentialDwv();
    const hints: DiagramHints = { systemKinds: ["sanitary", "vent"] };
    const allBlocks = textBlocks(b, hints);
    const flat = allBlocks.flat();

    expect(flat).not.toContain("OPEN END");
    expect(allBlocks).toContainEqual(["TYP-13", "12 DFU"]);
    expect(allBlocks).toContainEqual(["TYP-23", "12 DFU"]);
    expect(allBlocks).toContainEqual(["TYP-14", "8 DFU"]);
    expect(allBlocks).toContainEqual(["TYP-24", "8 DFU"]);

    // Sanitary-only path (piping-layout.ts) also renders every typical branch as a load, never OPEN END.
    const sanOnly = textBlocks(b, { systemKinds: ["sanitary"] });
    expect(sanOnly).toContainEqual(["TYP-13", "12 DFU"]);
    expect(sanOnly).toContainEqual(["TYP-23", "12 DFU"]);
    expect(sanOnly).toContainEqual(["TYP-14", "8 DFU"]);
    expect(sanOnly).toContainEqual(["TYP-24", "8 DFU"]);
    const sanGraph = plumbingDiagramGraph(b.head.elements, { systemKinds: ["sanitary"] });
    const allSanNodes: (typeof sanGraph.roots)[number][] = [];
    const visit = (n: (typeof sanGraph.roots)[number]) => {
      allSanNodes.push(n);
      n.children.forEach(visit);
    };
    sanGraph.roots.forEach(visit);
    expect(allSanNodes.filter((n) => n.name === "OPEN END" && n.id.startsWith("typ-"))).toEqual([]);
  });

  it("Item 3b: a load point hosted on a run_fitting renders as a load on the fitting's real level, never dropped or NO LEVEL", () => {
    const b = new Building();
    b.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 10 * FT });
    b.ok({
      type: "route_run",
      idPrefix: "main",
      levelId: "lvl-1",
      domain: "pipe",
      size: pvc(4),
      system: SAN,
      elevationMm: -2 * FT,
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }],
    });
    b.ok({
      type: "route_run",
      idPrefix: "stk",
      levelId: "lvl-1",
      domain: "pipe",
      size: pvc(3),
      system: SAN,
      elevationMm: 12 * FT,
      points: [{ x: 10 * FT, y: 4 * FT, elevationMm: 12 * FT }, { x: 10 * FT, y: 4 * FT, elevationMm: -2 * FT }, { x: 10 * FT, y: 0, elevationMm: -2 * FT }],
      to: { kind: "run_branch", segmentId: "main-s1" },
    });
    // Add a stub branch routed on the stack's level at Level 2 elevation, with a load point at its start.
    b.ok({
      type: "route_run",
      idPrefix: "br",
      levelId: "lvl-1",
      domain: "pipe",
      size: pvc(2),
      system: SAN,
      elevationMm: 11 * FT,
      points: [{ x: 16 * FT, y: 4 * FT }, { x: 10 * FT, y: 4 * FT }],
      to: { kind: "run_branch", segmentId: "stk-s1" },
    });
    b.ok({
      type: "create_load_point",
      points: [{ hostId: "br-s1", port: "start", mark: "TYP-FIT", values: { dfu: 15 } }],
    });
    const allBlocks = textBlocks(b, { systemKinds: ["sanitary"] });
    expect(allBlocks).toContainEqual(["TYP-FIT", "15 DFU"]);
    expect(allBlocks.flat().some((t) => /NO LEVEL/i.test(t))).toBe(false);
    // Also verify the load point's branch itself has NO "OPEN END" terminal.
    const graph = plumbingDiagramGraph(b.head.elements, { systemKinds: ["sanitary"] });
    const allNodes: (typeof graph.roots)[number][] = [];
    const collect = (n: (typeof graph.roots)[number]) => {
      allNodes.push(n);
      n.children.forEach(collect);
    };
    graph.roots.forEach(collect);
    expect(allNodes.some((n) => n.name === "OPEN END" && n.elementId === "br-s1")).toBe(false);
    expect(allNodes.some((n) => n.name === "TYP-FIT" && n.at !== undefined)).toBe(true);
  });

  it("Item 4: nothing is drawn below the lowest level a pipe actually reaches (no NO LEVEL row and no unused Basement below)", () => {
    const dwvWithBasement = residentialDwv({ basement: true });
    const dwvLines = textBlocks(dwvWithBasement, { systemKinds: ["sanitary", "vent"] }).flat();
    expect(dwvLines).toContain("LEVEL 1");
    expect(dwvLines).not.toContain("BASEMENT");
    expect(dwvLines.some((t) => /NO LEVEL/i.test(t))).toBe(false);

    const condWithBasement = fourStoreyCondensate({ basement: true });
    const condLines = textBlocks(condWithBasement, { systemKinds: ["condensate"], compact: true, maxWidthMm: 700 }).flat();
    expect(condLines).toContain("LEVEL 1");
    expect(condLines).not.toContain("BASEMENT");
    expect(condLines.some((t) => /NO LEVEL/i.test(t))).toBe(false);

    // Without a basement, even a deep under-slab drain clamps to LEVEL 1 with no NO LEVEL row.
    const noBasement = fourStoreyCondensate();
    const noBasementLines = textBlocks(noBasement, { systemKinds: ["condensate"], compact: true, maxWidthMm: 700 }).flat();
    expect(noBasementLines).toContain("LEVEL 1");
    expect(noBasementLines.some((t) => /NO LEVEL/i.test(t))).toBe(false);
  });

  it("Item 5: compact + maxWidthMm on combined sanitary + vent never wraps labels into 2-letter vertical chunks (OP / EN / EN / D)", () => {
    const b = residentialDwv({ includeOpenEnd: true });
    const hints: DiagramHints = { systemKinds: ["sanitary", "vent"], compact: true, maxWidthMm: 260 };
    const ev = evalRiser(b, hints);
    expect(ev.extent.max.x - ev.extent.min.x).toBeLessThanOrEqual(260.5);

    const lines = wrappedVisualLines(b, hints);
    // Must not have mid-word 2-letter slices from "OPEN END", "STACK", "TYP-13", etc.
    expect(lines).not.toContain("OP");
    expect(lines).not.toContain("EN");
    expect(lines).not.toContain("ST");
    expect(lines).not.toContain("AC");
    expect(lines).toContain("TYP-13");
    expect(lines).toContain("B-01");
  });

  it("Item 6: hints.roots filters condensate and sanitary+vent risers to a single stack or chosen list of stacks", () => {
    const cond = fourStoreyCondensate();

    // Single stack by stack number (with explicit systemKinds)
    const oneStack = textBlocks(cond, { systemKinds: ["condensate"], roots: ["CD-01"] }).flat();
    expect(oneStack).toContain("CD-01");
    expect(oneStack).toContain("AHU-1");
    expect(oneStack).not.toContain("CD-02");
    expect(oneStack).not.toContain("CD-06");
    expect(oneStack).not.toContain("AHU-26");

    // Single stack by stack number WITHOUT systemKinds still finds the condensate stack!
    const oneStackImplicit = textBlocks(cond, { roots: ["CD-03"] }).flat();
    expect(oneStackImplicit).toContain("CD-03");
    expect(oneStackImplicit).not.toContain("CD-01");

    // Multiple stacks by stack number and stack record ID
    const twoStacks = textBlocks(cond, { systemKinds: ["condensate"], roots: ["CD-01", "stk-CD-04"] }).flat();
    expect(twoStacks).toContain("CD-01");
    expect(twoStacks).toContain("CD-04");
    expect(twoStacks).not.toContain("CD-02");
    expect(twoStacks).not.toContain("CD-05");

    // Combined sanitary + vent filtered to B-01 keeps B-01's fixtures AND their paired vent, excluding B-02!
    const dwv = residentialDwv();
    const b01Only = textBlocks(dwv, { systemKinds: ["sanitary", "vent"], roots: ["B-01"] }).flat();
    expect(b01Only).toContain("B-01");
    expect(b01Only).toContain("L-12");
    expect(b01Only).toContain("TYP-13");
    expect(b01Only).toContain("V-01");
    expect(b01Only).not.toContain("B-02");
    expect(b01Only).not.toContain("L-22");
    expect(b01Only).not.toContain("TYP-23");

    // Filtered graph only carries pipes belonging to the chosen stack subset.
    const fullPipes = plumbingDiagramGraph(cond.head.elements, { systemKinds: ["condensate"] }).pipes?.length ?? 0;
    const singlePipes = plumbingDiagramGraph(cond.head.elements, { systemKinds: ["condensate"], roots: ["CD-01"] }).pipes?.length ?? 0;
    expect(singlePipes).toBeGreaterThan(0);
    expect(singlePipes).toBeLessThan(fullPipes);
  });
});
