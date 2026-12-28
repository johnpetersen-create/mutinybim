/** @jest-environment node */
import { metricsPackage, type ModelState } from "@permitzip/bim-kernel";
import { base, commit, SET, watchPrivateQuestion } from "../../bim-kernel/__tests__/metrics-package-fixture";
import { exportScriptRequests } from "../src/scripts/export-files";

it("persists the owner's metrics and digest through MCP redaction, including genuine staleness", async () => {
  const watched = watchPrivateQuestion(base());
  const check = async (model: ModelState, computed: number) => {
    const expected = metricsPackage(model, SET);
    expect(expected.values.filter((value) => value.state === "computed")).toHaveLength(computed);
    const files: string[] = [];
    await exportScriptRequests(model, [{ label: "Metrics", target: "metrics-json", scope: { kind: "model" }, metrics: SET }], {
      persist: async ({ bytes }) => { files.push(new TextDecoder().decode(bytes)); },
    });
    expect(files).toHaveLength(1);
    expect(files[0]).not.toContain("private test note");
    expect(JSON.parse(files[0]!)).toEqual(expected);
  };
  await check(watched, 5);
  await check(commit(watched, { type: "answer_question", questionId: "q-1", answer: "Yes." }), 4);
});
