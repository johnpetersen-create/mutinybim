/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, ROUTING_PROFILE_FEATURE, asRevision, executeCommand, fittingBody, landImport, reviewRouteSelection, straightPiece,
  effectiveSnapHeadings, isLegalTurnAngle, legalRunAngles,
  withUpgradePolicy, type Command, type ModelState, type RunFitting, type RunPoint, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readStep, danglingReferences, entityCounts } from "../src";

type Route = Extract<Command, { type: "route_run" }>;
function command(family: "tray" | "busway" | "supply" | "return"): Route {
  const y = { tray: 1000, busway: 6000, supply: 11000, return: 16000 }[family];
  const kinds = { tray: "electrical.data_tray", busway: "electrical.busway_path", supply: "chilled_water_supply", return: "chilled_water_return" };
  return {
    type: "route_run", idPrefix: family, levelId: "L1", domain: family === "tray" || family === "busway" ? "profile" : "pipe",
    size: family === "tray" ? { shape: "rect", width: 450, height: 100, openWallMm: 2 }
      : family === "busway" ? { shape: "rect", width: 200, height: 120 } : { shape: "pipe", material: "steel", nominalMm: 50.8, spec: "sch40" },
    system: { id: `sys-${family}`, kind: kinds[family], name: `Synthetic ${family}` },
    elevationMm: 3000, points: [{ x: 0, y }, { x: 6000, y }, { x: 6000, y: y + 3200 }],
  };
}
const setup: ModelState = { modelId: "synthetic-data-hall", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const project = { id: "synthetic-data-hall", name: "Synthetic data hall" };
const timeStamp = "2026-01-01T00:00:00Z";
const sourceInfo = { sourceId: "profile-source", label: "Synthetic profile IFC4.3", disciplines: ["electrical", "plumbing", "mechanical"] } as const;
const sourcePlan = (text: string) => importIfc(text, { model: setup, referenceId: "data-hall-source", sourceKey: "profile-source", ...sourceInfo });
const level = { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as const;
function checked(model: ModelState, cmd: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}
const drawing = () => (["tray", "busway", "supply", "return"] as const).reduce((model, name) => checked(model, command(name)), checked(setup, level));
const review = (family: string) => ({ system: `sys-${family}`, members: [`${family}-s1`, `${family}-s2`, `${family}-f1`],
  expectedOpen: [{ elementId: `${family}-s1`, port: "start" }, { elementId: `${family}-s2`, port: "end" }] });

it("routes four distinct native systems, checks continuity and dimensions, and refuses false positive coverage", () => {
  const model = drawing();
  for (const kind of ["tray", "busway", "supply", "return"]) {
    const result = reviewRouteSelection(model, review(kind));
    expect(result.standing).toBe("continuous_selection");
    expect(result.components).toHaveLength(1);
    expect(result.issues).toEqual([]);
    expect(result.intentionalOpen).toHaveLength(2);
    expect(result.members.find((member) => member.id === `${kind}-s1`)).toMatchObject({
      axisLength: { kind: "length", unit: "m", value: 6 },
    });
  }
  const tray = reviewRouteSelection(model, review("tray"));
  expect(tray.system).toMatchObject({ kind: "electrical.data_tray", domain: "profile", discipline: "electrical" });
  expect(tray.members.find(({ id }) => id === "tray-s1")).toMatchObject({ size: { width: { value: 0.45 }, height: { value: 0.1 }, openWall: { value: 0.002 } } });
  expect(tray.members.find(({ id }) => id === "tray-f1")).toMatchObject({ family: "profile.data_tray.bend", turnDegrees: 90 });
  expect(reviewRouteSelection(model, review("busway")).members.find(({ id }) => id === "busway-f1")).toMatchObject({ family: "profile.busway.bend" });
  expect(reviewRouteSelection(model, review("supply")).members.find(({ id }) => id === "supply-s1")).toMatchObject({
    size: { nominal: { value: 0.0508 }, material: "steel", spec: "sch40" },
  });
  expect(fittingBody(model.elements, model.elements["tray-f1"] as RunFitting).tubes).toHaveLength(3);
  expect(fittingBody(model.elements, model.elements["busway-f1"] as RunFitting).tubes).toHaveLength(1);
  const excluded = reviewRouteSelection(model, { ...review("tray"), members: ["tray-s1", "tray-s2", "busway-f1", "missing"] });
  expect(excluded.standing).toBe("incomplete");
  expect(excluded.components).toHaveLength(2);
  expect(excluded.outside).toHaveLength(2);
  expect(excluded.excluded).toEqual([{ id: "busway-f1", reason: "different_system" }, { id: "missing", reason: "missing" }]);
  expect(reviewRouteSelection(model, { ...review("supply"), expectedOpen: [] })).toMatchObject({ standing: "incomplete", unexpectedOpen: review("supply").expectedOpen });
  const member = model.elements["tray-s1"] as RunSegment;
  const lostBackLink = { ...model, elements: { ...model.elements, "tray-s1": { ...member, links: {} } } };
  expect(reviewRouteSelection(lostBackLink, review("tray"))).toMatchObject({ standing: "incomplete",
    unexpectedOpen: [{ elementId: "tray-s1", port: "end" }], issues: [expect.objectContaining({ code: "disconnected" })] });
  const continuation = checked(model, { ...command("tray"), idPrefix: "continuation", from: { kind: "run_end", elementId: "tray-s2", port: "end" },
    points: [{ x: 6000, y: 6800 }] });
  expect(reviewRouteSelection(continuation, { ...review("tray"), members: [...review("tray").members, "continuation-s1"],
    expectedOpen: [{ elementId: "tray-s1", port: "start" }, { elementId: "continuation-s1", port: "end" }] })
    .standing).toBe("continuous_selection");
});

it("won't hide constraints or carry a new profile through an older protocol", () => {
  const model = checked(setup, level), tray = command("tray");
  const run = (input: Route, supports = true) => withUpgradePolicy((feature) => supports || feature !== ROUTING_PROFILE_FEATURE, () => executeCommand(model, input));
  expect(run(tray, false)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/server does not store/) } });
  expect(run({ ...tray, size: { shape: "rect", width: 450, height: 100 } })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/needs a wall thickness/) } });
  expect(run({ ...tray, points: [{ x: 1000, y: 1000 }, { x: 6000, y: 1000 }, { x: 9000, y: 4000 }] })).toMatchObject({ ok: false });
  const legal = legalRunAngles({ domain: "profile" });
  expect(isLegalTurnAngle(legal, 45)).toBe(false);
  expect(isLegalTurnAngle(legal, 90)).toBe(true);
  expect(effectiveSnapHeadings(legal, "free")).toBeNull();
  expect(run({ ...tray, points: [{ x: 1000, y: 1000 }, { x: 6000, y: 3500 }, { x: 4500, y: 6500 }] })).toMatchObject({ ok: true });
  expect(run({ ...tray, points: [{ x: 1000, y: 1000 }, { x: 6000, y: 1000, elevationMm: 6000 }] })).toMatchObject({ ok: false });
  expect(run({ ...tray, capEnd: true })).toMatchObject({ ok: false });
  expect(run({ ...tray, system: { ...tray.system, kind: "electrical.busway_path" } })).toMatchObject({ ok: false });
  expect(Object.keys(model.elements)).toEqual(["L1"]);
});

