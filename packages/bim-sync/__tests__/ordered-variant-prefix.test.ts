/** @jest-environment node */
import { lineageStateDigest } from "@permitzip/bim-kernel/lineages";
import { readOrderedVariantPrefix, type OrderedVariantPin, type OrderedVariantSpec } from "../src/branches";
import { expectAnswer } from "./support/b8-branch-host";
import { admit, avery, BASE, editTerminal, expectLineage, riley, startCopies, type Session } from "./support/w11-copies";

async function save(session: Session, lineageId: string): Promise<OrderedVariantPin> {
  const { version } = expectAnswer(await session.client.request({ type: "version_save", name: `Saved ${lineageId}` }), "version_saved");
  return { lineageId, versionId: version.versionId, revision: version.revision };
}

it("verifies selected consecutive copy-of-copy pins, never opens later steps or mutates any model", async () => {
  const env = await startCopies();
  const sessions: Session[] = [];
  const connect = async (id: string, who = avery) => {
    const session = await admit(env, who, id);
    sessions.push(session);
    return session;
  };
  try {
    const main = await connect(BASE);
    const frozen = await save(main, "main");
    const copy = async (parent: Session, previous: OrderedVariantPin, id: string, cfm: number) => {
      const created = expectLineage(await parent.ask({ type: "lineage_create", name: id, role: "proposal",
        from: previous.lineageId, fromRevision: previous.revision }), "lineage_saved").lineage;
      const modelId = `${BASE}~${created.id}`;
      const session = await connect(modelId);
      expect(await editTerminal(session, cfm)).toEqual({ status: "committed" });
      return { id, modelId, session, saved: await save(session, created.id) };
    };
    const a = await copy(main, frozen, "deduct-a", 310);
    const b = await copy(a.session, a.saved, "deduct-b", 320);
    const c = await copy(b.session, b.saved, "deduct-c", 330);
    const sibling = await copy(main, frozen, "sibling", 340);
    const order = [a, b, c].map(({ id, saved }) => ({ id, saved }));
    const spec = { modelId: BASE, base: frozen, order, selected: [a.id, b.id] } satisfies OrderedVariantSpec;
    const reviewing = await Promise.all([BASE, a.modelId, b.modelId].map((id) => connect(id, riley)));
    expect(reviewing.every((session) => !session.principal.canWrite)).toBe(true);
    const readers = new Map(reviewing.map((s, i) => [[BASE, a.modelId, b.modelId][i]!, s.client]));
    const digest = () => Promise.all([BASE, a.modelId, b.modelId, c.modelId].map(async (id) => lineageStateDigest((await (await env.host.open(id))!.store.head()))));
    const head = await digest();
    const request = jest.spyOn(reviewing[0]!.client, "request");
    for (const invalid of [new Array<string>(1), [b.id], [a.id, c.id], [b.id, a.id], [a.id, a.id]]) {
      expect(await readOrderedVariantPrefix(readers, { ...spec, selected: invalid })).toEqual({ state: "not_reviewed", reason: "selection" });
    }
    expect(await readOrderedVariantPrefix(readers, { ...spec, order: new Array<typeof order[number]>(1), selected: [] }))
      .toEqual({ state: "not_reviewed", reason: "selection" });
    // An empty form value must not be mistaken for an explicit choice of no deductions.
    expect(await readOrderedVariantPrefix(readers, Object.assign({}, spec, { selected: "" })))
      .toEqual({ state: "not_reviewed", reason: "selection" });
    expect(request).not.toHaveBeenCalled();
    expect(await readOrderedVariantPrefix(readers, { ...spec, selected: [] })).toEqual({ state: "verified_prefix", modelId: BASE, base: frozen, selected: [], purpose: "review_only" });
    expect(await readOrderedVariantPrefix(readers, spec)).toEqual({ state: "verified_prefix", modelId: BASE, base: frozen, selected: order.slice(0, 2), purpose: "review_only" });
    expect(await digest()).toEqual(head);
    expect(await readOrderedVariantPrefix(readers, { ...spec, selected: [a.id, b.id, c.id] })).toEqual({ state: "not_reviewed", reason: "unavailable" });
    expect(await readOrderedVariantPrefix(new Map([...readers, [sibling.modelId, sibling.session.client]]), {
      ...spec, order: [order[0]!, { id: b.id, saved: sibling.saved }, order[2]!],
    })).toEqual({ state: "not_reviewed", reason: "lineage" });
    expect(await readOrderedVariantPrefix(readers, { ...spec, base: { ...frozen, versionId: "not-a-named-version" } })).toEqual({ state: "not_reviewed", reason: "saved_head" });
    expect(await editTerminal(main, 350)).toEqual({ status: "committed" });
    expect(await readOrderedVariantPrefix(readers, spec)).toMatchObject({ state: "verified_prefix", base: frozen });
    expect(await editTerminal(a.session, 355)).toEqual({ status: "committed" });
    expect(await readOrderedVariantPrefix(readers, spec)).toEqual({ state: "not_reviewed", reason: "saved_head" });
    expect(request.mock.calls.every(([message]) => message.type === "version_list")).toBe(true);
  } finally { sessions.forEach(({ client }) => client.dispose()); }
});

it("does not infer access to a private optional next step from an admitted and valid base", async () => {
  const env = await startCopies();
  const main = await admit(env, avery, BASE);
  const reader = await admit(env, riley, BASE);
  let privateWriter: Session | undefined;
  try {
    const frozen = await save(main, "main");
    const copy = expectLineage(await main.ask({ type: "lineage_create", name: "Private option", role: "shop" }), "lineage_saved").lineage;
    const modelId = `${BASE}~${copy.id}`;
    privateWriter = await admit(env, avery, modelId);
    expect(await editTerminal(privateWriter, 310)).toEqual({ status: "committed" });
    const selected = await save(privateWriter, copy.id);
    await expect(admit(env, riley, modelId)).rejects.toThrow();
    const readers = new Map([[BASE, reader.client]]);
    expect(await readOrderedVariantPrefix(readers, { modelId: BASE, base: frozen, order: [{ id: "private-a", saved: selected }], selected: ["private-a"] })).toEqual({ state: "not_reviewed", reason: "unavailable" });
  } finally { main.client.dispose(); reader.client.dispose(); privateWriter?.client.dispose(); }
});
