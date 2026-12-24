/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, withUpgradePolicy } from "@permitzip/bim-kernel";
import { blankModel } from "../src/models";
import { GuestWalks } from "../src/guest-walk";

beforeAll(() => { installFirstPartyAddOns(); });

function building() {
  const made = withUpgradePolicy(() => true, () => executeCommand(blankModel("model"), {
    type: "create_element", levelId: "level-1", kind: "wall", elementId: "wall",
    size: { thicknessMm: 200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
  }));
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

const owner = { id: "model", owner_id: "host", name: "Building", created_at: "", updated_at: "" };
const pose = { x: 1, y: 0, z: 1, yaw: 0, pitch: 0, eyeHeight: 1.65 };

it.each(["expiry", "transfer", "deletion"])("withdraws the snapshot and live guests after %s", async change => {
  let time = 0;
  let record: typeof owner | null = owner;
  const walks = new GuestWalks({ modelById: async () => record }, () => time);
  const result = await walks.manage("model", "host", "copy", async () => building());
  if (!("active" in result) || !result.active) throw new Error("Expected a room");
  const input = { key: result.active.key, name: "Rae" };
  const visit = await walks.enter(input);
  if (!("session" in visit)) throw new Error("Expected an admission");
  const pulse = () => walks.pulse({ session: visit.session, pose });
  expect(await pulse()).toMatchObject({ remainingMs: 7_200_000, peers: [] });
  if (change === "transfer") record = { ...owner, owner_id: "recipient" };
  if (change === "deletion") record = null;
  if (change === "expiry") {
    for (time = 60_000; time < result.active.expires; time += 60_000) expect(await pulse()).toHaveProperty("peers");
  } else time = 5100;
  expect(await pulse()).toMatchObject({ status: 410 });
  expect(await walks.enter(input)).toMatchObject({ status: 410 });
});

it("cannot publish an outstanding snapshot after the owner ends access", async () => {
  const walks = new GuestWalks({ modelById: async () => owner });
  const copying = walks.manage("model", "host", "copy", async () => building());
  await walks.manage("model", "host", "end", async () => null);
  expect(await copying).toMatchObject({ status: 410 });
  expect(await walks.manage("model", "host", "status", async () => null)).toEqual({ active: null });
});
