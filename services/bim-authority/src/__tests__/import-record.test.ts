/**
 * @jest-environment node
 *
 * The record of an IFC import (`ifc_import`) on the model server: it lands as the branch's last revision with the
 * digest of the very bytes that were read, the import report still opens its objects, failing to write it leaves the
 * import as it was, and undo, a merge of some disciplines, two proposals of one file and a locked group behave.
 */
import { createHash } from "node:crypto";
import {
  IFC_IMPORT_KIND, IFC_IMPORT_MAX_BYTES, elementValues, ifcImportsOf, summarizeChangeset, type BimElement, type Command, type MergeApprovalRecord, type ModelState, type ReadImportSource, type Responsibility,
} from "@permitzip/bim-kernel";
import { DurableLog, GroupCommitMemoryStore, InMemoryBranchHost, Sequencer, StaleLeaseError, readSavedVersionDelta, type ApprovalSnapshot, type MergeApprovalSource, type MergeServerMessage } from "@permitzip/bim-sync";
import { previewImport } from "@permitzip/bim-sync/import-land";
import { exportIfcOntoBase, readIfcFile } from "@permitzip/bim-ifc";
import { confirmedProposalObject, proposalObjectFocus } from "../../../../packages/bim-editor/src/editor/ifc-import/proposal-object-focus";
import { architectureAndStructure, hostModel, mechanicalAndSprinkler } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { material, segment, start } from "../../../../packages/bim-ifc/__tests__/revit-mep-fixtures";
import { attach, avery, expectAnswer, settle } from "../../../../packages/bim-sync/__tests__/support/b8-branch-host";
import { ConvertRefusal, fetchAndRead, landImportOnBranch, type ImportLandDeps, type ImportLandInput } from "../import";

const TEXT = architectureAndStructure().text;
const hash = (name: "sha256" | "sha384", data: string) => createHash(name).update(data).digest("hex");
const PLACED = { dx: 1000, dy: 2000, dz: 0, rotationDeg: 0 };
const read = { sourceId: "ver-arch-1", label: "Main St shell", disciplines: ["architecture", "structure"], collectObjectEvidence: true, placement: PLACED };
const source = (): ReadImportSource => readIfcFile(TEXT, `sha384:${hash("sha384", TEXT)}`, read);
const main = (): ModelState => ({ ...hostModel(), modelId: "site-1" });
/** With both of the file's levels already in it, so no part of a merge waits for a new level. */
const twoLevels = (): ModelState => ({ ...hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3500 }]), modelId: "site-1" });

function depsFor(host: InMemoryBranchHost): ImportLandDeps {
  return {
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      return served.sequencer;
    },
  };
}

async function land(host: InMemoryBranchHost, more: Partial<ImportLandInput> = {}, deps = depsFor(host)) {
  const result = await landImportOnBranch(deps, { main: await host.main.store.head(), source: source(), referenceId: "ref-arch", sourceKey: "v1", branchName: "Shell", actor: avery, chunkSize: 3, ...more });
  if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
  const served = await host.open(result.branch.modelId);
  if (!served) throw new Error("branch not served");
  return { result, served, head: await served.store.head() };
}

const recordsIn = (m: ModelState) => elementValues(m.elements).filter((el) => String(el.kind) === IFC_IMPORT_KIND);
const imported = (m: ModelState) => elementValues(m.elements).filter((el) => el.id.startsWith("imp.") && String(el.kind) !== IFC_IMPORT_KIND);

/** What the report's "show this object" does with the first converted object. */
function shown({ result, head }: Awaited<ReturnType<typeof land>>): BimElement | null {
  const landing = result.report.objectEvidence?.landing;
  const row = result.report.objectEvidence?.rows.find((r) => r.outcome === "converted");
  if (!landing || row?.outcome !== "converted") throw new Error("the report has no landing");
  const focus = proposalObjectFocus(landing, result.branch.branchId, row.elementId, row.sourceId, read.sourceId);
  return focus && confirmedProposalObject(head, result.branch.modelId, focus);
}

