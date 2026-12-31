/** @jest-environment node */
import { fieldText, withUpgradePolicy } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { oneLineSpecFromModel } from "../src/diagrams/one-line-model";
import { strict as assert } from "node:assert";
import { Building, distributionType } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { faultCurrentAt } from "../src/calc/fault-current";
import { ELECTRICAL_FIELD_RESOLVER } from "../src/fields/electrical-resolver";

test("a required or verified assembly rating cannot satisfy the interrupting check", () => {
  for (const family of ["Switchboard", "Panelboard"]) {
    for (const aic of [0, 10_000, 65_000]) {
      const b = new Building();
      const base = distributionType(family, "800A 480Y/277V", 480, "3", 30, 800, "800A MCB");
      const values = { sccr: 65_000, required_sccr_ka: 65, verified_sccr_ka: 85, available_fault_current: 22_000, ...(aic ? { aic } : {}) };
      const params = Object.keys(values).map(name => ({ name, label: name, kind: "number" as const, min: 0 }));
      b.ok({ type: "place_part", partId: "p", typeId: "t", partType: { ...base, instanceParams: [...base.instanceParams, ...params] },
        levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "P", values: { panel_name: "P", ...values } });
      const field = (path: string) => ELECTRICAL_FIELD_RESOLVER.resolve(b.head.elements, "p", path, {}, 0)?.text;
      assert.equal(field("kaic"), aic ? aic / 1000 + " kAIC" : "");
      assert.equal(field("required_sccr_ka"), "65 kA SCCR required");
      assert.equal(field("verified_sccr_ka"), "85 kA SCCR verified");
      assert.match(field("rating_review") ?? "", /legacy SCCR/);
      assert.equal(faultCurrentAt(b.head.elements, "p")?.passes, aic ? aic >= 22_000 : null);
    }
  }
});

test("explicit current units govern even below 1000 A and ambiguous text cannot pass", () => {
  for (const [aic, amps] of [["22 kA", 22_000], ["22,000 A", 22_000], ["650 A", 650], ["22 kAIC", 22_000], ["22", null], ["22 A or 65 kA", null], ["0x10000", null]] as const) {
    const b = new Building();
    const base = distributionType("Switchboard", "800A 480Y/277V", 480, "3", 30, 800, "800A MCB");
    b.ok({ type: "place_part", partId: "p", typeId: "t", partType: { ...base, instanceParams: [...base.instanceParams, { name: "aic", label: "Interrupting", kind: "text" }] },
      levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "P", values: { panel_name: "P", aic, available_fault_current: 22_000 } });
    assert.equal(faultCurrentAt(b.head.elements, "p")?.ratingA, amps, aic);
    assert.equal(faultCurrentAt(b.head.elements, "p")?.passes, amps === null ? null : amps >= 22_000, aic);
    assert.equal(ELECTRICAL_FIELD_RESOLVER.resolve(b.head.elements, "p", "rating_review", {}, 0)?.text.includes("device"), amps === null);
    const diagram = JSON.stringify(oneLineSpecFromModel(b.head).spec);
    if (amps === null) assert.doesNotMatch(diagram, /kAIC/);
    else assert.ok(diagram.includes(amps / 1000 + " kAIC"));
  }
});

test("assembly fields are independently editable on existing panels and switchboards and survive reopen", () => {
  installFirstPartyAddOns();
  for (const family of ["Panelboard", "Switchboard"]) {
    const b = new Building();
    const base = distributionType(family, "800A 480Y/277V", 480, "3", 30, 800, "800A MCB");
    b.ok({ type: "place_part", partId: "p", typeId: "t", partType: { ...base, instanceParams: [...base.instanceParams, { name: "aic", label: "Interrupting", kind: "number", unit: "a" }] },
      levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "P", values: { panel_name: "P", aic: 650, available_fault_current: 22_000 } });
    const set = (values: Record<string, number | null>) => withUpgradePolicy(() => true, () => b.ok({ type: "set_element_values", elementIds: ["p"], values } as never));
    const read = (field: string) => fieldText(JSON.parse(JSON.stringify(b.head)).elements, "p", field);
    set({ "electrical.required_sccr_ka": 65 });
    assert.equal(read("verified_sccr_ka"), "");
    set({ "electrical.verified_sccr_ka": 65 });
    assert.equal(read("verified_sccr_ka"), "65 kA SCCR verified");
    set({ "electrical.required_sccr_ka": 85 });
    assert.equal(read("required_sccr_ka"), "85 kA SCCR required");
    assert.equal(read("verified_sccr_ka"), "65 kA SCCR verified");
    // The old AIC field printed 650 as 650 kA. It must not greenlight this device.
    assert.equal(faultCurrentAt(b.head.elements, "p")?.passes, null);
    assert.match(read("rating_review"), /device/);
    assert.match(read("kaic"), /verify units/);
    set({ "electrical.device_interrupting_ka": 0.65 });
    assert.equal(read("kaic"), "0.65 kAIC");
    assert.equal(read("rating_review"), "");
    assert.equal(faultCurrentAt(b.head.elements, "p")?.passes, false);
    set({ "electrical.device_interrupting_ka": 22 });
    assert.equal(faultCurrentAt(b.head.elements, "p")?.passes, true);
    assert.equal(read("verified_sccr_ka"), "65 kA SCCR verified");
    set({ "electrical.verified_sccr_ka": null });
    assert.equal(read("verified_sccr_ka"), "");
  }
});
