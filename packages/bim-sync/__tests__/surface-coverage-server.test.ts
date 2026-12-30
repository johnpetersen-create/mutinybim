/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  evaluateSurfaceCoverage,
  executeCommand,
  withUpgradePolicy,
  type Actor,
  type Vec2,
} from "@permitzip/bim-kernel";
import { measure } from "@permitzip/bim-units";
import { InMemoryCommitStore, SERVER_FEATURES, Sequencer } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

const avery: Actor = { id: "avery", name: "Avery", kind: "human" };
const blake: Actor = { id: "blake", name: "Blake", kind: "human" };
const rect = (left: number, right: number, bottom = 0, top = 2000): Vec2[] => [
  { x: left, y: bottom },
  { x: right, y: bottom },
  { x: right, y: top },
  { x: left, y: top },
];

async function createGuardedSequencer() {
  installFirstPartyAddOns();
  const m = twoLevels("server-coverage-1834");
  m.ok({
    type: "add_architecture",
    levelId: "L1",
    walls: [],
    openings: [],
    casework: [],
    rooms: [{ roomId: "room-10m2", number: "101", name: "Ten SqM Room", outline: rect(0, 5000, 0, 2000) }],
  });
  m.ok({
    type: "create_element",
    kind: "slab",
    elementId: "finish-left",
    levelId: "L1",
    size: { thicknessMm: 15 },
    placement: { kind: "area", outline: rect(0, 2500, 0, 2000) },
  });
  m.ok({
    type: "create_element",
    kind: "slab",
    elementId: "finish-right",
    levelId: "L1",
    size: { thicknessMm: 15 },
    placement: { kind: "area", outline: rect(2500, 5000, 0, 2000) },
  });
  m.ok({
    type: "upsert_surface_coverage_target",
    target: {
      id: "cov-room-10m2",
      label: "Room 101 floor finish",
      target: { roomId: "room-10m2" },
      phaseId: "phase-new",
      finishIds: ["finish-left", "finish-right"],
    },
  });
  const store = new InMemoryCommitStore(m.head);
  const sequencer = await Sequencer.start(store);
  const featureSet = new Set(SERVER_FEATURES);
  sequencer.setUpgradePolicy((f) => featureSet.has(f));
  return { store, sequencer };
}

