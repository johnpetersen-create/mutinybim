/**
 * @jest-environment node
 *
 * The record of an IFC import (`ifc_import`) on the model server: it lands as the branch's last revision with the
 * digest of the very bytes that were read, the import report still opens its objects, failing to write it leaves the
 * import as it was, and undo, a merge of some disciplines, two proposals of one file and a locked group behave.
 */
import { createHash } from "node:crypto";
import {
  IFC_IMPORT_KIND, elementValues, ifcImportsOf, summarizeChangeset, type BimElement, type Command, type MergeApprovalRecord, type ModelState, type ReadImportSource, type Responsibility,
} from "@permitzip/bim-kernel";
import { InMemoryBranchHost, type ApprovalSnapshot, type MergeApprovalSource, type MergeServerMessage } from "@permitzip/bim-sync";
import { readIfcFile } from "@permitzip/bim-ifc";
import { confirmedProposalObject, proposalObjectFocus } from "../../../../packages/bim-editor/src/editor/ifc-import/proposal-object-focus";
import { architectureAndStructure, hostModel } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { attach, avery, settle } from "../../../../packages/bim-sync/__tests__/support/b8-branch-host";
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
  const [arch, struct] = [lead("1", "architecture"), lead("2", "structure")];
  const PROPOSAL = "33333333-3333-4333-8333-333333333333";

  async function merging() {
    const approvals: MergeApprovalRecord[] = [];
    let branchId = "";
    const base = (): ApprovalSnapshot => ({ responsibilities: [arch, struct], approvals: [...approvals], leads: [], rules: {} });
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
