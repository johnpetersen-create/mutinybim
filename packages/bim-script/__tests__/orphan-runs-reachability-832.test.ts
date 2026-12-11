/**
 * @jest-environment node
 *
 * #832: "which runs reach no equipment" has to follow equipment joined to a
 * run through a fitting port (`run_fitting.ports[i].link = { elementId: <part> }`
 * with another port naming the segment) as well as straight onto a segment
 * end (`run_segment.links.start = { elementId: <part> }`). A walk over segment
 * links alone reports the fitting-joined branch as orphaned, and a script
 * would stage deleting live runs. `routes.reachableFrom` and
 * `checks.orphanRuns` walk part <-> fitting port <-> segment both ways.
 */
import { DEFAULT_SETTINGS, asRevision, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { checks, defineScript, routes, runScript, sliceModel, type OrphanRunsReport, type RunReachability, type ScriptContext } from "../src";

type Link = { readonly elementId: string; readonly port: string };
const P = { x: 0, y: 0, z: 0 };
const size = { shape: "pipe", nominalMm: 25.4, material: "copper" };

function system(id: string, name: string): BimElement {
  return { id, kind: "mep_system", version: 1, authoredRev: {}, name, domain: "pipe", systemKind: "domestic_cold_water" } as unknown as BimElement;
}
function part(id: string, links: Record<string, Link> = {}): BimElement {
  return { id, kind: "part", version: 1, authoredRev: {}, typeId: "t-equipment", levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {}, ...(Object.keys(links).length > 0 ? { links } : {}) } as unknown as BimElement;
}
function segment(id: string, systemId: string, links: { start?: Link; end?: Link }, branches: string[] = []): BimElement {
  return { id, kind: "run_segment", version: 1, authoredRev: {}, domain: "pipe", systemId, levelId: "lvl-1", start: P, end: { x: 1000, y: 0, z: 0 }, size, links, branches, flow: 0 } as unknown as BimElement;
}
function fitting(id: string, systemId: string, ports: ReadonlyArray<{ id: string; link?: Link }>, host?: { segmentId: string; s: number }): BimElement {
  return {
    id, kind: "run_fitting", version: 1, authoredRev: {}, fittingType: host ? "tee" : "transition", label: id, domain: "pipe", systemId, levelId: "lvl-1", position: P,
    ports: ports.map((p) => ({ id: p.id, position: P, direction: { x: 1, y: 0, z: 0 }, size, ...(p.link ? { link: p.link } : {}) })),
    ...(host ? { host: { ...host, side: "left" } } : {}),
  } as unknown as BimElement;
}

/**
 * System A:
 * - direct: unit-1 joins seg-1 straight onto its start; seg-1 runs on to seg-2.
 * - through a fitting: unit-2 holds no link itself; fit-1's port "a" names it and port "b" names seg-3; seg-3 hosts a tee (fit-2) feeding seg-4.
 * - a floating island: seg-5 -> fit-3 -> seg-6, joined to no equipment.
 * System B: seg-7 also hangs off unit-1 (a part joins two systems).
 */
function model(): ModelState {
  const els: BimElement[] = [
    system("sys-a", "Supply A"),
    system("sys-b", "Supply B"),
    part("unit-1", { a: { elementId: "seg-1", port: "start" }, b: { elementId: "seg-7", port: "start" } }),
    segment("seg-1", "sys-a", { start: { elementId: "unit-1", port: "a" }, end: { elementId: "seg-2", port: "start" } }),
    segment("seg-2", "sys-a", { start: { elementId: "seg-1", port: "end" } }),
    part("unit-2"),
    fitting("fit-1", "sys-a", [{ id: "a", link: { elementId: "unit-2", port: "c" } }, { id: "b", link: { elementId: "seg-3", port: "start" } }]),
    segment("seg-3", "sys-a", { start: { elementId: "fit-1", port: "b" } }, ["fit-2"]),
    fitting("fit-2", "sys-a", [{ id: "branch", link: { elementId: "seg-4", port: "start" } }], { segmentId: "seg-3", s: 500 }),
    segment("seg-4", "sys-a", { start: { elementId: "fit-2", port: "branch" } }),
    segment("seg-5", "sys-a", { end: { elementId: "fit-3", port: "a" } }),
    fitting("fit-3", "sys-a", [{ id: "a", link: { elementId: "seg-5", port: "end" } }, { id: "b", link: { elementId: "seg-6", port: "start" } }]),
    segment("seg-6", "sys-a", { start: { elementId: "fit-3", port: "b" } }),
    segment("seg-7", "sys-b", { start: { elementId: "unit-1", port: "b" } }),
  ];
  return { modelId: "reachability", revision: asRevision(0), elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

async function run<T>(read: (ctx: ScriptContext) => T): Promise<T> {
  const script = defineScript({
    kind: "layout",
    reads: { kinds: ["part", "run_segment", "run_fitting", "mep_system"] },
    parameters: {},
    run(ctx) {
      ctx.report("result", read(ctx));
    },
  });
  const out = await runScript(script, { slice: sliceModel(model(), script.manifest.reads), values: {}, scriptHash: "sha256:reachability" });
  return ((out as { report?: ReadonlyArray<{ label: string; value: unknown }> }).report ?? []).find((r) => r.label === "result")?.value as T;
}

describe("#832 run reachability across part <-> fitting port <-> segment", () => {
  it("reaches the runs joined straight onto a part (run_segment.links.start names the part)", async () => {
    const r = await run<RunReachability>((ctx) => routes.reachableFrom(ctx, { seeds: ["unit-1"], system: "sys-a" }));
    expect(r.reachable).toEqual(["seg-1", "seg-2", "unit-1"]);
    expect(r.unreachable).toEqual(["fit-1", "fit-2", "fit-3", "seg-3", "seg-4", "seg-5", "seg-6"]);
  });

  it("reaches the runs joined to a part through a fitting port, even when the part holds no link back", async () => {
    const r = await run<RunReachability>((ctx) => routes.reachableFrom(ctx, { seeds: ["unit-2"], system: "Supply A" }));
    expect(r.system).toBe("sys-a");
    expect(r.reachable).toEqual(["fit-1", "fit-2", "seg-3", "seg-4", "unit-2"]);
    expect(r.unreachable).not.toContain("seg-3");
    expect(r.unreachable).not.toContain("seg-4");
  });

  it("reports only the truly floating island as orphaned, with every part joined to the system as a seed", async () => {
    const r = await run<OrphanRunsReport>((ctx) => checks.orphanRuns(ctx, { system: "sys-a" }));
    expect(r.seeds).toEqual(["unit-1", "unit-2"]);
    expect(r.orphans).toEqual(["fit-3", "seg-5", "seg-6"]);
    expect(r.segments).toEqual(["seg-5", "seg-6"]);
    expect(r.fittings).toEqual(["fit-3"]);
  });

  it("keeps another system's runs out of a system's walk, and joins them through the part when no system is named", async () => {
    const one = await run<RunReachability>((ctx) => routes.reachableFrom(ctx, { seeds: ["unit-1"], system: "sys-a" }));
    expect(one.reachable).not.toContain("seg-7");
    expect(one.unreachable).not.toContain("seg-7");
    const all = await run<OrphanRunsReport>((ctx) => checks.orphanRuns(ctx));
    expect(all.system).toBeNull();
    expect(all.orphans).toEqual(["fit-3", "seg-5", "seg-6"]);
  });
});
