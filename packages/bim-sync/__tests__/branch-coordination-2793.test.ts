/**
 * @jest-environment node
 *
 * Sync / host integration tests for #2793 cross-branch coordination:
 * - Overlapping claims & lead/contributor assignment + display-name rename stability
 * - Scope division (interior vs exterior) understood by a 3rd joining agent
 * - Equipment weight/load change propagating to explicit & inferred disciplines
 * - Returning agent catch-up after disconnect via durable sequence cursor
 * - Restricted branch & restricted source privacy
 * - Human-only confirmation of source-cited question resolution proposals
 * - Persistence across restart via InMemoryBranchHost.snapshot()
 */
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, type Actor, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryBranchHost, SyncClient, type ConnectionPrincipal, type HubConnection, type SyncHub } from "../src";

function pairHub(hub: SyncHub, actor: Actor, principal?: ConnectionPrincipal): { client: SyncClient; close: () => void } {
  const connId = `c-${Math.random().toString(36).slice(2, 8)}`;
  const conn: HubConnection = {
    id: connId,
    send: (data) => client.receive(data),
  };
  const client = new SyncClient(
    { send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) },
    actor,
    {},
    60_000,
    { clientSessionId: `${connId}-session`, meter: null },
  );
  hub.join(conn, principal);
  client.opened();
  return { client, close: () => { client.closed(); hub.leave(conn); } };
}

async function waitReady(client: SyncClient): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (client.confirmedModel()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("SyncClient timed out waiting for welcome");
}

function starterModel(): ModelState {
  const roof: BimElement = {
    id: asElementId("Roof"), kind: "level", version: 1, authoredRev: {}, name: "Roof", elevationMm: 8000,
  } as unknown as BimElement;
  const l1: BimElement = {
    id: asElementId("L1"), kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0,
  } as unknown as BimElement;
  let model: ModelState = {
    modelId: "proj-2793",
    revision: asRevision(1),
    elements: { Roof: roof, L1: l1 },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const setupCmds: Command[] = [
    {
      type: "save_part_types",
      types: [
        {
          typeId: "t-rtu",
          definition: {
            familyName: "Rooftop Unit",
            typeName: "RTU-Std",
            category: "mechanical_equipment",
            typeParams: [],
            typeValues: {},
            instanceParams: [
              { name: "weight", label: "Operating Weight", kind: "number", default: 10800 },
              { name: "volts", label: "Voltage", kind: "number", default: 460 },
            ],
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "1" },
            connectors: [],
            geometry: [{ kind: "box", center: [0, 0, 600], size: [2000, 1500, 1200] }],
            symbol: [{ kind: "rect", center: [0, 0], size: [2000, 1500] }],
          },
        },
      ],
    } as Command,
    {
      type: "place_part",
      partId: "rtu-3",
      typeId: "t-rtu",
      levelId: "Roof",
      discipline: "mechanical",
      position: { x: 4000, y: 5000 },
      offsetMm: 0,
      rotationDeg: 0,
      mark: "RTU-3",
      values: { weight: 10800, volts: 460 },
    } as Command,
    {
      type: "place_part",
      partId: "elec-feeder-3",
      typeId: "t-rtu",
      levelId: "Roof",
      discipline: "electrical",
      position: { x: 4200, y: 5000 },
      offsetMm: 0,
      rotationDeg: 0,
      mark: "EF-3",
      values: { weight: 120, volts: 460 },
    } as Command,
  ];
  for (const cmd of setupCmds) {
    const res = executeCommand(model, cmd);
    if (!res.ok) throw new Error(`starterModel setup failed: ${res.error.message}`);
    model = res.model;
  }
  return model;
}

