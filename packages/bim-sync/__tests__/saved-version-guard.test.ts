/** @jest-environment node */
import type { Actor, CompareToBasePin } from "@permitzip/bim-kernel";
import { readCompareToBase, readSavedVersionEditGuard, type SavedVersionEditGuardReader } from "../src/branches";
import { expectAnswer } from "./support/b8-branch-host";
import { admit, avery, BASE, editTerminal, expectLineage, riley, startCopies, type Session } from "./support/w11-copies";

const morgan: Actor = { id: "user-morgan", name: "Morgan", kind: "human" };

function guardReaderOf(session: Session): SavedVersionEditGuardReader {
  const b = session.client.branch();
  return {
    request: (msg) => session.client.request(msg),
    model: () => ({ modelId: session.client.confirmedModel()!.modelId }),
    branch: () => (b ? { branchId: b.branchId, name: b.name, baseRevision: b.baseRevision } : null),
  };
}

async function save(session: Session, name: string) {
  return expectAnswer(await session.client.request({ type: "version_save", name }), "version_saved").version;
}

describe("readSavedVersionEditGuard (#2353 / #3485)", () => {
  it("passes for a single editor across saves and refuses when another editor intervenes between two saved versions", async () => {
    const env = await startCopies();
    env.members.set(BASE, morgan.id, "editor");
    const sessions: Session[] = [];
    const connect = async (id: string, who: Actor = avery) => {
      const s = await admit(env, who, id);
      sessions.push(s);
      return s;
    };
    try {
      const main = await connect(BASE, avery);
      const created = expectLineage(await main.ask({ type: "lineage_create", name: "west-option", role: "proposal" }), "lineage_saved").lineage;
      const branchModel = `${BASE}~${created.id}`;
      env.copies.grant(BASE, created.id, morgan.id, "edit");

      const branchAvery = await connect(branchModel, avery);
      const branchMorgan = await connect(branchModel, morgan);

      // Main is refused as not_a_branch.
      expect(await readSavedVersionEditGuard(guardReaderOf(main), { version: "anything" })).toMatchObject({
        status: "refused",
        reason: "not_a_branch",
      });

      // First edit + first save by Avery: clean from branch base.
      expect(await editTerminal(branchAvery, 310)).toEqual({ status: "committed" });
      const v1 = await save(branchAvery, "West v1");
      expect(await readSavedVersionEditGuard(guardReaderOf(branchAvery), { version: "West v1" })).toEqual({
        status: "clean",
        branchId: created.id,
        branchName: "west-option",
        revision: v1.revision,
        versionId: v1.versionId,
        versionName: "West v1",
        fromRevision: created.parent!.revision,
        checkedRevisions: 1,
      });

      // Second edit + second save by Avery: clean between v1 and v2 (both automatic and explicit previousVersion).
      expect(await editTerminal(branchAvery, 320)).toEqual({ status: "committed" });
      const v2 = await save(branchAvery, "West v2");
      expect(await readSavedVersionEditGuard(guardReaderOf(branchAvery), { version: "West v2" })).toEqual({
        status: "clean",
        branchId: created.id,
        branchName: "west-option",
        revision: v2.revision,
        versionId: v2.versionId,
        versionName: "West v2",
        fromRevision: v1.revision,
        previousVersionId: v1.versionId,
        previousVersionName: "West v1",
        checkedRevisions: 1,
      });

      // Now Morgan makes an intervening edit between v2 and v3, then Avery edits and saves v3.
      expect(await editTerminal(branchMorgan, 330)).toEqual({ status: "committed" });
      const morganRev = branchMorgan.client.confirmedModel()!.revision;
      expect(await editTerminal(branchAvery, 340)).toEqual({ status: "committed" });
      const v3 = await save(branchAvery, "West v3");

      // Automatic previous save (v2 -> v3) refuses because Morgan edited at morganRev.
      const refusedAuto = await readSavedVersionEditGuard(guardReaderOf(branchAvery), { version: "West v3" });
      expect(refusedAuto).toMatchObject({
        status: "refused",
        reason: "intervening_edits",
        versionId: v3.versionId,
        previousVersionId: v2.versionId,
        interveningRevisions: [morganRev],
        interveningActorCount: 1,
      });
      expect(refusedAuto.status === "refused" && refusedAuto.message).toMatch(new RegExp(`r${morganRev}`));

      // Explicit earlier previousVersion (v1 -> v3) also catches Morgan's intervening edit.
      const refusedExplicit = await readSavedVersionEditGuard(guardReaderOf(branchAvery), { version: v3.versionId, previousVersion: v1.versionId });
      expect(refusedExplicit).toMatchObject({
        status: "refused",
        reason: "intervening_edits",
        previousVersionId: v1.versionId,
        interveningRevisions: [morganRev],
        interveningActorCount: 1,
      });

      // A later edit after v3 makes v3 stale (not_at_saved_head).
      expect(await editTerminal(branchAvery, 350)).toEqual({ status: "committed" });
      expect(await readSavedVersionEditGuard(guardReaderOf(branchAvery), { version: "West v3" })).toMatchObject({
        status: "refused",
        reason: "not_at_saved_head",
      });

      // Morgan saves v4 after Avery edited: boundary_actor_mismatch / intervening_edits!
      const v4 = await save(branchMorgan, "West v4");
      const refusedBoundary = await readSavedVersionEditGuard(guardReaderOf(branchAvery), { version: v4.versionId, previousVersion: v3.versionId });
      expect(refusedBoundary).toMatchObject({
        status: "refused",
        reason: "boundary_actor_mismatch",
      });
    } finally {
      sessions.forEach(({ client }) => client.dispose());
    }
  });

  it("fails closed when undo_history is refused or incomplete", async () => {
    const stub: SavedVersionEditGuardReader = {
      model: () => ({ modelId: "m~b1" }),
      branch: () => ({ branchId: "b1", name: "Opt B1", baseRevision: 1 }),
      request: async (msg) => {
        if (msg.type === "version_list") {
          return {
            type: "versions",
            requestId: "r1",
            head: 4,
            versions: [
              { versionId: "v1", modelId: "m~b1", revision: 2, name: "V1", savedBy: "u1", savedAt: "2026-01-01T00:00:00Z" },
              { versionId: "v2", modelId: "m~b1", revision: 4, name: "V2", savedBy: "u1", savedAt: "2026-01-01T00:01:00Z" },
            ],
          };
        }
        return { type: "request_refused", requestId: "r2", reason: "History pruned." };
      },
    };
    const res = await readSavedVersionEditGuard(stub, { version: "V2" });
    expect(res).toMatchObject({ status: "refused", reason: "history_incomplete", message: "History pruned." });
  });
});

