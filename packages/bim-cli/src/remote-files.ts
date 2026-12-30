// SPDX-License-Identifier: Apache-2.0
import { basename } from "node:path";
import { payloadDigest } from "@permitzip/bim-kernel";
import { FileRequestError, ifcPatch, modelFiles, uploadAudience, type UploadAudience } from "@permitzip/bim-script/model-files";
import type { MutinyIo, Out, Parsed } from "./cli";
import { failure } from "./login";

const options = {
  "ifc-list": [], "ifc-link": ["reference", "label", "discipline", "confirm-shared"], "ifc-update": ["patch"], "ifc-unlink": [],
  list: ["page"], put: ["audience"], get: ["out"], audience: ["to", "confirm-shared"],
  link: ["level", "unit", "scale", "page", "apply", "confirm-shared"],
  reload: ["underlay", "expected", "unit", "page", "apply", "confirm-shared"],
} as const;

function readPatch(text: string) {
  try {
    return ifcPatch.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

// Keep all file I/O here. Only deterministic drawing data enters the checked
// script, and the same source is used for preview and approved application.
export async function remoteFiles(origin: string, target: string, token: string, p: Parsed, io: MutinyIo, print: Out) {
  const [action, value] = p.positional;
  if (!action || !Object.hasOwn(options, action) || p.positional.length !== (action === "list" || action === "ifc-list" ? 1 : 2))
    return failure("usage", "Use files list, put <path>, get <id>, audience <id>, link <id> or reload <id>.");
  const allowed = ["model", "server", "json", ...options[action as keyof typeof options]];
  for (const key of [...p.named.keys(), ...p.on]) {
    if (!allowed.includes(key)) return failure("usage", `Unsupported files option --${key}.`);
  }
  const files = modelFiles(origin, target, token);
  const get = (key: string) => p.named.get(key);
  try {
    if (action === "list") {
      print(await files.list(Number(get("page") ?? 0)));
      return 0;
    }
    if (action === "ifc-list") {
      print(await files.linkedIfc());
      return 0;
    }
    if (!value) return failure("usage", "Provide a file path or id.");
    if (action === "ifc-link") {
      const item = await files.metadata(value);
      if (item.category !== "ifc") return failure("usage", "Select an IFC file.");
      if (item.audience === "editors" && !p.on.has("confirm-shared")) {
        return failure("usage", "This IFC file is restricted to owner and editors only. Linking it into the shared model makes its geometry visible to all model readers. Re-run with --confirm-shared to confirm.");
      }
      print(await files.linkIfc({
        fileId: value,
        referenceId: get("reference"),
        label: get("label") ?? item.name,
        discipline: get("discipline"),
        ...(p.on.has("confirm-shared") ? { confirmSharedModel: true } : {}),
      }));
      return 0;
    }
    if (action === "ifc-update") {
      const patch = get("patch");
      if (!patch) return failure("usage", "Give --patch with JSON placement or version changes.");
      const change = readPatch(patch);
      if (!change) return failure("usage", "--patch must be a JSON object with valid adjustment, currentVersionId, disciplines or contributor values.");
      print(await files.updateIfc(value, change));
      return 0;
    }
    if (action === "ifc-unlink") {
      print(await files.unlinkIfc(value));
      return 0;
    }
    if (action === "put") {
      const rawAudience = get("audience");
      let audience: UploadAudience | undefined;
      if (rawAudience !== undefined) {
        const parsed = uploadAudience.safeParse(rawAudience);
        if (!parsed.success) return failure("usage", "Choose --audience all or --audience editors.");
        audience = parsed.data;
      }
      const blob = io.readBlob ? await io.readBlob(value) : new Blob([Uint8Array.from(await io.readFile(value))]);
      print(await files.upload(basename(value), blob, undefined, audience ? { audience } : undefined));
      return 0;
    }
    if (action === "audience") {
      const parsed = uploadAudience.safeParse(get("to"));
      if (!parsed.success) return failure("usage", "Give --to all or --to editors.");
      if (parsed.data === "all" && !p.on.has("confirm-shared")) {
        return failure("usage", "Making a restricted file visible to all model readers lets view-only collaborators download it, and copies already downloaded cannot be recalled. Re-run with --confirm-shared to confirm.");
      }
      print(await files.setAudience(value, parsed.data, { confirm: p.on.has("confirm-shared") }));
      return 0;
    }
    const item = await files.metadata(value);
    const download = action === "get";
    const out = get("out");
    const noOutput = () => failure("usage", "Give --out <new file>.");
    if (download && (!out || !io.writeNewFile)) return noOutput();
    if (!download && (item.category !== "drawing" || item.sizeBytes > 150 * 1024 ** 2))
      return failure("usage", "Select a drawing up to 150 MiB.");
    if (!download && item.audience === "editors" && !p.on.has("confirm-shared")) {
      return failure("usage", "This file is restricted to owner and editors only. Linking its geometry into the shared model can reveal its content to all model readers. Re-run with --confirm-shared to confirm.");
    }
    const response = await files.download(value);
    if (Number(response.headers.get("content-length")) !== item.sizeBytes) {
      await response.body?.cancel();
      return failure("response", "Invalid file length.");
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== item.sizeBytes) return failure("response", "Incomplete file.");
    const sourceFileDigest = payloadDigest(bytes);
    if (download) {
      if (!out || !io.writeNewFile) return noOutput();
      if (!await io.writeNewFile(out, bytes)) return failure("usage", "Choose a new output path.");
      print({ ...item, sourceFileDigest });
      return 0;
    }
    const reload = action === "reload";
    if (reload ? !get("underlay") || !get("expected") : !get("level"))
      return failure("usage", reload ? "Give --underlay and --expected <current digest>." : "Give --level <level name or id>.");
    const cad = await import("@permitzip/bim-cad");
    const source = { name: item.name, modelFileId: value, sourceFileDigest };
    let drawing;
    if (/\.pdf$/i.test(item.name)) {
      const page = Number(get("page") ?? 1);
      if (!Number.isSafeInteger(page) || page < 1 || (!reload && !get("scale")) || get("unit"))
        return failure("usage", "Use a positive PDF page and --scale when linking.");
      const parsed = await cad.parseVectorPdf(bytes, { page });
      if (page !== parsed.page) return failure("usage", `Choose a page from 1 to ${parsed.pageCount}.`);
      drawing = { ...source, format: "pdf", page, vectors: parsed.vectors };
      for (const warning of parsed.warnings) io.stderr(warning);
    } else {
      const parsed = cad.parseCadFile(bytes, { fileName: item.name });
      const cadUnit = get("unit") ?? parsed.cadUnit;
      if (!cadUnit || !["mm", "cm", "m", "in", "ft"].includes(cadUnit) || get("page") || get("scale"))
        return failure("usage", "Use --unit mm, cm, m, in or ft for CAD.");
      drawing = { ...source, format: parsed.format, vectors: { ...parsed.vectors, cadUnit } };
      for (const warning of parsed.warnings) io.stderr(warning);
    }
    const spec = reload ? { ...drawing, expectedDigest: get("expected") }
      : { ...drawing, host: { kind: "level", level: get("level") }, paperScale: get("scale") };
    const operation = reload
      ? `const id = ${JSON.stringify(get("underlay"))}; documents.reloadCad(ctx, id, spec);`
      : "const id = documents.linkCad(ctx, spec);";
    const script = `import { defineScript, documents } from "@permitzip/bim-script";
export default defineScript({kind:"layout",parameters:{},reads:{all:true},run(ctx){
  const spec = JSON.parse(${JSON.stringify(JSON.stringify(spec))});
  ${operation}
  ctx.report("Linked drawing",documents.underlays(ctx).find(u => u.id === id));
}});`;
    if (script.length > 200000) return failure("usage", "Drawing exceeds the checked script limit. Open it from model files in the editor.");
    return { source: script, apply: p.on.has("apply") };
  } catch (error) {
    if (error instanceof FileRequestError) return failure("response", error.message);
    throw error;
  }
}
