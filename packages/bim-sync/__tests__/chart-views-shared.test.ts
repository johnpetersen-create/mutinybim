/**
 * @jest-environment node
 *
 * Charts on a shared model (#2505): one person's chart draws the same on
 * another person's page, a view-only person can read it but not change it,
 * and someone whose access was removed can do neither.
 */
import { chartDefinitionSchema, DEFAULT_SETTINGS, asRevision, evaluateChart, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer, SyncClient, SyncHub, type CommitOutcome } from "../src";

const person = (name: string): Actor => ({ id: `user-${name.toLowerCase()}`, name, kind: "human" });
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

function join(hub: SyncHub, actor: Actor, canWrite = true) {
  const outcomes: CommitOutcome[] = [];
  const conn = { id: actor.id, send: (data: string) => client.receive(data) };
  const client: SyncClient = new SyncClient({ send: (data) => void hub.handle(conn, data), close: () => hub.leave(conn) }, actor, { onOutcome: (_request, outcome) => outcomes.push(outcome) }, 60_000);
  hub.join(conn, { actorId: actor.id, canWrite });
  client.opened();
  return { client, outcomes, id: conn.id };
}

const chart = (load: number) => chartDefinitionSchema.parse({
  v: 1,
  space: "xy",
  sources: [{ id: "t", source: "table", params: { columns: [{ id: "level", label: "Level" }, { id: "load", label: "Load", unit: "MBH" }], rows: [["1", load], ["2", 20]] } }],
  layers: [{ id: "a", source: "t", mark: "bar", fields: { x: "level", y: "load" } }],
});
const create: Command = { type: "create_view", viewId: "chart", name: "Load by level", viewType: "chart", props: { chart: chart(10) } };
const change = (load: number): Command => ({ type: "set_view_properties", viewId: "chart", props: { chart: chart(load) } });

function drawn(model: ModelState | null) {
  const view = model?.elements.chart;
  if (!model || view?.kind !== "view" || !view.props?.chart) return null;
  const result = evaluateChart(model, view.props.chart);
  return "refused" in result ? result.refused : result.drawing.series.map((s) => s.points);
}

describe("charts on a shared model", () => {
  it("draws alike for everyone, and only people who can edit can change one", async () => {
    const sequencer = await Sequencer.start(new InMemoryCommitStore({ modelId: "charts", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
    const hub = new SyncHub(sequencer, {});
    const editor = join(hub, person("Avery"));
    const reader = join(hub, person("Riley"), false);
    await settle();

    expect(editor.client.submit(create).ok).toBe(true);
    await settle();
    expect(editor.outcomes[0]?.status).toBe("committed");
    expect(drawn(reader.client.confirmedModel())).toEqual(drawn(editor.client.confirmedModel()));
    expect(drawn(reader.client.confirmedModel())).toHaveLength(1);

    reader.client.submit(change(99));
    await settle();
    expect(reader.outcomes[0]).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(/view this model but not edit it/) } });

    const before = await sequencer.head();
    hub.revoke(editor.id, "Your access to this model was removed.");
    editor.client.submit(change(50));
    await settle();
    expect((await sequencer.head()).revision).toBe(before.revision);
    expect(drawn(await sequencer.head())).toEqual(drawn(before));
  });
});
