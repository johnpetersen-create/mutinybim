/** @jest-environment node */
/**
 * Ducts, pipes and conduit go out with the `Length` of their standard base quantity set, in the file's millimetres:
 * port to port, as IFC 4.3 measures it, which is the straight piece the file draws.
 *
 * Fails on the old code: only a run imported with such a set had a length.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { flexPoints, type ModelState, type RunPoint, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, readIfcSource } from "../src";
import { COPPER, CW, FT, IN, K15Model, SA } from "../../bim-kernel/__tests__/k15-fixtures";
import { hostModel } from "./i9-fixtures";
import { importInto } from "./record-fixtures";
import { segment, start } from "./revit-mep-fixtures";

beforeAll(() => installFirstPartyAddOns());

const PROJECT = { id: "0f0c1b52-6f5e-4c56-8f0e-1c4c3f2f2118", name: "Run lengths" };
const DUCT = "Qto_DuctSegmentBaseQuantities";
const PIPE = "Qto_PipeSegmentBaseQuantities";
const CARRIER = "Qto_CableCarrierSegmentBaseQuantities";
const write = (model: ModelState) => exportIfc({ model, project: PROJECT, timeStamp: "2026-12-30T00:00:00" });

/** The quantities of each run's `Qto_*SegmentBaseQuantities`, by record id, read from the file's text. */
function runSets(out: ReturnType<typeof write>) {
  const rows = new Map([...out.text.matchAll(/^(#\d+)=(IFC[A-Z0-9]+)\((.*)\);\r?$/gm)].map((m) => [m[1]!, { type: m[2]!, args: m[3]! }]));
  const refs = (args: string) => args.match(/#\d+/g) ?? [];
  const byGuid = new Map<string, Record<string, Record<string, number>>>();
  for (const { type, args } of rows.values()) {
    if (type !== "IFCRELDEFINESBYPROPERTIES") continue;
    const all = refs(args);
    const set = rows.get(all.at(-1)!);
    const name = /'(Qto_\w+SegmentBaseQuantities)'/.exec(set?.args ?? "")?.[1];
    if (set?.type !== "IFCELEMENTQUANTITY" || !name) continue;
    const values = Object.fromEntries(refs(set.args).map((r) => {
      const q = /^'([^']+)',\$,\$,([^,]+),/.exec(rows.get(r)!.args)!;
      return [q[1]!, Number(q[2])];
    }));
    for (const object of all.slice(0, -1)) {
      const guid = /^'([^']+)'/.exec(rows.get(object)!.args)![1]!;
      byGuid.set(guid, { ...byGuid.get(guid), [name]: values });
    }
  }
  return (id: string) => byGuid.get(out.report.globalIds[id]!);
}

const runsOf = (m: ModelState): RunSegment[] => Object.values(m.elements).filter((el): el is RunSegment => el.kind === "run_segment");
const apart = (a: RunPoint, b: RunPoint) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
const along = (points: readonly RunPoint[]) => points.slice(1).reduce((sum, p, i) => sum + apart(points[i]!, p), 0);

describe("IFC run lengths", () => {
  it("writes a duct's, a sloped pipe's and a conduit's length, and nothing it doesn't know", () => {
    const m = new K15Model();
    const route = (idPrefix: string, more: object) => m.ok({ type: "route_run", idPrefix, levelId: "lvl-1", elevationMm: 10 * FT, ...more } as never);
    route("d", { domain: "duct", size: { shape: "rect", width: 24 * IN, height: 12 * IN }, system: SA, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] });
    route("p", { domain: "pipe", size: COPPER(2), system: CW, points: [{ x: 0, y: 3000 }, { x: 4000, y: 3000 }] });
    route("c", { domain: "conduit", size: { shape: "conduit", tradeSizeMm: 25.4, conduitType: "emt" }, system: { id: "sys-pw", kind: "power", name: "Power" }, points: [{ x: 0, y: 6000 }, { x: 5000, y: 6000 }] });
    const [d, p, c] = ["duct", "pipe", "conduit"].map((domain) => runsOf(m.head).find((r) => r.domain === domain)!);
    // 3 m up over 4 m of plan, so 5 m along the pipe.
    const sloped = { ...p!, end: { ...p!.end, z: p!.start.z + 3000 } };
    const sets = runSets(write({ ...m.head, elements: { ...m.head.elements, [sloped.id]: sloped } }));
    expect(sets(d!.id)).toEqual({ [DUCT]: { Length: 6096 } });
    expect(sets(p!.id)).toEqual({ [PIPE]: { Length: 5000 } });
    expect(sets(c!.id)).toEqual({ [CARRIER]: { Length: 5000 } });
  });

  describe("in the Showcase", () => {
    let model: ModelState;
    let out: ReturnType<typeof write>;
    beforeAll(() => {
      model = createShowcaseDemoModel("ifc-run-lengths");
      out = write(model);
    }, 120_000);

    it("gives every duct, pipe and conduit written one length", () => {
      const sets = runSets(out);
      const written = runsOf(model).filter((r) => r.domain !== "profile" && out.report.globalIds[r.id] !== undefined);
      expect(new Set(written.map((r) => r.domain))).toEqual(new Set(["duct", "pipe", "conduit"]));
      const missing = written.filter((r) => !(Object.values(sets(r.id) ?? {})[0]?.Length! > 0));
      expect(missing.map((r) => r.id)).toEqual([]);
    });

    it("measures a straight piece from port to port, and a flex duct along its curve", () => {
      const read = readIfcSource(out.text, { sourceId: "s", label: "L", disciplines: ["mechanical"] });
      const products = new Map(read.products.map((p) => [p.sourceId, p]));
      const sets = runSets(out);
      let straight = 0, flex = 0;
      for (const r of runsOf(model)) {
        const length = Object.values(sets(r.id) ?? {})[0]?.Length;
        const ends = (products.get(out.report.globalIds[r.id] ?? "")?.ports ?? []).flatMap((p) => (p.position ? [p.position] : []));
        if (length === undefined) continue;
        if (r.flex) {
          expect(length).toBeCloseTo(along([r.start, ...r.flex.path, r.end]), 3);
          expect(length).toBeCloseTo(along(flexPoints(r)), -1);
          flex++;
        } else if (ends.length === 2) {
          expect({ id: r.id, off: Math.abs(length - apart(ends[0]!, ends[1]!)) < 0.01 }).toEqual({ id: r.id, off: true });
          straight++;
        }
      }
      expect(straight).toBeGreaterThan(100);
      expect(flex).toBeGreaterThan(0);
    });
  });

  it("adds a missing length to an imported area-only quantity set without losing its area", () => {
    const t = start();
    const { id } = segment(t, "IFCDUCTSEGMENT", "Duct 1", [0, 0, 3000], [3000, 0, 3000], { r: 150 });
    t.pset("Mechanical", [id], { "System Classification": "Supply Air", "System Name": "Supply 1" });
    const area = t.add("IFCQUANTITYAREA", "'OuterSurfaceArea',$,$,2.9,$");
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'${DUCT}',$,$,(#${area})`)}`);
    const { model } = importInto(hostModel(), t.text());
    const [duct] = runsOf(model);
    expect(runSets(write(model))(duct!.id)).toEqual({ [DUCT]: { Length: 3000, OuterSurfaceArea: 2.9 } });
  });

  it("keeps an imported duct's own set whole until the duct is edited, then writes its new length", () => {
    const t = start();
    const { id } = segment(t, "IFCDUCTSEGMENT", "Duct 1", [0, 0, 3000], [3000, 0, 3000], { r: 150 });
    t.pset("Mechanical", [id], { "System Classification": "Supply Air", "System Name": "Supply 1" });
    const length = t.add("IFCQUANTITYLENGTH", "'Length',$,$,3000.,$");
    const area = t.add("IFCQUANTITYAREA", "'OuterSurfaceArea',$,$,2.9,$");
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${id}),#${t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'${DUCT}',$,$,(#${length},#${area})`)}`);
    const { model } = importInto(hostModel(), t.text());
    const [duct] = runsOf(model);
    expect(runSets(write(model))(duct!.id)).toEqual({ [DUCT]: { Length: 3000, OuterSurfaceArea: 2.9 } });

    const longer = { ...model, elements: { ...model.elements, [duct!.id]: { ...duct!, end: { ...duct!.end, x: duct!.end.x + 500 } } } };
    const after = write(longer);
    expect(runSets(after)(duct!.id)).toEqual({ [DUCT]: { Length: 3500 } });
    expect(after.report.warnings).toContainEqual(expect.stringContaining("1 quantity set kept from imported files left out"));
  });
});
