import { DEFAULT_SETTINGS, asRevision, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";

export const GRID_DUCTS = 13;
export const GRID_PIPES = 20;

/** By default, 13 ducts (`duct-01-s1`, ...) crossed at one height by 20 pipes (`pipe-01-s1`, ...): 260 hard clashes. Install the first-party add-ons first. */
export function crossingGridModel(modelId: string, pipeCount = GRID_PIPES): ModelState {
  const two = (n: number) => String(n).padStart(2, "0");
  const ducts = Array.from({ length: GRID_DUCTS }, (_, i): Command => ({
    type: "route_run", idPrefix: `duct-${two(i + 1)}`, levelId: "L1", domain: "duct", size: { shape: "rect", width: 300, height: 200 }, elevationMm: 3000,
    system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: -1000, y: i * 1000 }, { x: pipeCount * 1000, y: i * 1000 }],
  }));
  const pipes = Array.from({ length: pipeCount }, (_, i): Command => ({
    type: "route_run", idPrefix: `pipe-${two(i + 1)}`, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "copper" }, elevationMm: 3000,
    system: { id: "dcw", kind: "domestic_cold_water", name: "Cold water" }, points: [{ x: i * 1000, y: -1000 }, { x: i * 1000, y: GRID_DUCTS * 1000 }],
  }));
  return [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as const, ...ducts, ...pipes].reduce<ModelState>((model, command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}
