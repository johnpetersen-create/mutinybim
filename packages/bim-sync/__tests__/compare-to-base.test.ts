/** @jest-environment node */
import { lineageStateDigest } from "@permitzip/bim-kernel/lineages";
import type { CompareToBasePin } from "@permitzip/bim-kernel";
import { readCompareToBase, readCompareToBaseWithSnapshots, type CompareToBaseSpec } from "../src/branches";
import { expectAnswer } from "./support/b8-branch-host";
import { admit, avery, BASE, editTerminal, expectLineage, riley, startCopies, type Session } from "./support/w11-copies";

async function save(session: Session, lineageId: string): Promise<CompareToBasePin> {
  const { version } = expectAnswer(await session.client.request({ type: "version_save", name: `Saved ${lineageId}` }), "version_saved");
  return { lineageId, versionId: version.versionId, revision: version.revision };
}

it("compares options branched from the saved base, refuses others and changes no model (#2353)", async () => {
  const env = await startCopies();
  const sessions: Session[] = [];
  const connect = async (id: string, who = avery) => {
    const session = await admit(env, who, id);
    sessions.push(session);
    return session;
  };
  try {
    const main = await connect(BASE);
    const base = await save(main, "main");
    const option = async (name: string, from: CompareToBasePin, edit?: number) => {
      const created = expectLineage(await main.ask({ type: "lineage_create", name, role: "proposal", from: from.lineageId, fromRevision: from.revision }), "lineage_saved").lineage;
      const modelId = `${BASE}~${created.id}`;
      const session = await connect(modelId);
      if (edit !== undefined) expect(await editTerminal(session, edit)).toEqual({ status: "committed" });
      return { modelId, session, saved: await save(session, created.id) };
    };
    const west = await option("west", base, 310);
    const east = await option("east", base);
    expect(await editTerminal(main, 280, "sd-2")).toEqual({ status: "committed" });
    const later = await option("later", await save(main, "main"), 330);

    const reviewers = await Promise.all([BASE, west.modelId, east.modelId, later.modelId].map((id) => connect(id, riley)));
    expect(reviewers.every((s) => !s.principal.canWrite)).toBe(true);
    const readers = new Map(reviewers.map((s, i) => [[BASE, west.modelId, east.modelId, later.modelId][i]!, s.client]));
    const spec: CompareToBaseSpec = {
      modelId: BASE, base,
      elementIds: ["sd-1", "sd-2", "ahu-1", "not-here"],
      interfaces: [{ id: "supply", label: "Supply to room 1", elementIds: ["ahu-1", "sd-1"] }, { id: "room-2", label: "Room 2", elementIds: ["sd-2"] },
        { id: "ghost", label: "Missing member", elementIds: ["not-here"] }],
      options: [{ id: "west", saved: west.saved }, { id: "east", saved: east.saved }, { id: "later", saved: later.saved }],
    };
    const digest = () => Promise.all([BASE, west.modelId, east.modelId, later.modelId].map(async (id) => lineageStateDigest(await (await env.host.open(id))!.store.head())));
    const before = await digest();
    for (const malformed of [
      { id: "sd-1" },
      { id: "sd-1", kind: "terminal", version: 1 },
      { id: "sd-1", kind: "terminal", version: 1, authoredRev: {} },
      { id: "sd-1", kind: "wall", version: 1, authoredRev: {} },
      { id: "sd-1", kind: "unregistered.part", version: 1, authoredRev: {} },
    ]) for (const id of [BASE, west.modelId]) {
      const client = readers.get(id)!;
      const direct = client.request.bind(client);
      const spy = jest.spyOn(client, "request").mockImplementation(async (message) => {
        const reply = await direct(message);
        return reply.type === "state_at_result" ? { ...reply, elements: { ...reply.elements, "sd-1": malformed as never } } : reply;
      });
      const invalid = await readCompareToBase(readers, spec);
      spy.mockRestore();
      if (id === BASE) expect(invalid).toEqual({ state: "not_reviewed", reason: "base" });
      else expect(invalid.state === "compared" && invalid.options[0]).toMatchObject({ state: "not_comparable", reason: "unavailable" });
    }
    const review = await readCompareToBase(readers, spec);
    expect(review).toMatchObject({ state: "compared", purpose: "review_only", base });
    if (review.state !== "compared") throw new Error("not compared");
    const [w, e, l] = review.options;
    expect(w).toMatchObject({ id: "west", state: "compared", saved: west.saved, added: [], removed: [], unchanged: ["sd-2"],
      unresolved: [{ id: "not-here", reason: "absent_both" }],
      interfaces: [{ id: "supply", state: "changed", changedIds: ["ahu-1", "sd-1"] }, { id: "room-2", state: "unchanged", changedIds: [] }, { id: "ghost", state: "unresolved", unresolvedIds: ["not-here"] }] });
    // The unit's total airflow follows the terminal it serves, so it reads as changed too.
    expect(w?.state === "compared" && w.changed).toEqual([{ id: "sd-1", kind: "terminal", categories: ["parameters", "other"] }, { id: "ahu-1", kind: "equipment", categories: ["other"] }]);
    // Main's later edit to sd-2 is not part of either option: each is read at its own saved revision against the saved base.
    expect(e).toMatchObject({ id: "east", state: "compared", changed: [], unchanged: ["sd-1", "sd-2", "ahu-1"] });
    expect(l).toEqual({ id: "later", state: "not_comparable", reason: "lineage" });
    // A generated ID (e.g. my6st3105q3z6) can contain an airflow by chance.
    // Only mask exact input IDs in their own fields. Scan the rest, including unexpected keys.
    const pins = [base, west.saved, east.saved];
    const report = JSON.stringify(review, (key, value: unknown) =>
      (key === "versionId" || key === "lineageId") && pins.some(pin => pin[key] === value) ? "<known id>" : value);
    expect(report).not.toMatch(/310|280|330|cfm/i);
    expect(await digest()).toEqual(before);

    // An option this caller cannot read is reported, not compared and not dropped.
    const partial = await readCompareToBase(new Map([...readers].filter(([id]) => id !== east.modelId)), spec);
    expect(partial.state === "compared" && partial.options[1]).toEqual({ id: "east", state: "not_comparable", reason: "unavailable" });
    // A save after the chosen one could hide a rebase: the chosen version must still be the branch's latest.
    expect(await editTerminal(west.session, 315)).toEqual({ status: "committed" });
    const moved = await readCompareToBase(readers, spec);
    expect(moved.state === "compared" && moved.options[0]).toEqual({ id: "west", state: "not_comparable", reason: "saved_head" });
    // A base that is not a saved version of its line is not read.
    expect(await readCompareToBase(readers, { ...spec, base: { ...base, versionId: "not-saved" } })).toEqual({ state: "not_reviewed", reason: "base" });
    expect(await readCompareToBase(new Map(), spec)).toEqual({ state: "not_reviewed", reason: "base" });
  } finally { sessions.forEach(({ client }) => client.dispose()); }
});

