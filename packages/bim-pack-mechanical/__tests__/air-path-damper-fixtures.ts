// SPDX-License-Identifier: Apache-2.0
/**
 * A made-up rooftop unit on routed ducts, for the air path diagram: two returns, a supply main with
 * a volume damper on some branches, and a service link that names the diffusers the unit serves.
 */
import {
  builtinPartType,
  DEFAULT_SETTINGS,
  insertPartOnRun,
  planCommit,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartConnector,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { unitAirPath } from "@permitzip/bim-pack-thermal";

const FT = 304.8;
const IN = 25.4;
const RECT = { shape: "rect", width: 14 * IN, height: 10 * IN } as const;
const ROUND = { shape: "round", diameter: 8 * IN } as const;
const SOURCE = { kind: "builtin", libraryVersion: "test" } as const;

function starter(id: string) {
  const type = builtinPartType(id);
  if (!type) throw new Error(`No starter type ${id}`);
  return type;
}

/** Supply and return at the ports the air path places, and a condensate drain it knows nothing about. */
function unitType(): PartTypeDefinition {
  const duct = (id: string, label: string, systemKind: string, flowDirection: "in" | "out", x: number): PartConnector => ({
    id, label, domain: "duct", systemKind, position: [x, 0, 0], direction: [0, 0, -1], ...RECT, flowDirection,
  });
  return {
    familyName: "Rooftop unit", typeName: "Made up", category: "mechanical_equipment", tagFields: ["mark"], source: SOURCE,
    geometry: [{ kind: "box", center: [0, 0, 500], size: [2000, 1200, 1000] }], symbol: [{ kind: "rect", center: [0, 0], size: [2000, 1200] }],
    connectors: [
      duct("sa", "Supply", "supply_air", "out", -600),
      duct("ra", "Return", "return_air", "in", 600),
      duct("oa", "Outdoor air", "outside_air", "in", 0),
      { id: "cd", label: "Condensate, 3/4", domain: "pipe", systemKind: "condensate", position: [0, 600, 100], direction: [0, 1, 0], shape: "round", diameter: 0.75 * IN, flowDirection: "out" },
    ],
    typeParams: [], typeValues: {}, instanceParams: [],
    ...unitAirPath({ fan: "draw_through", economizer: true, relief: "barometric", filterMerv: 13, connectors: { supply: "sa", return: "ra", outdoor: "oa" } }),
  };
}

function damperType(size: typeof RECT | typeof ROUND): PartTypeDefinition {
  const port = (id: string, label: string, x: number, flowDirection: "in" | "out"): PartConnector => ({
    id, label, domain: "duct", systemKind: "supply_air", position: [x, 0, 0], direction: [Math.sign(x), 0, 0], ...size, flowDirection,
  });
  return {
    familyName: "Volume damper", typeName: size.shape, category: "duct_accessory", tagFields: ["mark"], source: SOURCE,
    typeParams: [], typeValues: {}, instanceParams: [],
    connectors: [port("in", "Inlet", -75, "in"), port("out", "Outlet", 75, "out")],
    geometry: [{ kind: "box", center: [0, 0, 0], size: [150, 8 * IN, 8 * IN] }], symbol: [{ kind: "rect", center: [0, 0], size: [150, 8 * IN] }],
  };
}

let key = 0;
function commit(model: ModelState, command: Command): ModelState {
  const done = withUpgradePolicy(() => true, () =>
    planCommit(model, [], { idempotencyKey: `air-path-${++key}`, baseRevision: model.revision, actor: { id: "sam", name: "Sam", kind: "human" }, command }, () => "2026-12-20T00:00:00.000Z"));
  if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
  return done.model;
}

export interface AirPathSpec {
  /** Diffusers, each on its own branch off the main, 400 CFM each. */
  readonly diffusers: number;
  /** The diffusers (from 1) whose branch has a volume damper. */
  readonly branchDampers?: readonly number[];
  /** Dampers cut into the main itself, each just after this diffuser's branch. */
  readonly mainDampers?: readonly number[];
  readonly returns?: number;
  /** Name every diffuser the unit serves in one service link, as `mechanical.linkSystems` does. */
  readonly link?: boolean;
}

/** `RTU-1` and its ducts. Diffusers are `SD-1`…, dampers `VD-1`… and `MD-1`…, returns `RG-1`…. */
export function airPathModel(spec: AirPathSpec): ModelState {
  const [sd, rg] = [starter("builtin:supply-diffuser-24@1"), starter("builtin:return-grille-24@1")];
  let m: ModelState = { modelId: "air-path", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: Command): void => void (m = commit(m, command));
  /** The duct that passes over `at`, and how far along it that is. */
  const ductAt = (at: { readonly x: number; readonly y: number }) => {
    for (const el of Object.values(m.elements)) {
      if (el.kind !== "run_segment" || el.start.z !== el.end.z) continue;
      const [dx, dy] = [el.end.x - el.start.x, el.end.y - el.start.y];
      const long = Math.hypot(dx, dy);
      const along = ((at.x - el.start.x) * dx + (at.y - el.start.y) * dy) / long;
      if (along > 0 && along < long && Math.abs((at.x - el.start.x) * dy - (at.y - el.start.y) * dx) / long < 1) return { id: el.id, along };
    }
    throw new Error(`No duct at ${at.x}, ${at.y}`);
  };
  const damper = (id: string, size: typeof RECT | typeof ROUND, at: { readonly x: number; readonly y: number }): void => {
    const on = ductAt(at);
    const plan = insertPartOnRun(m, { runId: on.id, atMm: on.along, partDefinitionId: `t-vd-${size.shape}`, partType: damperType(size), idPrefix: id, mark: id.toUpperCase() });
    if ("refused" in plan) throw new Error(plan.refused);
    plan.forEach(run);
  };
  run({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  run({ type: "place_part", partId: "rtu-1", typeId: "t-rtu", partType: unitType(), levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 14 * FT, mark: "RTU-1" });
  const main = { type: "route_run", levelId: "lvl-1", domain: "duct", elevationMm: 10 * FT } as const;
  const supply = { id: "sys-sa", kind: "supply_air", name: "Supply" } as const;
  const back = { id: "sys-ra", kind: "return_air", name: "Return" } as const;
  const end = (10 * spec.diffusers + 6) * FT;

  run({ ...main, idPrefix: "sa-main", size: RECT, system: supply, from: { kind: "part", partId: "rtu-1", connectorId: "sa" }, points: [{ x: -600, y: 3 * FT }, { x: end, y: 3 * FT }] });
  for (let i = 1; i <= spec.diffusers; i++) {
    const x = 10 * i * FT;
    run({ type: "place_part", partId: `sd-${i}`, typeId: sd.id, ...(i === 1 ? { partType: sd.definition } : {}), levelId: "lvl-1", position: { x, y: 15 * FT }, offsetMm: 8 * FT, mark: `SD-${i}`, values: { airflow: 400 } });
    run({ ...main, idPrefix: `sa-br${i}`, size: ROUND, system: supply, from: { kind: "run_branch", segmentId: ductAt({ x, y: 3 * FT }).id }, points: [{ x, y: 3 * FT }, { x, y: 15 * FT }], to: { kind: "part", partId: `sd-${i}`, connectorId: "neck" } });
  }
  for (const i of spec.branchDampers ?? []) damper(`vd-${i}`, ROUND, { x: 10 * i * FT, y: 9 * FT });
  for (const i of spec.mainDampers ?? []) damper(`md-${i}`, RECT, { x: (10 * i + 5) * FT, y: 3 * FT });

  const returns = spec.returns ?? 0;
  if (returns > 0) run({ ...main, idPrefix: "ra-main", size: RECT, system: back, from: { kind: "part", partId: "rtu-1", connectorId: "ra" }, points: [{ x: 600, y: -3 * FT }, { x: (10 * returns + 6) * FT, y: -3 * FT }] });
  for (let i = 1; i <= returns; i++) {
    const x = 10 * i * FT;
    run({ type: "place_part", partId: `rg-${i}`, typeId: rg.id, ...(i === 1 ? { partType: rg.definition } : {}), levelId: "lvl-1", position: { x, y: -12 * FT }, offsetMm: 8 * FT, mark: `RG-${i}`, values: { airflow: (400 * spec.diffusers) / returns } });
    run({ ...main, idPrefix: `ra-br${i}`, size: ROUND, system: back, from: { kind: "run_branch", segmentId: ductAt({ x, y: -3 * FT }).id }, points: [{ x, y: -3 * FT }, { x, y: -12 * FT }], to: { kind: "part", partId: `rg-${i}`, connectorId: "neck" } });
  }
  if (spec.link) {
    run({
      type: "create_service_link", linkId: "serves", adapter: "mechanical", sourceId: "rtu-1", sourcePort: "sa", design: { mechanical: { flowCfm: 400 } },
      members: Array.from({ length: spec.diffusers }, (_, i) => ({ elementId: `sd-${i + 1}`, connector: "neck" })),
    });
  }
  return m;
}

/** Two return branches, each entering its own port on the left side of the unit. */
export function dualReturnModel(sharedHeader = false): ModelState {
  let m: ModelState = { modelId: "two-returns", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (cmd: Command) => { m = commit(m, cmd); };
  run({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  const branches = [{ id: "a", y: 500, flow: sharedHeader ? 770 : 450 }, { id: "b", y: -500, flow: 320 }];
  const unit: PartTypeDefinition = {
    ...unitType(), sections: [], sectionLinks: [],
    connectors: branches.map(({ id, y }) => ({
      id, label: "RA " + id, domain: "duct", systemKind: "return_air", ...ROUND, flowDirection: "in", role: "source",
      position: [-1000, y, 0], direction: [-1, 0, 0],
    })),
    schematic: { mode: "auto", widthMm: 60, heightMm: 36,
      ports: branches.map(({ id, y }) => ({ connectorId: id, side: "left", at: [-30, y / 50] })),
    },
  };
  run({ type: "place_part", partId: "unit", typeId: "pt-unit", partType: unit, levelId: "lvl-1", position: { x: 5000, y: 0 }, offsetMm: 2500, mark: "AHU" });
  for (const { id, y, flow } of branches) {
    if (sharedHeader && id === "b") {
      run({ type: "route_run", idPrefix: "return-b", domain: "duct", size: ROUND, levelId: "lvl-1", elevationMm: 2500,
        system: { id: "air-a", kind: "return_air", name: "Return a" },
        from: { kind: "run_branch", segmentId: "return-a-s1" },
        to: { kind: "part", partId: "unit", connectorId: id },
        points: [{ x: 2200, y: 500 }, { x: 2200, y }, { x: 4000, y }],
      });
      continue;
    }
    const damper = damperType(ROUND);
    const partType: PartTypeDefinition = {
      ...damper, connectors: damper.connectors.map((c) => ({ ...c, systemKind: "return_air", ...(c.id === "out" ? { flow, role: "load" as const } : {}) })),
      schematic: { mode: "auto", widthMm: 30, heightMm: 18, ports: [{ connectorId: "out", side: "right", at: [15, 0] }] },
    };
    run({ type: "place_part", partId: "damper-" + id, typeId: "pt-" + id, partType,
      levelId: "lvl-1", position: { x: 0, y }, offsetMm: 2500, mark: "D-" + id });
    run({ type: "route_run", idPrefix: "return-" + id, domain: "duct", size: ROUND, levelId: "lvl-1", elevationMm: 2500,
      system: { id: "air-" + id, kind: "return_air", name: "Return " + id },
      from: { kind: "part", partId: "damper-" + id, connectorId: "out" },
      to: { kind: "part", partId: "unit", connectorId: id },
      points: [{ x: 75, y }, { x: 4000, y }],
    });
  }
  run({ type: "create_view", viewId: "v", name: "Return paths", viewType: "detail", props: { diagram: { kind: "hvac_system_schematic", hints: { showControls: false } } } });
  run({ type: "create_sheet", sheetId: "s", number: "T-1", name: "Two returns" });
  run({ type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 300, y: 200 } });
  return m;
}
