/**
 * @jest-environment node
 *
 * Deleting a branch took its tee or wye with it, so there was no port to route back into (#281).
 * `takeoffs: "keep"` leaves the fitting on the trunk with that port open; the default still removes it.
 */
import { DEFAULT_SETTINGS, executeCommand, openEndsOf, validateModel, type Command, type ModelState, type RunFitting, type RunSegment } from "../src";

const FT = 304.8;
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const pvc = (nominalIn: number) => ({ shape: "pipe" as const, nominalMm: nominalIn * 25.4, material: "pvc" as const });
const exec = (model: ModelState, command: Command) => executeCommand(model, command, { actorId: "keep-281" });
function commit(model: ModelState, command: Command): ModelState {
  const r = exec(model, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}
const refusal = (model: ModelState, command: Command): string => {
  const r = exec(model, command);
  if (r.ok) throw new Error("expected a refusal");
  return r.error.message;
};

/** A sloped 4 in. drain with a 3 in. arm joining by a wye. */
function drained(): ModelState {
  let m = commit({ modelId: "keep-281", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: pvc(4), elevationMm: -3 * FT, system: SAN, points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }], slopeInPerFt: 0.125 });
  return commit(m, { type: "route_run", idPrefix: "arm", levelId: "lvl-1", domain: "pipe", size: pvc(3), elevationMm: -2.5 * FT, system: SAN, points: [{ x: 10 * FT, y: 10 * FT }, { x: 20 * FT, y: 0 }], to: { kind: "run_branch", segmentId: "main-s1", angleDeg: 45 }, slopeInPerFt: 0.25 });
}
const arms = (m: ModelState) => Object.values(m.elements).filter((el): el is RunSegment => el.kind === "run_segment" && el.id.startsWith("arm"));
const takeoff = (m: ModelState): RunFitting | undefined => Object.values(m.elements).find((el): el is RunFitting => el.kind === "run_fitting" && el.host?.segmentId === "main-s1");
const main = (m: ModelState) => m.elements["main-s1"] as RunSegment;
const without = (m: ModelState, extra: object = {}): Command => ({ type: "delete_elements", ids: arms(m).map((s) => s.id), policy: "disconnect", ...extra });

describe("deleting a branch with takeoffs: keep", () => {
  const m = drained();
  const fitting = takeoff(m)!;
  const kept = commit(m, without(m, { takeoffs: "keep" }));

  it("keeps the fitting on an unchanged trunk, with its port open and nothing dangling", () => {
    const now = takeoff(kept)!;
    const { version: _v, ...trunk } = main(kept);
    const { version: _w, ...was } = main(m);
    expect(trunk).toEqual(was);
    expect(now).toMatchObject({ id: fitting.id, host: fitting.host, fittingType: fitting.fittingType });
    expect(now.ports[0]!.link ?? null).toBeNull();
    expect(openEndsOf(kept.elements, { ids: [now.id] })).toHaveLength(1);
    expect(validateModel(kept)).toEqual([]);
  });

  it("takes a new branch at that port, reusing the fitting", () => {
    const port = fitting.ports[0]!;
    const out = { x: port.position.x + port.direction.x * 5 * FT, y: port.position.y + port.direction.y * 5 * FT };
    const again = commit(kept, { type: "route_run", idPrefix: "arm2", levelId: "lvl-1", domain: "pipe", size: pvc(3), elevationMm: port.position.z, system: SAN, points: [out], to: { kind: "run_end", elementId: fitting.id, port: port.id }, slopeInPerFt: 0.25 });
    const joined = takeoff(again)!;
    expect(joined.id).toBe(fitting.id);
    expect(joined.ports[0]!.link?.elementId).toMatch(/^arm2/);
    expect(joined.branchKept).toBeUndefined();
    expect(main(again).branches).toEqual([fitting.id]);
  });

  it("caps the port instead when asked, and refuses when no end may open", () => {
    const capped = commit(m, without(m, { takeoffs: "keep", openEnds: "cap" }));
    const link = takeoff(capped)!.ports[0]!.link!;
    expect(capped.elements[link.elementId]).toMatchObject({ kind: "run_fitting", fittingType: "cap" });
    expect(refusal(m, without(m, { takeoffs: "keep", openEnds: "refuse" }))).toContain("open");
  });

  it("removes the fitting by default, and when it is named", () => {
    for (const next of [
      commit(m, without(m)),
      commit(m, without(m, { takeoffs: "remove" })),
      commit(m, { type: "delete_elements", ids: [...arms(m).map((s) => s.id), fitting.id], policy: "disconnect", takeoffs: "keep" }),
      commit(kept, { type: "delete_elements", ids: [fitting.id], policy: "disconnect" }),
    ]) {
      expect(takeoff(next)).toBeUndefined();
      expect(main(next)).toMatchObject({ start: main(m).start, end: main(m).end, branches: [] });
    }
  });

  it("goes with the trunk when the trunk goes", () => {
    const gone = commit(m, { type: "delete_elements", ids: ["main-s1", ...arms(m).map((s) => s.id)], policy: "cascade", takeoffs: "keep" });
    expect(Object.values(gone.elements).filter((el) => el.kind === "run_fitting" || el.kind === "run_segment")).toEqual([]);
  });
});