describe("server-side floor-finish coverage revalidation on apply (#1834)", () => {
  it("blocks applying an unapproved 0.40 m² gap when preview is skipped, leaving saved revision unchanged", async () => {
    const { store, sequencer } = await createGuardedSequencer();
    const initialHead = await store.head();
    const initialRev = initialHead.revision;

    // Submit directly to Sequencer without any preview.
    const rejected = await sequencer.submit({
      idempotencyKey: "skip-preview-gap-1",
      baseRevision: initialRev,
      actor: avery,
      command: { type: "move_elements", ids: ["finish-right"], delta: { x: 200, y: 0 } },
    });
    expect(rejected.status).toBe("rejected");
    if (rejected.status === "rejected") {
      expect(rejected.error.message).toContain("0.40 m²");
    }

    // Saved revision is completely unchanged!
    const headAfterReject = await store.head();
    expect(headAfterReject.revision).toBe(initialRev);
    expect(headAfterReject.elements["finish-right"]).toEqual(initialHead.elements["finish-right"]);
  });

  it("revalidates against the current revision on apply so a concurrent change invalidates prior confirmation", async () => {
    const { store, sequencer } = await createGuardedSequencer();
    const head0 = await store.head();

    // Avery previews moving finish-right +200 mm -> 0.40 m² gap & gets digest D0.
    const preview = withUpgradePolicy(
      () => true,
      () => executeCommand(
        head0,
        { type: "move_elements", ids: ["finish-right"], delta: { x: 200, y: 0 } },
        { skipCoverageGuard: true },
      ),
    );
    if (!preview.ok) throw new Error("Expected preview.");
    const cov0 = evaluateSurfaceCoverage(
      preview.model,
      { target: { roomId: "room-10m2" }, phaseId: "phase-new", finishIds: ["finish-left", "finish-right"] },
      { targetId: "cov-room-10m2" },
    );
    if (cov0.status !== "fail") throw new Error("Expected gap.");

    // Meanwhile, Blake concurrently changes the room's coverage tolerance (target change) and commits Rev+1.
    const blakeCommit = await sequencer.submit({
      idempotencyKey: "blake-target-update",
      baseRevision: head0.revision,
      actor: blake,
      command: {
        type: "upsert_surface_coverage_target",
        target: {
          id: "cov-room-10m2",
          label: "Room 101 floor finish (updated)",
          target: { roomId: "room-10m2" },
          phaseId: "phase-new",
          finishIds: ["finish-left", "finish-right"],
          toleranceMm2: 5,
        },
      },
    });
    expect(blakeCommit.status).toBe("committed");
    const revAfterBlake = (await store.head()).revision;

    // Avery submits with her stale digest D0 -> server revalidates against current revision and rejects!
    const staleApply = await sequencer.submit({
      idempotencyKey: "avery-stale-confirm",
      baseRevision: head0.revision,
      actor: avery,
      command: {
        type: "batch_edits",
        label: "Move with stale confirmation",
        commands: [{ type: "move_elements", ids: ["finish-right"], delta: { x: 200, y: 0 } }],
        coverageConfirmations: [
          {
            targetId: "cov-room-10m2",
            digest: cov0.confirmationDigest,
            exclusions: [rect(2500, 2700, 0, 2000)],
            reason: "Mat well",
          },
        ],
      },
    });
    expect(staleApply.status).toBe("rejected");
    if (staleApply.status === "rejected") expect(staleApply.error.code).toBe("conflict");
    expect((await store.head()).revision).toBe(revAfterBlake);

    // Avery re-previews on current revision, gets fresh digest D1, confirms exclusion -> commits!
    const head1 = await store.head();
    const preview1 = withUpgradePolicy(
      () => true,
      () => executeCommand(
        head1,
        { type: "move_elements", ids: ["finish-right"], delta: { x: 200, y: 0 } },
        { skipCoverageGuard: true },
      ),
    );
    if (!preview1.ok) throw new Error("Expected preview1.");
    const cov1 = evaluateSurfaceCoverage(
      preview1.model,
      { target: { roomId: "room-10m2" }, phaseId: "phase-new", finishIds: ["finish-left", "finish-right"], toleranceMm2: 5 },
      { targetId: "cov-room-10m2" },
    );
    if (cov1.status !== "fail") throw new Error("Expected gap.");
    expect(cov1.confirmationDigest).not.toBe(cov0.confirmationDigest);

    const confirmedApply = await sequencer.submit({
      idempotencyKey: "avery-fresh-confirm",
      baseRevision: head1.revision,
      actor: avery,
      command: {
        type: "batch_edits",
        label: "Move with confirmed 0.40 m² exclusion",
        commands: [{ type: "move_elements", ids: ["finish-right"], delta: { x: 200, y: 0 } }],
        coverageConfirmations: [
          {
            targetId: "cov-room-10m2",
            digest: cov1.confirmationDigest,
            exclusions: [rect(2500, 2700, 0, 2000)],
            reason: "Recessed mat well",
          },
        ],
      },
    });
    expect(confirmedApply.status).toBe("committed");

    // Restoring full coverage (moving finish-right back -200 mm) commits and reopens with 10 m² covered!
    const head2 = await store.head();
    const restore = await sequencer.submit({
      idempotencyKey: "avery-restore-full",
      baseRevision: head2.revision,
      actor: avery,
      command: { type: "move_elements", ids: ["finish-right"], delta: { x: -200, y: 0 } },
    });
    expect(restore.status).toBe("committed");

    const reopened = await store.head();
    expect(
      evaluateSurfaceCoverage(reopened, {
        target: { roomId: "room-10m2" },
        phaseId: "phase-new",
        finishIds: ["finish-left", "finish-right"],
      }),
    ).toMatchObject({
      status: "pass",
      expectedArea: measure("area", 10, "m2"),
      coveredArea: measure("area", 10, "m2"),
      uncoveredArea: measure("area", 0, "m2"),
    });
  });
});