it("refuses a wrong request before reading anything", async () => {
  const env = await startCopies();
  const main = await admit(env, avery, BASE);
  try {
    const base = await save(main, "main");
    const request = jest.spyOn(main.client, "request");
    const readers = new Map([[BASE, main.client]]);
    const good: CompareToBaseSpec = { modelId: BASE, base, elementIds: ["sd-1"], options: [{ id: "a", saved: { lineageId: "a", versionId: "v", revision: 1 } }] };
    const bad: CompareToBaseSpec[] = [
      { ...good, options: [] },
      { ...good, elementIds: [] },
      { ...good, elementIds: ["sd-1", "sd-1"] },
      { ...good, options: [good.options[0]!, good.options[0]!] },
      { ...good, options: [{ id: "a", saved: { ...base } }] },
      { ...good, interfaces: [{ id: "x", label: "X", elementIds: ["sd-2"] }] },
      { ...good, interfaces: [{ id: "x", label: " ", elementIds: ["sd-1"] }] },
      Object.assign({}, good, { elementIds: "sd-1" }),
    ];
    for (const spec of bad) expect(await readCompareToBase(readers, spec)).toMatchObject({ state: "not_reviewed", reason: "selection", problem: expect.any(String) });
    expect(request).not.toHaveBeenCalled();
  } finally { main.client.dispose(); }
});

