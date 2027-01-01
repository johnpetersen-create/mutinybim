/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { openDb, type ModelCreation } from "../src/db";
import { openSupabaseStore } from "../src/db-supabase";

const team = "studio";
const receipt: ModelCreation = {
  owner_id: "designer", creation_key: "key", model_id: "lab", name: "Lab", starter: "blank",
  state: "reserved", starter_hash: "a".repeat(64), audience: { organization_id: team, organization_role: "edit", company_owned: true },
};

async function setup() {
  const db = openDb(":memory:");
  const change = db.organizations.change;
  for (const id of ["owner", "designer", "guest"]) {
    const email = id + "@example.test";
    await db.createUser({ id, email, displayName: id, passwordHash: null });
    await db.confirmEmail(id, email);
  }
  expect(await change("owner", { action: "create", team, name: "Studio" })).toBe(true);
  expect(await change("guest", { action: "create", team: "client", name: "Client" })).toBe(true);
  for (const [id, who] of [[team, "owner"], ["client", "guest"]] as const) {
    expect(await change(who, { action: "invite", team: id, invitations: [{ id, email: "designer@example.test" }] })).toBe(true);
    expect(await change("designer", { action: "accept", id })).toBe(true);
  }
  const { members } = await db.organizations.read("owner", undefined, true);
  const member = { team, person: "designer", since: members.find(m => m.id === "designer")!.since };
  return { db, change, member };
}

test("pin membership, reserve once against the custodian, and keep only live model access", async () => {
  const { db, change, member } = await setup();
  try {
    expect(await db.companyModels.custodian("guest", team)).toBeNull();
    expect(await db.reserveCreation({ ...receipt, owner_id: "guest" }, 1)).toBe("conflict");
    expect(await db.reserveCreation(receipt, 1)).toEqual(receipt);
    expect(await db.reserveCreation({ ...receipt, audience: { organization_id: team, organization_role: "edit" } }, 1)).toBe("conflict");
    expect(await db.reserveCreation({ ...receipt, owner_id: "owner", model_id: "copy" }, 1)).toBe("quota");
    expect(await db.finishCreation("designer", "key", "ready")).toEqual({ ...receipt, state: "ready" });
    expect(await db.finishCreation("designer", "key", "ready")).toEqual({ ...receipt, state: "ready" });
    expect(await db.accessTo("designer", "lab")).toMatchObject({ access: "edit", model: { owner_id: "owner" } });
    expect((await db.companyModels.list("owner")).get("lab")).toEqual({ team, creatorId: "designer", canManage: true, name: "Studio" });
    expect(await db.companyModels.read("guest", "lab")).toBeNull();
    expect(await change("owner", { action: "share", model: "lab", team, previous: "edit", grant: null })).toBe(false);
    expect(await db.companyModels.share("owner", "lab", team, "edit", "view")).toBe(false);
    expect(await db.companyModels.share("designer", "lab", "client", null, "view")).toBe(false);
    expect(await change("owner", { action: "permissions", ...member, previous: "member:", rights: ["share"] })).toBe(true);
    expect(await db.companyModels.share("designer", "lab", "client", null, "view")).toBe(false);
    expect(await change("owner", { action: "permissions", ...member, previous: "member:share", rights: ["admin"] })).toBe(true);
    expect(await db.companyModels.share("designer", "lab", "client", null, "view")).toBe(true);
    expect(await db.companyModels.share("designer", "lab", "client", null, "edit")).toBe(false);
    expect(await db.companyModels.read("guest", "lab")).toMatchObject({ creatorId: "", canManage: false });
    expect(await db.companyModels.partners("designer", "lab")).toHaveLength(2);
    expect(await db.companyModels.partners("guest", "lab")).toHaveLength(0);
    expect(await db.companyModels.share("designer", "lab", "client", "view", "edit")).toBe(true);
    expect(await db.companyModels.share("owner", "lab", "client", "edit", "view")).toBe(true);
    expect(await db.companyModels.share("owner", "lab", "client", "view", "edit")).toBe(false);
    expect(await db.companyModels.share("owner", "lab", "client", "view", null)).toBe(true);
    await db.share({ modelId: "lab", invitedBy: "owner", userId: "guest", role: "view" });
    const request = { id: "request", modelId: "lab", ownerId: "owner", recipientId: "guest", revision: 1,
      grantId: (await db.sharesOf("lab"))[0]!.grant_id, state: "pending" as const };
    expect(await db.forks!.requests!.save(request, "request", null, undefined, "guest")).toBe(true);
    expect(await db.companyModels.requests("designer")).toEqual([request]);
    expect(await db.companyModels.requests("owner")).toEqual([]);
    expect(await db.forks!.requests!.list("designer")).toEqual([]);
    await db.reserveCreation({ ...receipt, creation_key: "next", model_id: "another" }, 2);
    expect(await change("owner", { action: "remove", ...member })).toBe(true);
    expect((await db.creationByKey("designer", "next"))?.state).toBe("abandoned");
    expect(await db.finishCreation("designer", "next", "ready")).toMatchObject({ state: "abandoned" });
    expect(await db.accessTo("designer", "lab")).toBeNull();
    expect(await db.companyModels.requests("designer")).toEqual([]);
    expect(await db.accessTo("owner", "another")).toBeNull();
    expect(await db.companyModels.read("designer", "lab")).toBeNull();
    expect(await db.deleteModel("lab", "owner")).toBe(true);
    expect(await db.companyModels.read("owner", "lab")).toBeNull();
  } finally { await db.close(); }
});

