// SPDX-License-Identifier: Apache-2.0
/**
 * Classification codes, as an IFC export writes them (#2145). Draws two partitions of one type and a third wall,
 * codes the type in the firm's CSI list, gives one partition its own code in the same list, codes the third wall in
 * the firm's cost codes, then reads each wall's codes back with building.classification: where each code comes from
 * (its own or its type's), and the list name, edition and title an IFC export writes. With showcase set to true,
 * reads the data hall equipment on Showcase G-933 instead and makes no edits.
 *
 * Run it: `npm run example -- ifc-classification`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "element_type", "component", "part"] },
  parameters: { showcase: { type: "boolean", label: "Read the Showcase's coded equipment (G-933) instead", default: false } },
  notes: { publicNote: "Code a wall type and its walls, then read each wall's codes the way an IFC export writes them." },
  run(ctx, { showcase }) {
    const show = (label: string, id: string) => {
      const read = building.classification(ctx, id);
      ctx.report(label, read.codes.map((c) => ({
        list: c.systemLabel, edition: c.systemVersion, code: c.code, title: c.title, from: c.from,
        // An IFC export puts a type's code on the type object and an element's own on the element.
        inIfcOn: c.from === "type" ? "type object" : "element",
      })));
    };
    if (showcase) {
      for (const id of ["wh-1", "rpz-1", "rtu-1", "ef-1"]) if (ctx.model.find(id)) show(`Showcase ${id}`, id);
      return;
    }
    // Away from anything else, so it also runs on a model that already has a building.
    const X = 1200, Y = -300;
    const level = building.level(ctx, { name: "IC Level 1", elevation: ft(0) });
    ctx.edit({ type: "create_element_type", typeId: "ic.partition", name: "Partition A", forKinds: ["wall"] });
    const wall = (y: number, typeId?: string) =>
      building.wall(ctx, { level, from: { x: ft(X), y: ft(Y + y) }, to: { x: ft(X + 20), y: ft(Y + y) }, thickness: inch(5), height: ft(10), ...(typeId ? { typeId } : {}) });
    const a = wall(0, "ic.partition");
    const b = wall(10, "ic.partition");
    const c = wall(20);
    ctx.edit({ type: "set_classification", elementIds: ["ic.partition"], system: "firm:csi_2018", code: "09 21 16" });
    ctx.edit({ type: "set_classification", elementIds: [b], system: "firm:csi_2018", code: "09 22 16" });
    ctx.edit({ type: "set_classification", elementIds: [c], system: "firm:cost_codes", code: "PL-01" });
    show("Partition, its type's code", a);
    show("Partition, its own code wins", b);
    show("Wall, firm cost code", c);
    ctx.label("Classification codes on a wall type and its walls");
  },
});
