/**
 * A synthetic site (no client data) edited through the same commit path a host uses, so undo is the real one.
 * Grade is a flat square of proposed ground, built with the civil add-on's own command.
 */
import { commandSchema, DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { bindModelPacks, PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "@permitzip/bim-pack-civil";
import { boringReadout, GEOTECH_COMMAND, GEOTECH_PACK, type BoringLog, type BoringReadout } from "../../src";

export const SET = PackSet.create([CIVIL_PACK, GEOTECH_PACK]);
export const M = 1000;

export class Site {
  model: ModelState;
  private readonly log: Changeset[] = [];

  constructor(modelId = "geotech-site") {
    bindModelPacks(modelId, SET);
    this.model = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric", packs: SET.pins() } };
    this.ok({ type: "create_level", levelId: "L1", name: "Site", elevationMm: 0 });
  }

  try(command: unknown): { readonly ok: true; readonly revision: number } | { readonly ok: false; readonly message: string } {
    return withPackSet(SET, () => withUpgradePolicy(() => true, () => {
      const parsed = commandSchema.safeParse(command);
      if (!parsed.success) return { ok: false, message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
      const done = planCommit(this.model, [], {
        idempotencyKey: `g-${this.log.length + 1}`, baseRevision: this.model.revision, command: parsed.data,
        actor: { id: "agent:test", name: "Test", kind: "agent" },
      }, () => "2026-12-28T00:00:00.000Z", this.log);
      if (!done.ok) return { ok: false, message: done.error.message };
      this.model = done.model;
      this.log.push(done.changeset);
      return { ok: true, revision: done.changeset.revision };
    }));
  }

  ok(command: unknown): number {
    const done = this.try(command);
    if (!done.ok) throw new Error(done.message);
    return done.revision;
  }

  refusal(command: unknown): string {
    const before = this.model;
    const done = this.try(command);
    if (done.ok) throw new Error("expected a refusal");
    expect(this.model).toBe(before);
    return done.message;
  }

  /** Project zero reads `zeroM` in `datum`. */
  datum(datum: string, zeroM: number): this {
    this.ok({ type: "set_site_crs", verticalDatum: datum });
    if (zeroM !== 0) this.ok({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 0, northSouth: 0, elevation: zeroM * M } });
    return this;
  }

  /** Flat proposed ground at `zM` above project zero, 40 m square about the origin. The same id again replaces it. */
  grade(zM: number, id = "gs-proposed", role = "proposed", half = 20): number {
    const at = [[-half, -half], [half, -half], [half, half], [-half, half]] as const;
    return this.ok({
      type: "civil.build_grading_surface", id, name: id, role, linearUnit: "m", levelId: "L1", featureLineIds: [],
      spotPoints: at.map(([x, y]) => ({ xMm: x * M, yMm: y * M, elevationMm: zM * M })),
    });
  }

  boring(log: Partial<BoringLog> = {}, at: { x: number; y: number } = { x: 0, y: 0 }, id = "b1"): number {
    return this.ok(placeBoring(log, at, id));
  }

  read(id = "b1", model = this.model): BoringReadout {
    return withPackSet(SET, () => {
      const readout = boringReadout(model.elements, id);
      if (!readout) throw new Error(`no boring ${id}`);
      return readout;
    });
  }
}

/** A made-up log: 3 m of fill over sand, in a 10 m hole. */
export const LOG: BoringLog = {
  name: "B-1",
  tiltDeg: 0,
  collar: { elevation: 100, unit: "m", datum: "project" },
  depthUnit: "m",
  totalDepth: 10,
  layers: [
    { top: 0, bottom: 3, description: "Made ground" },
    { top: 3, bottom: 10, description: "Dense sand", code: "SP" },
  ],
  samples: [{ id: "S1", type: "split spoon", top: 1.5, bottom: 1.95, result: "4-6-9" }],
  water: [],
  stopped: { reason: "target_depth" },
  source: { document: "Synthetic log B-1" },
};

export const placeBoring = (log: Partial<BoringLog> = {}, at: { x: number; y: number } = { x: 0, y: 0 }, id = "b1") =>
  ({ type: GEOTECH_COMMAND.placeBoring, id, levelId: "L1", position: at, log: { ...LOG, ...log } });
