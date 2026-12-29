/** @jest-environment node */
import { withBranchRouting } from "../src/branches";
import { localModelAccess, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";

it("resolves a branch once and opens the exact copy for reads and edits", async () => {
  const server = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
  const opened: (string | null)[] = [];
  const host = withBranchRouting(localModelAccess({
    server: {
      ...server,
      socketFactory(url, handlers) {
        opened.push(new URL(url).searchParams.get("model"));
        return server.socketFactory(url, handlers);
      },
    },
    person: "tester", runId: "routing-test",
  }));
  try {
    await server.seed(starterModel("example"));
    const main = { project_id: "local", model_id: "example" };
    const made = await host.withModel({}, main, s => s.request({ type: "branch_create", name: "option" }));
    if (made.type !== "branch_saved") throw Error("Expected an open test branch");
    const copy = made.branch.modelId;
    const named = { ...main, branch: "option" };
    const exact = { ...main, model_id: copy };

    opened.length = 0;
    expect(await host.withArea({}, named, async s => s.model().modelId)).toBe(copy);
    expect(opened).toEqual(["example", copy]);

    opened.length = 0;
    expect(await host.withModel({}, exact, async s => s.model().modelId)).toBe(copy);
    expect(opened).toEqual([copy]);

    opened.length = 0;
    const result = await host.edit("test", {}, named, {}, model => {
      expect(model.modelId).toBe(copy);
      return { ok: false, message: "Stopped before editing" };
    });
    expect(JSON.stringify(result)).toContain("Stopped before editing");
    expect(opened).toEqual(["example", copy]);

    opened.length = 0;
    await expect(host.withModel({}, { ...exact, branch: "other" }, async s => s.revision())).rejects.toThrow(/Conflicting branch/);
    expect(opened).toEqual([]);
    // A stale composite cannot target another branch just because its name is the missing ID.
    await expect(host.withModel({}, { ...main, model_id: "example~option" }, async s => s.model().modelId)).rejects.toThrow(/branch/);
    expect(opened).toEqual(["example~option"]);
  } finally {
    await server.close();
  }
});