describe("landing it", () => {
  it("is the last revision, says which file and place, isn't counted, and the history calls it by name", async () => {
    const host = await InMemoryBranchHost.start(main());
    const done = await land(host);
    const [record, ...more] = ifcImportsOf(done.head.elements);
    expect(more).toEqual([]);
    expect(record).toMatchObject({ label: "Main St shell", file: { digest: `sha384:${hash("sha384", TEXT)}`, schema: "IFC4", placement: PLACED }, provenance: { ifcReferenceId: "ref-arch", source: "ver-arch-1" } });
    const changes = await done.served.store.changesSince(done.result.branch.baseRevision);
    expect(changes.map((c) => summarizeChangeset(c, "b").summary)).toEqual([...Array.from({ length: done.result.revisions }, (): unknown => expect.stringMatching(/^Import elements \(\d+ records?\)$/)), "IFC import record"]);
    expect(changes.at(-1)?.elements.map((el) => el.id)).toEqual([record?.id]);
    expect(done.result.landed).toBe(imported(done.head).length);
    expect((await host.main.store.head()).revision).toBe(main().revision);
  });

  it("the export back onto the file goes by it: the link's place, and which file it was", async () => {
    const done = await land(await InMemoryBranchHost.start(main()));
    const { bytes, report } = exportIfcOntoBase({ model: done.head, base: new TextEncoder().encode(TEXT) });
    expect(Buffer.from(bytes).toString()).toBe(TEXT);
    expect(report).toMatchObject({ sameFile: true, keptOriginal: [], warnings: expect.arrayContaining([expect.stringContaining("The link sat at 1,2,0,0")]) as unknown });
    expect(() => exportIfcOntoBase({ model: done.head, base: new TextEncoder().encode(`${TEXT}\n`) })).toThrow("This isn't the file that was imported");
  });
  it("\"show this object\" in the import report opens at the revision that ends with the record", async () => {
    const done = await land(await InMemoryBranchHost.start(main()));
    expect(done.result.report.objectEvidence?.landing?.revision).toBe(done.head.revision);
    expect(shown(done)).not.toBeNull();
  });

  it.each(["refused", "throws", "reading the branch throws"])("when writing it fails (%s), the import is done and its report opens objects at the revision before", async (how) => {
    const host = await InMemoryBranchHost.start(main());
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const base = depsFor(host);
      const done = await land(host, {}, {
        ...base,
        openBranch: async (id) => {
          const real = await base.openBranch(id);
          let chunks = 0;
          return {
            upgradePolicy: () => () => true,
            head: async () => {
              if (how === "reading the branch throws" && chunks === 4) { chunks += 1; throw new Error("gone"); }
              return real.head();
            },
            submit: async (request, context) => {
              if (request.idempotencyKey.endsWith("-record")) {
                if (how === "throws") throw new Error("the store is full");
                return { status: "rejected", error: { code: "forbidden", message: "Not now.", elementIds: [] } } as never;
              }
              chunks += 1;
              return real.submit(request, context);
            },
          };
        },
      });
      expect(recordsIn(done.head)).toEqual([]);
      expect(imported(done.head)).toHaveLength(done.result.landed);
      expect(done.result.report.objectEvidence?.landing?.revision).toBe(done.head.revision);
      expect(shown(done)).not.toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("the import itself is done"), expect.anything());
    } finally {
      warn.mockRestore();
    }
  });

  it("is as big in the model as it was made, and when it can't fit the import is done without one", async () => {
    const [stored] = recordsIn((await land(await InMemoryBranchHost.start(main()))).head);
    // Saving gives it its first version, in place of 0. Nothing else about it changes.
    expect(stored).toMatchObject({ version: 1, authoredRev: {} });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const from = source();
      if (!from.file) throw new Error("the reader names no file");
      const tooBig = { ...from, file: { ...from.file, schema: "X".repeat(IFC_IMPORT_MAX_BYTES) } };
      // A preview keeps nothing, so it doesn't warn.
      expect((await previewImport({ main: main(), source: tooBig, referenceId: "ref-arch", sourceKey: "v1", actor: avery, meshFiles: false })).status).toBe("done");
      expect(warn).not.toHaveBeenCalled();
      const done = await land(await InMemoryBranchHost.start(main()), { source: tooBig });
      expect(recordsIn(done.head)).toEqual([]);
      expect(imported(done.head)).toHaveLength(done.result.landed);
      expect(done.result.report.objectEvidence?.landing?.revision).toBe(done.head.revision);
      expect(shown(done)).not.toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/leaves no record.*the import itself is done/), expect.anything());
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps the pipe size and the product a person chose", async () => {
    const t = start();
    const pipe = (y: number, diameter: number, sets: Record<string, string>) => {
      const { id } = segment(t, "IFCPIPESEGMENT", `Pipe ${y}`, [0, y, 3000], [3000, y, 3000], { r: diameter / 2 });
      t.pset("Mechanical", [id], sets);
      return id;
    };
    const copper = pipe(0, 12.7, { "System Classification": "Domestic Cold Water", "System Name": "Cold 1" });
    t.pset("Dimensions", [copper], { Size: '1/2"' });
    material(t, "Copper", [copper]);
    pipe(1000, 48.26, { "System Classification": "Sanitary", "System Name": "Sanitary 1", Material: "Plastic" });
    const text = t.text();
    const piped = { source: readIfcFile(text, `sha384:${hash("sha384", text)}`, { ...read, disciplines: ["mechanical"] }) };
    const offer = await previewImport({ main: main(), ...piped, referenceId: "ref-arch", sourceKey: "v1", actor: avery, meshFiles: false });
    if (offer.status !== "done") throw new Error(offer.status);
    const size = offer.report.pipeSizeReview?.groups[0]?.id;
    const product = offer.report.pipeMaterialReview?.materials[0]?.products[0]?.id;
    if (!size || !product) throw new Error("the report offers no choice");
    const done = await land(await InMemoryBranchHost.start(main()), { ...piped, reviewedPipeSizeGroups: [size], chosenPipeMaterialGroups: [product] });
    expect(ifcImportsOf(done.head.elements)).toEqual([expect.objectContaining({ sizeGroups: [size], materialGroups: [product] })]);
  });

  it("is written as this server's own work, like the import's other changes", async () => {
    const host = await InMemoryBranchHost.start(main());
    const base = depsFor(host);
    const writers = new Set<unknown>();
    const done = await land(host, {}, {
      ...base,
      openBranch: async (id) => {
        const real = await base.openBranch(id);
        return { head: () => real.head(), submit: (request, context) => { writers.add(context?.writerReads); return real.submit(request, context); } };
      },
    });
    expect(recordsIn(done.head)).toHaveLength(1);
    expect(writers.size).toBe(1);
    expect(writers).not.toContain(undefined);
  });

  it("changes nothing in what a preview reports", async () => {
    const input = { main: main(), referenceId: "ref-arch", sourceKey: "v1", actor: avery, chunkSize: 3, meshFiles: false };
    const { file: _file, ...unnamed } = source();
    const preview = await previewImport({ ...input, source: source() });
    expect(preview.status).toBe("done");
    expect(preview).toEqual(await previewImport({ ...input, source: unnamed }));
    const { objectEvidence: _receipt, firstSave: _save, ...report } = (await land(await InMemoryBranchHost.start(main()))).result.report;
    expect(preview).toEqual({ status: "done", report });
  });

  it("isn't counted among the elements added between two saved versions", async () => {
    const host = await InMemoryBranchHost.start(main());
    const done = await land(host);
    const { client } = attach(done.served.hub, avery, "versions", { modelId: done.result.branch.modelId });
    await settle();
    const save = async (name: string) => expectAnswer(await client.request({ type: "version_save", name }), "version_saved").version;
    await save("With it");
    const submitted = client.submit({ type: "delete_elements", ids: [...imported(done.head), ...recordsIn(done.head)].map((el) => el.id), policy: "cascade" });
    if (!submitted.ok) throw new Error(submitted.error.message);
    await settle();
    await save("Without it");
    const delta = await readSavedVersionDelta({ request: (m) => client.request(m), model: () => client.confirmedModel() ?? done.head }, { from: "With it", to: "Without it" });
    if ("refused" in delta) throw new Error(delta.refused);
    expect(delta.elements.removed).toBeGreaterThan(0);
    expect(delta.elements.byKind.map((row) => row.kind)).not.toContain(IFC_IMPORT_KIND);
    client.dispose();
  });

  /** The host's sequencer, with what happens to the record's own write replaced. */
  const onRecord = (host: InMemoryBranchHost, write: (real: Awaited<ReturnType<ImportLandDeps["openBranch"]>>, send: () => Promise<unknown>) => Promise<never>): ImportLandDeps => {
    const base = depsFor(host);
    return {
      ...base,
      openBranch: async (id) => {
        const real = await base.openBranch(id);
        return {
          head: () => real.head(),
          durableRevision: (fallback) => real.durableRevision?.(fallback) ?? -1,
          submit: (request, context) => (request.idempotencyKey.endsWith("-record") ? write(real, () => real.submit(request, context)) : real.submit(request, context)),
        };
      },
    };
  };
  const quietly = async <T>(work: (warn: jest.SpyInstance) => Promise<T>): Promise<T> => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      return await work(warn);
    } finally {
      warn.mockRestore();
    }
  };

  it("when the write went in and its answer was lost, the report still opens objects", () => quietly(async (warn) => {
    const host = await InMemoryBranchHost.start(main());
    const done = await land(host, {}, onRecord(host, async (_real, send) => { await send(); throw new Error("connection reset"); }));
    expect(recordsIn(done.head)).toHaveLength(1);
    expect(done.result.report.objectEvidence?.landing?.revision).toBe(done.head.revision);
    expect(shown(done)).not.toBeNull();
    expect(warn).not.toHaveBeenCalled();
  }));

  it("a host that can't say what is saved isn't believed: the report then leaves the revision out", () => quietly(async (warn) => {
    const deps = onRecord(await InMemoryBranchHost.start(main()), async (_real, send) => { await send(); throw new Error("connection reset"); });
    const result = await landImportOnBranch({ ...deps, openBranch: async (id) => ({ ...(await deps.openBranch(id)), durableRevision: undefined }) },
      { main: main(), source: source(), referenceId: "ref-arch", sourceKey: "v1", branchName: "Shell", actor: avery, chunkSize: 3 });
    expect(result.report.objectEvidence?.rows.length).toBeGreaterThan(0);
    expect(result.report.objectEvidence?.landing).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  }));

  it("when the write failed and someone else's change is the next revision, that one isn't taken for it", () => quietly(async (warn) => {
    const host = await InMemoryBranchHost.start(main());
    const rename = async (real: Awaited<ReturnType<ImportLandDeps["openBranch"]>>) => real.submit({ idempotencyKey: "someone", baseRevision: (await real.head()).revision, actor: avery, clientSessionId: "s", command: { type: "update_level", levelId: "L1", name: "Ground" } as Command });
    const other = await land(host, {}, onRecord(host, async (real) => { await rename(real); throw new Error("the store is full"); }));
    expect(recordsIn(other.head)).toEqual([]);
    expect(other.result.report.objectEvidence?.landing).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    // The record went in, but another change has followed: its revision isn't the branch's any more.
    const after = await land(host, { branchName: "Again" }, onRecord(host, async (real, send) => { await send(); await rename(real); throw new Error("connection reset"); }));
    expect(recordsIn(after.head)).toHaveLength(1);
    expect(after.result.report.objectEvidence?.landing).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  }));

  it("when the next revision holds another record under its id, that one isn't taken for it", () => quietly(async (warn) => {
    const host = await InMemoryBranchHost.start(main());
    const base = depsFor(host);
    const done = await land(host, {}, {
      ...base,
      openBranch: async (id) => {
        const real = await base.openBranch(id);
        return {
          head: () => real.head(),
          durableRevision: (fallback) => real.durableRevision?.(fallback) ?? -1,
          submit: async (request, context) => {
            if (!request.idempotencyKey.endsWith("-record")) return real.submit(request, context);
            const records = (context?.importLanding?.records ?? []).map((r) => ({ ...r, label: "Another" }) as BimElement);
            await real.submit(request, { ...context, importLanding: { records } });
            throw new Error("connection reset");
          },
        };
      },
    });
    expect(recordsIn(done.head)).toEqual([expect.objectContaining({ label: "Another" })]);
    expect(done.result.report.objectEvidence?.landing).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  }));

  /**
   * The import on a branch whose store shows edits before it saves them, in groups. For the record's own write:
   * whether saving it fails, and what comes back to the import instead of the answer.
   */
  const onGroups = async (saves: boolean, reply: (error?: unknown) => unknown) => {
    const host = await InMemoryBranchHost.start(main());
    let opened: { readonly log: DurableLog; readonly sequencer: Sequencer } | undefined;
    const openBranch: ImportLandDeps["openBranch"] = async (modelId) => {
      const log = new DurableLog({ ...main(), modelId });
      const store = new GroupCommitMemoryStore(log);
      const save = store.flush.bind(store);
      store.flush = async (generation, commits) => {
        if (!saves && commits.some((c) => c.idempotencyKey.endsWith("-record"))) throw new Error("the disk is full");
        return save(generation, commits);
      };
      const sequencer = await Sequencer.start(store);
      opened = { log, sequencer };
      return {
        head: () => sequencer.head(),
        durableRevision: (fallback) => sequencer.durableRevision(fallback),
        submit: async (request, context) => {
          if (!request.idempotencyKey.endsWith("-record")) return sequencer.submit(request, context);
          throw await sequencer.submit(request, context).then(() => reply(), reply);
        },
      };
    };
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const result = await landImportOnBranch({ ...depsFor(host), openBranch }, { main: main(), source: source(), referenceId: "ref-arch", sourceKey: "v1", branchName: "Shell", actor: avery, chunkSize: 3 });
      if (result.status !== "done" || !opened) throw new Error(`expected done, got ${result.status}`);
      return { saved: opened.log.model, shownHead: await opened.sequencer.head(), landing: result.report.objectEvidence?.landing?.revision };
    } finally {
      error.mockRestore();
    }
  };

  it.each([
    ["the error says the sequencer must stop", (error: unknown) => error],
    ["the error says nothing of it", () => new Error("connection reset")],
  ])("when saving it failed but the branch still shows it, the report doesn't name that revision (%s)", (_how, reply) => quietly(async (warn) => {
    const { saved, shownHead, landing } = await onGroups(false, reply);
    expect(recordsIn(saved)).toEqual([]);
    expect(recordsIn(shownHead)).toHaveLength(1);
    expect(shownHead.revision).toBe(saved.revision + 1);
    expect(landing).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  }));

  it("when the group was saved and only its answer was lost, the report names the saved revision", () => quietly(async (warn) => {
    const { saved, landing } = await onGroups(true, () => new Error("connection reset"));
    expect(recordsIn(saved)).toHaveLength(1);
    expect(landing).toBe(saved.revision);
    expect(warn).not.toHaveBeenCalled();
  }));

  it("an error that says the sequencer must stop is never read as a lost answer", () => quietly(async (warn) => {
    const { landing } = await onGroups(true, () => new StaleLeaseError(1, 2));
    expect(landing).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  }));

  it("isn't written when someone edited the branch before it, nor without knowing the file", async () => {
    const host = await InMemoryBranchHost.start(main());
    const base = depsFor(host);
    let landed = 0;
    const edited = await land(host, { onProgress: (p) => void (landed = p.landed) }, {
      ...base,
      openBranch: async (id) => {
        const real = await base.openBranch(id);
        return {
          head: async () => {
            const head = await real.head();
            if (landed > 0 && landed === imported(head).length && imported(head).length === 10) {
              landed = -1;
              await real.submit({ idempotencyKey: "someone", baseRevision: head.revision, actor: avery, clientSessionId: "s", command: { type: "update_level", levelId: "L1", name: "Ground" } as Command });
              return real.head();
            }
            return head;
          },
          submit: (request, context) => real.submit(request, context),
        };
      },
    });
    expect(edited.head.elements.L1).toMatchObject({ name: "Ground" });
    expect(recordsIn(edited.head)).toEqual([]);
    const { file: _file, ...unnamed } = source();
    expect(recordsIn((await land(host, { source: unnamed, branchName: "No file" })).head)).toEqual([]);
  });

  it("is written although the group that new records without one are in is locked", async () => {
    const host = await InMemoryBranchHost.start(main());
    const onMain = attach(host.main.hub, avery, "m", { modelId: "site-1" });
    await settle();
    const east = [{ type: "create_group", groupId: "grp-east", name: "East" }, { type: "set_active_group", groupId: "grp-east" }, { type: "lock_group", groupId: "grp-general", locked: true }] as Command[];
    for (const command of east) {
      expect(onMain.client.submit(command)).toMatchObject({ ok: true });
      await settle();
    }
    const done = await land(host);
    expect(imported(done.head)).toHaveLength(done.result.landed);
    expect(ifcImportsOf(done.head.elements)).toEqual([expect.objectContaining({ group: "grp-east" })]);
  });
});

