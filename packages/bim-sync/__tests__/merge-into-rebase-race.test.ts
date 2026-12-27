/**
 * @jest-environment node
 *
 * A rebase can land at any point while an approved branch merge is worked out, and it can bring a branch back to
 * the same revision number with other work. Each test holds the merge at one point, rebases a branch there, and
 * checks that only what was previewed can land.
 */
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { InMemoryBranchHost, MERGE_INTO_REBASED, MERGE_INTO_STALE } from "../src";
import { attach, avery, expectAnswer, settle, startHost, type Attached } from "./support/b8-branch-host";

type Side = "study" | "target";
const SIDES: readonly Side[] = ["study", "target"];

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}

/** Two branches from Main, each with two levels of its own, and the merge a person previewed. */
async function previewed(starting: ReturnType<typeof startHost> = startHost()) {
  const host = await starting;
  const main = attach(host.main.hub, avery, "main", { modelId: "site-1" });
  await settle();
  const make = async (name: string) => {
    const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name }), "branch_saved");
    const served = await host.open(branch.modelId);
    if (!served) throw new Error(`${name} not served`);
    const on = attach(served.hub, avery, name, { modelId: branch.modelId });
    await settle();
    return { ...branch, on, store: served.store, head: () => served.store.head() };
  };
  const level = async (who: Attached, id: string, elevationMm: number) => {
    const n = who.outcomes.length;
    who.client.submit({ type: "create_level", levelId: id, name: id, elevationMm });
    for (let i = 0; i < 40 && who.outcomes.length === n; i++) await settle();
    expect(who.outcomes[n]?.status).toBe("committed");
  };
  const at = { study: await make("Study"), target: await make("Target") };
  await level(at.study.on, "own-1", 10_000);
  await level(at.study.on, "own-2", 11_000);
  await level(at.target.on, "tgt-1", 12_000);
  await level(at.target.on, "tgt-2", 13_000);
  const request = { type: "branch_merge_into" as const, source: at.study.branchId, target: at.target.branchId };
  const preview = expectAnswer(await main.client.request({ ...request, preview: true }), "branch_merge_into_result");
  expect([...preview.creates].sort()).toEqual(["own-1", "own-2"]);
  const { sourceHead, targetHead, sourceStart, targetStart } = preview;
  return {
    host, main, ...at,
    apply: () => main.client.request({ ...request, closeSource: true, expect: { sourceHead, targetHead, sourceStart, targetStart } }),
    preview: () => main.client.request({ ...request, preview: true }),
    editStudy: () => level(at.study.on, "late", 15_000),
    /** Two revisions fold into one on top of Main's new one: the same number, now with "from-main" under it. */
    rebase: async (side: Side) => {
      const before = (await at[side].head()).revision;
      await level(main, "from-main", 14_000);
      expectAnswer(await at[side].on.client.request({ type: "branch_rebase" }), "branch_rebase_result");
      const now = await at[side].head();
      expect(now.revision).toBe(before);
      expect(now.elements["from-main"]).toBeDefined();
    },
    landed: async () => {
      const { elements } = await at.target.head();
      return ["own-1", "own-2", "from-main"].filter((id) => elements[id]);
    },
    studyState: async () => (await host.registry.get(at.study.modelId))?.state,
  };
}
type Merge = Awaited<ReturnType<typeof previewed>>;

/** Rebase once the merge has read both branch records and asks for their histories. */
function rebaseDuringRead(m: Merge, side: Side) {
  const line = m.host.line.bind(m.host);
  let calls = 0;
  let rebased: Promise<void> | undefined;
  jest.spyOn(m.host, "line").mockImplementation(async (id) => {
    // Only the merge's own two reads wait. What the rebase reads goes straight through.
    if (++calls <= 2) await (rebased ??= Promise.resolve().then(() => m.rebase(side)));
    return line(id);
  });
}

/** Rebase once the merge has read the branch list and not yet anything else. */
function rebaseAfterList(m: Merge, side: Side) {
  const rows = m.host.registry.rows.bind(m.host.registry);
  let rebased = false;
  jest.spyOn(m.host.registry, "rows").mockImplementation(async (id) => {
    const list = await rows(id);
    if (!rebased) {
      rebased = true;
      await m.rebase(side);
    }
    return list;
  });
}

