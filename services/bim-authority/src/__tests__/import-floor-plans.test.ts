/**
 * @jest-environment node
 *
 * An import can make a floor plan for each floor it puts something on. They
 * land on the proposal's branch after the last record and reach Main, or not,
 * with the branch. Fails without it: an imported building has levels and
 * nothing to open them with.
 */
import { createHash } from "node:crypto";
import { asElementId, buildViewScene, commandSchema, elementValues, executeCommand, IFC_IMPORT_KIND, levelFloorPlans, type Actor, type BimElement, type ImportSource, type ModelState, type ReadImportSource, type ViewElement } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { previewImport } from "@permitzip/bim-sync/import-land";
import { exportIfcOntoBase, readIfcFile, readIfcSource } from "@permitzip/bim-ifc";
import { IfcText, architectureAndStructure, hostModel, mechanicalAndSprinkler } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { landImportOnBranch, type ImportLandDeps } from "../import";

const rao: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };

let fileText: string | undefined;
/** One file, kept: a new one would have new GlobalIds. */
function threeStoreys(): string {
  if (fileText === undefined) {
    const t = IfcText.start("mm");
    t.storey("Level 1", 0);
    t.storey("Level 2", 3500);
    t.storey("Spare", 7000);
    t.wall("Level 1", "Wall 1", [0, 0], 6000, 200, 3000);
    t.wall("Level 2", "Wall 2", [0, 2000], 6000, 200, 3000);
    fileText = t.text();
  }
  return fileText;
}

/** Two floors of walls, a roof floor whose roof hangs above its cut, and an empty storey. */
function building(extra?: (t: IfcText) => void): ImportSource {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  t.storey("Level 2", 3500);
  t.storey("Spare", 7000);
  t.wall("Level 1", "Wall 1", [0, 0], 6000, 200, 3000);
  t.wall("Level 1", "Wall 2", [0, 4000], 6000, 200, 3000);
  t.wall("Level 2", "Wall 3", [0, 2000], 6000, 200, 3000);
  extra?.(t);
  return readIfcSource(t.text(), { sourceId: "ver-plans-1", label: "House", disciplines: ["architecture"] });
}

const siteModel = (): ModelState => ({ ...hostModel(), modelId: "site-1" });
const start = () => InMemoryBranchHost.start(siteModel());

function depsFor(host: InMemoryBranchHost, wrap: (s: Awaited<ReturnType<ImportLandDeps["openBranch"]>>) => Awaited<ReturnType<ImportLandDeps["openBranch"]>> = (s) => s): ImportLandDeps {
  return {
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      return wrap(served.sequencer);
    },
  };
}

async function land(host: InMemoryBranchHost, source: ImportSource, options: Partial<Parameters<typeof landImportOnBranch>[1]> = {}, deps = depsFor(host)) {
  return landImportOnBranch(deps, { main: await host.main.sequencer.head(), source, referenceId: "ref-1", sourceKey: "src", branchName: "Proposal", actor: rao, ...options });
}
async function landed(host: InMemoryBranchHost, source: ImportSource, options: Partial<Parameters<typeof landImportOnBranch>[1]> = {}, deps?: ImportLandDeps) {
  const r = await land(host, source, options, deps);
  if (r.status !== "done") throw new Error(`the import ended as ${r.status}`);
  const served = await host.open(r.branch.modelId);
  if (!served) throw new Error("no branch");
  return { ...r, served, head: await served.sequencer.head() };
}
const plansIn = (m: ModelState): ViewElement[] => Object.values(m.elements).filter((e): e is ViewElement => e.kind === "view" && !e.deleted);
const planNames = (m: ModelState) => plansIn(m).map((v) => v.name).sort();

