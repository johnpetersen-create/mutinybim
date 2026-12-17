import { DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Command, type ModelState, type ParamDef, type PartTypeDefinition, type RunSize } from "@permitzip/bim-kernel";

/** Shared fixtures for the #1128 venting rule tests. Every number is the test's own. */

export const IN = 25.4;
export const FT = 304.8;
export const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
export const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
export const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const NOW = "2026-12-16T00:00:00.000Z";

const numParam = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "none" });

export interface FixtureSpec {
  readonly dfu: number;
  /** Waste connector (trap) size, inches. */
  readonly wasteIn: number;
  /** Waste leaves straight down from the fixture's base (default) or level out of its back, `sideZMm` above the base. */
  readonly waste?: "down" | "side";
  readonly sideZMm?: number;
  /** A vent connector on the fixture, straight up from `ventZMm` above the base (default: none). */
  readonly vent?: boolean;
  readonly ventZMm?: number;
  /** Flood level rim above the fixture's base (default 400 mm). */
  readonly rimMm?: number;
}

/** A plumbing fixture: its base is where it is placed (`offsetMm` above the floor). */
export function fixtureType(familyName: string, spec: FixtureSpec): PartTypeDefinition {
  const rim = spec.rimMm ?? 400;
  const side = spec.waste === "side";
  return {
    familyName,
    typeName: "Standard",
    category: "plumbing_fixture",
    typeParams: [numParam("dfu", "DFU"), { name: "rim_height", label: "Rim height", kind: "length" }],
    typeValues: { dfu: spec.dfu, rim_height: rim },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      side
        ? { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, spec.sideZMm ?? 0], direction: [0, 1, 0], shape: "round", diameter: spec.wasteIn * IN, flowDirection: "out" }
        : { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: spec.wasteIn * IN, flowDirection: "out" },
      ...(spec.vent
        ? [{ id: "v", label: "Vent", domain: "pipe" as const, systemKind: "vent" as const, position: [0, 0, spec.ventZMm ?? rim] as [number, number, number], direction: [0, 0, 1] as [number, number, number], shape: "round" as const, diameter: 1.5 * IN, flowDirection: "out" as const }]
        : []),
    ],
    geometry: [{ kind: "box", center: [0, 0, rim / 2], size: [400, 400, rim] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

/** An air admittance valve: one vent inlet on its underside. */
export function aavType(): PartTypeDefinition {
  return {
    familyName: "Air Admittance Valve",
    typeName: '1-1/2"',
    category: "pipe_accessory",
    typeParams: [{ name: "default_connection_type", label: "Starter connection type", kind: "text" }],
    typeValues: { default_connection_type: "AAV" },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [{ id: "vent_in", label: "Vent inlet", domain: "pipe", systemKind: "vent", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 1.5 * IN, flowDirection: "in" }],
    geometry: [{ kind: "cylinder", center: [0, 0, 40], radius: 40, height: 80, axis: "z" }],
    symbol: [{ kind: "circle", center: [0, 0], radius: 40 }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

let seq = 0;

/** A building with Level 1 at 0 and Level 2 at 10 ft. */
export class VentBuilding {
  head: ModelState = { modelId: "issue-1128-test", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  private readonly types = new Set<string>();

  constructor() {
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    this.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 10 * FT });
  }

  ok(command: Command): ModelState {
    seq += 1;
    const d = withUpgradePolicy(() => true, () =>
      planCommit(this.head, [], { idempotencyKey: `issue-1128-${seq}-key`, baseRevision: this.head.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command }, () => NOW),
    );
    if (!d.ok) throw new Error(`expected ${command.type}${"idPrefix" in command ? ` (${command.idPrefix})` : ""} to commit: ${d.error.message}`);
    this.head = d.model;
    return this.head;
  }

  /** Place a fixture (its type is sent the first time the type id is used). */
  place(partId: string, typeId: string, type: PartTypeDefinition, at: { readonly x: number; readonly y: number }, offsetMm: number, levelId = "lvl-1", mark = partId.toUpperCase()): void {
    const first = !this.types.has(typeId);
    this.types.add(typeId);
    this.ok({ type: "place_part", partId, typeId, ...(first ? { partType: type } : {}), levelId, position: at, offsetMm, rotationDeg: 0, mark, values: {} });
  }
}
