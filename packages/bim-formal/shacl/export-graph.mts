import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isIfcGuid, readStep, type StepToken } from "@permitzip/bim-ifc";

const RDF_TYPE = "<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>";
const ns = (name: string) => `<urn:mutinybim:formal:ifc:${name}>`;
const kinds = new Map([
  ["IFCWALL", "Wall"], ["IFCDOOR", "Filler"], ["IFCWINDOW", "Filler"], ["IFCOPENINGELEMENT", "Opening"],
  ["IFCRELFILLSELEMENT", "Fill"], ["IFCRELVOIDSELEMENT", "Void"],
]);

/** Project only the STEP identity and relations tested by the bundled shape graph. */
export function exportGraph(bytes: Buffer): string {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = readStep(bytes.toString("utf8"));
  if (file.schemas.length !== 1 || file.schemas[0] !== "IFC4X3_ADD2") throw new Error("Only IFC4X3_ADD2 is supported");
  function node(id: number) {
    if (!Number.isSafeInteger(id) || id < 1) throw new Error("IFC STEP identity is outside the supported integer range");
    return ns(`file:${sha256}:step:${id}`);
  }
  const lines: string[] = [];
  function triple(s: string, p: string, o: string) { lines.push(`${s} ${p} ${o} .`); }
  const delivery = ns("delivery");
  triple(delivery, ns("ifcSha256"), JSON.stringify(sha256));
  function link(s: string, p: string, token: StepToken | undefined) {
    if (token?.kind === "ref") triple(s, ns(p), node(token.id));
  }
  for (const entity of file.entities.values()) {
    const kind = kinds.get(entity.type);
    if (!kind) continue;
    const here = node(entity.id);
    triple(here, RDF_TYPE, ns(kind));
    const guid = entity.args[0];
    if (guid?.kind === "string" && isIfcGuid(guid.value)) triple(here, ns("globalId"), JSON.stringify(guid.value));
    if (kind === "Filler") triple(delivery, ns("filler"), here);
    if (kind === "Fill") {
      link(here, "opening", entity.args[4]);
      link(here, "filling", entity.args[5]);
    }
    if (kind === "Void") {
      link(here, "host", entity.args[4]);
      link(here, "void", entity.args[5]);
    }
  }
  return lines.sort().join("\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const file = process.argv[2];
    if (process.argv.length !== 3 || !file || statSync(file).size > 32 * 1024 * 1024) {
      throw new Error("Expected one IFC file of at most 32 MiB");
    }
    process.stdout.write(exportGraph(readFileSync(file)));
  } catch (error) {
    console.error(`Graph export could not run: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
