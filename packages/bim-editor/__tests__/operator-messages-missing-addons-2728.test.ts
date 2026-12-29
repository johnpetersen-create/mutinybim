// SPDX-License-Identifier: Apache-2.0
/**
 * #2728: Editor surfaces a server's missing-add-ons refusal accurately instead
 * of mislabeling it as an access/permissions error.
 */
import { missingAddOnsMessage } from "@permitzip/bim-kernel/packs";
import { editAccess } from "../src/editor/edit-access";
import { problemForDenied, statusBadge } from "../src/editor/operator-messages";

describe("editor missing add-ons refusal (#2728)", () => {
  it("classifies the server refusal as missing_addons with the exact server message", () => {
    const reason = missingAddOnsMessage([{ id: "garden", version: "0.1.0" }]);
    const problem = problemForDenied(reason);

    expect(problem).toEqual({
      kind: "missing_addons",
      title: "Server missing model's add-ons",
      message: "This model uses add-ons this server doesn't have: garden 0.1.0. Ask whoever runs the server to add them.",
      retryable: false,
    });

    const badge = statusBadge("denied", { pending: 0, retrying: 0, message: null }, problem);
    expect(badge).toEqual({ label: "Server missing model's add-ons", tone: "warn" });

    const access = editAccess({
      status: "denied",
      model: false,
      problem,
      live: false,
      requireWriteGrant: false,
      editPaused: null,
    });
    expect(access).toEqual({
      canEdit: false,
      blockedReason: "This model uses add-ons this server doesn't have: garden 0.1.0. Ask whoever runs the server to add them.",
    });
  });

  it("still treats ordinary access denials as no_access", () => {
    const problem = problemForDenied("You are not a member of this project.");
    expect(problem.kind).toBe("no_access");
    expect(statusBadge("denied", { pending: 0, retrying: 0, message: null }, problem).label).toBe(
      "No access to edit this model",
    );
  });
});