it("writes real IFC4.3 carrier and busbar occurrences, pipe material, systems and port links", () => {
  const model = drawing();
  const out = exportIfc({ model, project: { id: "synthetic-data-hall", name: "Synthetic data hall" }, timeStamp: "2026-01-01T00:00:00Z" });
  const file = readStep(out.text), counts = entityCounts(file);
  expect(file.schemas).toEqual(["IFC4X3_ADD2"]);
  expect(danglingReferences(file)).toEqual([]);
  expect(counts).toMatchObject({ IFCCABLECARRIERSEGMENT: 2, IFCCABLECARRIERFITTING: 1, IFCCABLESEGMENT: 2, IFCCABLEFITTING: 1,
    IFCPIPESEGMENT: 4, IFCPIPEFITTING: 2, IFCDISTRIBUTIONSYSTEM: 4, IFCRELCONNECTSPORTS: 8,
    IFCRELASSOCIATESMATERIAL: 1 });
  expect(out.text).toMatch(/IFCCABLECARRIERSEGMENT.*\.CABLETRAYSEGMENT\./);
  expect(out.text).toMatch(/IFCCABLESEGMENT.*\.BUSBARSEGMENT\./);
  expect(out.text).toContain("'openWallMm'");
  expect(out.text).toContain("'NominalDiameter'");
  expect(out.text).toMatch(/IFCDISTRIBUTIONSYSTEM.*\.CHILLEDWATER\./);
  expect(out.text).toMatch(/IFCDISTRIBUTIONPORT.*\.CABLECARRIER\..*\.DATA\./);
  expect(out.text).toMatch(/IFCDISTRIBUTIONPORT.*\.CABLE\..*\.ELECTRICAL\./);
});

