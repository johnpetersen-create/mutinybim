/**
 * @jest-environment node
 *
 * Sync round-trip for `edit_room` (#4526): single room renumber/rename,
 * atomic two-room swap via `batch_edits`, and one-step undo across two live
 * `SyncClient`s connected to a `SyncHub`.
 */
import { DEFAULT_SETTINGS, asElementId, asRevision, type ModelState, type Room } from "@permitzip/bim-kernel";
import { attach, avery, jordan, settle, startHost } from "./support/b8-branch-host";

const rect = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

function starterModel(): ModelState {
  return {
    modelId: "site-1",
    revision: asRevision(0),
    elements: {
      L1: {
        id: asElementId("L1"),
        kind: "level",
        version: 0,
        authoredRev: {},
        partition: { level: "*", zone: "*", discipline: "*" },
        name: "Level 1",
        elevationMm: 0,
      },
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("edit_room sync round-trip (#4526)", () => {
  it("syncs edit_room, atomic room swaps, and one-step undo across connected clients", async () => {
    const host = await startHost(starterModel());
    const a = attach(host.main.hub, avery, "main-avery", { modelId: "site-1" });
    const b = attach(host.main.hub, jordan, "main-jordan", { modelId: "site-1" });
    await Promise.all([a.admission, b.admission]);
    await settle();

    a.client.submit({
      type: "add_architecture",
      levelId: "L1",
      walls: [],
      openings: [],
      casework: [],
      rooms: [
        { roomId: "rm-sync-101", number: "101", name: "Office", outline: rect(0, 0, 4000, 4000) },
        { roomId: "rm-sync-102", number: "102", name: "Storage", outline: rect(4000, 0, 4000, 4000) },
      ],
    });
    await settle();
    expect(a.outcomes.at(-1)?.status).toBe("committed");

    // Single room rename & renumber in place
    a.client.submit({ type: "edit_room", roomId: "rm-sync-101", number: "101A", name: "Meeting room" });
    await settle();
    expect(a.outcomes.at(-1)?.status).toBe("committed");

    const bAfterSingle = b.client.confirmedModel()?.elements["rm-sync-101"] as Room | undefined;
    expect(bAfterSingle).toMatchObject({ id: "rm-sync-101", kind: "room", number: "101A", name: "Meeting room" });

    // Atomic two-room swap in one batch_edits commit
    const revBeforeSwap = b.client.confirmedModel()?.revision ?? 0;
    a.client.submit({
      type: "batch_edits",
      label: "Swap rooms",
      commands: [
        { type: "edit_room", roomId: "rm-sync-101", number: "102" },
        { type: "edit_room", roomId: "rm-sync-102", number: "101A" },
      ],
    });
    await settle();
    expect(a.outcomes.at(-1)?.status).toBe("committed");

    const bAfterSwap = b.client.confirmedModel();
    expect(bAfterSwap?.revision).toBe(revBeforeSwap + 1);
    expect(bAfterSwap?.elements["rm-sync-101"]).toMatchObject({ number: "102", name: "Meeting room" });
    expect(bAfterSwap?.elements["rm-sync-102"]).toMatchObject({ number: "101A", name: "Storage" });

    // One undo reverts both swapped rooms across both clients
    a.client.submit({ type: "undo", revision: revBeforeSwap + 1 });
    await settle();
    expect(a.outcomes.at(-1)?.status).toBe("committed");

    const aAfterUndo = a.client.confirmedModel();
    const bAfterUndo = b.client.confirmedModel();
    expect(aAfterUndo?.elements["rm-sync-101"]).toMatchObject({ number: "101A", name: "Meeting room" });
    expect(aAfterUndo?.elements["rm-sync-102"]).toMatchObject({ number: "102", name: "Storage" });
    expect(bAfterUndo?.elements["rm-sync-101"]).toMatchObject({ number: "101A", name: "Meeting room" });
    expect(bAfterUndo?.elements["rm-sync-102"]).toMatchObject({ number: "102", name: "Storage" });
  });
});
