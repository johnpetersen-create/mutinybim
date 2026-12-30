/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { openDb } from "../src/db";
import { can, permissions, roleOf, type RolePolicy } from "../src/organization-permissions";
import { canRepresent, Showcases } from "../src/showcases";

const team = randomUUID();
const policy: RolePolicy = { admin: ["publish"], manager: ["share"], member: [] };

test("a manager who also has admin rights follows the admin column once a policy is saved", () => {
  const admin = { role: "manager" as const, rights: ["admin" as const], policy: null };
  expect(roleOf(admin)).toBe("admin");
  expect(can(admin, "publish")).toBe(true);
  expect(can({ ...admin, policy: { ...policy, admin: [], manager: ["publish"] } }, "publish")).toBe(false);
  expect(can({ ...admin, role: null, policy }, "publish")).toBe(false);
});

async function studio() {
  const db = openDb(":memory:");
  const { change, read } = db.organizations;
  for (const id of ["owner", "alex", "bea"]) {
    const email = id + "@example.test";
    await db.createUser({ id, email, displayName: id, passwordHash: null });
    await db.confirmEmail(id, email);
  }
  expect(await change("owner", { action: "create", team, name: "Studio" })).toBe(true);
  const invitations = ["alex", "bea"].map(id => ({ id, email: id + "@example.test" }));
  expect(await change("owner", { action: "invite", team, invitations })).toBe(true);
  for (const { id } of invitations) expect(await change(id, { action: "accept", id })).toBe(true);
  const { members } = await read("owner", undefined, true);
  const target = (person: string) => ({ team, person, since: members.find(m => m.id === person)!.since, previous: "member:" });
  const admin = { action: "assignRole", ...target("alex"), role: "admin", policy: null } as const;
  expect(await change("owner", admin)).toBe(true);
  return { db, change, read, alex: { ...target("alex"), previous: "member:admin" }, bea: target("bea") };
}

test("cover management is opt-in for every non-owner role and independent of publishing", async () => {
  const { db, change, read } = await studio();
  try {
    const member = async (id: string) => (await read(id)).groups[0]!;
    expect(can(await member("owner"), "covers")).toBe(true);
    expect(can(await member("alex"), "covers")).toBe(false);
    expect(can(await member("bea"), "covers")).toBe(false);
    expect(can({ role: "manager", rights: [], policy: null }, "covers")).toBe(false);
    expect(can({ role: "manager", rights: ["admin"], policy: null }, "covers")).toBe(false);
    expect(permissions.safeParse(["covers"]).success).toBe(false);
    const custom: RolePolicy = { admin: ["publish"], manager: [], member: ["covers"] };
    const save = { action: "roles", team, previous: null, policy: custom } as const;
    expect(await change("alex", save)).toBe(false);
    expect(await change("owner", save)).toBe(true);
    expect(can(await member("owner"), "covers")).toBe(true);
    expect(can(await member("alex"), "covers")).toBe(false);
    expect(can(await member("bea"), "covers")).toBe(true);
    expect(can(await member("bea"), "publish")).toBe(false);
    expect(can({ role: null, rights: [], policy: custom }, "covers")).toBe(false);
    expect(await change("owner", { ...save, previous: custom, policy })).toBe(true);
    expect(can(await member("bea"), "covers")).toBe(false);
  } finally { await db.close(); }
});

test("only the owner can set role permissions, and the change cancels invitations and invalidates stale forms", async () => {
  const { db, change, read, alex, bea } = await studio();
  try {
    const roles = { action: "roles", team, previous: null, policy } as const;
    const invite = { action: "invite" as const, team, invitations: [{ id: "pending", email: "guest@example.test" }] };
    expect(await change("alex", invite)).toBe(true);
    expect(await change("alex", roles)).toBe(false);
    expect(await change("bea", roles)).toBe(false);
    expect((await read("owner", undefined, true)).pending).toHaveLength(1);
    expect(await change("owner", roles)).toBe(true);
    expect((await read("owner", undefined, true)).pending).toEqual([]);
    expect(await change("alex", invite)).toBe(false);
    expect(await change("owner", { ...roles, policy: { ...policy, admin: [] } })).toBe(false);
    expect(await change("owner", { action: "assignRole", ...bea, role: "manager", policy: null })).toBe(false);
    expect(await change("alex", { action: "assignRole", ...alex, role: "member", policy })).toBe(false);
    expect(await change("alex", { action: "assignRole", ...bea, role: "admin", policy })).toBe(false);
    expect(await change("alex", { action: "remove", ...bea })).toBe(false);
    expect(await change("alex", { action: "assignRole", ...bea, role: "manager", policy })).toBe(true);
    const manager = (await read("bea")).groups[0]!;
    expect(can(manager, "share")).toBe(true);
    expect(can(manager, "invite")).toBe(false);
    expect(can(manager, "publish")).toBe(false);
  } finally { await db.close(); }
});

test("individual grants never silently assign a publishing role and an explicit role change clears them", async () => {
  const { db, change, read, bea } = await studio();
  try {
    expect(await change("alex", { action: "permissions", ...bea, rights: ["invite", "remove"], policy: null })).toBe(true);
    const member = (await read("bea")).groups[0]!;
    expect(roleOf(member)).toBe("member");
    expect(can(member, "invite")).toBe(true);
    expect(can(member, "publish")).toBe(false);
    const assign = { action: "assignRole", ...bea, role: "admin", policy: null } as const;
    expect(await change("owner", assign)).toBe(false);
    expect(await change("owner", { ...assign, previous: "member:invite,remove" })).toBe(true);
    expect((await read("bea")).groups[0]!.rights).toEqual(["admin"]);
  } finally { await db.close(); }
});

test("unchecking publish removes a shared model from both catalogs and stops the viewer without blocking withdrawal", async () => {
  const { db, change, read } = await studio();
  const releases = new Showcases(":memory:", db);
  try {
    const model = "m-studio";
    await db.createModel({ id: model, ownerId: "alex", name: "Workshop" });
    const group = async () => (await read("alex", model)).groups[0]!;
    expect(await change("owner", { action: "roles", team, previous: null, policy })).toBe(true);
    expect(canRepresent(await group())).toBe(false);
    expect(await change("alex", { action: "share", model, team, grant: "view", previous: null })).toBe(true);
    expect(canRepresent(await group())).toBe(true);
    const scene = Buffer.from("{}");
    const saved = releases.save(model, "alex", {
      title: "Workshop", revision: 1, company: "Studio", organization: team, description: "", slug: "",
      file: "", fileHash: "", fileName: "", omissions: 0,
    }, { scene, size: scene.length, shapes: new Map(), omissions: 0 });
    const release = saved && releases.publish(saved, true, true);
    if (!release) throw new Error("Expected a published release");
    expect(await releases.resolve(release.link)).toMatchObject({ model });
    for (const feed of ["", team]) expect(await releases.catalog(feed, "")).toMatchObject([{ id: release.link }]);
    expect(await change("owner", { action: "roles", team, previous: policy, policy: { ...policy, admin: [] } })).toBe(true);
    expect((await group()).grant).toBe("view");
    expect(await releases.resolve(release.link)).toBeNull();
    for (const feed of ["", team]) expect(await releases.catalog(feed, "")).toEqual([]);
    expect(releases.withdraw(release)).toMatchObject({ link: null });
  } finally {
    releases.close();
    await db.close();
  }
});