it("round-trips IFC4.3 profile axes, trimmed faces, sources, exact sizes, and open boundaries", () => {
  const model = drawing();
  const out = exportIfc({ model, project, timeStamp });
  const plan = sourcePlan(out.text);
  const landed = withUpgradePolicy(() => true, () => landImport(setup, plan.records));
  expect(landed.dropped).toEqual([]);
  const originalId = (id: string) => out.report.globalIds[id]!;
  const twin = (id: string) => Object.values(landed.model.elements).find((row) =>
    "provenance" in row && row.provenance?.ifcGlobalId === originalId(id));
  for (const family of ["tray", "busway"]) {
    const required = review(family);
    const system = twin(required.system);
    expect(system).toMatchObject({ kind: "mep_system", domain: "profile", systemKind: family === "tray" ? "electrical.data_tray" : "electrical.busway_path" });
    const [a, b, fitting] = required.members.map(twin);
    for (const [i, record] of [a, b].entries()) {
      const expected = model.elements[required.members[i]!] as RunSegment;
      expect(record).toMatchObject({ kind: "run_segment", domain: "profile", start: expected.start, end: expected.end, size: expected.size });
    }
    const original = model.elements[required.members[2]!] as RunFitting;
    expect(fitting).toMatchObject({ kind: "run_fitting", domain: "profile", family: original.family, position: original.position, angleDeg: 90 });
    if (!system || !a || !b || !fitting) throw new Error("Missing required profile records");
    const report = reviewRouteSelection(landed.model, { system: system.id, members: [a.id, b.id, fitting.id],
      expectedOpen: [{ elementId: a.id, port: "start" }, { elementId: b.id, port: "end" }] });
    expect(report.standing).toBe("continuous_selection");
    expect(report.issues).toEqual([]);
  }
  const reexport = exportIfc({ model: landed.model, project, timeStamp });
  expect(entityCounts(readStep(reexport.text))).toMatchObject({
    IFCCABLECARRIERSEGMENT: 2, IFCCABLECARRIERFITTING: 1, IFCCABLESEGMENT: 2, IFCCABLEFITTING: 1, IFCRELCONNECTSPORTS: 8,
  });
});

it("retains a rotated bend and same-section continuation, not a component with contradictory wall metadata", () => {
  const tray = command("tray");
  const original = checked(checked(setup, level), { ...tray, points: [{ x: 1000, y: 1000 }, { x: 6000, y: 3500 }, { x: 4500, y: 6500 }] });
  const extended = checked(original, { ...tray, idPrefix: "continuation", from: { kind: "run_end", elementId: "tray-s2", port: "end" },
    points: [{ x: 3500, y: 8500 }] });
  const independent = checked(extended, { ...tray, idPrefix: "separate", points: [{ x: 14000, y: 1000 }, { x: 15000, y: 1000 }] });
  const out = exportIfc({ model: independent, project, timeStamp });
  const originalMembers = [...review("tray").members, "continuation-s1"];
  const plan = sourcePlan(out.text);
  expect(plan.report.stayLinked).toBe(0);
  const landed = withUpgradePolicy(() => true, () => landImport(setup, plan.records));
  expect(landed.dropped).toEqual([]);
  const twin = (id: string) => Object.values(landed.model.elements).find((row) => "provenance" in row && row.provenance?.ifcGlobalId === out.report.globalIds[id])!.id;
  const result = reviewRouteSelection(landed.model, { system: twin("sys-tray"), members: originalMembers.map(twin),
    expectedOpen: [{ elementId: twin("tray-s1"), port: "start" }, { elementId: twin("continuation-s1"), port: "end" }] });
  expect(result).toMatchObject({ standing: "continuous_selection", issues: [] });
  const contradictory = out.text.replace(/('openWallMm',\$,IFCPOSITIVELENGTHMEASURE\()2\.(\),\$)/, (_match, before: string, after: string) => `${before}7.${after}`);
  expect(contradictory).toContain("'openWallMm',$,IFCPOSITIVELENGTHMEASURE(7.),$");
  const quarantined = sourcePlan(contradictory);
  expect(quarantined.report.stayLinked).toBe(4);
  expect(quarantined.records.filter((row) => row.kind === "run_segment").map((row) => row.provenance?.ifcGlobalId)).toEqual([out.report.globalIds["separate-s1"]]);
});

