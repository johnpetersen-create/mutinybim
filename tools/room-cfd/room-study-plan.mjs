// SPDX-License-Identifier: Apache-2.0
// Run only the installed, read-only kit example against the authorized snapshot.
// The browser can identify a room but never sends a script or a solver plan.
import { matchesStudy, roomStudyIdentity } from "../../packages/bim-editor/src/contracts/room-study-intent.ts";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../../packages/bim-script/examples/room-study.ts";
import { roomRequest } from "./room-request.mjs";

export async function planFromModel(model, input) {
  const intent = roomStudyIdentity.parse(input);
  const { modelId, revision, spaceId, study } = intent;
  if (model.modelId !== modelId || model.revision !== revision || model.elements[spaceId]?.kind !== "space") {
    throw Error("Refresh the room and select the saved model copy.");
  }
  const result = await runScript(example, {
    slice:sliceModel(model,example.manifest.reads,[],SERVER_FEATURES),
    values:{spaceId,...study}, scriptHash:"sha256:room-study",
  });
  const report = result.report[0]?.value;
  if (result.batches.length || result.report.length !== 1 || report?.modelId !== modelId ||
      report.revision !== revision || report.spaceId !== spaceId || report.plan?.refused) {
    throw Error("Resolve the room mesh, terminal and HVAC issues before running the study.");
  }
  const plan = roomRequest.parse(report.plan);
  if (plan.spec.spaceId !== spaceId || plan.modelId !== modelId || plan.revision !== revision ||
      !matchesStudy(intent,plan.spec) || !plan.spec.withModelHVAC || !plan.spec.playbackFrames) throw Error("Refresh the room study plan.");
  return plan;
}
