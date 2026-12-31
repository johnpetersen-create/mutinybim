/**
 * @jest-environment node
 *
 * Follow-ups to #285, reported by @5hyycjb77y from a fire-station model:
 *  - A fixture discharging into a one-storey stack that goes on up through the roof as a stack vent
 *    is stack-vented (IPC 913). The trap check never accepted it.
 *  - A fitting on a fixture's vent port is not a vent by itself: only a vent pipe beyond it vents the trap.
 *  - A "Lavatory" with no DFU value of its own counts 1 DFU, as a lavatory does (IPC Table 709.1), not the default 2.
 */
import { DEFAULT_SETTINGS, elementsOfKind, planCommit, withUpgradePolicy, type Command, type ModelState, type ParamDef, type PartTypeDefinition, type RunSize } from "@permitzip/bim-kernel";
import { checkAllPlumbingVenting, checkTrapVenting } from "../src/checks/trap-venting";
import { checkStackVenting } from "../src/checks/venting";
import { projectPlumbingSettings } from "../src/routing/pipe/plumbing-catalog";
import { resolvePlumbingCodeRulesFromEntry } from "../src/routing/pipe/plumbing-settings";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const numParam = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "none" });
const NOW = "2026-12-01T00:00:00.000Z";

/** A fixture: waste straight down at its centre, vent port straight up from its top, 400 mm tall. */
function fixtureType(familyName: string, dfu: number | undefined, wasteIn: number): PartTypeDefinition {
  return {
    familyName,
    typeName: "Standard",
    category: "plumbing_fixture",
    typeParams: dfu === undefined ? [] : [numParam("dfu", "DFU")],
    typeValues: dfu === undefined ? {} : { dfu },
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

let seq = 0;

/** A one-storey building: a single level at 0 and nothing above it but the roof. */
class OneStoreyBuilding {
  head: ModelState = { modelId: "one-storey-test", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

  constructor() {
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  }

  ok(command: Command): ModelState {
    seq += 1;
    const d = withUpgradePolicy(() => true, () =>
      planCommit(this.head, [], { idempotencyKey: `one-storey-${seq}-key`, baseRevision: this.head.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command }, () => NOW),
    );
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    this.head = d.model;
    return this.head;
  }
}

class TwoStoreyBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

/**
 * The stack: a 3" sanitary stack from the building drain 2 ft under the slab up to `topFt`, with the
 * building drain leaving its foot. A lavatory and a kitchen sink, each with no vent pipe of its own,
 * drop from their traps inside the wall and run over into the stack, 1-1/2 ft and 1 ft above the floor. With `ventToRoof`, a full-size 3" vent
 * carries on from the top of the stack up through the roof at 16 ft.
 */
function stackVentedRoom(
  b: { ok(command: Command): ModelState },
  topFt: number,
  ventToRoof: boolean,
  { ventSizeIn = 3, includeKitchen = true } = {},
): void {
  b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: topFt * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: topFt * FT }, { x: 0, y: 0, elevationMm: -2 * FT }, { x: 20 * FT, y: 0, elevationMm: -2 * FT }] });
  if (ventToRoof) {
    b.ok({ type: "route_run", idPrefix: "vtr", levelId: "lvl-1", domain: "pipe", size: PVC(ventSizeIn), elevationMm: topFt * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: topFt * FT }, { x: 0, y: 0, elevationMm: 16 * FT }] });
  }
  b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: fixtureType("Lavatory", 1, 1.25), levelId: "lvl-1", position: { x: -4 * FT, y: 0 }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "L-1", values: {} });
  b.ok({ type: "route_run", idPrefix: "lav-br", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 1.5 * FT, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: -4 * FT, y: 0, elevationMm: 1.5 * FT }, { x: 0, y: 0, elevationMm: 1.5 * FT }], to: { kind: "run_branch", segmentId: "stk-s1" } });
  if (!includeKitchen) return;
  b.ok({ type: "place_part", partId: "ks-1", typeId: "pt-ks", partType: fixtureType("Kitchen Sink", 2, 1.5), levelId: "lvl-1", position: { x: 0, y: 4 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "KS-1", values: {} });
  b.ok({ type: "route_run", idPrefix: "ks-br", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 1 * FT, system: SAN, from: { kind: "part", partId: "ks-1", connectorId: "waste" }, points: [{ x: 0, y: 4 * FT, elevationMm: 1 * FT }, { x: 0, y: 0, elevationMm: 1 * FT }], to: { kind: "run_branch", segmentId: "stk-s1" } });
}

const trapFindingsOn = (model: ModelState): string[] =>
  checkTrapVenting(model)
    .filter((f) => f.code === "unvented_fixture_trap")
    .map((f) => f.anchorId)
    .sort();

