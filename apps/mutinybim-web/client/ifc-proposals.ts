// SPDX-License-Identifier: Apache-2.0
import type { EditorIfcImportPort } from "@permitzip/bim-editor-host";

const fields = (body: unknown) => typeof body === "object" && body !== null ? body as Record<string, unknown> : {};

/**
 * Propose changes from a linked IFC model in the web app (`ifcImport` port).
 * Sends only the linked reference id and branch options; the server reads the
 * linked file in a child process and lands converted elements on a new branch.
 */
export function hostedProposals(model: string, fetcher: typeof fetch = fetch): EditorIfcImportPort {
  const base = `/api/models/${encodeURIComponent(model)}/ifc-import/`;
  const post = (action: "preview" | "start" | "stop", body: unknown) =>
    fetcher(`${base}${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return {
    state: ({ referenceId }, { signal }) =>
      fetcher(`${base}state?${new URLSearchParams({ referenceId })}`, { signal, cache: "no-store" }),
    preview: ({ referenceId, body }) =>
      post("preview", { referenceId, agreementVersion: fields(body).agreementVersion }),
    start: ({ referenceId, body }) => {
      const b = fields(body);
      return post("start", {
        referenceId,
        agreementVersion: b.agreementVersion,
        name: b.name,
        ...(b.reviewPipeSizesFromRun !== undefined ? { reviewPipeSizesFromRun: b.reviewPipeSizesFromRun } : {}),
        ...(b.choosePipeMaterialsFromRun !== undefined ? { choosePipeMaterialsFromRun: b.choosePipeMaterialsFromRun } : {}),
        ...(b.floorPlans !== undefined ? { floorPlans: b.floorPlans } : {}),
      });
    },
    progress: ({ runId }) =>
      fetcher(`${base}run/${encodeURIComponent(runId)}`, { cache: "no-store" }),
    stop: ({ runId }) => post("stop", { runId }),
  };
}
