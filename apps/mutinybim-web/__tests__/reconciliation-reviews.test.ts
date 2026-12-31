/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { openDb } from "../src/db";
import { hostedReconciliationReviews } from "../src/reconciliation-reviews";

test("review pins are personal, directional, monotonic on both heads and require live editing access", async () => {
  const db = openDb(":memory:");
  try {
    for (const id of ["architect", "engineer"]) {
      const email = id + "@example.test";
      await db.createUser({ id, email, displayName: id, passwordHash: null });
      await db.confirmEmail(id, email);
    }
    await db.createModel({ id: "a", name: "Architecture", ownerId: "architect" });
    await db.createModel({ id: "b", name: "Engineering", ownerId: "engineer" });
    const { list, save } = db.reconciliationReviews;
    const read = () => list("engineer", "b");
    const mark = (source: number, destination: number) => save("engineer", "b", "a", source, destination);
    expect(await mark(0, 0)).toBe(false);
    expect(await db.share({ modelId: "a", userId: "engineer", invitedBy: "architect", role: "view" })).toBe(true);
    expect(await mark(0, 0)).toBe(false);
    const { grant_id } = (await db.sharesOf("a"))[0]!;
    expect(await db.changeShareRole("a", "engineer", "architect", grant_id, "edit")).toBe(true);
    expect(await mark(0, 0)).toBe(true);
    expect(await mark(12, 2)).toBe(true);
    expect(await mark(12, 2)).toBe(true);
    expect(await mark(13, 1)).toBe(false);
    expect(await mark(11, 3)).toBe(false);
    expect(await mark(12.5, 3)).toBe(false);
    expect(await mark(12, Number.MAX_SAFE_INTEGER + 1)).toBe(false);
    expect(await save("engineer", "b", "b", 2, 2)).toBe(false);
    expect(await read()).toEqual(new Map([["a", { revision: 12, destinationRevision: 2 }]]));
    expect(await list("engineer", "a")).toEqual(new Map());
    expect(await save("engineer", "a", "b", 3, 14)).toBe(true);
    expect(await db.share({ modelId: "b", userId: "architect", invitedBy: "engineer", role: "edit" })).toBe(true);
    expect(await list("architect", "b")).toEqual(new Map());
    expect(await db.unshare("a", "engineer", "architect")).toBe(true);
    expect(await read()).toEqual(new Map());
    expect(await list("engineer", "a")).toEqual(new Map());
    expect(await mark(14, 3)).toBe(false);
    expect(await save("engineer", "a", "b", 3, 14)).toBe(false);
    expect(await db.accessTo("engineer", "a")).toBeNull();
  } finally { await db.close(); }
});

test("hosted review pins preserve both revisions and fail closed before migration", async () => {
  const rpc = jest.fn(async (_name: string, _args: Record<string, unknown>): Promise<unknown> => null);
  const { list, save } = hostedReconciliationReviews(rpc);
  expect(await list("reader", "dest")).toEqual(new Map());
  expect(await save("reader", "dest", "source", 42, 7)).toBe(false);
  rpc.mockResolvedValueOnce(true).mockResolvedValueOnce([{ source: "source", revision: 42, destinationRevision: 7 }]);
  expect(await save("reader", "dest", "source", 42, 7)).toBe(true);
  expect(rpc).toHaveBeenLastCalledWith("web_save_reconciliation_review", {
    p_user: "reader", p_destination: "dest", p_source: "source", p_revision: 42, p_destination_revision: 7,
  });
  expect(await list("reader", "dest")).toEqual(new Map([["source", { revision: 42, destinationRevision: 7 }]]));
  expect(rpc).toHaveBeenLastCalledWith("web_reconciliation_reviews", { p_user: "reader", p_destination: "dest" });
});
