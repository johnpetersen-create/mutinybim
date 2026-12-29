/**
 * @jest-environment node
 *
 * What a pipe or duct carries (`flow`) is the sum of the loads beyond it, so it changes when something else is edited.
 * The mark an import leaves on a run doesn't count it: the run keeps its file's quantities, and counts as untouched. A
 * run that was really edited stays edited. Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { importFingerprint, keptQuantitiesHold, keptSetsCurrent, keptSetsFingerprint, type BimElement, type Command, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { defineScript, ifc, runScript, sliceModel } from "@permitzip/bim-script";
import { IfcBaseRefusal, exportIfc, exportIfcOntoBase } from "../src";
import { bytesOfText } from "../src/step-patch";
import { hostModel } from "./i9-fixtures";
import { importInto, run } from "./record-fixtures";
import { join, segment, start } from "./revit-mep-fixtures";

beforeAll(() => installFirstPartyAddOns());

/**
 * Two ducts of one system, each with a quantity set; `served`: with a diffuser that takes 0.1 m3/s on the end of the
 * first; `plain`: with no property or quantity set on either, so that the import leaves no mark on them.
 */
const file = ({ served = false, plain = false } = {}): string => {
  const t = start();
  const ducts = [0, 9000].map((y, i) => segment(t, "IFCDUCTSEGMENT", `Duct ${i + 1}`, [0, y, 3000], [3000, y, 3000], { r: 150 }));
  if (plain) t.assign(t.system("Supply 1", "AIRCONDITIONING"), ducts.map((d) => d.id));
  else t.pset("Mechanical", ducts.map((d) => d.id), { "System Classification": "Supply Air", "System Name": "Supply 1" });
  if (!plain) ducts.forEach((d, i) => {
    const reach = t.add("IFCQUANTITYLENGTH", "'Reach',$,$,3000.,$");
    const speed = t.add("IFCQUANTITYNUMBER", "'VelocityMetresPerSecond',$,$,4.5,$");
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${d.id}),#${t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Survey_${i + 1}',$,$,(#${reach},#${speed})`)}`);
  });
  const end = ducts[0]?.ports[1];
  if (served && end !== undefined) {
    const at = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([3000, 0, 3000], [-1, 0, 0], [0, 1, 0]));
    const diffuser = t.product("Level 1", "IFCAIRTERMINAL", "Diffuser", [3300, 0, 2850], t.body([t.extrude(t.rect(600, 600), 300)]), ".DIFFUSER.");
    const inlet = t.add("IFCDISTRIBUTIONPORT", `${t.guid()},$,'Inlet',$,$,#${at},$,.SINK.,.DUCT.,.AIRCONDITIONING.`);
    t.add("IFCRELCONNECTSPORTTOELEMENT", `${t.guid()},$,$,$,#${inlet},#${diffuser}`);
    const rated = [t.add("IFCPROPERTYSINGLEVALUE", "'NominalWidth',$,IFCPOSITIVELENGTHMEASURE(300.),$"), t.add("IFCPROPERTYSINGLEVALUE", "'VolumetricFlowRate',$,IFCVOLUMETRICFLOWRATEMEASURE(0.1),$")];
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${inlet}),#${t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_DistributionPortTypeDuct',$,(${rated.map((id) => `#${id}`).join(",")})`)}`);
    join(t, end, inlet);
  }
  return t.text();
};
const runs = (m: ModelState): readonly RunSegment[] => Object.values(m.elements).flatMap((el) => (el.kind === "run_segment" ? [el] : [])).sort((a, b) => a.start.y - b.start.y);
const duct = (m: ModelState): RunSegment => {
  const [first] = runs(m);
  if (!first) throw new Error("no duct");
  return first;
};
const exported = (m: ModelState) => exportIfc({ model: m, project: { id: "p", name: "p" }, timeStamp: "2026-12-28T00:00:00Z" });
const written = (m: ModelState): readonly string[] => {
  const { text } = exported(m);
  return ["Survey_1", "Survey_2"].filter((set) => text.includes(`'${set}'`));
};
const BOTH = ["Survey_1", "Survey_2"];
const load = (m: ModelState): Command => ({ type: "create_load_point", points: [{ hostId: duct(m).id, port: "end", values: { cfm: 150 }, mark: "Future" }] });
const EDITS: Readonly<Record<string, (m: ModelState) => Command>> = {
  moved: (m) => ({ type: "move_elements", ids: [duct(m).id], delta: { x: 0, y: 500 } }),
  resized: (m) => ({ type: "resize_run", segmentId: duct(m).id, profile: { shape: "round", diameter: 250 } }),
};