describe("the bytes it names", () => {
  const bytes = (text: string) => new Response(text);
  const other = TEXT.replace("Wall A", "Wall Z");
  const input = { url: "https://files.test/a.ifc", sha256: hash("sha256", TEXT), read };

  it("are the ones that were read, fetched once", async () => {
    // A file replaced after the read would give another answer the second time.
    const answers = [TEXT, other];
    const fetched = jest.fn(async () => bytes(answers.shift() ?? ""));
    const got: ReadImportSource = await fetchAndRead(input, fetched as unknown as typeof fetch);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(got.file).toEqual({ digest: `sha384:${hash("sha384", TEXT)}`, schema: "IFC4", placement: PLACED });
    expect(got.products.some((p) => p.name === "Wall A")).toBe(true);
  });

  it("not the text decoded from them: a byte that isn't UTF-8 reads as a question mark, and the digest is still the file's", async () => {
    const latin = Buffer.from(TEXT.replace("Wall A", "W\u00e4nd A"), "latin1");
    const digest = (data: Buffer | string) => createHash("sha384").update(data).digest("hex");
    expect(digest(latin.toString("utf8"))).not.toBe(digest(latin));
    const got: ReadImportSource = await fetchAndRead({ ...input, sha256: createHash("sha256").update(latin).digest("hex") }, (async () => new Response(latin)) as unknown as typeof fetch);
    expect(got.file?.digest).toBe(`sha384:${digest(latin)}`);
  });

  it("a file changed between the upload and the read is refused, so it never gets a digest", async () => {
    await expect(fetchAndRead(input, (async () => bytes(other)) as unknown as typeof fetch)).rejects.toThrow(ConvertRefusal);
  });
});