/** Run `act` once the merge is planned and checked, as it goes to the target's commit queue. */
async function atSave(m: Merge, act: () => Promise<() => Promise<void>>) {
  const served = await m.host.open(m.target.modelId);
  if (!served) throw new Error("Target not served");
  const submit = served.sequencer.submit.bind(served.sequencer);
  const seen = jest.fn();
  jest.spyOn(served.sequencer, "submit").mockImplementation(async (request, server) => {
    if (request.command.type !== "merge_branch_part") return submit(request, server);
    seen();
    const finish = await act();
    const [outcome] = await Promise.all([submit(request, server), finish()]);
    return outcome;
  });
  return () => expect(seen).toHaveBeenCalledTimes(1);
}
const rebaseBeforeSave = (m: Merge, side: Side) => atSave(m, async () => {
  await m.rebase(side);
  return async () => {};
});

/** A rebase that has replaced the branch's work and not yet its record. `finish` lets it store the record. */
async function rebaseHalfway(m: Merge, side: Side) {
  const store = m.host.registry.rebase.bind(m.host.registry);
  const [halfway, release] = [gate(), gate()];
  jest.spyOn(m.host.registry, "rebase").mockImplementation(async (id, revision) => {
    halfway.open();
    await release.opened;
    return store(id, revision);
  });
  const done = m.rebase(side);
  await halfway.opened;
  return async () => {
    for (let i = 0; i < 10; i++) await settle();
    release.open();
    await done;
  };
}

/** The hosted server's order: the database shows the new record before the open branch shows the new work. */
async function rebaseRecordFirst(m: Merge, side: Side) {
  const { store, modelId } = m[side];
  const replace = store.replaceBranchState.bind(store);
  const record = m.host.registry.rebase.bind(m.host.registry);
  const [halfway, release] = [gate(), gate()];
  jest.spyOn(store, "replaceBranchState").mockImplementation(async (model, own) => {
    await record(modelId, (await m.host.main.store.head()).revision);
    halfway.open();
    await release.opened;
    await replace(model, own);
  });
  const done = m.rebase(side);
  await halfway.opened;
  return async () => {
    for (let i = 0; i < 10; i++) await settle();
    release.open();
    await done;
  };
}

afterEach(() => jest.restoreAllMocks());

const REFUSED = { type: "request_refused", reason: MERGE_INTO_STALE };