describe("a load put on an imported duct", () => {
  it("changes what the duct carries, and neither its quantities nor that it is untouched", async () => {
    const { model } = importInto(hostModel(), file());
    expect([duct(model).flow, written(model)]).toEqual([0, BOTH]);
    const loaded = run(model, load(model));
    expect(duct(loaded)).toEqual({ ...duct(model), flow: 150, version: expect.anything(), authoredRev: expect.anything() });
    expect(written(loaded)).toEqual(BOTH);
    const { text, report } = exported(loaded);
    expect(text.match(/IFCQUANTITYNUMBER\('VelocityMetresPerSecond',\$,\$,4\.5,/g)).toHaveLength(2);
    expect(report.warnings.filter((w) => w.includes("source only"))).toEqual([expect.stringContaining(duct(loaded).id)]);
    expect(keptSetsCurrent(duct(loaded), loaded.elements)).toBe(true);

    const id = duct(loaded).id;
    const script = defineScript({ kind: "layout", reads: { ids: [id] }, parameters: {}, run: (ctx) => {
      const { quantitiesCurrent, flowWarning } = ifc.keptSets(ctx, id);
      ctx.report("current", { quantitiesCurrent, flowWarning });
    } });
    const out = await runScript(script, { slice: sliceModel(loaded, script.manifest.reads, [], []), values: {}, scriptHash: "sha256:flow" });
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    expect(out.report?.map((r) => r.value)).toEqual([{ quantitiesCurrent: true, flowWarning: expect.stringContaining("source only") }]);
  });

  it("does not guess a zero baseline for an older import and still recognises its original file", () => {
    const text = file();
    const { model } = importInto(hostModel(), text);
    const d = duct(model);
    const { ifcFlowAtImport: _old, ...provenance } = d.provenance ?? {};
    const legacy = { ...model, elements: { ...model.elements, [d.id]: { ...d, provenance } } };
    expect(exported(legacy).report.warnings).toContainEqual(expect.stringContaining("flow at import is unknown"));
    expect(exportIfcOntoBase({ model: legacy, base: bytesOfText(text) }).report.warnings).toContainEqual(expect.stringContaining("source only"));
  });

  it.each(Object.entries(EDITS))("hides no real edit: %s before or after", (_name, edit) => {
    const { model } = importInto(hostModel(), file());
    for (const order of [[edit], [edit, load], [load, edit]]) {
      const m = order.reduce((at, next) => run(at, next(at)), model);
      expect(written(m)).toEqual(["Survey_2"]);
      expect(keptQuantitiesHold(duct(m), m.elements)).toBe(false);
    }
  });

  it("keeps them over a level rename before or after, with the mark a duct without a load gets", () => {
    const { model } = importInto(hostModel(), file());
    const rename: Command = { type: "update_level", levelId: duct(model).levelId, name: "Ground floor" };
    const renamed = run(model, rename);
    for (const m of [run(model, load(model), rename), run(renamed, load(model))]) {
      expect(written(m)).toEqual(BOTH);
      expect(duct(m).provenance?.ifcSetsOf).toBe(duct(renamed).provenance?.ifcSetsOf);
    }
  });

  it.each([["with", false], ["without", true]] as const)("isn't an edit to a duct %s property sets for an export onto the original file, with or without the import's record", (_sets, plain) => {
    const text = file({ plain });
    const { model } = importInto(hostModel(), text);
    expect(runs(model).map((el) => el.provenance?.ifcSetsOf === undefined)).toEqual([plain, plain]);
    const loaded = run(model, load(model));
    expect(duct(loaded).flow).toBe(150);
    const bare: ModelState = { ...loaded, elements: Object.fromEntries(Object.entries(loaded.elements).filter(([, el]) => String(el.kind) !== "ifc_import")) };
    const stops = (m: ModelState): readonly string[] => {
      try {
        exportIfcOntoBase({ model: m, base: bytesOfText(text) });
      } catch (err) {
        if (err instanceof IfcBaseRefusal) return err.objects.map((o) => o.object);
        throw err;
      }
      return [];
    };
    // The load itself isn't in the file, and the duct it is on isn't to blame.
    for (const m of [loaded, bare]) expect(stops(m)).toEqual([expect.stringContaining("Future")]);
    const resized = EDITS.resized?.(loaded);
    if (!resized) throw new Error("no edit");
    expect(stops(run(loaded, resized)).join()).toContain("Duct 1");
  });
});

describe("marks and records made before flows were left out", () => {
  const base = { id: "imp.v1.duct", kind: "run_segment", domain: "duct", systemId: "s", levelId: "L1", start: { x: 0, y: 0, z: 3000 }, end: { x: 3000, y: 0, z: 3000 }, size: { shape: "round", diameter: 300 }, links: {}, branches: [] };
  const record = (flow: number, more: object = {}): BimElement => ({ ...base, flow, ...more }) as unknown as BimElement;
  /** What the version before gave this record, as text: an import always gave a run a flow of 0. */
  const BEFORE = "u4rg38.r1pq8n";
  const RECORDED = "fred0u.1q4a5ed";

  it("fit, whatever the run carries now, and an older version reads a new mark as its own", () => {
    for (const flow of [0, 150]) expect(keptSetsFingerprint(record(flow))).toBe(BEFORE);
    expect(keptSetsFingerprint(record(0, { size: { shape: "round", diameter: 250 } }))).not.toBe(BEFORE);
    const marked = (flow: number) => record(flow, { provenance: { ifcReferenceId: "ref", source: "v1", ifcSetsOf: BEFORE } });
    for (const flow of [0, 150]) expect(keptSetsCurrent(marked(flow), {})).toBe(true);
  });

  it("the import's record still holds the flow a run landed with, as those already saved do", () => {
    expect(importFingerprint(record(150), {})).toBe(RECORDED);
  });
});

it("ducts that land with a load beyond them fit their marks at once", () => {
  const { model } = importInto(hostModel(), file({ served: true }));
  expect(duct(model).flow).toBeGreaterThan(200);
  expect(duct(model).provenance?.ifcFlowAtImport).toBe(duct(model).flow);
  expect(exported(model).report.warnings).not.toContainEqual(expect.stringContaining("source only"));
  expect(keptSetsCurrent(duct(model), model.elements)).toBe(true);
  expect(written(model)).toEqual(BOTH);
});
