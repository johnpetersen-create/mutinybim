/**
 * @jest-environment node
 *
 * #271: the venting checks on what a fixture's own piping is.
 *  - A fixture's tail (the short drop from its trap to the branch) is not a soil or waste stack: the
 *    stack-vent rule took a lavatory's 1-1/4" tail as a "stack-vented stack" and gave it the DFU of
 *    every fixture on the branch ("1-1/4" PVC sanitary pipe carries 10 DFU, exceeding the 2 DFU limit").
 *  - A fixture vented into a vent stack that goes on down to the floor below is not an island loop:
 *    once its vent has risen above the rim it is an ordinary dry vent.
 */
import { elementsOfKind, withUpgradePolicy, type Command, type ModelState, type ParamDef, type PartTypeDefinition, type RunSize } from "@permitzip/bim-kernel";
import { checkIslandVenting, checkStackVenting } from "../src";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

class TestBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const numParam = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "none" });

/** A fixture: waste straight down at its centre, vent straight up from its top, 400 mm tall. */
function fixtureType(familyName: string, dfu: number, wasteIn: number): PartTypeDefinition {
  return {
    familyName,
    typeName: "Standard",
    category: "plumbing_fixture",
    typeParams: [numParam("dfu", "DFU")],
    typeValues: { dfu },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: wasteIn * IN, flowDirection: "out" },
      { id: "v", label: "Vent", domain: "pipe", systemKind: "vent", position: [0, 0, 400], direction: [0, 0, 1], shape: "round", diameter: 1.25 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

describe("stack-vent-check: a fixture's tail is not a stack", () => {
  it("two unvented lavatories with 1-1/4\" tails on a 2\" branch: no stack finding on a tail", () => {
    const b = new TestBuilding();
    // The branch under the floor, 2 ft down.
    b.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: -2 * FT, system: SAN, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] });
    const lav = fixtureType("Lavatory", 2, 1.25);
    for (const [i, x] of [5, 10].entries()) {
      b.ok({ type: "place_part", partId: `lav-${i + 1}`, typeId: "pt-lav", ...(i === 0 ? { partType: lav } : {}), levelId: "lvl-1", position: { x: x * FT, y: 4 * FT }, offsetMm: 0, rotationDeg: 0, mark: `L-${i + 1}`, values: {} });
      // The tail: straight down 2 ft from the trap, then over to the branch.
      b.ok({ type: "route_run", idPrefix: `tail-${i + 1}`, levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: -2 * FT, system: SAN, from: { kind: "part", partId: `lav-${i + 1}`, connectorId: "waste" }, points: [{ x: x * FT, y: 0, elevationMm: -2 * FT }], to: { kind: "run_branch", segmentId: "br-s1" } });
    }
    const tails = elementsOfKind(b.head.elements, "run_segment").filter((s) => s.id.startsWith("tail-") && Math.abs(s.end.z - s.start.z) > 300);
    expect(tails.length).toBe(2);

    const findings = checkStackVenting(b.head);
    expect(findings.filter((f) => tails.some((t) => t.id === f.anchorId))).toEqual([]);
    expect(findings.some((f) => /1¼"|1\.25"/.test(f.message))).toBe(false);
  });

  it("a story-high stack is still a stack: two unvented lavatories on two floors draining into a 3\" stack meet IPC 913 by default, and a project story limit of 1 flags them", () => {
    const b = new TestBuilding();
    // Level 2's branch, a 3" stack down to Level 1's branch under the floor.
    b.ok({ type: "route_run", idPrefix: "stack", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 10 * FT, flow: "with_points", system: SAN, points: [{ x: 10 * FT, y: 0, elevationMm: 10 * FT }, { x: 0, y: 0, elevationMm: 10 * FT }, { x: 0, y: 0, elevationMm: -2 * FT }, { x: 10 * FT, y: 0, elevationMm: -2 * FT }] });
    const segs = elementsOfKind(b.head.elements, "run_segment");
    const upper = segs.find((s) => s.start.z > 5 * FT && s.end.z > 5 * FT);
    const lav = fixtureType("Lavatory", 1, 1.25);
    b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: lav, levelId: "lvl-1", position: { x: 5 * FT, y: 4 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "L-1", values: {} });
    b.ok({ type: "place_part", partId: "lav-2", typeId: "pt-lav", levelId: "lvl-2", position: { x: 5 * FT, y: 4 * FT }, offsetMm: 0, rotationDeg: 0, mark: "L-2", values: {} });
    // L-1's branch joins the stack above its foot, so its flow passes through the stack (#1147).
    const stack = segs.find((s) => Math.abs(s.end.z - s.start.z) > 6 * FT);
    b.ok({ type: "route_run", idPrefix: "t1", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: 1 * FT, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: 5 * FT, y: 0, elevationMm: 1 * FT }, { x: 0, y: 0, elevationMm: 1 * FT }], to: { kind: "run_branch", segmentId: stack!.id } });
    b.ok({ type: "route_run", idPrefix: "t2", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: 10 * FT, system: SAN, from: { kind: "part", partId: "lav-2", connectorId: "waste" }, points: [{ x: 5 * FT, y: 0, elevationMm: 10 * FT }], to: { kind: "run_branch", segmentId: upper!.id } });

    // 2 DFU on a 3" stack (IPC Table 913.4: 24), and the IPC sets no story limit: no finding.
    expect(checkStackVenting(b.head)).toEqual([]);
    // A firm or jurisdiction story limit is a project rule; with it the stack, not a lavatory's tail, is flagged.
    b.ok({ type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: { venting: { stackVentMaxStories: 1 } } } });
    const findings = checkStackVenting(b.head);
    expect(findings.some((f) => f.code === "stack_vent_too_many_stories" && /3"/.test(f.message))).toBe(true);
    expect(findings.some((f) => /1¼"|1\.25"/.test(f.message))).toBe(false);
  });

  it("a short shared vertical drain receiving a second fixture's branch mid-stack is still checked as a stack", () => {
    const b = new TestBuilding();
    // 5 ft (< 1.8 m) vertical 1-1/4" drain with lav-1 at its top and a horizontal exit at -5 ft.
    b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: fixtureType("Lavatory", 2, 1.25), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "L-1", values: {} });
    b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: -5 * FT, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: 0, y: 0, elevationMm: -5 * FT }, { x: 10 * FT, y: 0, elevationMm: -5 * FT }] });
    const vert = elementsOfKind(b.head.elements, "run_segment").find((s) => s.id.startsWith("stk-") && Math.abs(s.end.z - s.start.z) > 3 * FT);
    expect(vert).toBeDefined();
    // Second fixture branch tees into the middle of that short vertical drain.
    b.ok({ type: "place_part", partId: "lav-2", typeId: "pt-lav", levelId: "lvl-1", position: { x: 4 * FT, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "L-2", values: {} });
    b.ok({ type: "route_run", idPrefix: "br2", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: -2.5 * FT, system: SAN, from: { kind: "part", partId: "lav-2", connectorId: "waste" }, points: [{ x: 4 * FT, y: 0, elevationMm: -2.5 * FT }, { x: 0, y: 0, elevationMm: -2.5 * FT }], to: { kind: "run_branch", segmentId: vert!.id } });

    const findings = checkStackVenting(b.head);
    expect(findings.some((f) => f.code === "stack_vent_table_size_unlisted" && f.anchorId === vert!.id)).toBe(true);
  });
});

