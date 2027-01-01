/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { onTimedWork } from "@permitzip/bim-kernel";
import { localCaller, localModelAccess, startInMemoryModelServer, starterModel } from "../src/local";

const args = { project_id: "local", model_id: "demo" };

beforeAll(() => installFirstPartyAddOns());

test("script and add-on sessions get fresh models without writing either welcome as text", async () => {
  const server = startInMemoryModelServer();
  const options = { server, person: "sam", runId: "one" };
  const work: string[] = [];
  const stop = onTimedWork(({ what }) => work.push(what));
  try {
    await server.seed(starterModel("demo"));
    const caller = await localCaller(options)({}, "local", true);
    const session = await caller.open("demo", undefined);
    try {
      expect(session.revision()).toBe(0);
      const result = await session.edit(
        { type: "create_level", levelId: "upper", name: "Upper", elevationMm: 4000 },
        { idempotencyKey: "upper-level" },
      );
      expect(result).toMatchObject({ status: "saved", revision: 1 });
    } finally {
      session.close();
    }
    await localModelAccess(options).withModel({}, args, async (fresh) => {
      expect(fresh.revision()).toBe(1);
      expect(fresh.model().elements.upper).toMatchObject({ name: "Upper" });
    });
    expect(work).not.toContain("write a whole model");
    expect(work.filter(what => what === "hand over a whole model")).toHaveLength(2);
  } finally {
    stop();
    await server.close();
  }
});

test("a host that authorizes each hello keeps its wire policy and can refuse the next session", async () => {
  let allowed = true;
  const server = startInMemoryModelServer({
    authorize: async () => allowed
      ? { ok: true, principal: { actorId: "*", canWrite: false, privateNotesHidden: true } }
      : { ok: false, reason: "Access ended" },
  });
  const work: string[] = [];
  const stop = onTimedWork(({ what }) => work.push(what));
  try {
    await server.seed(starterModel("demo"));
    const models = localModelAccess({ server, person: "sam", runId: "two" });
    const read = () => models.withModel({}, args, async session => session.revision());
    await expect(read()).resolves.toBe(0);
    allowed = false;
    await expect(read()).rejects.toThrow("Access ended");
    expect(work).toContain("write a whole model");
    expect(work).not.toContain("hand over a whole model");
  } finally {
    stop();
    await server.close();
  }
});
