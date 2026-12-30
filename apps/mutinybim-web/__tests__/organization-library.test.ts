// SPDX-License-Identifier: Apache-2.0
import { mutinybimTitleBlockItems } from "@permitzip/bim-library";
import { z } from "zod";
import { openDb } from "../src/db";
import { libraryRequest } from "../src/organization-library";

const bundle = {
  format: "mutinybim-library", version: 1, id: "sample.bundle", revision: 1, publisher: "Example", name: "Sheets",
  titleBlocks: mutinybimTitleBlockItems().map((row, i) => ({ ...row, key: "sample:" + i, id: "sample:" + i })),
};
const team = "studio";
const catalog = { action: "catalog", team };
const preview = { action: "preview", team, bundle };
const read = { action: "read", team, id: "sample:0", revision: 1 };

async function studio() {
  const db = openDb(":memory:");
  for (const id of ["owner", "member", "outside"]) {
    const email = id + "@example.test";
    await db.createUser({ id, email, displayName: id, passwordHash: null });
    await db.confirmEmail(id, email);
  }
  const change = db.organizations.change;
  expect(await change("owner", { action: "create", team, name: "Studio" })).toBe(true);
  expect(await change("outside", { action: "create", team: "other", name: "Other" })).toBe(true);
  expect(await change("owner", { action: "invite", team, invitations: [{ id: "invite", email: "member@example.test" }] })).toBe(true);
  expect(await change("member", { action: "accept", id: "invite" })).toBe(true);
  const { members } = await db.organizations.read("owner", undefined, true);
  const member = { team, person: "member", since: members.find(m => m.id === "member")!.since };
  const call = (actor: string, input: unknown) => libraryRequest(db, actor, input);
  async function publication(actor = "owner", input = preview) {
    const response = await call(actor, input);
    expect(response).toMatchObject({ status: 200, body: { preview: expect.any(String), changes: [
      { base: 0, revision: 1, label: "ARCH D" }, { base: 0, revision: 1, label: "ARCH E1" },
    ] } });
    return { ...input, action: "publish", preview: z.object({ preview: z.string() }).parse(response.body).preview };
  }
  return { db, member, call, publication };
}

test("members can read, admin grants allow publication and removing a member revokes history and writes", async () => {
  const { db, member, call, publication } = await studio();
  try {
    const write = await publication();
    expect(await call("member", write)).toMatchObject({ status: 403 });
    expect(await call("member", preview)).toMatchObject({ status: 403 });
    expect(await db.organizations.change("owner", { action: "permissions", ...member, previous: "member:", rights: ["admin"] })).toBe(true);
    const own = await publication("member");
    expect(await call("member", write)).toMatchObject({ status: 409 });
    expect(await call("member", own)).toEqual({ status: 200, body: { saved: 2 } });
    expect(await call("owner", read)).toMatchObject({ status: 200 });
    expect(await db.organizations.change("owner", { action: "remove", ...member })).toBe(true);
    for (const request of [catalog, read, preview, own]) expect((await call("member", request)).status).toBe(403);
  } finally { await db.close(); }
});

test("matching IDs have independent histories and sheet identities across organizations", async () => {
  const { db, call, publication } = await studio();
  try {
    const write = await publication();
    expect((await call("owner", write)).status).toBe(200);
    expect((await call("owner", write)).status).toBe(409);
    expect(await call("member", catalog)).toMatchObject({ body: { canPublish: false } });
    expect(await call("member", read)).toMatchObject({ body: { item: { body: { revision: 1 } } } });
    for (const request of [catalog, read, preview, write]) expect((await call("outside", request)).status).toBe(403);
    expect(await call("outside", { action: "organizations" })).toMatchObject({ body: { groups: [{ id: "other" }] } });
    const other = await publication("outside", { ...preview, team: "other" });
    expect((await call("outside", other)).status).toBe(200);
    const a = await call("member", read);
    const b = await call("outside", { ...read, team: "other" });
    expect(b.status).toBe(200);
    expect(a.body).not.toEqual(b.body);
    const update = await call("owner", preview);
    expect(update).toMatchObject({ body: { changes: [{ base: 1, revision: 2 }, { base: 1, revision: 2 }] } });
    const save = { ...write, preview: z.object({ preview: z.string() }).parse(update.body).preview };
    expect((await call("owner", { ...save, bundle: { ...bundle, titleBlocks: bundle.titleBlocks.slice(1) } })).status).toBe(409);
    expect((await call("owner", save)).status).toBe(200);
    expect(await call("member", read)).toEqual(a);
    expect((await call("member", { ...read, revision: 2 })).status).toBe(200);
    expect((await call("outside", { ...read, team: "other", revision: 2 })).status).toBe(403);
  } finally { await db.close(); }
});

test("invalid layouts, unsupported fonts and duplicate IDs reject the entire preview", async () => {
  const { db, call } = await studio();
  try {
    const first = bundle.titleBlocks[0]!;
    const bad = { ...first, definition: { ...first.definition, fonts: {} } };
    for (const titleBlocks of [[first, first], [bad], [{ ...first, definition: {} }]]) {
      expect((await call("owner", { ...preview, bundle: { ...bundle, titleBlocks } })).status).toBe(422);
    }
    expect(await call("owner", catalog)).toMatchObject({ body: { entries: [] } });
  } finally { await db.close(); }
});

test("a private part definition can be read back and re-imported as a new revision", async () => {
  const { db, call } = await studio();
  try {
    const part = { id: "sample.box", revision: 1, key: "sample.box", name: "Box", definition: {
      familyName: "Example", typeName: "Box", category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
      connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [50, 50] }], tagFields: [], geometry: [{ kind: "box", center: [0, 0, 0], size: [50, 50, 50] }],
      source: { kind: "builtin", libraryVersion: "1" },
    } };
    const input = { ...preview, bundle: { ...bundle, titleBlocks: [], partTypes: [part] } };
    const response = await call("owner", input);
    expect(response).toMatchObject({ status: 200 });
    const token = z.object({ preview: z.string() }).parse(response.body).preview;
    expect((await call("owner", { ...input, action: "publish", preview: token })).status).toBe(200);
    const saved = await call("member", { ...read, id: part.id });
    expect(saved).toMatchObject({ body: { item: { type: "part_type", body: part } } });
    const copy = z.object({ item: z.object({ body: z.unknown() }) }).parse(saved.body).item.body;
    const again = await call("owner", { ...input, bundle: { ...input.bundle, partTypes: [copy] } });
    expect(again).toMatchObject({ body: { changes: [{ base: 1, revision: 2 }] } });
  } finally { await db.close(); }
});