describe("island-vent-check: a vent stack going on down to the floor below is not an island loop", () => {
  it("a Level 2 water closet vented up into a vent stack that runs down to Level 1 is not an island fixture", () => {
    const b = new TestBuilding();
    // The vent stack, drawn on Level 2: from Level 1 (8 ft below Level 2) up through the roof (14 ft above Level 2);
    // the kernel cuts it at the Level 2 floor, so vs-s2 is the piece above the floor.
    b.ok({ type: "route_run", idPrefix: "vs", levelId: "lvl-2", domain: "pipe", size: PVC(2), elevationMm: -8 * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: -8 * FT }, { x: 0, y: 0, elevationMm: 14 * FT }] });
    b.ok({ type: "place_part", partId: "wc-2", typeId: "pt-wc", partType: fixtureType("Water Closet", 4, 3), levelId: "lvl-2", position: { x: 5 * FT, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "WC-2", values: {} });
    // Its vent rises 4.5 ft, well above its rim, and runs over into the stack.
    b.ok({ type: "route_run", idPrefix: "wcv", levelId: "lvl-2", domain: "pipe", size: PVC(1.25), elevationMm: 4.5 * FT, system: VENT, from: { kind: "part", partId: "wc-2", connectorId: "v" }, points: [{ x: 5 * FT, y: 0, elevationMm: 4.5 * FT }, { x: 0, y: 0, elevationMm: 4.5 * FT }], to: { kind: "run_branch", segmentId: "vs-s2" } });

    expect(checkIslandVenting(b.head)).toEqual([]);
  });

  it("an explicitly tagged island sink still finds a cleanout downstream past the above-rim vent crown", () => {
    const b = new TestBuilding();
    const cleanoutType: PartTypeDefinition = {
      familyName: "Line Cleanout",
      typeName: '2"',
      category: "pipe_accessory",
      typeParams: [],
      typeValues: {},
      instanceParams: [],
      tagFields: ["mark"],
      connectors: [
        { id: "in", label: "In", domain: "pipe", systemKind: "vent", position: [0, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 2 * IN, flowDirection: "bidirectional" },
      ],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [150, 150, 150] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [150, 150] }],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    b.ok({ type: "place_part", partId: "ks-isl", typeId: "pt-ks", partType: fixtureType("Kitchen Island Sink", 2, 2), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "KS-1", values: {} });
    b.ok({ type: "route_run", idPrefix: "ks-d", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: -2 * FT, system: SAN, from: { kind: "part", partId: "ks-isl", connectorId: "waste" }, points: [{ x: 10 * FT, y: 0, elevationMm: -2 * FT }] });
    // Place cleanout 20 ft away (outside the 6 ft proximity fallback) on the return/foot vent past the > 6 in. above-rim loop crown.
    b.ok({ type: "place_part", partId: "co-ret", typeId: "pt-co", partType: cleanoutType, levelId: "lvl-1", position: { x: 20 * FT, y: 0 }, offsetMm: -2 * FT, rotationDeg: 0, mark: "CO-1", values: {} });
    b.ok({
      type: "route_run",
      idPrefix: "ks-v",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      elevationMm: 4 * FT,
      system: VENT,
      from: { kind: "part", partId: "ks-isl", connectorId: "v" },
      points: [
        { x: 0, y: 0, elevationMm: 4 * FT },
        { x: 12 * FT, y: 0, elevationMm: 4 * FT },
        { x: 12 * FT, y: 0, elevationMm: -2 * FT },
      ],
      to: { kind: "part", partId: "co-ret", connectorId: "in" },
    });

    const findings = checkIslandVenting(b.head);
    expect(findings.some((f) => f.code === "island_vent_cleanout_missing")).toBe(false);
  });
});
