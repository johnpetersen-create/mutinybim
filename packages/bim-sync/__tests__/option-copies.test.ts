/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { branchModelId, localRuleElementId, type Command } from "@permitzip/bim-kernel";
import { readOptionCopies } from "../src";
import { admit, avery, BASE, editTerminal, expectLineage, gc, outsider, sam, settle, startCopies } from "./support/w11-copies";

const TEST_RULE = {
  ruleId: "test.opt_copy_note",
  title: "Option copy note anchor",
  summary: "Anchors a private note test on an option copy.",
  discipline: "architecture",
  citation: { instrument: "Internal", edition: "2026", section: "1" },
  applies: {},
  reads: [],
  produces: [{ key: "arch.note_anchor", anchor: "model", value: "1", unit: "count", compare: "at_least" }],
  verification: { status: "draft" },
} as const;

async function createCopy(
  session: Awaited<ReturnType<typeof admit>>,
  input: { readonly name: string; readonly role: string; readonly from?: string },
) {
  const saved = expectLineage(
    await session.ask({ type: "lineage_create", name: input.name, role: input.role, ...(input.from ? { from: input.from } : {}) }),
    "lineage_saved",
  );
  return saved.lineage;
}

describe("readOptionCopies (#2262 Later Step 3)", () => {
  it("reads authorized role='option' copies by auto-discovery and explicit id/name, strips private notes, and refuses non-option/wrong-parent/stale/closed/unauthorized copies fail-closed", async () => {
    const env = await startCopies();
    const averyMain = await admit(env, avery, BASE);
    const gcMain = await admit(env, gc, BASE);
    {
      const baseRevision = Number(averyMain.client.confirmedModel()!.revision);

      // Two legitimate option copies forked from Main at baseRevision.
      const optA = await createCopy(averyMain, { name: "High-efficiency VAV", role: "option" });
      const optB = await createCopy(averyMain, { name: "Chilled beams", role: "option" });
      // Non-option copies on the same parent: proposal, private_option, and shop.
      const proposal = await createCopy(averyMain, { name: "Routine proposal", role: "proposal" });
      const priv = await createCopy(averyMain, { name: "Avery private sketch", role: "private_option" });
      const shop = await createCopy(averyMain, { name: "Mechanical shop", role: "shop" });
      // Grandchild option copy forked from optA (wrong parent when comparing from Main).
      const optAModelId = branchModelId(BASE, optA.id);
      const optBModelId = branchModelId(BASE, optB.id);
      const averyOptA = await admit(env, avery, optAModelId);
      const averyOptB = await admit(env, avery, optBModelId);
      const grandchild = await createCopy(averyOptA, { name: "Nested option", role: "option", from: optA.id });

      // Edit optA and optB, and attach a committed private note on optA to prove fail-closed stripping.
      expect((await editTerminal(averyOptA, 550)).status).toBe("committed");
      const ruleId = localRuleElementId(TEST_RULE.ruleId);
      averyOptA.client.submit({ type: "add_local_rule", rule: TEST_RULE } as unknown as Command);
      await settle();
      averyOptA.client.submit({ type: "set_record_notes", recordId: ruleId, privateNote: { partyId: "firm:a", text: "SECRET INTERNAL MARGIN" } } as unknown as Command);
      await settle();
      expect(JSON.stringify(averyOptA.client.confirmedModel())).toContain("SECRET INTERNAL MARGIN");
      expect((await editTerminal(averyOptB, 700)).status).toBe("committed");

      // Readers map as Avery (has access to Main, optA, optB).
      const averyReaders = new Map([
        [BASE, averyMain.client],
        [optAModelId, averyOptA.client],
        [optBModelId, averyOptB.client],
      ]);

      // 1. Auto-discovery (selector: true) finds ONLY optA and optB (role === "option", parent === "main", open).
      const auto = await readOptionCopies(averyReaders, {
        baseModelId: BASE,
        parentLineageId: "main",
        parentModelId: BASE,
        baseRevision,
        selector: true,
      });
      expect(auto.available).toBe(true);
      if (!auto.available) throw new Error(auto.reason);
      expect(auto.copies.map((c) => c.lineageId)).toEqual([optA.id, optB.id]);
      expect(auto.refused).toEqual([]);
      expect(auto.copies[0]).toMatchObject({
        lineageId: optA.id,
        modelId: optAModelId,
        label: "High-efficiency VAV",
        lineageRole: "option",
        state: "open",
        parentModelId: BASE,
        parentLineageId: "main",
        baseRevision,
      });
      expect(auto.copies[0]!.changedIds).toContain("sd-1");
      expect(JSON.stringify(auto.copies[0]!.model)).not.toContain("SECRET INTERNAL MARGIN");

      // 2. Explicit selection by lineage id and exact copy name works identically.
      const byName = await readOptionCopies(averyReaders, {
        baseModelId: BASE,
        parentLineageId: "main",
        parentModelId: BASE,
        baseRevision,
        selector: [optA.id, "Chilled beams"],
      });
      expect(byName.available).toBe(true);
      if (!byName.available) throw new Error(byName.reason);
      expect(byName.copies.map((c) => c.lineageId)).toEqual([optA.id, optB.id]);
      expect(byName.refused).toEqual([]);

      // 3. Explicit selection of non-option copies, wrong parent, and unknown copies fails closed with exact reasons.
      const refused = await readOptionCopies(averyReaders, {
        baseModelId: BASE,
        parentLineageId: "main",
        parentModelId: BASE,
        baseRevision,
        selector: [proposal.id, priv.id, grandchild.id, "does-not-exist"],
      });
      expect(refused.available).toBe(true);
      if (!refused.available) throw new Error(refused.reason);
      expect(refused.copies).toEqual([]);
      expect(refused.refused.map((r) => [r.requested, r.reason])).toEqual([
        [proposal.id, "role_not_option"],
        [priv.id, "role_not_option"],
        [grandchild.id, "wrong_parent"],
        ["does-not-exist", "not_found"],
      ]);

      // 4. Another viewer (GC) inherits read on role='option' copies, cannot see Avery's private_option or shop copy!
      const gcOptA = await admit(env, gc, optAModelId);
      const gcOptB = await admit(env, gc, optBModelId);
      const gcReaders = new Map([
        [BASE, gcMain.client],
        [optAModelId, gcOptA.client],
        [optBModelId, gcOptB.client],
      ]);
      const gcPrivateProbe = await readOptionCopies(gcReaders, {
        baseModelId: BASE,
        parentLineageId: "main",
        parentModelId: BASE,
        baseRevision,
        selector: [priv.id, shop.id],
      });
      expect(gcPrivateProbe.available).toBe(true);
      if (!gcPrivateProbe.available) throw new Error(gcPrivateProbe.reason);
      // Must report not_found (never leaking that private_option/shop exists to an unauthorized viewer!).
      expect(gcPrivateProbe.refused.map((r) => [r.requested, r.reason])).toEqual([
        [priv.id, "not_found"],
        [shop.id, "not_found"],
      ]);

      // 5. Missing/unopened reader fails closed with `unavailable`.
      const partialReaders = new Map([[BASE, averyMain.client], [optAModelId, averyOptA.client]]);
      const missingReader = await readOptionCopies(partialReaders, {
        baseModelId: BASE,
        parentLineageId: "main",
        parentModelId: BASE,
        baseRevision,
        selector: [optB.id],
      });
      expect(missingReader.available).toBe(true);
      if (!missingReader.available) throw new Error(missingReader.reason);
      expect(missingReader.copies).toEqual([]);
      expect(missingReader.refused).toMatchObject([{ requested: optB.id, reason: "unavailable" }]);

      // 6. Advancing Main makes previously forked option copies stale_base (never silently compares mismatched bases).
      expect((await editTerminal(averyMain, 625)).status).toBe("committed");
      const newBaseRev = Number(averyMain.client.confirmedModel()!.revision);
      expect(newBaseRev).toBeGreaterThan(baseRevision);
      const stale = await readOptionCopies(averyReaders, {
        baseModelId: BASE,
        parentLineageId: "main",
        parentModelId: BASE,
        baseRevision: newBaseRev,
        selector: true,
      });
      expect(stale.available).toBe(true);
      if (!stale.available) throw new Error(stale.reason);
      expect(stale.copies).toEqual([]);
      expect(stale.refused.map((r) => r.reason)).toEqual(["stale_base", "stale_base"]);

      // 7. Outsider cannot even open Main.
      await expect(admit(env, outsider, BASE)).rejects.toThrow();
    }
  });

  it("refuses auto-discovery when more than 4 open option copies exist at the same revision", async () => {
    const env = await startCopies();
    const averyMain = await admit(env, avery, BASE);
    const samMain = await admit(env, sam, BASE);
    const baseRevision = Number(averyMain.client.confirmedModel()!.revision);
    for (let i = 1; i <= 5; i++) {
      await createCopy(averyMain, { name: `Option ${i}`, role: "option" });
    }
    const tooMany = await readOptionCopies(new Map([[BASE, samMain.client]]), {
      baseModelId: BASE,
      parentLineageId: "main",
      parentModelId: BASE,
      baseRevision,
      selector: true,
    });
    expect(tooMany.available).toBe(false);
    if (!tooMany.available) {
      expect(tooMany.reason).toMatch(/Found 5 option copies.*at most 4/);
    }
  });
});