it("readCompareToBaseWithSnapshots captures sanitized base and comparable option snapshots, excludes non-comparable branches, and strips private notes (#2353 / #2262)", async () => {
  const env = await startCopies();
  const sessions: Session[] = [];
  const connect = async (id: string, who = avery) => {
    const session = await admit(env, who, id);
    sessions.push(session);
    return session;
  };
  try {
    const main = await connect(BASE);
    const base = await save(main, "main");
    const createdWest = expectLineage(await main.ask({ type: "lineage_create", name: "west", role: "proposal", from: "main", fromRevision: base.revision }), "lineage_saved").lineage;
    const westModel = `${BASE}~${createdWest.id}`;
    const westSession = await connect(westModel);
    expect(await editTerminal(westSession, 315, "sd-1")).toEqual({ status: "committed" });
    const westSaved = await save(westSession, createdWest.id);

    // Advance Main after base so historical base snapshot reconstruction is exercised!
    expect(await editTerminal(main, 290, "sd-2")).toEqual({ status: "committed" });
    const laterMain = await save(main, "main");
    const createdLater = expectLineage(await main.ask({ type: "lineage_create", name: "later", role: "proposal", from: "main", fromRevision: laterMain.revision }), "lineage_saved").lineage;
    const laterModel = `${BASE}~${createdLater.id}`;
    const laterSession = await connect(laterModel);
    expect(await editTerminal(laterSession, 340, "sd-1")).toEqual({ status: "committed" });
    const laterSaved = await save(laterSession, createdLater.id);

    const reviewers = await Promise.all([BASE, westModel, laterModel].map((id) => connect(id, riley)));
    const readers = new Map(reviewers.map((s, i) => [[BASE, westModel, laterModel][i]!, s.client]));

    // Inject a private note onto a confirmed element to verify sanitizeModelSnapshot strips it!
    const westHead = readers.get(westModel)!.confirmedModel()!;
    const origSd1 = westHead.elements["sd-1"]!;
    Object.assign(westHead.elements, { "sd-1": { ...origSd1, privateNote: "TOP SECRET COST NOTE" } });

    const out = await readCompareToBaseWithSnapshots(readers, {
      modelId: BASE,
      base,
      elementIds: ["sd-1", "sd-2", "ahu-1"],
      options: [
        { id: "west", saved: westSaved },
        { id: "later", saved: laterSaved },
      ],
    });
    expect(out.review.state).toBe("compared");
    expect(out.snapshots?.available).toBe(true);
    if (!out.snapshots?.available) throw new Error("Expected snapshots");
    // Base snapshot reconstructed to base.revision (NOT Main's later edit to sd-2!).
    expect(out.snapshots.base.revision).toBe(base.revision);
    // Only comparable option ("west") gets a snapshot; "later" (lineage mismatch) is NEVER included.
    expect(out.snapshots.options.map((o) => o.id)).toEqual(["west"]);
    expect(out.snapshots.options[0]?.changedIds).toContain("sd-1");
    expect(out.snapshots.options[0]?.changedIds).not.toContain("sd-2");
    // Private note is completely stripped from snapshots!
    expect(JSON.stringify(out.snapshots)).not.toContain("TOP SECRET COST NOTE");
  } finally {
    sessions.forEach(({ client }) => client.dispose());
  }
});
