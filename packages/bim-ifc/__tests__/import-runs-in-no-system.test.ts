/**
 * @jest-environment node
 *
 * Pipes and ducts the file puts in no system (Revit's IFC2X3 export writes no IfcDistributionSystem at all, only the
 * system's name on each piece in its own "Mechanical" property set) come in, and the import report says how:
 * - in a system made from the "System Name" and "System Classification" (an older export: "System Type") their own
 *   properties carry, one system per name, its kind matched from those words;
 * - with no such properties, in the one system of what they join;
 * - joined to nothing in a system, a pipe comes in in one shared system of the catch-all kind ("Runs in no system");
 *   a duct, which no catch-all kind carries, stays linked and says why.
 * A piece that lists several systems (equipment does, joined by commas) is put in none of them. A plain group (a
 * Revit model group) is no system: a piece in one comes in as if it were in none.
 *
 * Fails before the fix: every such piece stayed linked as "the file doesn't put it in a system".
 */
import type { MepSystem, RunSegment } from "@permitzip/bim-kernel";
import { join, linkedReasons, material, plan, segment, start } from "./revit-mep-fixtures";

const systems = (p: ReturnType<typeof plan>) => p.records.filter((r): r is MepSystem => r.kind === "mep_system").map((s) => ({ name: s.name, systemKind: s.systemKind }));
const runs = (p: ReturnType<typeof plan>) => p.records.filter((r): r is RunSegment => r.kind === "run_segment");

