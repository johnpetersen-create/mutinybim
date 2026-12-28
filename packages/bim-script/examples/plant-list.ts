/**
 * Count a small bed's plants, find what its plant list is missing, fix it, and print the list as a live block.
 *
 * `civil.plantList` reads what each placed plant states. A blank stays blank: it never takes a species or size from the
 * drawn symbol. `expected` is the script's own list to compare with.
 *
 * Run it: `npm run example -- plant-list`.
 */
import { building, civil, defineScript, documents, units, type CivilPlantList } from "@permitzip/bim-script";

const { ft, mm } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "C-125", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Count a sample bed's plants and print the plant list on a new sheet." });
    const level = building.level(ctx, { name: "Planting level", elevation: ft(400) });
    const bed = civil.groundcover(ctx, { level, id: "list-bed", species: "Mulch", points: [at(0, 0), at(24, 0), at(24, 9), at(0, 9)] });
    const grass = civil.plantingLayout(ctx, {
      bed, plant: { species: "ornamental_grass", plantHeight: ft(3), mark: "MC" }, spacing: ft(3), edgeSetback: ft(1.5), pattern: "square",
      exclusions: [[at(9, 0), at(15, 0), at(15, 9), at(9, 9)]], schedule: { container: "#3 Cont." }, create: true,
    }).created;
    const palm = civil.plant(ctx, { species: "foxtail_palm", level, at: at(12, 4.5), onSlab: bed, mark: "FP" }).id;

    const tell = (title: string, list: CivilPlantList) => ctx.report(title, {
      plants: list.rows.map((r) => `${r.key ?? "no key"}: ${r.quantity} ${r.botanicalName ?? "(no botanical name)"}`),
      toSortOut: list.problems.map((p) => p.message),
    });
    const ask = { beds: [bed], expected: { MC: 18, FP: 1 } };
    tell("As placed", civil.plantList(ctx, ask));

    // How tall a plant is drawn isn't the size it's bought at, so the list asks for that too.
    ctx.edit({ type: "set_element_values", elementIds: [...grass], values: { "civil.plant_height_ft": 2 } });
    // A plant placed on its own has no class yet, and only a plant's class has these values.
    ctx.edit({ type: "set_element_class", elementIds: [palm], classId: "civil.plant" });
    ctx.edit({ type: "set_element_values", elementIds: [palm], values: { "civil.botanical_name": "Wodyetia bifurcata", "civil.common_name": "Foxtail Palm", "civil.plant_height_ft": 14, "civil.plant_container": "B&B" } });
    tell("With the blanks filled in", civil.plantList(ctx, ask));

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "PLANT LIST", discipline: "civil" });
    documents.placeCalcBlock(ctx, sheet, "civil.plant_list", { x: mm(20), y: mm(20) }, { title: "SAMPLE BED: PLANTS", options: { beds: bed, expected: "MC=18, FP=1" } });
  },
});
