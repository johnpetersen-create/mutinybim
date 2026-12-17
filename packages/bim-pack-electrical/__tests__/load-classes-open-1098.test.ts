/**
 * @jest-environment node
 *
 * #1098 step 3: load classes are an open list the Electrical add-on owns
 * (`LOAD_CLASS_POINT`). A test add-on that is not first-party registers
 * `ev_charging` with no kernel edit and no Electrical edit. The class then
 * saves on a connection type, reaches the panel's inventory from the
 * connection type, a connector word and a part value, is counted in full on
 * the "no rule" line under the registered NEC rules (never dropped), takes a
 * project profile's own line, and prints its label. Without the add-on the
 * same word is refused on a connection type and passed over on a part, as
 * before.
 *
 * Before this change the class list was the closed eight: `parseLoadClass`
 * gave null for anything else, the connection type refused it, and
 * `demandLoad` had no row for it, so a load of another class that reached it
 * left the connected total.
 */
import { FIRST_PARTY_ADDONS, installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { necDemandProfile, necEdition } from "@permitzip/bim-calc";
import { ELECTRICAL_LOAD_CLASSES, builtinFormTemplate, evaluateFormSchedule, fieldText, withUpgradePolicy } from "@permitzip/bim-kernel";
import { PackSet, contribute, definePack, withPackSet, type Pack } from "@permitzip/bim-kernel/packs";
import { runPackConformance } from "@permitzip/bim-pack";
import {
  BUILTIN_LOAD_CLASSES,
  ELECTRICAL_POINTS,
  ELECTRICAL_SCRIPT_READS,
  LOAD_CLASS_POINT,
  electricalCatalogEntrySchema,
  isLoadClass,
  loadClassContinuousByDefault,
  loadClassLabel,
  loadClasses,
  parseLoadClass,
  serviceSizeInput,
  type LoadClassRow,
} from "@permitzip/bim-pack-electrical";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const EV: LoadClassRow = { id: "ev_charging", label: "EV charging", aliases: ["EVSE", "ev charger"], order: 75 };
const EV_PACK: Pack = definePack({ id: "evx", name: "EV charging (test)", version: "1.0.0", kernel: "^1.11.0" }, [contribute(LOAD_CLASS_POINT, [EV])]);

installFirstPartyAddOns();
const WITH_EV = PackSet.create([...FIRST_PARTY_ADDONS, EV_PACK]);
const WITHOUT = PackSet.create(FIRST_PARTY_ADDONS);

interface LoadsRead {
  readonly refused?: string;
  readonly rules: { readonly id: string; readonly label: string };
  readonly connectedVa: number;
  readonly demand: { readonly connectedVa: number; readonly demandVa: number; readonly notes: readonly string[]; readonly lines: readonly { readonly key: string; readonly label: string; readonly units: number; readonly connectedVa: number; readonly demandVa: number; readonly factor: number }[] };
}
const read = <T>(b: Building, id: string, input: unknown): T => ELECTRICAL_SCRIPT_READS.find((entry) => entry.id === id)!.run(b.head, input) as T;

/** A 208 V panel with one light and three chargers, each naming its class a different way. */
function panel(): Building {
  const b = new Building();
  b.place("panel", "panel208", { panel_name: "P" });
  b.ok({ type: "save_connection_type", entry: { designator: "EV-1", description: "Level 2 charger", loadVa: 7_200, voltage: 120, poles: 1, loadClass: "ev_charging", continuous: false } } as never);
  b.place("light", "light", { load_va: 1_000 });
  // By connection type, by the part's own value (an alias, any case), and by the registered id.
  b.place("ev-a", "kitchen", { connection_type: "EV-1" });
  b.place("ev-b", "kitchen", { load_va: 6_000, load_class: "EVSE" });
  b.place("ev-c", "kitchen", { load_va: 4_800, load_class: "ev_charging" });
  for (const id of ["light", "ev-a", "ev-b", "ev-c"]) b.ok({ type: "create_service_link", linkId: `c-${id}`, sourceId: "panel", members: [{ elementId: id }] });
  return b;
}

const EV_VA = 7_200 + 6_000 + 4_800;

describe("#1098: load classes are an open list owned by the Electrical add-on", () => {
  it("reads the active circuit class consistently in panel demand, the circuit and the load tag", () => {
    const receptacle = { loadClass: "receptacle" };
    for (const patch of [
      { electrical: receptacle },
      { design: { electrical: receptacle } },
      { electrical: { loadClass: "kitchen" }, design: { electrical: receptacle } },
    ]) {
      const b = new Building();
      b.place("panel", "panel208", { panel_name: "P" });
      b.place("load", "kitchen", { load_va: 12_000 });
      withUpgradePolicy(() => true, () => b.ok({ type: "create_service_link", linkId: "c-load", sourceId: "panel", members: [{ elementId: "load" }], ...patch }));
      b.valid();
      const result = read<LoadsRead>(b, "electrical.loads", { panel: "P", nec_edition: "2023" });
      expect(result.demand.lines).toContainEqual(expect.objectContaining({ label: "Receptacles", connectedVa: 12_000, demandVa: 11_000 }));
      expect(fieldText(b.head.elements, "c-load", "load_class", { rules: "nec-2023" })).toBe("receptacle");
      expect(fieldText(b.head.elements, "load", "load_class", { rules: "nec-2023" })).toBe("Receptacles");
    }
  });

  it("keeps the built-in eight, in order, with the labels and words they had", () => {
    withPackSet(WITHOUT, () => {
      expect(loadClasses()).toEqual(BUILTIN_LOAD_CLASSES);
      expect(loadClasses().map((c) => c.id)).toEqual([...ELECTRICAL_LOAD_CLASSES]);
      expect(loadClasses().map((c) => c.label)).toEqual(["Lighting", "Receptacles", "Kitchen equipment", "Motors", "HVAC equipment", "Heating", "Cooling", "Other"]);
      for (const [word, cls] of [["Lights", "lighting"], ["outlet", "receptacle"], ["220.56 Kitchen", "kitchen"], ["Motors", "motor"], ["Mechanical", "hvac"], ["heat", "heating"], ["COOLING", "cooling"], ["water heater", "other"], ["continuous", "other"]] as const) {
        expect(parseLoadClass(word)).toBe(cls);
      }
      // A word that names no class is passed over, and a label never comes back empty.
      expect(parseLoadClass("equipment")).toBeNull();
      expect(parseLoadClass("ev_charging")).toBeNull();
      expect(isLoadClass("ev_charging")).toBe(false);
      expect(loadClassLabel("ev_charging")).toBe("ev_charging");
      // No built-in class carries a continuous flag: the demand rules in force decide, as before.
      expect(loadClasses().some((c) => loadClassContinuousByDefault(c.id))).toBe(false);
    });
  });

  it("takes a class from an add-on that isn't first-party, through the point", () => {
    expect(runPackConformance(EV_PACK, { points: ELECTRICAL_POINTS })).toEqual({ ok: true, problems: [] });
    const bad = definePack({ id: "evy", name: "Bad class (test)", version: "1.0.0", kernel: "^1.11.0" }, [contribute(LOAD_CLASS_POINT, [{ id: "EV Charging", label: "" }])]);
    expect(runPackConformance(bad, { points: ELECTRICAL_POINTS }).problems.join(" ")).toMatch(/lower-case letters.*has no label/);
    withPackSet(WITH_EV, () => {
      // Order 75 puts it before Other (80); the same list object on every read under one pack set.
      expect(loadClasses().map((c) => c.id)).toEqual(["lighting", "receptacle", "kitchen", "motor", "hvac", "heating", "cooling", "ev_charging", "other"]);
      expect(loadClasses()).toBe(loadClasses());
      expect(isLoadClass("ev_charging")).toBe(true);
      expect(loadClassLabel("ev_charging")).toBe("EV charging");
      expect(parseLoadClass("ev_charging")).toBe("ev_charging");
      expect(parseLoadClass("EV Charger")).toBe("ev_charging");
      expect(parseLoadClass("evse")).toBe("ev_charging");
      // A built-in word still means what it meant.
      expect(parseLoadClass("power")).toBe("receptacle");
    });
  });

  it("an add-on can't take a built-in class's id or word", () => {
    const grab = definePack({ id: "evz", name: "Grab (test)", version: "1.0.0", kernel: "^1.11.0" }, [contribute(LOAD_CLASS_POINT, [{ id: "lighting", label: "Mine" }, { id: "dryer", label: "Dryer", aliases: ["kitchen", "power"] }])]);
    withPackSet(PackSet.create([...FIRST_PARTY_ADDONS, grab]), () => {
      expect(loadClassLabel("lighting")).toBe("Lighting");
      expect(parseLoadClass("kitchen")).toBe("kitchen");
      expect(parseLoadClass("power")).toBe("receptacle");
      expect(loadClasses().map((c) => c.id)).toEqual([...ELECTRICAL_LOAD_CLASSES, "dryer"]);
    });
  });

  it("a connection type saves with the registered class and refuses one nothing registers", () => {
    withPackSet(WITH_EV, () => {
      const b = panel();
      const saved = b.el("etype:connection:EV-1");
      expect(saved.kind === "service_catalog" ? saved.entry : null).toMatchObject({ designator: "EV-1", loadClass: "ev_charging", loadVa: 7_200 });
      expect(b.refused({ type: "save_connection_type", entry: { designator: "X-1", loadClass: "spaceship" } } as never)).toBe("Connection type X-1: Load class: must be one of lighting, receptacle, kitchen, motor, hvac, heating, cooling, ev_charging, other");
      // The dialog's own schema reads the same list.
      const entry = { type: "connection_type", designator: "EV-2", description: "", connection: "", poles: 1, continuous: false, comments: "" };
      expect(electricalCatalogEntrySchema.safeParse({ ...entry, loadClass: "ev_charging" }).success).toBe(true);
      const no = electricalCatalogEntrySchema.safeParse({ ...entry, loadClass: "spaceship" });
      expect(no.success ? "" : no.error.issues.map((i) => i.message).join(" ")).toBe('"spaceship" is not a registered load class. Choose one of lighting, receptacle, kitchen, motor, hvac, heating, cooling, ev_charging, other.');
      // The service-size calc takes the class the engineer confirmed, registered or refused.
      const item = { label: "Charger", va: 7_200, quantity: 1 };
      expect(serviceSizeInput.safeParse({ voltage_v: 208, phases: 3, items: [{ ...item, class: "ev_charging" }] }).success).toBe(true);
      expect(serviceSizeInput.safeParse({ voltage_v: 208, phases: 3, items: [{ ...item, class: "spaceship" }] }).success).toBe(false);
    });
    withPackSet(WITHOUT, () => {
      const b = new Building();
      expect(b.refused({ type: "save_connection_type", entry: { designator: "EV-1", loadClass: "ev_charging" } } as never)).toBe("Connection type EV-1: Load class: must be one of lighting, receptacle, kitchen, motor, hvac, heating, cooling, other");
    });
  });

  it("nec-2023 counts the class at 100% on the no-rule line and keeps its connected VA", () => {
    withPackSet(WITH_EV, () => {
      const b = panel();
      const loads = read<LoadsRead>(b, "electrical.loads", { panel: "P", nec_edition: "2023" });
      expect(loads.refused).toBeUndefined();
      expect(loads.rules.id).toBe("nec-2023");
      expect(loads.connectedVa).toBe(1_000 + EV_VA);
      expect(loads.demand.connectedVa).toBe(1_000 + EV_VA);
      expect(loads.demand.demandVa).toBe(1_000 + EV_VA);
      expect(loads.demand.lines.map((l) => l.key)).toEqual(["lighting", "unlisted"]);
      expect(loads.demand.lines[1]).toMatchObject({ key: "unlisted", label: "Other (no rule in this profile)", units: 3, connectedVa: EV_VA, demandVa: EV_VA, factor: 1 });
      expect(loads.demand.notes).toContain("NEC 2023 Article 220 has no rule for ev_charging; counted at 100%.");
      // Each charger's own class prints by its label, whichever way it was named.
      for (const id of ["ev-a", "ev-b", "ev-c"]) expect(fieldText(b.head.elements, id, "load_class", { rules: "nec-2023" })).toBe("EV charging");
      // The read lists what can be chosen.
      const catalog = read<{ load_classes: { id: string; label: string }[]; connection_types?: unknown }>(b, "electrical.catalog", { kind: "load_classes" });
      expect(catalog.load_classes).toContainEqual({ id: "ev_charging", label: "EV charging" });
      expect(catalog.connection_types).toBeUndefined();
      expect(read<{ load_classes: unknown[] }>(b, "electrical.catalog", {}).load_classes).toHaveLength(9);
    });
  });

  it("a project profile with a line for the class applies its factor, and the panel schedule prints the line", () => {
    withPackSet(WITH_EV, () => {
      const b = panel();
      const base = necDemandProfile(necEdition("2023"));
      // MADE UP for this test: 60% is not a code value. A real factor is the firm's or the project engineer's decision.
      const MADE_UP_FACTOR = 0.6;
      const profile = {
        ...base,
        id: "project.ev",
        label: "Garage demand (test)",
        version: "1",
        verification: { status: "firm", note: "Test profile; the EV charging factor is made up." },
        lines: [...base.lines, { key: "ev_charging", label: "EV charging", classes: ["ev_charging"], rule: { kind: "factor", factor: MADE_UP_FACTOR }, cite: [{ source: "design_criteria", code: "Garage demand (test)", edition: "1", clause: "made-up factor", detail: "not a code value" }] }],
      };
      b.ok({ type: "save_catalog_entry", entry: { type: "demand_profile", name: "project.ev", description: "Made-up EV factor", edition: "2023", profile } } as never);
      const loads = read<LoadsRead>(b, "electrical.loads", { panel: "P", nec_edition: "2023", profile: "project.ev" });
      expect(loads.refused).toBeUndefined();
      expect(loads.demand.connectedVa).toBe(1_000 + EV_VA);
      const line = loads.demand.lines.find((l) => l.key === "ev_charging")!;
      expect(line).toMatchObject({ label: "EV charging", units: 3, connectedVa: EV_VA });
      expect(line.demandVa).toBeCloseTo(EV_VA * MADE_UP_FACTOR, 6);
      expect(loads.demand.lines.some((l) => l.key === "unlisted")).toBe(false);
      expect(loads.demand.demandVa).toBeCloseTo(1_000 + EV_VA * MADE_UP_FACTOR, 6);

      const form = (rules: string) => evaluateFormSchedule(b.head, { kind: "panel", elementId: "panel", template: builtinFormTemplate("panel"), rules });
      expect(form("project.ev").summary?.rows).toContainEqual(["EV CHARGING", "18.00", "60%", "10.80"]);
      expect(form("nec-2023").summary?.rows).toContainEqual(["OTHER (NO RULE IN THIS PROFILE)", "18.00", "100%", "18.00"]);
      expect(form("nec-2023").totals).toContainEqual(expect.objectContaining({ label: "TOTAL CONNECTED LOAD", value: expect.stringContaining("19.00 kVA") }));
    });
  });

  it("the inventory limit holds for a line of a class beyond the eight", () => {
    withPackSet(WITH_EV, () => {
      const b = panel();
      const base = necDemandProfile(necEdition("2023"));
      const cite = [{ source: "design_criteria", code: "Test", edition: "1", clause: "made up", detail: "not a code value" }];
      // Ranks the three largest one by one: a panel inventory keeps two per class, so this can't be worked from it.
      const profile = { ...base, id: "project.ev3", label: "Ranked EV (test)", version: "1", verification: { status: "firm", note: "Test." }, lines: [...base.lines, { key: "ev_charging", label: "EV charging", classes: ["ev_charging"], rule: { kind: "ranked", ranks: [{ units: 3, factor: 1 }, { units: null, factor: 0.5 }] }, cite }] };
      const loads = read<LoadsRead>(b, "electrical.loads", { panel: "P", nec_edition: "2023", profile });
      expect(loads.refused).toMatch(/ev_charging ranks the largest 3 loads one by one/);
    });
  });

  it("without the add-on the word is passed over on a part, as before", () => {
    withPackSet(WITHOUT, () => {
      const b = new Building();
      b.place("panel", "panel208", { panel_name: "P" });
      b.place("ev-b", "kitchen", { load_va: 6_000, load_class: "ev_charging" });
      b.ok({ type: "create_service_link", linkId: "c1", sourceId: "panel", members: [{ elementId: "ev-b" }] });
      const loads = read<LoadsRead>(b, "electrical.loads", { panel: "P", nec_edition: "2023" });
      // The part's category decides (an electrical device that is no receptacle: other), and nothing is lost.
      expect(loads.demand.lines.map((l) => l.key)).toEqual(["other"]);
      expect(loads.demand.connectedVa).toBe(6_000);
    });
  });
});