describe("trap-vent-check: a one-storey stack vent through the roof vents the fixtures draining into it", () => {
  it("a story-high stack in a one-storey building, carrying on up through the roof as a vent: no unvented trap", () => {
    const b = new OneStoreyBuilding();
    stackVentedRoom(b, 6, true); // 8 ft of stack (2.4 m), past the 1.8 m a short drain is read as
    expect(trapFindingsOn(b.head)).toEqual([]);
    // The stack is sized for both fixtures and its vent is full size: the venting checks pass the whole room.
    expect(checkAllPlumbingVenting(b.head)).toEqual([]);
  });

  it("a short stack (under 1.8 m) whose vent rises through the roof: no unvented trap", () => {
    const b = new OneStoreyBuilding();
    stackVentedRoom(b, 3, true); // 5 ft of stack (1.5 m)
    expect(trapFindingsOn(b.head)).toEqual([]);
  });

  it("the same stack with no vent above it still leaves both traps unvented", () => {
    const b = new OneStoreyBuilding();
    stackVentedRoom(b, 6, false);
    expect(trapFindingsOn(b.head)).toEqual(["ks-1", "lav-1"]);
  });

  it("does not vent a fixture that only joins the building drain downstream of the stack foot", () => {
    const b = new OneStoreyBuilding();
    stackVentedRoom(b, 6, true);
    b.ok({ type: "place_part", partId: "remote-lav", typeId: "pt-lav", levelId: "lvl-1", position: { x: 10 * FT, y: 4 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "REMOTE", values: {} });
    b.ok({ type: "route_run", idPrefix: "remote-br", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: -2 * FT, system: SAN, from: { kind: "part", partId: "remote-lav", connectorId: "waste" }, points: [{ x: 10 * FT, y: 4 * FT, elevationMm: -2 * FT }, { x: 10 * FT, y: 0, elevationMm: -2 * FT }], to: { kind: "run_branch", segmentId: "stk-s2" } });
    expect(trapFindingsOn(b.head)).toEqual(["remote-lav"]);
  });

  it("does not exempt a single fixture on a stack with an undersized vent continuation", () => {
    const b = new OneStoreyBuilding();
    stackVentedRoom(b, 6, true, { ventSizeIn: 1.25, includeKitchen: false });
    expect(trapFindingsOn(b.head)).toEqual(["lav-1"]);
  });

  it("does not exempt fixtures when the vertical vent starts 400 mm above the stack top with an air gap", () => {
    const b = new OneStoreyBuilding();
    stackVentedRoom(b, 6, false);
    // Stack top is at 6 ft; start an unconnected vertical vent 400 mm above it on the same axis.
    b.ok({
      type: "route_run",
      idPrefix: "gap-vtr",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(2),
      elevationMm: 6 * FT + 400,
      system: VENT,
      points: [
        { x: 0, y: 0, elevationMm: 6 * FT + 400 },
        { x: 0, y: 0, elevationMm: 12 * FT },
      ],
    });
    expect(trapFindingsOn(b.head)).toEqual(["ks-1", "lav-1"]);
  });

  it("a stack vent over a stack that also takes a floor above does not vent the lower floor's fixtures", () => {
    const b = new TwoStoreyBuilding();
    stackVentedRoom(b, 10, true);
    // A Level 2 lavatory drains into the same stack 2 ft below its floor.
    b.ok({ type: "place_part", partId: "lav-2", typeId: "pt-lav", levelId: "lvl-2", position: { x: -4 * FT, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "L-2", values: {} });
    b.ok({ type: "route_run", idPrefix: "lav2-br", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 9 * FT, system: SAN, from: { kind: "part", partId: "lav-2", connectorId: "waste" }, points: [{ x: -4 * FT, y: 0, elevationMm: 9 * FT }, { x: 0, y: 0, elevationMm: 9 * FT }], to: { kind: "run_branch", segmentId: "stk-s1" } });
    const flagged = trapFindingsOn(b.head);
    expect(flagged).toContain("lav-1");
    expect(flagged).toContain("ks-1");
  });
});

describe("trap-vent-check: a fitting on the vent port is not a vent by itself", () => {
  /** A lavatory draining to a 1-1/2" branch, with a 1-1/2" vent (a reducer on its 1-1/4" vent port) up and over 3 ft. */
  function ventedLavatory(): OneStoreyBuilding {
    const b = new OneStoreyBuilding();
    b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: fixtureType("Lavatory", 1, 1.25), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "L-1", values: {} });
    b.ok({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: -2 * FT, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: 0, y: 0, elevationMm: -2 * FT }, { x: 10 * FT, y: 0, elevationMm: -2 * FT }] });
    b.ok({ type: "route_run", idPrefix: "v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 4 * FT, system: VENT, from: { kind: "part", partId: "lav-1", connectorId: "v" }, points: [{ x: 0, y: 0, elevationMm: 4 * FT }, { x: 3 * FT, y: 0, elevationMm: 4 * FT }] });
    return b;
  }

  it("a reducer on the vent port leading on to a vent pipe vents the trap", () => {
    const b = ventedLavatory();
    const lav = b.head.elements["lav-1"];
    expect(lav?.kind === "part" ? lav.links?.v?.elementId : undefined).toBe("v-f2");
    expect(b.head.elements["v-f2"]?.kind).toBe("run_fitting");
    expect(trapFindingsOn(b.head)).toEqual([]);
  });

  it("a dangling reducer on the vent port does not vent the trap, and delete_elements auto-prunes it", () => {
    const b = ventedLavatory();
    // Simulate a legacy model where a reducer sits on the vent port with its pipe port unlinked.
    const reducer = b.head.elements["v-f2"];
    if (reducer?.kind !== "run_fitting") throw new Error("Missing vent reducer v-f2");
    const legacyElements = { ...b.head.elements };
    for (const seg of elementsOfKind(b.head.elements, "run_segment")) {
      if (seg.id.startsWith("v-")) delete legacyElements[seg.id];
    }
    legacyElements["v-f2"] = {
      ...reducer,
      ports: reducer.ports.map((p) => {
        if (p.link?.elementId === "lav-1") return p;
        const { link: _drop, ...open } = p;
        return open;
      }),
    };
    const legacyModel = { ...b.head, elements: legacyElements };
    expect(legacyModel.elements["v-f2"]?.kind).toBe("run_fitting");
    expect(trapFindingsOn(legacyModel)).toEqual(["lav-1"]);

    // Live delete_elements on the vent pipes now auto-prunes the dangling reducer and frees the vent port.
    const ventPipes = elementsOfKind(b.head.elements, "run_segment").filter((s) => s.id.startsWith("v-")).map((s) => s.id);
    b.ok({ type: "delete_elements", ids: ventPipes, policy: "disconnect" });
    expect(b.head.elements["v-f2"]).toBeUndefined();
    expect(trapFindingsOn(b.head)).toEqual(["lav-1"]);
  });
  it.each([
    ["Air Admittance Valve", []],
    ["Vent Plug", ["lav-1"]],
  ])("recognizes %s on a modeled vent connector by type rather than mark", (familyName, expected) => {
    const b = new OneStoreyBuilding();
    const lav = fixtureType("Lavatory", 1, 1.25);
    b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: lav, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "L-1", values: {} });
    b.ok({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: -2 * FT, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: 0, y: 0, elevationMm: -2 * FT }, { x: 10 * FT, y: 0, elevationMm: -2 * FT }] });
    const valve: PartTypeDefinition = {
      ...fixtureType(familyName, undefined, 1.25),
      category: "generic",
      connectors: [{ id: "inlet", label: "Vent inlet", domain: "pipe", systemKind: "vent", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 1.25 * IN, flowDirection: "in" }],
    };
    b.ok({ type: "place_part", partId: "valve", typeId: "pt-vent-device", partType: valve, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 400, rotationDeg: 0, mark: "AAV-1", values: {} });
    b.ok({ type: "connect_runs", a: { elementId: "lav-1", port: "v" }, b: { elementId: "valve", port: "inlet" } });
    expect(trapFindingsOn(b.head)).toEqual(expected);
  });
});