describe("floor plans made with an import", () => {
  it("makes one for each floor with something on it, in one revision after the records", async () => {
    const host = await start();
    const r = await landed(host, building(), { floorPlans: true, chunkSize: 2 });
    expect(planNames(r.head)).toEqual(["Level 1 plan", "Level 2 plan"]);
    expect(r.report.floorPlans).toEqual(["Level 1 plan", "Level 2 plan"]);
    const history = await landed(await start(), building(), { chunkSize: 2 });
    expect(r.revisions).toBe(history.revisions + 1);
    expect(planNames(await host.main.sequencer.head())).toEqual([]);
    for (const v of plansIn(r.head)) expect(buildViewScene(r.head, v.id).scene.primitives.some((p) => p.kind !== "text")).toBe(true);
  });

  it("changes nothing when it isn't asked", async () => {
    const without = await landed(await start(), building());
    const asked = await landed(await start(), building(), { floorPlans: true });
    expect(planNames(without.head)).toEqual([]);
    expect(without.report).not.toHaveProperty("floorPlans");
    const { floorPlans: _made, ...rest } = asked.report;
    expect(rest.notes).toEqual(["No floor plan was made for Spare (the file has nothing on it)", ...without.report.notes]);
    // Two proposals, so two branches.
    const own = { notes: [], objectEvidence: undefined, firstSave: undefined };
    expect({ ...rest, ...own }).toEqual({ ...without.report, ...own });
    const records = Object.fromEntries(Object.entries(asked.head.elements).filter(([, e]) => e.kind !== "view"));
    expect(records).toEqual({ ...without.head.elements });
  });

  it("gives none to a floor whose only object hangs above the plan's cut, and says so", async () => {
    const source = building((t) => {
      t.storey("Upper", 10_500);
      t.product("Upper", "IFCROOF", "Roof", [0, 0, 2500], t.body([t.extrude(t.polygon([[0, 0], [6000, 0], [6000, 5000], [0, 5000]]), 200)]), ".FLAT_ROOF.");
    });
    const r = await landed(await start(), source, { floorPlans: true });
    expect(r.report.levelsAdded).toContain("Upper");
    expect(r.report.floorPlans).toEqual(["Level 1 plan", "Level 2 plan"]);
    expect(r.report.notes[0]).toMatch(/^No floor plan was made for .*Upper/);
  });

  it("names a floor the project has already when everything the file has on it stayed linked", async () => {
    const source = readIfcSource(threeStoreys(), { sourceId: "ver-plans-1", label: "House", disciplines: ["architecture"] });
    const levels = source.storeys.map((s, i) => ({ id: asElementId(`L${i}`), kind: "level" as const, version: 1, authoredRev: {}, name: s.name, elevationMm: s.elevationMm, partition: { level: "*", zone: "*", discipline: "*" } }));
    const site = siteModel();
    const host = await InMemoryBranchHost.start({ ...site, elements: { ...site.elements, ...Object.fromEntries(levels.map((l) => [l.id, l])) } as unknown as ModelState["elements"] });
    const second = source.storeys.find((s) => s.name === "Level 2")?.sourceId;
    const products = source.products.map((p) => (p.storeyId === second ? { ...p, entity: "IfcUnheardOf", geometry: { ...p.geometry, extrusions: [] } } : p));
    const r = await landed(host, { ...source, products }, { floorPlans: true });
    expect(r.report.levelsAdded).toEqual([]);
    expect(r.report.floorPlans).toEqual(["Level 1 plan"]);
    expect(r.report.notes[0]).toBe("No floor plan was made for Level 2 (nothing the file has on it came in); Spare (the file has nothing on it)");
  });

  it("says when objects far from the rest are left out", async () => {
    const r = await landed(await start(), building((t) => void t.wall("Level 1", "Far wall", [4_000_000, 0], 6000, 200, 3000)), { floorPlans: true });
    expect(r.report.notes).toContain("1 object stands far from the rest of the building, so the new floor plans don't reach it");
  });

  it.each([["and the host can say they are saved", true], ["but the host can't say they are saved", false]])("the plans go in and the answer is lost, %s", async (_how, knows) => {
    const source = readIfcSource(threeStoreys(), { sourceId: "ver-plans-1", label: "House", disciplines: ["architecture"], collectObjectEvidence: true });
    const host = await start();
    const deps = depsFor(host, (s) => ({
      head: () => s.head(),
      ...(knows ? { durableRevision: (revision: number) => revision } : {}),
      submit: async (submission, opts) => {
        const answer = await s.submit(submission, opts);
        if (submission.command.type === "batch_documents") throw new Error("the connection dropped");
        return answer;
      },
    }));
    const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await landed(host, source, { floorPlans: true }, deps).finally(() => quiet.mockRestore());
    expect(planNames(r.head)).toEqual(["Level 1 plan", "Level 2 plan"]);
    expect(r.report.floorPlans).toEqual(knows ? planNames(r.head) : []);
    expect(r.report.objectEvidence?.landing?.revision).toBe(Number(r.head.revision) - (knows ? 0 : 1));
    expect(r.report.notes.some((n) => n.startsWith("The floor plans couldn't be made"))).toBe(!knows);
  });

  it.each([["with the plans", false], ["without them, when they can't be made", true]])("says the import ended on the revision %s", async (_how, refuses) => {
    const deps = (host: InMemoryBranchHost) => depsFor(host, (s) => ({
      head: () => s.head(),
      submit: async (submission, opts) => {
        if (refuses && submission.command.type === "batch_documents") throw new Error("the connection dropped");
        return s.submit(submission, opts);
      },
    }));
    const source = readIfcSource(threeStoreys(), { sourceId: "ver-plans-1", label: "House", disciplines: ["architecture"], collectObjectEvidence: true });
    const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const host = await start();
    const r = await landed(host, source, { floorPlans: true }, deps(host)).finally(() => quiet.mockRestore());
    expect(r.report.floorPlans).toHaveLength(refuses ? 0 : 2);
    expect(r.report.objectEvidence?.landing).toEqual({ modelId: r.branch.modelId, revision: Number(r.head.revision) });
  });

  it("leaves an export onto the original file byte for byte the same, and none of its plans looks like an imported object", async () => {
    const r = await landed(await start(), readIfcSource(threeStoreys(), { sourceId: "ver-plans-1", label: "House", disciplines: ["architecture"] }), { floorPlans: true });
    const plans = plansIn(r.head);
    expect(plans).toHaveLength(2);
    expect(Object.values(r.head.elements).some((e) => e.kind === "level" && e.id.startsWith("imp."))).toBe(true);
    for (const v of plans) expect(v.id).toMatch(/^floor-plan-/);
    const base = new TextEncoder().encode(threeStoreys());
    expect(new TextDecoder().decode(exportIfcOntoBase({ model: r.head, base }).bytes)).toBe(threeStoreys());
  });

  it("a stop during the plans closes the branch, so nothing is left of them", async () => {
    const host = await start();
    let batches = 0;
    const deps = depsFor(host, (s) => ({
      head: () => s.head(),
      submit: async (submission, opts) => {
        if (submission.command.type === "batch_documents") batches++;
        return s.submit(submission, opts);
      },
    }));
    const r = await land(host, building(), { floorPlans: true, isCancelled: () => batches > 0 }, deps);
    expect(r.status).toBe("cancelled");
    expect(batches).toBe(1);
    expect((await host.registry.list("site-1")).filter((b) => b.state === "open")).toEqual([]);
    expect(planNames(await host.main.sequencer.head())).toEqual([]);
  });

  it.each([["refused", false], ["thrown", true]])("a failure while making them (%s) leaves the import whole and is reported", async (_how, throws) => {
    const plain = await landed(await start(), building());
    const host = await start();
    const deps = depsFor(host, (s) => ({
      head: () => s.head(),
      submit: async (submission, opts) => {
        if (submission.command.type !== "batch_documents") return s.submit(submission, opts);
        if (throws) throw new Error("the connection dropped");
        return { status: "rejected", error: { code: "invalid", message: "Views are locked.", elementIds: [] } } as unknown as Awaited<ReturnType<typeof s.submit>>;
      },
    }));
    const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await landed(host, building(), { floorPlans: true }, deps).finally(() => quiet.mockRestore());
    expect(r.head.elements).toEqual(plain.head.elements);
    expect(r.report.converted).toBe(plain.report.converted);
    expect(r.report.floorPlans).toEqual([]);
    expect(r.report.notes[0]).toMatch(/^The floor plans couldn't be made/);
  });

  it("reaches round what stays linked on a storey, not round the ground", async () => {
    const source = building();
    const [first] = source.products;
    if (!first) throw new Error("no product");
    const stays = (sourceId: string, storeyId: string | null, x: number) => ({ ...first, sourceId, entity: "IfcUnheardOf", storeyId, geometry: { ...first.geometry, extrusions: [], bounds: { min: { x, y: 0, z: 0 }, max: { x: x + 1000, y: 1000, z: 1000 } } } });
    const r = await landed(await start(), { ...source, products: [...source.products, stays("linked-1", first.storeyId, 20_000), stays("ground-1", null, 60_000)] }, { floorPlans: true });
    expect(plansIn(r.head).map((v) => v.cropMax.x)).toEqual([24_000, 24_000]);
  });
});

describe("together with the import's record", () => {
  /** Read as the server reads it, so the import knows which file it was and leaves its record. */
  const file = (text = threeStoreys()): ReadImportSource => readIfcFile(text, `sha384:${createHash("sha384").update(text).digest("hex")}`, { sourceId: "ver-plans-1", label: "House", disciplines: ["architecture"], collectObjectEvidence: true });
  const recordsIn = (m: ModelState) => elementValues(m.elements).filter((e) => String(e.kind) === IFC_IMPORT_KIND);
  const idsOfChanges = async (r: Awaited<ReturnType<typeof landed>>) => (await r.served.store.changesSince(r.branch.baseRevision)).map((c) => c.elements.map((e) => e.id));
  const quietly = async <T>(run: () => Promise<T>): Promise<T> => {
    const spies = (["error", "warn"] as const).map((k) => jest.spyOn(console, k).mockImplementation(() => undefined));
    return run().finally(() => spies.forEach((s) => s.mockRestore()));
  };

  it("one record, then the plans in the last revision, which the report names; the original file still comes back byte for byte", async () => {
    const r = await landed(await start(), file(), { floorPlans: true, chunkSize: 2 });
    const [record, ...more] = recordsIn(r.head);
    expect(more).toEqual([]);
    const changes = await idsOfChanges(r);
    expect(changes.at(-2)).toEqual([record?.id]);
    expect([...(changes.at(-1) ?? [])].sort()).toEqual(plansIn(r.head).map((v) => v.id).sort());
    expect(planNames(r.head)).toEqual(["Level 1 plan", "Level 2 plan"]);
    expect(r.report.objectEvidence?.landing?.revision).toBe(Number(r.head.revision));
    // The record's own revision isn't counted, with plans or without.
    expect(r.revisions).toBe(changes.length - 1);
    expect(JSON.stringify(record)).not.toContain("floor-plan-");
    const base = new TextEncoder().encode(threeStoreys());
    expect(Buffer.from(exportIfcOntoBase({ model: r.head, base }).bytes).equals(Buffer.from(base))).toBe(true);
  });

  it("with the box cleared the record stays the last revision, and the objects and the record are the same as with it ticked", async () => {
    const ticked = await landed(await start(), file(), { floorPlans: true });
    for (const options of [{}, { floorPlans: false }]) {
      const r = await landed(await start(), file(), options);
      expect((await idsOfChanges(r)).at(-1)).toEqual(recordsIn(r.head).map((e) => e.id));
      expect(r.report).not.toHaveProperty("floorPlans");
      expect(r.report.objectEvidence?.landing?.revision).toBe(Number(r.head.revision));
      expect(r.revisions).toBe(ticked.revisions - 1);
      expect({ ...r.head.elements }).toEqual(Object.fromEntries(Object.entries(ticked.head.elements).filter(([, e]) => e.kind !== "view")));
    }
  });

  it.each([["refused", false], ["thrown", true]])("a failure while making the plans (%s) leaves the record in place, and the report ends on it", async (_how, throws) => {
    const host = await start();
    const deps = depsFor(host, (s) => ({
      head: () => s.head(),
      submit: async (submission, opts) => {
        if (submission.command.type !== "batch_documents") return s.submit(submission, opts);
        if (throws) throw new Error("the connection dropped");
        return { status: "rejected", error: { code: "invalid", message: "Views are locked.", elementIds: [] } } as unknown as Awaited<ReturnType<typeof s.submit>>;
      },
    }));
    const r = await quietly(() => landed(host, file(), { floorPlans: true }, deps));
    const plain = await landed(await start(), file());
    expect(recordsIn(r.head)).toHaveLength(1);
    expect(r.head.elements).toEqual(plain.head.elements);
    expect(r.report.floorPlans).toEqual([]);
    expect(r.report.objectEvidence?.landing?.revision).toBe(Number(r.head.revision));
  });

  it.each([["is refused", false], ["goes in but its answer is lost, and the host can't say what is saved", true]])("the plans are still made when the record %s", async (_how, lost) => {
    const host = await start();
    const deps = depsFor(host, (s) => ({
      head: () => s.head(),
      submit: async (submission, opts) => {
        if (!submission.idempotencyKey.endsWith("-record")) return s.submit(submission, opts);
        if (!lost) return { status: "rejected", error: { code: "forbidden", message: "Not now.", elementIds: [] } } as unknown as Awaited<ReturnType<typeof s.submit>>;
        await s.submit(submission, opts);
        throw new Error("the connection dropped");
      },
    }));
    const r = await quietly(() => landed(host, file(), { floorPlans: true }, deps));
    expect(recordsIn(r.head)).toHaveLength(lost ? 1 : 0);
    expect(planNames(r.head)).toEqual(["Level 1 plan", "Level 2 plan"]);
    expect(r.report.floorPlans).toEqual(planNames(r.head));
    // Not knowing whether the record is saved, the report names no revision rather than a wrong one.
    expect(r.report.objectEvidence?.landing?.revision).toBe(lost ? undefined : Number(r.head.revision));
  });

  it("a preview makes no plans, and says nothing about them", async () => {
    // A caller can reuse the proposal options despite the narrower preview type.
    const ask = { main: siteModel(), source: file(), referenceId: "ref-1", sourceKey: "src", actor: rao, meshFiles: false, floorPlans: true };
    const seen = await previewImport(ask);
    if (seen.status !== "done") throw new Error("the preview stopped");
    expect(seen.report).not.toHaveProperty("floorPlans");
    expect(seen.report.notes.join()).not.toMatch(/floor plan/);
  });
});

describe("would the plan draw it", () => {
  it.each([["a building", architectureAndStructure().text], ["ducts, pipes and terminals", mechanicalAndSprinkler().text]])("agrees with the drawing for each object of %s, alone on its floor", async (_what, text) => {
    const { head } = await landed(await start(), readIfcSource(text, { sourceId: "ver-kinds", label: "Kinds", disciplines: ["architecture", "structure", "mechanical", "fire_protection"] }));
    const placed = Object.values(head.elements).filter((e) => e.partition && e.partition.level !== "*" && "provenance" in e);
    expect(placed.length).toBeGreaterThan(2);
    const said: string[] = [];
    const drew: string[] = [];
    for (const el of placed) {
      // What it hangs on comes along (a door's wall), what else stands there doesn't.
      const hostId = el.kind === "opening" ? el.hostId : undefined;
      const gone = new Set<string>(placed.filter((o) => o.id !== el.id && o.id !== hostId).map((o) => o.id));
      const alone: ModelState = { ...head, connections: [], elements: Object.fromEntries(Object.entries(head.elements).filter(([id]) => !gone.has(id))) as Record<string, BimElement> };
      const level = el.partition?.level ?? "";
      const label = `${el.kind} on ${level}`;
      if (levelFloorPlans(alone, { elementIds: [el.id] }).commands.length > 0) said.push(label);
      const made = executeCommand(alone, commandSchema.parse({ type: "create_view", viewId: "v", name: "V", viewType: "floor_plan", crop: { min: { x: -20_000, y: -20_000 }, max: { x: 40_000, y: 40_000 } }, props: { scale: 48, level } }));
      if (!made.ok) throw new Error(made.error.message);
      const ink = (m: ModelState) => buildViewScene(m, "v").scene.primitives.filter((p) => p.kind !== "text").length;
      const { [el.id]: _it, ...rest } = made.model.elements;
      if (ink({ ...made.model, revision: head.revision }) !== ink({ ...made.model, elements: rest })) drew.push(label);
    }
    expect(said).toEqual(drew);
  });
});

describe("the same file again", () => {
  const more = (t: IfcText) => void t.wall("Level 2", "Wall 4", [0, 9000], 6000, 200, 3000);

  async function merged(host: InMemoryBranchHost, branchModelId: string): Promise<ModelState> {
    const main = host.main.sequencer;
    const branch = await host.open(branchModelId);
    if (!branch) throw new Error("no branch");
    // Main takes the branch's records as they are: what a merge with no conflict leaves.
    const [head, mine] = [await main.head(), await branch.sequencer.head()];
    return { ...head, elements: mine.elements, connections: mine.connections };
  }

  it("makes no second plan, and leaves a renamed and a deleted one alone", async () => {
    const host = await start();
    const first = await landed(host, building(), { floorPlans: true });
    const [one, two] = ["Level 1 plan", "Level 2 plan"].map((n) => plansIn(first.head).find((v) => v.name === n)?.id ?? "");
    const edit = async (command: unknown, key: string) => {
      const out = await first.served.sequencer.submit({ idempotencyKey: key, baseRevision: (await first.served.sequencer.head()).revision, actor: rao, clientSessionId: "s", command: commandSchema.parse(command) });
      if (out.status !== "committed") throw new Error(out.error.message);
    };
    await edit({ type: "rename_view", viewId: one, name: "Ground" }, "a");
    await edit({ type: "delete_view", viewId: two }, "b");
    const next = await InMemoryBranchHost.start(await merged(host, first.branch.modelId));
    const again = await landed(next, building(more), { floorPlans: true });
    expect(again.report.converted).toBeGreaterThan(0);
    expect(planNames(again.head)).toEqual(["Ground"]);
    expect(again.report.floorPlans).toEqual([]);
    expect(again.head.elements[asElementId(two ?? "")]).toMatchObject({ deleted: true });
  });
});