describe("a rebase to the same revision number while a branch merge is applied", () => {
  it("lands what was previewed when nothing moved", async () => {
    const m = await previewed();
    expect(await m.apply()).toMatchObject({ status: "merged", sourceClosed: true });
    expect(await m.studyState()).toBe("closed");
    expect(await m.landed()).toEqual(["own-1", "own-2"]);
  });

  it.each(SIDES)("refuses when the %s was rebased before the apply", async (side) => {
    const m = await previewed();
    await m.rebase(side);
    expect(await m.apply()).toMatchObject(REFUSED);
    expect(await m.landed()).toEqual(side === "target" ? ["from-main"] : []);
    expect(await m.studyState()).toBe("open");
  });

  it.each(SIDES)("refuses when the %s is rebased after its record was read", async (side) => {
    const m = await previewed();
    rebaseDuringRead(m, side);
    expect(await m.apply()).toMatchObject(REFUSED);
    expect(await m.landed()).toEqual(side === "target" ? ["from-main"] : []);
    expect(await m.studyState()).toBe("open");
  });

  it.each(SIDES)("refuses when a rebase of the %s is only half stored", async (side) => {
    const m = await previewed();
    const finish = await rebaseHalfway(m, side);
    const [answer] = await Promise.all([m.apply(), finish()]);
    expect(answer).toMatchObject(REFUSED);
    expect(await m.landed()).toEqual(side === "target" ? ["from-main"] : []);
    expect(await m.studyState()).toBe("open");
  });

  it("refuses when a rebase of the source starts during the read and is still half stored after it", async () => {
    const m = await previewed();
    const line = m.host.line.bind(m.host);
    let calls = 0;
    let finish: Promise<() => Promise<void>> | undefined;
    let finished: Promise<void> | undefined;
    jest.spyOn(m.host, "line").mockImplementation(async (id) => {
      const call = ++calls;
      if (call <= 2) {
        finish ??= Promise.resolve().then(() => rebaseHalfway(m, "study"));
        const release = await finish;
        if (call === 2) finished = release();
      }
      return line(id);
    });
    expect(await m.apply()).toMatchObject(REFUSED);
    await finished;
    expect(await m.landed()).toEqual([]);
  });

  it("previews the work its record names when a rebase stores the record first", async () => {
    const m = await previewed();
    const finish = await rebaseRecordFirst(m, "study");
    const [answer] = await Promise.all([m.preview(), finish()]);
    const seen = expectAnswer(answer, "branch_merge_into_result");
    expect(seen.sourceStart).toBe(`main@${(await m.host.main.store.head()).revision}`);
    expect([...seen.creates].sort()).toEqual(["from-main", "own-1", "own-2"]);
  });

  it("refuses when the target is rebased just before the save", async () => {
    const m = await previewed();
    const held = await rebaseBeforeSave(m, "target");
    expect(await m.apply()).toMatchObject(REFUSED);
    held();
    expect(await m.landed()).toEqual(["from-main"]);
    expect(await m.studyState()).toBe("open");
  });

  it("still lands only the previewed work when the source is rebased just before the save", async () => {
    const m = await previewed();
    const held = await rebaseBeforeSave(m, "study");
    const result = expectAnswer(await m.apply(), "branch_merge_into_result");
    held();
    expect(result.status).toBe("merged");
    expect(result.sourceClosed).toBeUndefined();
    expect(result.message).toContain("Check the source branch");
    expect(await m.landed()).toEqual(["own-1", "own-2"]);
    expect(await m.studyState()).toBe("open");
    expect(m.host.registry.pinnedRevisions("site-1")).toContain((await m.host.main.store.head()).revision);
  });

  it("keeps a source edit made during the target save open for the next merge", async () => {
    const m = await previewed();
    const held = await atSave(m, async () => {
      await m.editStudy();
      return async () => {};
    });
    const result = expectAnswer(await m.apply(), "branch_merge_into_result");
    held();
    expect(result.status).toBe("merged");
    expect(result.sourceClosed).toBeUndefined();
    expect(await m.landed()).toEqual(["own-1", "own-2"]);
    expect((await m.target.head()).elements.late).toBeUndefined();
    expect((await m.study.head()).elements.late).toBeDefined();
    expect(await m.studyState()).toBe("open");
  });

  it("keeps the source open when the caller loses edit access after landing", async () => {
    const m = await previewed();
    const served = await m.host.open(m.target.modelId);
    if (!served) throw new Error("Target not served");
    const submit = served.sequencer.submit.bind(served.sequencer);
    jest.spyOn(served.sequencer, "submit").mockImplementation(async (request, server) => {
      const outcome = await submit(request, server);
      m.host.main.hub.setPrincipal("main", { actorId: avery.id, canWrite: false });
      return outcome;
    });
    const result = expectAnswer(await m.apply(), "branch_merge_into_result");
    expect(result.status).toBe("merged");
    expect(result.sourceClosed).toBeUndefined();
    expect(await m.landed()).toEqual(["own-1", "own-2"]);
    expect(await m.studyState()).toBe("open");
  });

  it("refuses when a rebase of the target is half stored as the merge is saved", async () => {
    const m = await previewed();
    const held = await atSave(m, () => rebaseHalfway(m, "target"));
    expect(await m.apply()).toMatchObject(REFUSED);
    held();
    expect(await m.landed()).toEqual(["from-main"]);
  });

  it.each(SIDES)("asks for a new preview when the %s is rebased after the branch list was read", async (side) => {
    const m = await previewed();
    rebaseAfterList(m, side);
    expect(await m.preview()).toMatchObject({ type: "request_refused", reason: MERGE_INTO_REBASED });
    expect(await m.preview()).toMatchObject({ status: "preview" });
  });

  it.each(SIDES)("asks for a new preview when the %s is rebased while one is worked out", async (side) => {
    const m = await previewed();
    rebaseDuringRead(m, side);
    expect(await m.preview()).toMatchObject({ type: "request_refused", reason: MERGE_INTO_REBASED });
    expect(await m.preview()).toMatchObject({ status: "preview" });
  });

  it("answers a preview while an edit on the target is still being written", async () => {
    let writing: Promise<void> = Promise.resolve();
    const m = await previewed(InMemoryBranchHost.start(createDemoModel("site-1"), {}, null, {}, undefined, { save: () => writing }));
    const disk = gate();
    writing = disk.opened;
    m.target.on.client.submit({ type: "create_level", levelId: "tgt-3", name: "tgt-3", elevationMm: 15_000 });
    await settle();
    let answer: unknown;
    const asked = m.preview().then((reply) => { answer = reply; });
    for (let i = 0; i < 10 && !answer; i++) await settle();
    expect(answer).toMatchObject({ status: "preview" });
    disk.open();
    await asked;
  });
});