describe("stack-vent-check: a lavatory with no DFU value counts as one", () => {
  it("two unvented lavatories with no dfu on a short shared drain carry 2 DFU, not 4", () => {
    const b = new OneStoreyBuilding();
    // The lavatory type carries no dfu or fixture_units value, and its connectors no flow: the check falls back on its name.
    const lav = fixtureType("Lavatory", undefined, 1.25);
    // A 5 ft vertical 1-1/4" drain with L-1 at its top, and L-2's branch entering it halfway down.
    b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: lav, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "L-1", values: {} });
    b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: -5 * FT, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: 0, y: 0, elevationMm: -5 * FT }, { x: 10 * FT, y: 0, elevationMm: -5 * FT }] });
    const vert = elementsOfKind(b.head.elements, "run_segment").find((s) => s.id.startsWith("stk-") && Math.abs(s.end.z - s.start.z) > 3 * FT);
    expect(vert).toBeDefined();
    b.ok({ type: "place_part", partId: "lav-2", typeId: "pt-lav", levelId: "lvl-1", position: { x: 4 * FT, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "L-2", values: {} });
    b.ok({ type: "route_run", idPrefix: "br2", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: -2.5 * FT, system: SAN, from: { kind: "part", partId: "lav-2", connectorId: "waste" }, points: [{ x: 4 * FT, y: 0, elevationMm: -2.5 * FT }, { x: 0, y: 0, elevationMm: -2.5 * FT }], to: { kind: "run_branch", segmentId: vert!.id } });

    // With a 1 DFU limit the finding prints the DFU the stack carries.
    const rules = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(b.head.elements));
    const tight = { ...rules, venting: { ...rules.venting, stackVentMaxDfu: 1 } };
    const over = checkStackVenting(b.head, tight).filter((f) => f.code === "stack_vent_over_dfu" && f.anchorId === vert!.id);
    expect(over.map((f) => f.message.match(/carries ([\d.]+) DFU/)?.[1])).toEqual(["2"]);
    expect(over[0]!.cite).toContain("venting.stackVentMaxDfu");
    expect(over[0]!.message).not.toMatch(/IPC/);
    // The smallest row is 1-1/2". Never borrow that row for a 1-1/4" drain.
    const findings = checkStackVenting(b.head);
    expect(findings.filter((f) => f.code === "stack_vent_over_dfu")).toEqual([]);
    expect(findings).toContainEqual(expect.objectContaining({ code: "stack_vent_table_size_unlisted", anchorId: vert!.id }));
  });
});
