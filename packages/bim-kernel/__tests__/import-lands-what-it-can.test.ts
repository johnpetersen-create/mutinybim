/**
 * @jest-environment node
 *
 * import-lands-what-it-can (#258 item 8): importing the showcase's own export
 * landed nothing. Six of its runs came back sloped at an angle routing
 * doesn't take (conduit here: a duct may now slope at any angle), a chunk refuses at its first problem, and landing set aside
 * one refused record per round for three retries; then it gave up on the
 * whole chunk, silently. Landing now sets aside every record the model would
 * refuse in one pass, so the rest lands in a number of rounds that doesn't
 * grow with how many are refused, and what is left after the last round is
 * set aside with its reason rather than lost. A record that can't land
 * without a refused one stays out too, and says what it needs.
 *
 * Fails on main: no ordinary record lands (only the level the model had).
 */
import { DEFAULT_SETTINGS, asElementId, asRevision, importRefusals, landImport, type BimElement, type MepSystem, type ModelState, type RunSegment, type Wall } from "@permitzip/bim-kernel";

const level: BimElement = { id: asElementId("L1"), kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 };
const taken: MepSystem = { id: asElementId("imp.a.sys2"), kind: "mep_system", version: 1, authoredRev: {}, name: "Exhaust 1", systemKind: "exhaust_air", domain: "duct" };
const model: ModelState = { modelId: "lands-what-it-can", revision: asRevision(1), elements: { L1: level, [taken.id]: taken }, connections: [], settings: DEFAULT_SETTINGS };
const provenance = { ifcGlobalId: "0000000000000000000001", source: "ver-1" };
const partition = { level: "Level 1", zone: "Z1", discipline: "mechanical" };
const system: MepSystem = { id: asElementId("imp.a.sys"), kind: "mep_system", version: 0, authoredRev: {}, provenance, name: "Supply Air 1", systemKind: "supply_air", domain: "duct" };
const power: MepSystem = { id: asElementId("imp.a.sys3"), kind: "mep_system", version: 0, authoredRev: {}, provenance, name: "Power 1", systemKind: "power", domain: "conduit" };
const size = { shape: "round", diameter: 200 } as const;

function wall(n: number): Wall {
  return { id: asElementId(`imp.a.w${n}`), kind: "wall", version: 0, authoredRev: {}, partition, provenance, start: { x: 0, y: n * 1000 }, end: { x: 4000, y: n * 1000 }, thickness: 200, height: 3000, wallType: "Imported" };
}

/** A duct piece on its own; `rise` over its 3 m run. */
function duct(n: number, rise: number, systemId = system.id): RunSegment {
  return { id: asElementId(`imp.a.d${n}`), kind: "run_segment", version: 0, authoredRev: {}, partition, provenance, domain: "duct", systemId, levelId: level.id, start: { x: n * 4000, y: 20_000, z: 3000 }, end: { x: n * 4000 + 3000, y: 20_000, z: 3000 + rise }, size, links: {}, branches: [], flow: 0 };
}

/** Conduit at slopes routing doesn't take. */
const steep = [1, 2, 3, 4, 5, 6].map((n): RunSegment => ({ ...duct(n, 500 + n * 10), domain: "conduit", systemId: power.id, size: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" } }));
const level_ducts = [7, 8].map((n) => duct(n, 0));
/** Pieces on a system whose id is already in the model: the system is refused, and they can't land without it. */
const orphans = [9, 10].map((n) => duct(n, 0, taken.id));
const walls = [1, 2, 3, 4].map(wall);
const records: BimElement[] = [system, power, { ...taken, version: 0, provenance }, walls[0], steep[0], walls[1], ...steep.slice(1, 3), level_ducts[0], walls[2], ...steep.slice(3), ...orphans, level_ducts[1], walls[3]].flatMap((r) => (r ? [r] : []));
const ordinary = [system, power, ...walls, ...level_ducts].map((r) => r.id);

describe("import-lands-what-it-can", () => {
  it("sets aside every refused record and lands the rest", () => {
    const landed = landImport(model, records);
    expect(Object.keys(landed.model.elements).sort()).toEqual(["L1", taken.id, ...ordinary].sort());
    // Each refused record stays linked with the kernel's own reason.
    expect(landed.dropped.map((d) => d.id).sort()).toEqual([taken.id, ...steep.map((d) => d.id)].sort());
    for (const d of landed.dropped.filter((x) => x.id !== taken.id)) expect(d.reason).toMatch(/isn't level .*, straight up and down, or at a .* slope/);
    expect(landed.dropped.find((d) => d.id === taken.id)?.reason).toBe("imp.a.sys2 is already in this model; an import only adds. Nothing changed.");
    // What can't land without a refused record stays linked too, and says what it needs.
    expect(landed.dependents).toEqual(orphans.map((d) => ({ id: d.id, reason: `${d.id} wasn't brought in: it needs imp.a.sys2, which didn't fit the model. It stays on the linked model.` })));
    expect(landed.revisions).toBe(1);
  });

  it("finds every refusal in one pass, so one retry is enough however many there are", () => {
    expect(importRefusals(model, records).map((r) => r.id).sort()).toEqual([taken.id, ...steep.map((d) => d.id)].sort());
    expect(importRefusals(model, [system, ...walls, ...level_ducts])).toEqual([]);
    const once = landImport(model, records, { retries: 1 });
    expect(Object.keys(once.model.elements).sort()).toEqual(["L1", taken.id, ...ordinary].sort());
  });

  it("what the model still refuses after the last round is set aside with its reason, never lost silently", () => {
    const none = landImport(model, records, { retries: 0 });
    expect(none.revisions).toBe(0);
    const out = [...none.dropped, ...none.dependents].map((d) => d.id).sort();
    expect(out).toEqual(records.map((r) => r.id).sort());
    expect(none.dropped.find((d) => d.id === walls[0]?.id)?.reason).toMatch(/^imp\.a\.w1 wasn't brought in: the model went on refusing the part of the import it was in \(the last reason: /);
  });

  it("records dependents removed at the start of later chunks", () => {
    const chunked = landImport(model, [{ ...taken, version: 0, provenance }, ...orphans], { size: 1 });
    expect(chunked.revisions).toBe(0);
    expect(chunked.dropped.map((d) => d.id)).toEqual([taken.id]);
    expect(chunked.dependents).toEqual(orphans.map((d) => ({ id: d.id, reason: `${d.id} wasn't brought in: it needs imp.a.sys2, which didn't fit the model. It stays on the linked model.` })));
  });
});