test("adoption needs the current owner's explicit action and preserves unrelated grants", async () => {
  const { db, change } = await setup();
  try {
    const { adopt } = db.companyModels;
    await db.createModel({ id: "lab", name: "Lab", ownerId: "designer" });
    expect(await adopt("designer", "lab", team, 2)).toBe(false);
    expect(await change("designer", { action: "share", team, model: "lab", grant: "edit", previous: null })).toBe(true);
    expect(await db.companyModels.read("owner", "lab")).toBeNull();
    expect(await adopt("owner", "lab", team, 2)).toBe(false);
    expect(await adopt("designer", "lab", team, 0)).toBe(false);
    await db.share({ modelId: "lab", invitedBy: "designer", userId: "owner", role: "view" });
    expect(await adopt("designer", "lab", team, 2)).toBe(false);
    await db.unshare("lab", "owner", "designer");
    await db.share({ modelId: "lab", invitedBy: "designer", userId: "guest", role: "view" });
    const grants = await db.sharesOf("lab");
    expect(await db.transfers.offer("t", "lab", "designer", "guest", "none")).toMatchObject({ state: "open" });
    expect(await adopt("designer", "lab", team, 2)).toBe(false);
    expect(await db.companyModels.adoptionBlocked("designer", "lab", team, 2)).toBe(true);
    await db.transfers.respond("t", "designer", "cancel", 2);
    expect(await db.companyModels.adoptionBlocked("designer", "lab", team, 2)).toBe(false);
    expect(await db.companyModels.read("owner", "lab")).toBeNull();
    expect(await adopt("designer", "lab", team, 2)).toBe(true);
    expect(await db.companyModels.read("owner", "lab")).toMatchObject({ creatorId: "designer" });
    expect(await db.sharesOf("lab")).toEqual(grants);
    expect(await db.transfers.offer("t2", "lab", "owner", "guest", "none")).toBe("unavailable");
    expect(await adopt("owner", "lab", team, 2)).toBe(false);
  } finally { await db.close(); }
});

test("hosted creation never falls back to a personal grant when migrations are absent", async () => {
  let ready = false;
  const db = openSupabaseStore({
    url: "https://studio.example.test", secretKey: "test",
    fetchImpl: async (url, init) => {
      if (!ready) return Response.json({ code: "PGRST202" }, { status: 404 });
      expect(String(url)).toMatch(/\/rpc\/web_reserve_company_model$/);
      expect(JSON.parse(String(init?.body))).toMatchObject({ p_owner: "designer", p_team: team, p_model: "lab", p_limit: 2 });
      return Response.json({ ...receipt, ...receipt.audience, company_custodian: "owner" });
    },
  });
  expect(await db.companyModels.read("designer", "lab")).toBeNull();
  expect(await db.companyModels.list("designer")).toEqual(new Map());
  expect(await db.companyModels.adopt("designer", "lab", team, 2)).toBe(false);
  expect(await db.reserveCreation(receipt, 2)).toBe("conflict");
  ready = true;
  expect(await db.reserveCreation(receipt, 2)).toEqual(receipt);
});

test("a recipient can nominate a firm without granting access, tied to a live personal grant and admin role", async () => {
  const { db, change } = await setup();
  try {
    const { offer, offers, share } = db.companyModels;
    await db.reserveCreation(receipt, 2);
    await db.finishCreation("designer", "key", "ready");
    const direct = async (userId: string) => {
      await db.share({ modelId: "lab", invitedBy: "owner", userId, role: "view" });
      return (await db.sharesOf("lab")).find(s => s.user_id === userId)!.grant_id;
    };
    const grantId = await direct("guest");
    expect(await offer("designer", "lab", "client", grantId, true)).toBe(false);
    expect(await offer("guest", "lab", "client", grantId, true)).toBe(true);
    expect(await offer("guest", "lab", "client", grantId, true)).toBe(false);
    const nomination = [{ team: "client", name: "Client", grantId, offeredBy: "guest" }];
    expect(await offers("designer", "lab")).toEqual([]);
    expect(await offers("guest", "lab")).toEqual(nomination);
    expect(await offers("owner", "lab")).toEqual(nomination);
    expect(await db.companyModels.partners("owner", "lab")).toHaveLength(1);
    expect(await share("owner", "lab", "client", null, "view")).toBe(true);
    expect(await offer("guest", "lab", "client", grantId, false)).toBe(true);
    expect(await share("owner", "lab", "client", "view", "edit")).toBe(false);
    expect(await offer("guest", "lab", "client", grantId, true)).toBe(true);
    expect(await share("owner", "lab", "client", "view", "edit")).toBe(true);
    expect(await db.unshare("lab", "guest", "owner")).toBe(true);
    expect(await offers("owner", "lab")).toEqual([]);
    expect(await db.accessTo("guest", "lab")).toMatchObject({ access: "edit" });
    expect(await direct("guest")).not.toBe(grantId);
    expect(await offer("guest", "lab", "client", grantId, true)).toBe(false);

    const id = await direct("designer");
    const { members } = await db.organizations.read("guest", undefined, true);
    const member = { action: "permissions" as const, team: "client", person: "designer", since: members.find(m => m.id === "designer")!.since };
    expect(await offer("designer", "lab", "client", id, true)).toBe(false);
    expect(await change("guest", { ...member, previous: "member:", rights: ["admin"] })).toBe(true);
    expect(await offer("designer", "lab", "client", id, true)).toBe(true);
    expect(await change("guest", { ...member, previous: "member:admin", rights: [] })).toBe(true);
    expect(await change("guest", { ...member, previous: "member:", rights: ["admin"] })).toBe(true);
    expect(await offers("owner", "lab")).toEqual([]);
  } finally { await db.close(); }
});