describe("after it landed", () => {
  it("undoing the last revision takes the record alone, and the next one objects", async () => {
    const host = await InMemoryBranchHost.start(main());
    const done = await land(host);
    const undo = async (revision: number) => {
      const head = await done.served.store.head();
      return done.served.sequencer.submit({ idempotencyKey: `undo-${revision}`, baseRevision: head.revision, actor: avery, clientSessionId: "s", command: { type: "undo", revision } as Command });
    };
    expect(await undo(Number(done.head.revision))).toMatchObject({ status: "committed" });
    const once = await done.served.store.head();
    expect(recordsIn(once)).toEqual([]);
    expect(imported(once)).toHaveLength(done.result.landed);
    expect(await undo(Number(done.head.revision) - 1)).toMatchObject({ status: "committed" });
    expect(imported(await done.served.store.head()).length).toBeLessThan(done.result.landed);
  });

  const ACCEPTED = "2026-11-01T05:00:00Z";
  const lead = (n: string, discipline: string): Responsibility => ({ id: `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`, party: { kind: "person", ref: `user-${n}`, label: `Person ${n}` }, discipline, acceptedAt: ACCEPTED });
  const [arch, struct, mech, fire] = [lead("1", "architecture"), lead("2", "structure"), lead("3", "mechanical"), lead("4", "fire_protection")];
  const PROPOSAL = "33333333-3333-4333-8333-333333333333";

  async function merging(named: readonly Responsibility[] = [arch, struct]) {
    const approvals: MergeApprovalRecord[] = [];
    let branchId = "";
    const base = (): ApprovalSnapshot => ({ responsibilities: named, approvals: [...approvals], leads: [], rules: {} });
    const from: MergeApprovalSource = {
      responsibilitiesFor: async () => base(),
      proposalFor: async () => ({ ...base(), proposal: { id: PROPOSAL, baseModelId: "site-1", branchId, status: "open", proposedBy: avery.id } }),
    };
    const host = await InMemoryBranchHost.start(twoLevels(), {}, from);
    const merge = async (done: Awaited<ReturnType<typeof land>>, who: readonly Responsibility[]) => {
      branchId = done.result.branch.branchId;
      const person = attach(done.served.hub, avery, `m-${branchId}-${who.length}-${approvals.length}`, { modelId: done.result.branch.modelId });
      await settle();
      const ask = async <T extends MergeServerMessage["type"]>(msg: Parameters<typeof person.client.mergeRequest>[0], type: T) => {
        const answer = await person.client.mergeRequest(msg);
        if (answer.type !== type) throw new Error(`${answer.type}: ${JSON.stringify(answer).slice(0, 400)}`);
        return answer as Extract<MergeServerMessage, { type: T }>;
      };
      const { preview } = await ask({ type: "merge_preview" }, "merge_preview_result");
      for (const r of who) {
        const part = preview.parts.find((p) => p.discipline === r.discipline);
        if (part) approvals.push({ responsibilityId: r.id, approverRef: r.party.ref, approverLabel: r.party.label, decision: "approved", seenBranchHead: preview.branchHead, decidedAt: ACCEPTED, deltaDigest: part.deltaDigest });
      }
      const applied = await ask({ type: "merge_apply", proposalId: PROPOSAL }, "merge_apply_result");
      return { preview, applied, main: await host.main.store.head() };
    };
    return { host, merge };
  }

  it("a merge of architecture alone brings it, and the rest can follow", async () => {
    const { host, merge } = await merging();
    const done = await land(host);
    const first = await merge(done, [arch]);
    expect(first.applied.landed.map((l) => l.discipline)).toEqual(["architecture"]);
    expect(first.applied.allLanded).toBe(false);
    expect(recordsIn(first.main).map((el) => el.id)).toEqual(recordsIn(done.head).map((el) => el.id));
    const rest = await merge(done, [struct]);
    expect(rest.applied.allLanded).toBe(true);
    expect(imported(rest.main)).toHaveLength(done.result.landed);
    expect(recordsIn(rest.main)).toHaveLength(1);
  });

  it("a merge of the other disciplines alone doesn't bring it, and it raises no question", async () => {
    const { host, merge } = await merging();
    const done = await land(host);
    const first = await merge(done, [struct]);
    expect(recordsIn(first.main)).toEqual([]);
    expect(first.preview.conflicts).toEqual([]);
    const rest = await merge(done, [arch]);
    expect(rest.applied.allLanded).toBe(true);
    expect(recordsIn(rest.main)).toHaveLength(1);
  });

  describe("an import of building services onto levels the model has", () => {
    const services = mechanicalAndSprinkler().text;
    const input = { source: readIfcFile(services, `sha384:${hash("sha384", services)}`, { sourceId: "ver-mep-1", label: "Services", disciplines: ["mechanical", "fire_protection"] }) };

    it("needs the approvals it needed without the record, and no architect's", async () => {
      const { host, merge } = await merging([mech, fire]);
      const without = await land(host, { source: { ...input.source, file: undefined }, branchName: "No record", sourceKey: "v0" });
      const plain = await merge(without, []);
      const done = await land(host, input);
      expect(recordsIn(done.head)).toHaveLength(1);
      const first = await merge(done, []);
      const needed = (m: typeof plain) => m.preview.parts.map((p) => p.discipline).sort();
      expect(needed(first)).toEqual(needed(plain));
      expect(needed(first)).not.toContain("architecture");
      const all = await merge(done, [mech, fire]);
      expect(all.applied.allLanded).toBe(true);
      expect(recordsIn(all.main).map((el) => el.id)).toEqual(recordsIn(done.head).map((el) => el.id));
    });

    it("comes with the discipline it was given, and two like branches make one record", async () => {
      const { host, merge } = await merging([mech, fire]);
      const [one, two] = [await land(host, input), await land(host, { ...input, branchName: "Twin" })];
      expect(recordsIn(one.head)[0]).toMatchObject({ id: recordsIn(two.head)[0]?.id, partition: { level: "*", zone: "*", discipline: recordsIn(two.head)[0]?.partition?.discipline } });
      const own = recordsIn(one.head)[0]?.partition?.discipline;
      const [mine, other] = own === mech.discipline ? [mech, fire] : [fire, mech];
      expect(recordsIn((await merge(one, [other])).main)).toEqual([]);
      expect(recordsIn((await merge(one, [mine])).main)).toHaveLength(1);
      const again = await merge(two, [mech, fire]);
      expect(again.preview.conflicts).toEqual([]);
      expect(recordsIn(again.main)).toHaveLength(1);
    });
  });

  it("two proposals of one file made from different versions of Main never conflict over it", async () => {
    const { host, merge } = await merging();
    const first = await land(host);
    const onMain = attach(host.main.hub, avery, "main", { modelId: "site-1" });
    await settle();
    onMain.client.submit({ type: "create_level", levelId: "L9", name: "Roof deck", elevationMm: 90_000 } as Command);
    await settle();
    const second = await land(host, { branchName: "Shell again" });
    expect((await merge(first, [arch, struct])).applied.allLanded).toBe(true);
    const again = await merge(second, [arch, struct]);
    expect(again.preview.conflicts).toEqual([]);
    expect(recordsIn(again.main)).toHaveLength(2);
    expect(imported(again.main)).toHaveLength(first.result.landed);
  });

  it("proposing the file again once it is merged brings nothing, and adds no record", async () => {
    const { host, merge } = await merging();
    await merge(await land(host), [arch, struct]);
    const head = await host.main.store.head();
    const result = await landImportOnBranch(depsFor(host), { main: head, source: source(), referenceId: "ref-arch", sourceKey: "v1", branchName: "Once more", actor: avery });
    const open = result.status === "done" ? await (await host.open(result.branch.modelId))?.store.head() : head;
    expect(recordsIn(open ?? head)).toHaveLength(1);
  });
});