describe("rebase saved-version pointer invalidation (#3219 / #2353)", () => {
  it("invalidates post-fork saved versions on a rebased branch even when the rebased head reuses the same revision number, while keeping Main and sibling saves intact", async () => {
    const env = await startCopies();
    const sessions: Session[] = [];
    const connect = async (id: string, who: Actor = avery) => {
      const s = await admit(env, who, id);
      sessions.push(s);
      return s;
    };
    try {
      const main = await connect(BASE, avery);
      const baseVer = await save(main, "Base");
      const basePin: CompareToBasePin = { lineageId: "main", versionId: baseVer.versionId, revision: baseVer.revision };

      // Create two sibling option branches from Base (rev 0).
      const westLine = expectLineage(await main.ask({ type: "lineage_create", name: "west", role: "proposal", from: "main", fromRevision: baseVer.revision }), "lineage_saved").lineage;
      const eastLine = expectLineage(await main.ask({ type: "lineage_create", name: "east", role: "proposal", from: "main", fromRevision: baseVer.revision }), "lineage_saved").lineage;
      const westModel = `${BASE}~${westLine.id}`;
      const eastModel = `${BASE}~${eastLine.id}`;
      const west = await connect(westModel, avery);
      const east = await connect(eastModel, avery);

      // Save a version at the fork point on west, then make 2 own edits -> rev base+2, and save "West pre-rebase".
      const westAtFork = await save(west, "West at fork");
      expect(await editTerminal(west, 310, "sd-1")).toEqual({ status: "committed" });
      expect(await editTerminal(west, 325, "sd-1")).toEqual({ status: "committed" });
      const westPreRebase = await save(west, "West pre-rebase");
      const preRebaseRev = westPreRebase.revision;

      // Make an edit and save on sibling east.
      expect(await editTerminal(east, 290, "sd-1")).toEqual({ status: "committed" });
      const eastSaved = await save(east, "East saved");

      // Advance Main by 1 disjoint edit on sd-2 -> rev base+1.
      // When west rebases onto Main (base+1) with its squashed own changeset, its new head is (base+1)+1 = base+2 === preRebaseRev!
      expect(await editTerminal(main, 260, "sd-2")).toEqual({ status: "committed" });
      const rebaseReply = expectAnswer(await west.client.request({ type: "branch_rebase" }), "branch_rebase_result");
      expect(rebaseReply.status).toBe("rebased");
      expect(rebaseReply.branchHead).toBe(preRebaseRev);

      // Verify post-fork saved version on west was invalidated even though head reused the exact revision number!
      const westVersions = expectAnswer(await west.client.request({ type: "version_list" }), "versions");
      expect(westVersions.versions.map((v) => v.versionId)).not.toContain(westPreRebase.versionId);
      // Pre-fork Main-history save at oldBase is still listed, while compareToBase refuses it due to moved lineage/head.
      expect(westVersions.versions.map((v) => v.versionId)).toContain(westAtFork.versionId);

      // Main's and sibling east's saved versions remain completely intact.
      const mainVersions = expectAnswer(await main.client.request({ type: "version_list" }), "versions");
      expect(mainVersions.versions.map((v) => v.versionId)).toContain(baseVer.versionId);
      const eastVersions = expectAnswer(await east.client.request({ type: "version_list" }), "versions");
      expect(eastVersions.versions.map((v) => v.versionId)).toContain(eastSaved.versionId);

      // compareToBase against the original base refuses west as lineage (rebased past base),
      // and compareToBase against Main's new base ALSO refuses the stale pre-rebase pointer as unavailable!
      const newMainBase = await save(main, "Main after edit");
      const readers = new Map([
        [BASE, (await connect(BASE, riley)).client],
        [westModel, (await connect(westModel, riley)).client],
        [eastModel, (await connect(eastModel, riley)).client],
      ]);
      const reviewOldBase = await readCompareToBase(readers, {
        modelId: BASE,
        base: basePin,
        elementIds: ["sd-1", "sd-2"],
        options: [
          { id: "west", saved: { lineageId: westLine.id, versionId: westPreRebase.versionId, revision: westPreRebase.revision } },
          { id: "east", saved: { lineageId: eastLine.id, versionId: eastSaved.versionId, revision: eastSaved.revision } },
        ],
      });
      expect(reviewOldBase.state).toBe("compared");
      if (reviewOldBase.state === "compared") {
        expect(reviewOldBase.options[0]).toEqual({ id: "west", state: "not_comparable", reason: "lineage" });
        expect(reviewOldBase.options[1]).toMatchObject({ id: "east", state: "compared" });
      }
      const reviewNewBase = await readCompareToBase(readers, {
        modelId: BASE,
        base: { lineageId: "main", versionId: newMainBase.versionId, revision: newMainBase.revision },
        elementIds: ["sd-1", "sd-2"],
        options: [
          { id: "west", saved: { lineageId: westLine.id, versionId: westPreRebase.versionId, revision: westPreRebase.revision } },
        ],
      });
      expect(reviewNewBase.state).toBe("compared");
      if (reviewNewBase.state === "compared") {
        expect(reviewNewBase.options[0]).toEqual({ id: "west", state: "not_comparable", reason: "unavailable" });
      }

      // readSavedVersionEditGuard also refuses the invalidated pre-rebase version.
      expect(await readSavedVersionEditGuard(guardReaderOf(west), { version: westPreRebase.versionId })).toMatchObject({
        status: "refused",
        reason: "unknown_version",
      });
    } finally {
      sessions.forEach(({ client }) => client.dispose());
    }
  });
});