describe("bim-sync cross-branch coordination (#2793)", () => {
  it("coordinates overlapping claims, scope division, equipment weight impact (explicit & inferred), returning agent catch-up, and human decision confirmation", async () => {
    const host = await InMemoryBranchHost.start(starterModel());

    const mechActor: Actor = { id: "agent:alice:mech", name: "Alice Agent", kind: "agent" };
    const structActor: Actor = { id: "agent:sam:struct", name: "Sam Agent", kind: "agent" };
    const elecActor: Actor = { id: "agent:pat:elec", name: "Pat Agent", kind: "agent" };
    const humanActor: Actor = { id: "alice", name: "Alice", kind: "human" };

    const mainConn = pairHub(host.main.hub, humanActor);
    await waitReady(mainConn.client);
    expect(mainConn.client.coordinationAvailable()).toBe(true);

    // Create three discipline branches
    const bMech = await mainConn.client.request({ type: "branch_create", name: "Mechanical" });
    const bStruct = await mainConn.client.request({ type: "branch_create", name: "Structural" });
    const bElec = await mainConn.client.request({ type: "branch_create", name: "Electrical" });
    expect(bMech.type).toBe("branch_saved");
    expect(bStruct.type).toBe("branch_saved");
    expect(bElec.type).toBe("branch_saved");
    if (bMech.type !== "branch_saved" || bStruct.type !== "branch_saved" || bElec.type !== "branch_saved") return;

    const mechServed = (await host.open(bMech.branch.modelId))!;
    const structServed = (await host.open(bStruct.branch.modelId))!;
    const elecServed = (await host.open(bElec.branch.modelId))!;

    const mech = pairHub(mechServed.hub, mechActor);
    const struct = pairHub(structServed.hub, structActor);
    const elec = pairHub(elecServed.hub, elecActor);
    await Promise.all([waitReady(mech.client), waitReady(struct.client), waitReady(elec.client)]);

    // 1. Overlapping assignment: Sam claims roof framing first (lead); Alice's agent overlaps and gets contributor + overlap warning
    const samClaim = await struct.client.request({
      type: "coordination_upsert_assignment",
      summary: "Designing roof framing and RTU support beams",
      scope: { disciplines: ["structure"], levelIds: ["Roof"] },
    });
    expect(samClaim.type).toBe("coordination_assignment_saved");
    if (samClaim.type !== "coordination_assignment_saved") return;
    expect(samClaim.assignment.role).toBe("lead");
    expect(samClaim.overlaps).toHaveLength(0);

    const overlapClaim = await mech.client.request({
      type: "coordination_upsert_assignment",
      summary: "Checking roof framing under RTU-3",
      scope: { disciplines: ["structure"], levelIds: ["Roof"] },
    });
    expect(overlapClaim.type).toBe("coordination_assignment_saved");
    if (overlapClaim.type !== "coordination_assignment_saved") return;
    expect(overlapClaim.assignment.role).toBe("contributor");
    expect(overlapClaim.overlaps).toHaveLength(1);
    expect(overlapClaim.overlaps[0]!.existingBranchName).toBe("Structural");

    // 2. Display-name rename stability: Alice's agent reconnects with a renamed display name and still updates/releases its own claim
    mech.close();
    const mechRenamed = pairHub(mechServed.hub, { id: "agent:alice:mech", name: "Alice Assistant v2", kind: "agent" });
    await waitReady(mechRenamed.client);
    const released = await mechRenamed.client.request({
      type: "coordination_release_assignment",
      assignmentId: overlapClaim.assignment.id,
      status: "released",
    });
    expect(released.type).toBe("coordination_assignment_saved");

    // 3. Scope division (interior vs exterior piping) -> 0 overlap; 3rd agent reads both cleanly
    const intClaim = await mechRenamed.client.request({
      type: "coordination_upsert_assignment",
      summary: "Interior piping routing",
      scope: { disciplines: ["piping"], zoneTags: ["interior"] },
    });
    const extClaim = await struct.client.request({
      type: "coordination_upsert_assignment",
      summary: "Exterior site piping",
      scope: { disciplines: ["piping"], zoneTags: ["exterior"] },
    });
    expect(intClaim.type === "coordination_assignment_saved" && intClaim.overlaps.length === 0).toBe(true);
    expect(extClaim.type === "coordination_assignment_saved" && extClaim.overlaps.length === 0).toBe(true);

    // 4. Electrical claims Roof electrical (NO explicit dependency on rtu-3!), Structural records explicit dependency on rtu-3 weight
    await elec.client.request({
      type: "coordination_upsert_assignment",
      summary: "Roof electrical feeders",
      scope: { disciplines: ["electrical"], levelIds: ["Roof"] },
    });
    const dep = await struct.client.request({
      type: "coordination_record_dependency",
      elementId: "rtu-3",
      fields: ["values.weight"],
      assumption: "Support beams sized for 10,800 lb",
    });
    expect(dep.type).toBe("coordination_dependency_saved");
    if (dep.type !== "coordination_dependency_saved") return;
    expect(dep.dependency.baseline).toEqual({ "values.weight": 10800 });

    // Disconnect Sam (Structural) to test returning-agent catch-up later!
    struct.close();

    // 5. Mechanical edits RTU-3 weight from 10,800 -> 12,400 lb on Mechanical branch
    const editRes = await mechServed.sequencer.submit({
      idempotencyKey: "rtu-bump-1",
      baseRevision: asRevision((await mechServed.sequencer.head()).revision),
      actor: mechActor,
      command: { type: "set_parameters", id: asElementId("rtu-3"), scope: "instance", values: { weight: 12400 } },
    });
    if (editRes.status !== "committed") throw new Error(`editRes rejected: ${editRes.error.code} — ${editRes.error.message}`);
    // Allow async onCommit coordination recording to flush
    await new Promise((r) => setTimeout(r, 30));

    // Electrical (did NOT declare an explicit dependency) gets an inferred_impact via connection graph!
    const elecRead = await elec.client.request({ type: "coordination_read", unreadOnly: true });
    expect(elecRead.type).toBe("coordination_state");
    if (elecRead.type !== "coordination_state") return;
    expect(elecRead.notices.some((n) => n.kind === "inferred_impact" && n.elementId === "rtu-3")).toBe(true);

    // 6. Propose resolving an open question from a transcript; agent cannot self-confirm, human confirms!
    const prop = await mechRenamed.client.request({
      type: "coordination_propose_resolution",
      questionId: "q-rtu-voltage",
      questionNumber: "Q-12",
      proposedAnswer: "Confirm 460V 3-phase service for RTU-3.",
      sources: [{ kind: "transcript", title: "OAC Meeting #8", reference: "oac-8#00:24:10" }],
    });
    expect(prop.type).toBe("coordination_proposal_saved");
    if (prop.type !== "coordination_proposal_saved") return;
    expect(prop.proposal.status).toBe("pending_confirmation");

    const agentConfirmRefused = await mechRenamed.client.request({
      type: "coordination_confirm_resolution",
      proposalId: prop.proposal.id,
      decision: "confirm",
    });
    expect(agentConfirmRefused.type).toBe("request_refused");

    const humanConfirmed = await mainConn.client.request({
      type: "coordination_confirm_resolution",
      proposalId: prop.proposal.id,
      decision: "confirm",
      note: "Confirmed with EOR.",
    });
    expect(humanConfirmed.type).toBe("coordination_proposal_saved");
    if (humanConfirmed.type !== "coordination_proposal_saved") return;
    expect(humanConfirmed.proposal.status).toBe("confirmed");

    // 7. Sam returns later after disconnect -> sees BOTH the RTU-3 weight change (10800 -> 12400) AND the confirmed decision!
    const structReturned = pairHub(structServed.hub, structActor);
    await waitReady(structReturned.client);
    const catchup = await structReturned.client.request({ type: "coordination_read", unreadOnly: true });
    expect(catchup.type).toBe("coordination_state");
    if (catchup.type !== "coordination_state") return;
    const weightNotice = catchup.notices.find((n) => n.kind === "dependency_changed" && n.elementId === "rtu-3");
    expect(weightNotice).toBeDefined();
    expect(weightNotice?.changes).toEqual([{ field: "values.weight", previous: 10800, current: 12400 }]);
    expect(weightNotice?.assumption).toBe("Support beams sized for 10,800 lb");
    expect(catchup.decisions.some((d) => d.id === prop.proposal.id && d.status === "confirmed")).toBe(true);

    // Acknowledge catches up durable cursor so unreadOnly returns empty
    const ack = await structReturned.client.request({ type: "coordination_ack_notices", upToSeq: catchup.latestSeq });
    expect(ack.type).toBe("coordination_ok");
    const afterAck = await structReturned.client.request({ type: "coordination_read", unreadOnly: true });
    expect(afterAck.type === "coordination_state" && afterAck.notices.length === 0).toBe(true);

    // 8. Persistence across restart: snapshot restores coordination intact
    const snap = await host.snapshot();
    const restarted = await InMemoryBranchHost.start(starterModel(), {}, null, {}, snap);
    const restoredRecord = await restarted.coordination.read("proj-2793");
    expect(restoredRecord.assignments.length).toBeGreaterThanOrEqual(3);
    expect(restoredRecord.proposals.some((p) => p.id === prop.proposal.id && p.status === "confirmed")).toBe(true);

    mechRenamed.close();
    elec.close();
    structReturned.close();
    mainConn.close();
  });

  describe("checking assumptions against readable branches", () => {
    const actor: Actor = { id: "sam", name: "Sam", kind: "human" };
    const watch = {
      type: "coordination_record_dependency" as const, elementId: "rtu-3",
      fields: ["values.weight"], assumption: "Supports sized for 10,800 lb",
    };
    const drift = {
      status: "stale",
      differences: [{
        sourceBranchName: "Mechanical",
        changes: [{ field: "values.weight", previous: 10800, current: 12400 }],
      }],
    };
    const close: (() => void)[] = [];
    afterEach(() => {
      for (const disconnect of close.splice(0)) disconnect();
      jest.restoreAllMocks();
    });

    async function connect(host: InMemoryBranchHost, principal?: ConnectionPrincipal) {
      const conn = pairHub(host.main.hub, actor, principal);
      close.push(conn.close);
      await waitReady(conn.client);
      return conn.client;
    }

    async function setup() {
      const host = await InMemoryBranchHost.start(starterModel());
      const client = await connect(host);
      const created = await client.request({ type: "branch_create", name: "Mechanical" });
      if (created.type !== "branch_saved") throw new Error(created.type);
      const branch = await host.open(created.branch.modelId);
      if (!branch) throw new Error("Missing Mechanical");
      const edit = async (values: Record<string, number>) => {
        const head = await branch.sequencer.head();
        const result = await branch.sequencer.submit({
          actor, idempotencyKey: `edit-${head.revision}`, baseRevision: head.revision,
          command: { type: "set_parameters", id: asElementId("rtu-3"), scope: "instance", values },
        });
        expect(result.status).toBe("committed");
      };
      return { host, client, edit, id: created.branch.branchId, branch };
    }

    async function read(client: SyncClient) {
      const result = await client.request({ type: "coordination_read" });
      if (result.type !== "coordination_state") throw new Error(result.type);
      return result;
    }

    it("reports an existing difference at registration and on fresh reads without inventing notices", async () => {
      const { host, client, edit } = await setup();
      await edit({ weight: 12400 });
      expect(await client.request(watch)).toMatchObject({ type: "coordination_dependency_saved", dependency: drift });
      const before = await host.coordination.read("proj-2793");
      expect(await read(await connect(host))).toMatchObject({ dependencies: [drift], notices: [] });
      expect(await host.coordination.read("proj-2793")).toEqual(before);
    });

    it("ignores other fields and clears a reverted change even when the old notices remain", async () => {
      const { client, edit } = await setup();
      await client.request(watch);
      await edit({ volts: 208 });
      expect((await read(client)).dependencies[0]?.status).toBe("active");
      await edit({ weight: 12400 });
      expect((await read(client)).dependencies[0]?.status).toBe("stale");
      await edit({ weight: 10800 });
      const state = await read(client);
      expect(state.notices).toHaveLength(2);
      expect(state.dependencies[0]?.status).toBe("active");
    });

    it("finds a committed change after a failed notice write and a restart with the source unopened", async () => {
      const { host, client, edit, id } = await setup();
      await client.request(watch);
      const write = jest.spyOn(host.coordination, "recordModelCommit").mockRejectedValueOnce(new Error("write failed"));
      jest.spyOn(console, "error").mockImplementation(() => {});
      await edit({ weight: 12400 });
      expect(write).toHaveBeenCalled();
      expect(await read(client)).toMatchObject({ dependencies: [drift], notices: [] });
      const restarted = await InMemoryBranchHost.start(starterModel(), {}, null, {}, await host.snapshot());
      expect(await read(await connect(restarted))).toMatchObject({ dependencies: [drift], notices: [] });
      expect(await restarted.ifOpen(`proj-2793~${id}`)).toBeNull();
    });

    it("reports an unavailable source as unchecked and retries on the next read", async () => {
      const { host, client, edit, id } = await setup();
      await client.request({ ...watch, sourceBranchId: id });
      await edit({ weight: 12400 });
      jest.spyOn(host, "ifOpen").mockRejectedValueOnce(new Error("source offline"));
      expect((await read(client)).dependencies[0]).toMatchObject({ unchecked: true });
      const recovered = (await read(client)).dependencies[0];
      expect(recovered).toMatchObject(drift);
      expect(recovered).not.toHaveProperty("unchecked");
    });

    it("only updates an assumption on the branch that recorded it, even for the same owner", async () => {
      const { client, branch, edit } = await setup();
      const first = await client.request(watch);
      if (first.type !== "coordination_dependency_saved") throw new Error(first.type);
      await edit({ weight: 12400 });
      const other = pairHub(branch.hub, actor);
      close.push(other.close);
      await waitReady(other.client);
      const update = { ...watch, dependencyId: first.dependency.id, assumption: "Recheck supports" };
      const answer = await other.client.request(update);
      expect((await read(client)).dependencies).toMatchObject([{ ...drift, assumption: watch.assumption }]);
      expect(answer).toMatchObject({ type: "request_refused", reason: expect.stringMatching(/branch/i) });
      expect(await client.request(update)).toMatchObject({ dependency: { ...drift, assumption: update.assumption } });
    });

    it("never compares a moved watch with the values of the item it left", async () => {
      const { host, client, id } = await setup();
      const first = await client.request(watch);
      if (first.type !== "coordination_dependency_saved") throw new Error(first.type);
      const branch = await host.open(`proj-2793~${id}`);
      const head = await branch!.sequencer.head();
      const placed = await branch!.sequencer.submit({
        actor, idempotencyKey: "only-here", baseRevision: head.revision,
        command: { type: "place_part", partId: "rtu-9", typeId: "t-rtu", levelId: "Roof", discipline: "mechanical",
          position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "RTU-9", values: { weight: 9000 } } as Command,
      });
      expect(placed.status).toBe("committed");
      const moved = await client.request({ ...watch, dependencyId: first.dependency.id, elementId: "rtu-9" });
      expect(moved).toMatchObject({ dependency: { status: "active", unchecked: true } });
      expect(moved).not.toHaveProperty("dependency.differences");
    });

    it("says a watch was saved, unchecked, when the check after it fails", async () => {
      const { host, client } = await setup();
      const list = host.registry.list.bind(host.registry);
      jest.spyOn(host.registry, "list").mockImplementation(async (model) => {
        if ((await host.coordination.read("proj-2793")).dependencies.length) throw new Error("registry offline");
        return list(model);
      });
      expect(await client.request(watch)).toMatchObject({ type: "coordination_dependency_saved", dependency: { unchecked: true } });
      expect((await host.coordination.read("proj-2793")).dependencies).toHaveLength(1);
    });

    it("rechecks access and omits both restricted sources and their effect on an unqualified watch", async () => {
      const { host, client, edit, id } = await setup();
      await client.request(watch);
      await client.request({ ...watch, sourceBranchId: id });
      await edit({ weight: 12400 });
      expect((await read(client)).dependencies.map(d => d.status)).toEqual(["stale", "stale"]);
      const restricted = await connect(host, {
        actorId: actor.id, canWrite: false, lineage: {
          lineageId: "main", rights: new Map([["main", new Set(["read"])]]),
          rightsOf: chain => new Map(chain.filter(r => !r.lineage.parent).map(r => [r.lineage.id, new Set(["read"])])),
        },
      });
      const state = await read(restricted);
      expect(state.dependencies.map(d => d.status)).toEqual(["active"]);
      expect(state.dependencies[0]?.updatedAt).toBe(state.dependencies[0]?.createdAt);
      expect(state.notices).toEqual([]);
      expect(JSON.stringify(state)).not.toMatch(/Mechanical|12400/);
    });
  });

  it("keeps restricted branches and restricted documents strictly private", async () => {
    const host = await InMemoryBranchHost.start(starterModel());
    const owner: Actor = { id: "owner", name: "Owner", kind: "human" };
    const guest: Actor = { id: "guest", name: "Guest", kind: "human" };

    const ownerConn = pairHub(host.main.hub, owner, { actorId: "owner", canWrite: true, canManage: true });
    await waitReady(ownerConn.client);

    const bPriv = await ownerConn.client.request({ type: "branch_create", name: "Confidential Bid" });
    expect(bPriv.type).toBe("branch_saved");
    if (bPriv.type !== "branch_saved") return;

    const privServed = (await host.open(bPriv.branch.modelId))!;
    const privConn = pairHub(privServed.hub, owner, { actorId: "owner", canWrite: true, canManage: true });
    await waitReady(privConn.client);

    await privConn.client.request({
      type: "coordination_upsert_assignment",
      summary: "Confidential value engineering",
      scope: { disciplines: ["mechanical"], levelIds: ["Roof"] },
    });
    await ownerConn.client.request({
      type: "coordination_propose_resolution",
      questionId: "q-conf",
      proposedAnswer: "Confidential pricing answer",
      sources: [{ kind: "document", title: "Private Cost Memo", reference: "priv-1", restricted: true }],
    });

    // Guest has lineage access ONLY to Main (not bPriv) and privateNotesHidden: true
    const guestPrincipal: ConnectionPrincipal = {
      actorId: "guest",
      canWrite: false,
      privateNotesHidden: true,
      lineage: {
        lineageId: "main",
        rights: new Map([["main", new Set(["read"])]]),
        rightsOf: (chain) => {
          const map = new Map<string, Set<"read" | "edit" | "propose" | "review">>();
          for (const row of chain) {
            if (row.lineage.parent === null) map.set(row.lineage.id, new Set(["read"]));
          }
          return map;
        },
      },
    };
    const guestConn = pairHub(host.main.hub, guest, guestPrincipal);
    await waitReady(guestConn.client);

    const guestRead = await guestConn.client.request({ type: "coordination_read" });
    expect(guestRead.type).toBe("coordination_state");
    if (guestRead.type !== "coordination_state") return;
    // Neither the restricted branch's assignment nor the restricted-source proposal leaks!
    expect(guestRead.assignments).toHaveLength(0);
    expect(guestRead.proposals).toHaveLength(0);

    // View-only guest cannot write an assignment
    const writeRefused = await guestConn.client.request({
      type: "coordination_upsert_assignment",
      summary: "Unauthorized write",
      scope: { disciplines: ["mechanical"] },
    });
    expect(writeRefused.type).toBe("request_refused");

    ownerConn.close();
    privConn.close();
    guestConn.close();
  });
});
