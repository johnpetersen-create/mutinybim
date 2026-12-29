import { createHash } from "node:crypto";
import { executeCommand, ifcImportOf, ifcImportRecord, landImport, landImportChunk, planIfcImport, withUpgradePolicy, type Command, type IfcImportRecordInput, type ModelState } from "@permitzip/bim-kernel";
import { readIfcFile, type BasePlacement } from "../src";
import { scene } from "./base-fixtures";
import type { IfcText } from "./i9-fixtures";

/** An import as the server runs it, with the record it leaves, and a made-up file with materials in it. */

export const sha384 = (text: string) => `sha384:${createHash("sha384").update(text).digest("hex")}`;
export const all = <T>(work: () => T): T => withUpgradePolicy(() => true, work);

export function run(m: ModelState, ...commands: Command[]): ModelState {
  return commands.reduce((model, command) => {
    const r = all(() => executeCommand(model, command));
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, m);
}

/** A material whose colour the file states. */
function colour(t: IfcText, name: string, rgb: string): number {
  const m = t.add("IFCMATERIAL", `'${name}',$,$`);
  const shade = t.add("IFCSURFACESTYLESHADING", `#${t.add("IFCCOLOURRGB", `$,${rgb}`)},$`);
  const item = t.add("IFCSTYLEDITEM", `$,(#${t.add("IFCSURFACESTYLE", `'${name}',.BOTH.,(#${shade})`)}),$`);
  t.add("IFCMATERIALDEFINITIONREPRESENTATION", `$,$,(#${t.add("IFCSTYLEDREPRESENTATION", `#${t.context},'Style','Material',(#${item})`)}),#${m}`);
  return m;
}

/** Wall A in two coloured layers, wall B in one plain coloured material. */
export const coloured = (brick = "0.7,0.2,0.1", concrete = "0.6,0.6,0.6") => scene("mm", (t, _k, ids) => {
  const layers = [[colour(t, "Brick", brick), 90], [colour(t, "Block", "0.5,0.5,0.4"), 110]].map(([m, mm]) => `#${t.add("IFCMATERIALLAYER", `#${m},${mm},.F.,$,$,$,$`)}`);
  const set = t.add("IFCMATERIALLAYERSET", `(${layers.join(",")}),'Brick wall',$`);
  t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.a}),#${t.add("IFCMATERIALLAYERSETUSAGE", `#${set},.AXIS2.,.POSITIVE.,-100.,$`)}`);
  t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.b}),#${colour(t, "Concrete", concrete)}`);
});

/** `reads` stands in for an importer that made something else of the file than this version does. */
export function importInto(host: ModelState, text: string, key = "v1", placement?: BasePlacement, more: Partial<IfcImportRecordInput> = {}, reads: (landed: ModelState) => ModelState = (m) => m) {
  const source = readIfcFile(text, sha384(text), { sourceId: `ver-${key}`, label: "Sample shell", disciplines: ["architecture"], ...(placement ? { placement } : {}) });
  return all(() => {
    const plan = planIfcImport(source, {
      model: host, referenceId: "ref", sourceKey: key, ...(more.meshFiles ? { meshFiles: true } : {}),
      ...(more.reviewedPipeSlopeGroups ? { reviewedPipeSlopeGroups: more.reviewedPipeSlopeGroups } : {}), ...(more.reviewedPipeSizeGroups ? { reviewedPipeSizeGroups: more.reviewedPipeSizeGroups } : {}),
      ...(more.chosenPipeMaterialGroups ? { chosenPipeMaterialGroups: more.chosenPipeMaterialGroups } : {}),
      ...(more.blockedPartDisciplines ? { blockedPartDisciplines: new Map([...more.blockedPartDisciplines].map((d) => [d, "not here"])) } : {}),
    });
    const landed = reads(landImport(host, plan.records).model);
    const record = ifcImportRecord({ main: host, landed, source, referenceId: "ref", sourceKey: key, planned: plan.records, ...more });
    if (!record) throw new Error("no record");
    const r = landImportChunk(landed, [record]);
    if (!r.ok) throw new Error(r.error.message);
    const stored = r.model.elements[record.id];
    const read = ifcImportOf(stored);
    if (!stored || !read) throw new Error("the record doesn't read back");
    return { source, plan, landed, model: r.model, stored, read };
  });
}
