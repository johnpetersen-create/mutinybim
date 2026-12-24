/** @jest-environment node */
import { DEFAULT_SETTINGS, directTouchedIdsOf, executeCommand, recordDirectTouched, withUpgradePolicy, type Command, type ModelState, type Revision, type RunFitting, type RunSegment } from "../src";
import type { ExecuteOk, ExecuteOkBody } from "../src/command-core";

const FT = 304.8;
const DUCT = { shape: "rect" as const, width: 14 * 25.4, height: 10 * 25.4 };
const exec = (model: ModelState, command: Command) => withUpgradePolicy(() => true, () => executeCommand(model, command));
const must = (model: ModelState, command: Command): ModelState => {
  const r = exec(model, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
};
const route = (idPrefix: string, system: { id: string; name: string }, points: { x: number; y: number }[], elevationMm = 8 * FT): Command =>
  ({ type: "route_run", idPrefix, levelId: "L1", domain: "duct", size: DUCT, elevationMm, system: { ...system, kind: "supply_air" }, points });
const runs = (model: ModelState, systemId: string) => Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.systemId === systemId);

/**
 * A locked duct whose saved airflow no longer matches what it serves, so any edit works it out again (as when a
 * script reads only some of the model), beside a duct and rooms nobody locked.
 */
function lockedModel(): { model: ModelState; locked: string } {
  let m: ModelState = { modelId: "locks", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = must(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = must(m, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 10 * FT });
  m = must(m, route("locked", { id: "sys-locked", name: "Locked Air" }, [{ x: 0, y: 200 * FT }, { x: 20 * FT, y: 200 * FT }]));
  m = must(m, route("free", { id: "sys-free", name: "Free Air" }, [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 15 * FT }]));
  m = must(m, route("stub", { id: "sys-free", name: "Free Air" }, [{ x: 10 * FT, y: -20 * FT }, { x: 10 * FT, y: -6 * FT }]));
  const [run] = runs(m, "sys-locked");
  if (!run) throw new Error("no locked run");
  m = must(m, { type: "record_determination", determinationId: "det-air", subject: { kind: "element", id: run.id }, key: "airflow", value: 500, reasoning: "Balanced on site.", decidedBy: "EOR", confidence: "high" });
  m = must(m, { type: "set_strict_provenance", enabled: true });
  return { model: { ...m, elements: { ...m.elements, [run.id]: { ...run, flow: 500 } } }, locked: run.id };
}

const elbowOf = (m: ModelState) => {
  const elbow = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow" && e.systemId === "sys-free");
  if (!elbow) throw new Error("no elbow");
  return elbow;
};
const stubEnd = (m: ModelState) => {
  const stub = runs(m, "sys-free").find((s) => s.id.startsWith("stub"));
  if (!stub) throw new Error("no stub");
  return { elementId: stub.id, port: stub.start.y > stub.end.y ? "start" as const : "end" as const };
};

describe("a lock refuses only what an edit wrote itself", () => {
  test.each<[string, (m: ModelState) => Command]>([
    ["create_ceiling, with a warning that it is too high", () => ({ type: "create_ceiling", ceilings: [{ ceilingId: "c1", levelId: "L1", heightMm: 11 * FT, outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }] }] })],
    ["elbow_to_tee", (m) => ({ type: "elbow_to_tee", fittingId: elbowOf(m).id, through: elbowOf(m).ports[0]!.id, idPrefix: "tee" })],
    ["connect_into", (m) => ({ type: "connect_into", from: [stubEnd(m)], into: runs(m, "sys-free").find((s) => Math.abs(s.start.y) < 1 && Math.abs(s.end.y) < 1)!.id, idPrefix: "into" })],
  ])("%s elsewhere in the model saves", (_name, command) => {
    const { model, locked } = lockedModel();
    const r = exec(model, command(model));
    if (!r.ok) throw new Error(r.error.message);
    // The locked duct's airflow was worked out again, but the edit didn't write it.
    expect(r.changedIds).toContain(locked);
    expect(directTouchedIdsOf(r)).not.toContain(locked);
  });

  test("an edit to the locked duct is still refused", () => {
    const { model, locked } = lockedModel();
    expect(exec(model, { type: "delete_elements", ids: [locked], policy: "cascade" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });

  test("no command can leave out what it wrote: the types require it, a copy keeps it and JSON never carries it", () => {
    const { model } = lockedModel();
    const body: ExecuteOkBody = { ok: true, model, changedIds: [], removedIds: [], removedConnections: [], addedConnections: [], readSet: {}, authored: [], intents: [] };
    // @ts-expect-error A command's result must say which elements it wrote.
    const incomplete: ExecuteOk = body;
    expect(directTouchedIdsOf(incomplete)).toEqual([]);
    const said = recordDirectTouched(body, runs(model, "sys-free").map((s) => s.id));
    expect(directTouchedIdsOf({ ...said, summary: ["A warning"] })).toEqual(directTouchedIdsOf(said));
    expect(JSON.stringify(said)).toBe(JSON.stringify(body));
  });
});