describe("runs the file puts in no system", () => {
  it("come in in the systems their own Revit properties name, one per name, and the report says the file has none", () => {
    const t = start();
    const a = segment(t, "IFCDUCTSEGMENT", "Duct A", [0, 0, 3000], [4000, 0, 3000], { w: 400, h: 300 });
    const b = segment(t, "IFCDUCTSEGMENT", "Duct B", [0, 2000, 3000], [4000, 2000, 3000], { w: 400, h: 300 });
    const c = segment(t, "IFCDUCTSEGMENT", "Duct C", [0, 4000, 3000], [4000, 4000, 3000], { r: 150 });
    t.pset("Mechanical", [a.id, b.id], { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1", "System Type": "Duct System: Supply Air" });
    // An older export: no classification, the classification in "System Type".
    t.pset("PSet_Revit_Mechanical", [c.id], { "System Type": "Exhaust Air", "System Name": "Unit A Exhaust" });
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(systems(p)).toEqual([{ name: "Mechanical Supply Air 1", systemKind: "supply_air" }, { name: "Unit A Exhaust", systemKind: "exhaust_air" }]);
    const [ra, rb, rc] = runs(p);
    expect(ra?.systemId).toBe(rb?.systemId);
    expect(rc?.systemId).not.toBe(ra?.systemId);
    expect(p.report.notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/^System "Mechanical Supply Air 1": the file has no system object for it, so it was made from the system name/),
      expect.stringMatching(/^System "Unit A Exhaust": the file has no system object for it/),
    ]));
    // A made-up system is nothing the file had to lose: no "weren't brought in" note for it.
    expect(p.report.notes.filter((n) => /brought in \(/.test(n))).toEqual([]);
  });

  it("a run whose properties name no system comes in in the one system of what it joins", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Pipe A", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
    const b = segment(t, "IFCPIPESEGMENT", "Pipe B", [3000, 0, 3000], [6000, 0, 3000], { r: 24.13 });
    join(t, a.ports[1]!, b.ports[0]!);
    t.pset("Mechanical", [a.id], { "System Classification": "Sanitary", "System Name": "Sanitary 1" });
    t.pset("Mechanical", [b.id], { "System Classification": "Undefined" });
    material(t, "PVC", [a.id, b.id]);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(systems(p)).toEqual([{ name: "Sanitary 1", systemKind: "sanitary" }]);
    expect(new Set(runs(p).map((r) => r.systemId)).size).toBe(1);
    expect(p.report.notes).toContain('Runs the file puts in no system came in in "Sanitary 1", the one system of what they join; check them');
  });

  it.each<Readonly<Record<string, string>>>([
    { "System Name": "Sanitary 1,Cold 1", "System Classification": "Sanitary" },
    { "System Name": "Cold 1,Sanitary 1" },
    { "System Name": "Sanitary 1", "System Classification": "Sanitary,Domestic Cold Water" },
    { "System Type": "Piping System: Sanitary,Domestic Cold Water" },
  ])("does not assign a multi-system pipe to its neighbour from %j", (properties) => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Pipe A", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
    const b = segment(t, "IFCPIPESEGMENT", "Pipe B", [3000, 0, 3000], [6000, 0, 3000], { r: 24.13 });
    join(t, a.ports[1]!, b.ports[0]!);
    material(t, "PVC", [a.id, b.id]);
    t.pset("Mechanical", [a.id], properties);
    t.pset("Mechanical", [b.id], { "System Classification": "Sanitary", "System Name": "Sanitary 1" });
    const p = plan(t);
    expect(runs(p).map((r) => r.start.x)).toEqual([3000]);
    expect(systems(p)).toEqual([{ name: "Sanitary 1", systemKind: "sanitary" }]);
    expect(linkedReasons(p)).toEqual(["its system properties disagree"]);
    expect(p.report.notes.join(" ")).not.toContain("the one system of what they join");
  });

  it("one explicit IFC assignment resolves a list and supplies the genuinely unassigned neighbour", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Pipe A", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
    const b = segment(t, "IFCPIPESEGMENT", "Pipe B", [3000, 0, 3000], [6000, 0, 3000], { r: 24.13 });
    join(t, a.ports[1]!, b.ports[0]!);
    material(t, "PVC", [a.id, b.id]);
    t.pset("Mechanical", [a.id], { "System Name": "Cold 1,Sanitary 1" });
    const system = t.add("IFCSYSTEM", `${t.guid()},$,'Sanitary 1',$,$`);
    t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(#${a.id}),$,#${system}`);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(systems(p)).toEqual([{ name: "Sanitary 1", systemKind: "sanitary" }]);
    expect(runs(p)).toHaveLength(2);
    expect(new Set(runs(p).map((r) => r.systemId)).size).toBe(1);
  });

  it.each([true, false])("keeps both a multi-system run and its unassigned neighbour linked (reverse %s)", (reverse) => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Pipe A", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
    const b = segment(t, "IFCPIPESEGMENT", "Pipe B", [3000, 0, 3000], [6000, 0, 3000], { r: 24.13 });
    join(t, a.ports[1]!, b.ports[0]!);
    material(t, "PVC", [a.id, b.id]);
    const names = ["Sanitary 1", "Sanitary 2"];
    for (const name of reverse ? names.reverse() : names) {
      const system = t.add("IFCSYSTEM", `${t.guid()},$,'${name}',$,$`);
      t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(#${a.id}),$,#${system}`);
    }
    const p = plan(t);
    expect(linkedReasons(p).sort()).toEqual([
      "the file assigns it to more than one system",
      "the file doesn't put it in a system, and what it joins is in more than one",
    ]);
    expect(runs(p)).toEqual([]);
    expect(systems(p)).toEqual([]);
  });

  it.each([false, true])("does not infer a system from contradictory Revit properties (reverse %s)", (reverse) => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Pipe A", [0, 0, 3000], [3000, 0, 3000], { r: 6.35 });
    const b = segment(t, "IFCPIPESEGMENT", "Pipe B", [3000, 0, 3000], [6000, 0, 3000], { r: 6.35 });
    join(t, a.ports[1]!, b.ports[0]!);
    material(t, "Copper", [a.id, b.id]);
    const sets = [["Mechanical", "Cold"], ["PSet_Revit_Mechanical", "Hot"]] as const;
    for (const [set, word] of reverse ? [...sets].reverse() : sets) {
      t.pset(set, [a.id], { "System Classification": `Domestic ${word} Water`, "System Name": `${word} 1` });
    }
    const p = plan(t);
    expect(runs(p)).toEqual([]);
    expect(linkedReasons(p).sort()).toEqual(["its system properties disagree", "what it joins has conflicting system properties"]);
  });

  it("accepts matching service properties under both set names", () => {
    const t = start();
    const a = segment(t, "IFCDUCTSEGMENT", "Duct A", [0, 0, 3000], [4000, 0, 3000], { w: 400, h: 300 });
    for (const set of ["Mechanical", "PSet_Revit_Mechanical"]) {
      t.pset(set, [a.id], { "System Classification": "Supply Air", "System Name": "Supply 1" });
    }
    expect(systems(plan(t))).toEqual([{ name: "Supply 1", systemKind: "supply_air" }]);
  });

  it("a pipe joined to nothing in a system comes in in one catch-all system; a duct stays linked and says why", () => {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "Pipe A", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
    const b = segment(t, "IFCPIPESEGMENT", "Pipe B", [0, 2000, 3000], [3000, 2000, 3000], { r: 24.13 });
    material(t, "PVC", [a.id, b.id]);
    segment(t, "IFCDUCTSEGMENT", "No system", [0, 6000, 3000], [3000, 6000, 3000], { r: 150 });
    const d = segment(t, "IFCDUCTSEGMENT", "Duct", [0, 4000, 3000], [3000, 4000, 3000], { r: 150 });
    // Equipment lists every system it is in: no one system to put it in.
    t.pset("Mechanical", [d.id], { "System Classification": "Supply Air,Return Air", "System Name": "Supply 1,Return 1" });
    const p = plan(t);
    expect(systems(p)).toEqual([{ name: "Runs in no system", systemKind: "other" }]);
    expect(runs(p)).toHaveLength(2);
    expect(linkedReasons(p).sort()).toEqual(["its system properties disagree", "the file doesn't put it in a system, and nothing it joins is in one"]);
    expect(p.report.notes).toContain('Runs the file puts in no system, joined to nothing in one, came in in one system, "Runs in no system", of kind Other; put them in their own systems');
  });

  it("a piece in a plain group (a Revit model group) still comes in in the system its own properties name", () => {
    const t = start();
    const a = segment(t, "IFCDUCTSEGMENT", "Duct A", [0, 0, 3000], [4000, 0, 3000], { w: 400, h: 300 });
    t.pset("Mechanical", [a.id], { "System Classification": "Supply Air", "System Name": "Mechanical Supply Air 1" });
    const group = t.add("IFCGROUP", `${t.guid()},$,'Model Group:Toilet core',$,$`);
    t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(#${a.id}),$,#${group}`);
    const p = plan(t);
    expect(linkedReasons(p)).toEqual([]);
    expect(systems(p)).toEqual([{ name: "Mechanical Supply Air 1", systemKind: "supply_air" }]);
  });
});