it("does not infer an editable profile from semantic classes and a generic distribution group alone", () => {
  const original = exportIfc({ model: drawing(), project, timeStamp }).text;
  const ambiguous = original.replace("IFCLABEL('electrical.data_tray')", "IFCLABEL('data')");
  expect(ambiguous).not.toBe(original);
  const plan = sourcePlan(ambiguous);
  expect(plan.report.stayLinked).toBe(3);
  expect(plan.records.filter((row) => row.kind === "mep_system").map((row) => row.systemKind).sort())
    .toEqual(["chilled_water_return", "chilled_water_supply", "electrical.busway_path"]);
});


it("restores every real Showcase tray and busway path with its native cutback faces and reciprocal joins", () => {
  const model = createShowcaseDemoModel("native-profile-showcase-receipt");
  const file = exportIfc({ model, project, timeStamp });
  const plan = sourcePlan(file.text);
  const profiles = plan.records.filter((row) => (row.kind === "mep_system" || row.kind === "run_segment" || row.kind === "run_fitting") && row.domain === "profile");
  const needed = new Set(profiles.flatMap((row) => row.kind === "run_segment" || row.kind === "run_fitting" ? [row.levelId] : []));
  const target = [...plan.records.filter((row) => row.kind === "level" && needed.has(row.id)), ...profiles];
  const landed = withUpgradePolicy(() => true, () => landImport(setup, target));
  expect(landed.dropped).toEqual([]);
  const guid = (id: string) => file.report.globalIds[id]!;
  const twin = (id: string) => Object.values(landed.model.elements).find((row) => "provenance" in row && row.provenance?.ifcGlobalId === guid(id));
  const records = Object.values(model.elements).filter((row) => (row.kind === "run_segment" || row.kind === "run_fitting") && row.domain === "profile");
  const totals: Record<string, number> = {};
  const samePoint = (actual: RunPoint | undefined, expected: RunPoint) => {
    expect(actual).toBeDefined();
    for (const axis of ["x", "y", "z"] as const) expect(actual?.[axis]).toBeCloseTo(expected[axis], 6);
  };
  for (const before of records) {
    if (before.kind !== "run_segment" && before.kind !== "run_fitting") throw new Error("Not a profile");
    const originalSystem = model.elements[before.systemId];
    if (originalSystem?.kind !== "mep_system") throw new Error("Missing original system");
    const countKey = originalSystem.systemKind + "/" + before.kind;
    totals[countKey] = (totals[countKey] ?? 0) + 1;
    const after = twin(before.id);
    expect([before.id, after?.kind]).toEqual([before.id, before.kind]);
    expect(after).toMatchObject({ domain: "profile", systemId: twin(originalSystem.id)?.id });
    expect(twin(originalSystem.id)).toMatchObject({ domain: "profile", systemKind: originalSystem.systemKind, name: originalSystem.name });
    if (before.kind === "run_segment" && after?.kind === "run_segment") {
      expect(after).toMatchObject({ size: before.size });
      samePoint(after.start, before.start);
      samePoint(after.end, before.end);
      const oldFace = straightPiece(model.elements, before), newFace = straightPiece(landed.model.elements, after);
      for (const end of ["start", "end"] as const) {
        samePoint(newFace[end], oldFace[end]);
        const oldLink = before.links[end];
        expect(after.links[end]).toEqual(oldLink ? { elementId: twin(oldLink.elementId)?.id, port: oldLink.port } : undefined);
      }
    } else if (before.kind === "run_fitting" && after?.kind === "run_fitting") {
      expect(after).toMatchObject({ family: before.family, angleDeg: before.angleDeg });
      samePoint(after.position, before.position);
      const oldBody = fittingBody(model.elements, before), newBody = fittingBody(landed.model.elements, after);
      for (const port of before.ports) {
        const repaired = after.ports.find(({ id }) => id === port.id);
        expect(repaired).toMatchObject({ size: port.size, link: { elementId: twin(port.link!.elementId)?.id, port: port.link!.port } });
        samePoint(newBody.faces[port.id]?.center, oldBody.faces[port.id]!.center);
        samePoint(newBody.faces[port.id]?.normal, oldBody.faces[port.id]!.normal);
      }
    }
  }
  // G-960 adds two straight pieces and one bend per service to the original campus.
  expect(records.filter((r) => r.id.startsWith("g960-")).map((r) => r.id).sort()).toEqual([
    "g960-busway-f1", "g960-busway-s1", "g960-busway-s2", "g960-tray-f1", "g960-tray-s1", "g960-tray-s2",
  ]);
  // M-155 follows the chosen detour past the comparison wall.
  expect(records.filter((r) => r.id.startsWith("m155-busway-")).map((r) => r.id).sort()).toEqual([
    "m155-busway-f1", "m155-busway-f2", "m155-busway-f3", "m155-busway-f4",
    "m155-busway-s1", "m155-busway-s2", "m155-busway-s3", "m155-busway-s4", "m155-busway-s5",
  ]);
  expect(totals).toEqual({
    "electrical.data_tray/run_segment": 14, "electrical.data_tray/run_fitting": 4,
    "electrical.busway_path/run_segment": 65, "electrical.busway_path/run_fitting": 46,
  });
  // Each join between two profile pieces is one port connection, counted once from each side.
  const linkedEnds = records.reduce((n, row) => n + (row.kind === "run_segment" ? Object.values(row.links).filter(Boolean).length
    : row.kind === "run_fitting" ? row.ports.filter((port) => port.link).length : 0), 0);
  const reexport = exportIfc({ model: landed.model, project, timeStamp });
  if (process.env.IFC_PROFILE_PROOF_DIR) {
    writeFileSync(path.join(process.env.IFC_PROFILE_PROOF_DIR, "showcase-native.ifc"), file.text);
    writeFileSync(path.join(process.env.IFC_PROFILE_PROOF_DIR, "showcase-landed-profiles.ifc"), reexport.text);
  }
  expect(entityCounts(readStep(reexport.text))).toMatchObject({
    IFCCABLECARRIERSEGMENT: totals["electrical.data_tray/run_segment"],
    IFCCABLECARRIERFITTING: totals["electrical.data_tray/run_fitting"],
    IFCCABLESEGMENT: totals["electrical.busway_path/run_segment"],
    IFCCABLEFITTING: totals["electrical.busway_path/run_fitting"],
    IFCRELCONNECTSPORTS: linkedEnds / 2,
  });
}, 90_000);


it("does not promote a conductor or infer its connected busway component as an enclosed profile", () => {
  const out = exportIfc({ model: drawing(), project, timeStamp });
  const guid = out.report.globalIds["busway-s1"]!;
  const selected = out.text.split("\n").find((line) => line.includes("IFCCABLESEGMENT('" + guid + "'"));
  if (!selected?.includes(".BUSBARSEGMENT.")) throw new Error("Missing native IFC busbar subtype");
  const source = out.text.replace(selected, selected.replace(".BUSBARSEGMENT.", ".CONDUCTORSEGMENT."));
  const plan = sourcePlan(source);
  const family = ["busway-s1", "busway-s2", "busway-f1"].map((id) => out.report.globalIds[id]);
  expect(plan.records.some((row) => "provenance" in row && family.some((id) => id === row.provenance?.ifcGlobalId))).toBe(false);
  expect(plan.records.some((row) => row.kind === "mep_system" && row.systemKind === "electrical.data_tray")).toBe(true);
});
