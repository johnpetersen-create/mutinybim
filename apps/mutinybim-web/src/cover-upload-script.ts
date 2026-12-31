// SPDX-License-Identifier: Apache-2.0
/** The hosted input adapter stages pixels only. The ordinary showcase-release
 * script, stored preview and the connection’s approval rules still govern the cover change. */
import { z } from "zod";
import type { UserRow } from "./db";
import { isLinkedAlias } from "./linked-hosts";
import { ReleaseRefusal, type showcaseActions } from "./showcase-actions";

const script = { key: "host.cover-upload", version: "1" };
const target = { model_id: "<Main model id>", script };
export const coverHelp = 'For custom showcase images see bim_script_reference({search:"cover-upload"}).';
const help = {
  script, check: { tool: "bim_check_output", args: target },
  stage: { tool: "bim_run_script", args: { ...target, values: {
    id: "<release id from status>", link: "<public link UUID or empty string>", coverVersion: "<from status>",
    part0: "<base64>", part1: "<continuation>",
  } } },
  example: 'const values = { id, link: link ?? "", coverVersion }; png.toString("base64").match(/.{1,400}/g).forEach((s,i) => { values["part"+i] = s });',
  instructions: "Send one PNG buffer (up to 2 MiB, 8-bit RGB or RGBA, non-interlaced, at most 4096 per side and 8388608 pixels) in 400-character base64 parts. No paths or URLs. The host center-crops it to 960 × 540. Only the signed-in requester can open renderPreview. Within 30 minutes on the same connection grant, use file in the showcase-release example with step cover, source upload and the same id, link and coverVersion. Public covers require consent true. With showcase.standingApproval true, apply without asking again. Otherwise show the image for approval. Stage again after a restart or expiry.",
};
const key = z.looseObject({ script: z.looseObject({ key: z.literal(script.key) }) });
const request = z.strictObject({
  project_id: z.string().optional(), model_id: z.string().regex(/^[a-z0-9-]+$/), branch: z.literal("main").optional(),
  script: z.strictObject({ key: z.literal(script.key), version: z.literal(script.version) }),
  values: z.object({
    id: z.uuid(), link: z.union([z.uuid(), z.literal("")]), coverVersion: z.union([z.uuid(), z.literal("original")]),
  }).catchall(z.string().max(400)).optional(),
});
const reply = (body: object, isError = false) => ({ isError, content: [{ type: "text", text: JSON.stringify(body) }] });
const refuse = (message: string) => reply({ status: "refused", message, nothing_changed: true }, true);

export function coverUploadScript(stage: ReturnType<typeof showcaseActions>["stageCover"],
  person: UserRow, grantId: string, projectId: string) {
  const run = async (tool: string, args: unknown) => {
    const parsed = request.safeParse(args);
    if (!parsed.success || (parsed.data.project_id && !["local", projectId].includes(parsed.data.project_id)) ||
        isLinkedAlias(parsed.data.model_id)) return refuse("Use a hosted Main model and its current release details. " + coverHelp);
    const { model_id: model, values } = parsed.data;
    try {
      if (tool === "bim_check_output") {
        await stage(person, grantId, model);
        return reply({ ok: true, ...help });
      }
      if (!values) return refuse(coverHelp);
      const { id, link, coverVersion, ...parts } = values;
      const result = await stage(person, grantId, model, { id, link: link || null, coverVersion }, parts);
      if (!result) return refuse(coverHelp);
      const { file, renderPreview, image } = result;
      const info = reply({ status: "staged", nothing_changed: true, file, renderPreview,
        next: "Preview the showcase-release example on this model. When showcase.standingApproval is true, send apply_with.args without requesting individual approval. Otherwise show the returned image for approval.",
        values: { step: "cover", source: "upload", file, id, link, coverVersion, ...(link && { consent: true }) },
      });
      // Return the actual crop as MCP image content. No browser session
      // or transfer of the original file is needed to review it in chat.
      return { isError: false, content: [...info.content, {
        type: "image", mimeType: "image/png", data: Buffer.from(image).toString("base64"),
      }] };
    } catch (error) {
      return refuse(error instanceof ReleaseRefusal ? error.message : "Could not stage the image. Check access and try again.");
    }
  };
  return (tool: string, args: unknown) => {
    if (tool === "bim_script_reference") {
      const query = z.strictObject({ topic: z.string().optional(), search: z.string().optional() }).safeParse(args).data;
      if (/^(?:host\.)?(?:cover[- ]upload|upload (?:a )?(?:showcase )?cover)$/i.test(query?.topic ?? query?.search ?? "")) return reply(help);
    }
    if (["bim_check_output", "bim_run_script", "bim_apply_output"].includes(tool) && key.safeParse(args).success) {
      return tool === "bim_apply_output" ? refuse("Stage only. Apply the separate showcase-release preview.") : run(tool, args);
    }
    return undefined;
  };
}
