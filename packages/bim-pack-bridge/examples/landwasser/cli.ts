import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildLandwasser, type Extension } from "./model";

export async function runLandwasser(extension?: Extension) {
  const { values } = parseArgs({ options: {
    out: { type: "string" }, serve: { type: "boolean" }, port: { type: "string" },
  } });
  const port = Number(values.port ?? (extension ? 3273 : 3272));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
  const demo = buildLandwasser(extension);
  const { model, findings, ifc } = demo;
  if (findings.length) throw new Error(findings.map(f => f.message).join("\n"));
  console.log(model.modelId, "·", Object.keys(model.elements).length, "records · 0 findings · 5 saved views");
  if (values.out) {
    mkdirSync(values.out, { recursive: true });
    const base = join(values.out, model.modelId);
    writeFileSync(base + ".model.json", JSON.stringify(model) + "\n");
    writeFileSync(base + ".ifc", ifc);
    console.log("Saved " + base + ".model.json and " + base + ".ifc");
  }
  if (values.serve) await (await import("./serve")).serve(demo, port);
}
