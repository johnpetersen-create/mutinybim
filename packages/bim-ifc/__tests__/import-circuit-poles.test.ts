/**
 * @jest-environment node
 *
 * Circuits to loads that take more than one breaker pole come back from the file. The export writes a connector's
 * poles as the line conductors of its port (`Pset_DistributionPortTypeCable.ConductorFunction`: PHASE_L1, PHASE_L2,
 * PHASE_L3) and the import counts them back. Without them a 2-pole 208 V receptacle or a 3-phase 480 V water heater came back as a
 * 1-pole load, `create_service_link` refused it ("needs 208 V, 1 pole"), and Showcase lost three circuits on a round
 * trip. A file without that property (an older export, another tool's) imports as before.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asRevision, landImport, listDisciplines, withUpgradePolicy, type ModelState, type PartTypeElement, type ServiceLink } from "@permitzip/bim-kernel";
import { exportIfc, importIfc } from "../src";

/** The GlobalId a record came in from, if it has one. */
const gidOf = (e: unknown): string | undefined => (e as { readonly provenance?: { readonly ifcGlobalId?: string } } | undefined)?.provenance?.ifcGlobalId;

const PROJECT = { id: "8e4b2d17-3c6a-4f95-b0d1-5a7e9c2f4b31", name: "Circuit poles round trip" };
// Identical refusal reasons are grouped by the report, for example two
// rack PDUs that need a three-pole circuit on the same tap box.
const circuitNotes = (notes: readonly string[]) => notes.filter(n => /^\d+ (?:circuit or feeder wasn't|circuits and feeders weren't) brought in/.test(n));
/** Showcase circuits whose loads take 2 or 3 poles: a 208 V receptacle group, a 480 V water heater, a 480 V rooftop unit and a dual-rated air handler. */
const MULTI_POLE = ["ckt-lp-240v", "ckt-hp-wh", "ckt-disc-rtu1", "ckt-lpu1-ah"] as const;

describe("a connector's poles round-trip through IFC", () => {
  let model: ModelState;
  let text: string;
  let globalIds: Readonly<Record<string, string>>;

  beforeAll(() => {
    model = createShowcaseDemoModel("showcase");
    const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-10T00:00:00Z" });
    text = out.text;
    globalIds = out.report.globalIds;
  });

  const readBack = (file: string) =>
    withUpgradePolicy(
      () => true,
      () => {
        const empty: ModelState = { modelId: "rt", revision: asRevision(0), elements: {}, connections: [], settings: model.settings };
        const plan = importIfc(file, { model: empty, referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: listDisciplines().map((d) => d.id) });
        return { plan, landed: landImport(empty, plan.records) };
      },
    );

  const linkByGlobalId = (els: Iterable<unknown>, gid: string | undefined): ServiceLink | undefined =>
    [...els].find((e): e is ServiceLink => (e as ServiceLink).kind === "service_link" && (e as ServiceLink).provenance?.ifcGlobalId === gid);

  it("writes each electrical port's poles as its line conductors, in the standard cable port set", () => {
    expect(text).toContain("IFCPROPERTYENUMERATEDVALUE('ConductorFunction',$,(IFCLABEL('PHASE_L1')),$)");
    expect(text).toContain("IFCPROPERTYENUMERATEDVALUE('ConductorFunction',$,(IFCLABEL('PHASE_L1'),IFCLABEL('PHASE_L2')),$)");
    expect(text).toContain("IFCPROPERTYENUMERATEDVALUE('ConductorFunction',$,(IFCLABEL('PHASE_L1'),IFCLABEL('PHASE_L2'),IFCLABEL('PHASE_L3')),$)");
  });

  it("brings back the circuits to 2- and 3-pole loads, with their source, positions and members", () => {
    const { plan, landed } = readBack(text);
    expect(circuitNotes(plan.report.notes)).toEqual([]);
    expect(landed.dropped).toEqual([]);
    const els = landed.model.elements;
    const sourceLinks = Object.values(model.elements).filter(e => e.kind === "service_link");
    const importedLinks = new Set(Object.values(els).filter(e => e.kind === "service_link").map(gidOf));
    expect(importedLinks).toEqual(new Set(sourceLinks.map(e => globalIds[e.id])));
    for (const id of MULTI_POLE) {
      const before = model.elements[id] as ServiceLink;
      const after = linkByGlobalId(Object.values(els), globalIds[id]);
      expect(after).toBeDefined();
      if (!after) continue;
      expect(gidOf(els[after.source.elementId])).toBe(globalIds[before.source.elementId]);
      // A link with no positions writes none, and the command picks them on the way in (the RTU's disconnect): only stated ones are held.
      if (before.source.positions.length > 0) expect(after.source.positions).toEqual(before.source.positions);
      expect(after.members.map((m) => [gidOf(els[m.elementId]), m.connector]).sort()).toEqual(before.members.map((m) => [globalIds[m.elementId], m.connector]).sort());
    }
    // AH-U1 can run on the supply's 208 V even though its highest nameplate rating is 230 V.
    const unit = els[linkByGlobalId(Object.values(els), globalIds["ckt-lpu1-ah"])?.members[0]?.elementId ?? ""];
    const airHandler = unit?.kind === "part" ? (els[unit.typeId] as PartTypeElement | undefined) : undefined;
    expect(airHandler?.definition.connectors.find(c => c.domain === "electrical")).toMatchObject({ poles: 2, voltage: 230, values: { "electrical.rated_voltages": "208/230" } });
    // The 208 V receptacle's power connector comes back as the 2 poles it takes.
    const rec = els[linkByGlobalId(Object.values(els), globalIds["ckt-lp-240v"])?.members[0]?.elementId ?? ""];
    const type = rec?.kind === "part" ? (els[rec.typeId] as PartTypeElement | undefined) : undefined;
    expect(type?.definition.connectors.find((c) => c.domain === "electrical")?.poles).toBe(2);
  });

  it("imports a file without the property as before: those circuits stay out with the command's reason, nothing else changes", () => {
    const older = text.replace(/IFCPROPERTYENUMERATEDVALUE\('ConductorFunction'/g, "IFCPROPERTYENUMERATEDVALUE('OtherFunction'");
    const { plan, landed } = readBack(older);
    expect(landed.dropped).toEqual([]);
    const els = Object.values(landed.model.elements);
    const refused = circuitNotes(plan.report.notes);
    for (const id of MULTI_POLE) {
      expect(linkByGlobalId(els, globalIds[id])).toBeUndefined();
      expect(refused.some((n) => n.includes(`(${(model.elements[id] as ServiceLink).description})`) && n.includes(", 1 pole;"))).toBe(true);
    }
    const total = Object.values(model.elements).filter((e) => e.kind === "service_link").length;
    const count = refused.reduce((n, note) => n + Number.parseInt(note, 10), 0);
    for (const note of refused) expect(note).toContain(", 1 pole;");
    expect(els.filter((e) => e.kind === "service_link")).toHaveLength(total - count);
  });
});
