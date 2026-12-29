/**
 * @jest-environment node
 *
 * #1304: an in-line cleanout put on a bathtub's drain (`plumbing.placeAccessory` with
 * `partTypeId: "plumbing.cleanout_inline.0200"`) made the venting checks stop at the part.
 * The tub was reported unvented ("BT drains to sanitary/waste with no vent branch…") and a
 * circuit-vented battery counted one fixture fewer. A cleanout is part of the pipe it sits on:
 * drainage and venting walks go on through it. An interceptor still stops them.
 */
import { elementsOfKind, insertPartOnRun, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { isPackRefusal } from "@permitzip/bim-kernel/packs";
import { checkCircuitVenting, throughInlineDrainPart } from "../src/checks/venting";
import { checkTrapVenting } from "../src/checks/trap-venting";
import { cleanoutInlineType } from "../src";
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

function fixture(familyName: string, wasteIn: number, dfu: number): PartTypeDefinition {
  return {
    familyName,
    typeName: "Standard",
    category: "plumbing_fixture",
    typeParams: [{ name: "dfu", label: "DFU", kind: "number", unit: "none" }],
    typeValues: { dfu },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [{ id: "sanitary", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: wasteIn * IN, flowDirection: "out" }],
    geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

const sanSegs = (m: ModelState): RunSegment[] => elementsOfKind(m.elements, "run_segment").filter((s) => s.systemId === SAN.id);
const level = (s: RunSegment) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) > Math.abs(s.end.z - s.start.z);

/** Put the starter in-line cleanout at the pipe's size `atMm` along `seg`, as `plumbing.placeAccessory` does. */
function putCleanout(b: TestBuilding, seg: RunSegment, atMm: number, idPrefix: string): string {
  const type = cleanoutInlineType(seg.size.shape === "pipe" ? seg.size.nominalMm / IN : 4);
  if (!type) throw new Error("no starter cleanout");
  const plan = insertPartOnRun(b.head, { runId: seg.id, atMm, partDefinitionId: type.typeId, partType: type.definition, idPrefix });
  if (isPackRefusal(plan)) throw new Error(plan.refused);
  for (const c of plan) b.ok(c);
  const part = elementsOfKind(b.head.elements, "part").find((p) => p.id.startsWith(idPrefix));
  if (!part) throw new Error("cleanout not placed");
  return part.id;
}

describe("#1304 an in-line cleanout is part of the drain it sits on", () => {
  it("a bathtub vented downstream of the cleanout stays vented", () => {
    const b = new TestBuilding();
    b.ok({ type: "place_part", partId: "bt-1", typeId: "t:tub", partType: fixture("Bathtub", 1.5, 2), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "BT-1" });
    b.ok({ type: "route_run", idPrefix: "arm", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: -300, slopeInPerFt: 0.25, system: SAN, from: { kind: "part", partId: "bt-1", connectorId: "sanitary" }, points: [{ x: 0, y: 0 }, { x: 8 * FT, y: 0 }] });
    const arm = sanSegs(b.head).find(level) as RunSegment;
    b.ok({ type: "route_run", idPrefix: "v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 6 * FT, system: VENT, points: [{ x: 6 * FT, y: 0 }], from: { kind: "run_branch", segmentId: arm.id, face: "top" } });
    expect(checkTrapVenting(b.head)).toEqual([]);

    // The cleanout goes between the trap and the vent.
    const co = putCleanout(b, sanSegs(b.head).find((s) => s.id === arm.id) as RunSegment, 2 * FT, "co-bt");
    expect(elementsOfKind(b.head.elements, "part").some((p) => p.id === co)).toBe(true);
    expect(checkTrapVenting(b.head)).toEqual([]);
  });

  it("a circuit-vented battery keeps its fixture count with a cleanout between two fixtures", () => {
    const b = new TestBuilding();
    b.ok({ type: "route_run", idPrefix: "batt", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 14 * FT, system: SAN, points: [{ x: 44 * FT, y: 0, elevationMm: 14 * FT }, { x: 44 * FT, y: 0, elevationMm: -1000 }, { x: 0, y: 0, elevationMm: -1000 }] });
    const host = sanSegs(b.head).find((s) => Math.abs(s.end.x - s.start.x) > 10 * FT) as RunSegment;
    const from: Array<{ elementId: string; port: string }> = [];
    for (let i = 1; i <= 9; i += 1) {
      b.ok({ type: "place_part", partId: `wc-${i}`, typeId: "t:wc", ...(i === 1 ? { partType: fixture("Water Closet", 3, 3) } : {}), levelId: "lvl-1", position: { x: i * 4 * FT, y: 4 * FT }, offsetMm: 0, rotationDeg: 0, mark: `WC-${i}` });
      from.push({ elementId: `wc-${i}`, port: "sanitary" });
    }
    b.ok({ type: "connect_into", from, into: host.id, idPrefix: "cwc" });
    const ventX = 6 * FT;
    const along = (ventX - host.start.x) / (host.end.x - host.start.x);
    const ventZ = host.start.z + along * (host.end.z - host.start.z);
    b.ok({ type: "route_run", idPrefix: "cv-1", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: ventZ, system: VENT, points: [{ x: ventX, y: 0, elevationMm: ventZ }, { x: ventX, y: 0, elevationMm: 10 * FT }] });
    const cv = elementsOfKind(b.head.elements, "run_segment").find((s) => s.systemId === VENT.id) as RunSegment;
    b.head = { ...b.head, elements: { ...b.head.elements, [cv.id]: { ...cv, label: "Circuit Vent CV-1" } as RunSegment } };
    const before = checkCircuitVenting(b.head).map((f) => f.message);
    expect(before.some((m) => /\b9\b/.test(m))).toBe(true);

    // A cleanout on the battery between WC-4 (16 ft) and WC-5 (20 ft).
    const piece = sanSegs(b.head).find((s) => level(s) && Math.min(s.start.x, s.end.x) < 18 * FT && Math.max(s.start.x, s.end.x) > 18 * FT) as RunSegment;
    putCleanout(b, piece, Math.abs(18 * FT - piece.start.x), "co-batt");
    expect(checkCircuitVenting(b.head).map((f) => f.message)).toEqual(before);
  });

  it("goes through a cleanout but not through an interceptor or a fixture", () => {
    const b = new TestBuilding();
    b.ok({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: -600, system: SAN, points: [{ x: 0, y: 0 }, { x: 12 * FT, y: 0 }] });
    const seg = sanSegs(b.head)[0] as RunSegment;
    const co = putCleanout(b, seg, 4 * FT, "co-x");
    const beyond = throughInlineDrainPart(b.head.elements, `${co}#in`);
    expect(beyond).toHaveLength(1);
    expect(b.head.elements[beyond[0] as string]?.kind).toBe("run_segment");
    // The same part named an interceptor holds water: a walk stops there.
    const cleanout = b.head.elements[co];
    if (cleanout?.kind !== "part") throw new Error("no part");
    const type = b.head.elements[cleanout.typeId];
    if (type?.kind !== "part_type") throw new Error("no type");
    const gi = { ...type, id: "t:gi", definition: { ...type.definition, familyName: "Grease interceptor", typeName: "50 gpm", typeValues: { ...type.definition.typeValues, default_connection_type: "GI" } } };
    const interceptor = { ...b.head.elements, "t:gi": gi, [co]: { ...cleanout, typeId: "t:gi", mark: "GI-1" } } as typeof b.head.elements;
    expect(throughInlineDrainPart(interceptor, `${co}#in`)).toEqual([]);
  });
});
