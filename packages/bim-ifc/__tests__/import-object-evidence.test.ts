import { planIfcImport } from "@permitzip/bim-kernel";
import { readIfcSource } from "../src/import";
import { IfcText, hostModel } from "./i9-fixtures";

it("keeps a bounded sample of each outcome for the proposal lander, not on ordinary import paths", () => {
  const file = IfcText.start("mm");
  file.storey("Level 1", 0);
  for (let i = 0; i < 65; i++) {
    file.wall("Level 1", `Wall ${i}`, [0, i * 2000], 6000, 200, 3000);
    // A sloped beam stays linked (provides 65 deterministic linked rows alongside 65 converted walls and 65 unreadable curtain walls).
    file.product("Level 1", "IFCBEAM", `Beam ${i}`, [0, i * 2000, 3000], file.body([file.extrude(file.rect(300, 500), 6000, file.axis3([0, 0, 0], [0.8, 0, 0.6], [0, 1, 0]))]), ".BEAM.");
    file.product("Level 1", "IFCCURTAINWALL", `Storefront ${i}`, [0, i * 2000, 0], null, ".NOTDEFINED.");
  }
  const text = file.text();
  const read = { sourceId: "ver-1", label: "Sample building", disciplines: ["architecture"] };
  const plan = { model: hostModel(), referenceId: "ref-1", sourceKey: "v1" };
  const ordinary = readIfcSource(text, read);
  expect(ordinary.unreadableObjects).toBeUndefined();
  expect(planIfcImport(ordinary, plan).objectEvidence).toBeUndefined();

  const source = readIfcSource(text, { ...read, collectObjectEvidence: true });
  expect(source.unreadable).toMatchObject([{ entity: "IfcCurtainWall", count: 65 }]);
  expect(source.unreadableObjects).toHaveLength(60);
  const receipt = planIfcImport(source, plan);
  expect(receipt.report.objectEvidence).toBeUndefined(); // Planning hasn't landed any records yet.
  expect(receipt.objectEvidence?.total).toBe(195);
  const rows = receipt.objectEvidence?.rows ?? [];
  expect(rows).toHaveLength(180);
  expect(rows.filter((row) => row.outcome === "converted")).toHaveLength(60);
  expect(rows.filter((row) => row.outcome === "linked")).toHaveLength(60);
  expect(rows.filter((row) => row.outcome === "unreadable")).toHaveLength(60);
});
