/**
 * @jest-environment node
 *
 * Wave 3 (#866): Unified electrical code-of-record resolution across
 * `electrical.loads`, `electrical.check`, `electrical.feeder`, and local
 * calc-tool model adoption discovery (`readModelCodeAdoptions`).
 *
 * Resolution order:
 * 1. Explicit `nec_edition` argument (with a concise override note when it
 *    differs from the model's recorded code/jurisdiction).
 * 2. Model's active `code_of_record.electrical` determination.
 * 3. Model's active `jurisdiction` adopted NEC edition.
 * 4. `CONNECTED_LOAD_ONLY` fallback (only when none of 1–3 apply).
 */
import {
  GLOBAL_PARTITION,
  asElementId,
  type DeterminationElement,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  ELECTRICAL_SCRIPT_READS,
  readModelElectricalCodeRecord,
  resolveModelElectricalRules,
} from "../src/script-reads";
import { referenceBuilding } from "../../bim-kernel/__tests__/fixtures/electrical-building";

function determination(
  id: string,
  key: string,
  value: string,
  extra: { edition?: string; status?: string } = {},
): DeterminationElement {
  return {
    id: asElementId(id),
    kind: "determination",
    version: 1,
    authoredRev: {},
    partition: GLOBAL_PARTITION,
    determination: {
      subject: { kind: "model" },
      key,
      value,
      ...(extra.edition ? { edition: extra.edition } : {}),
      inputs: [],
      reasoning: "Project code of record",
      decidedBy: "E. Engineer",
      confidence: "high",
      status: extra.status ?? "recorded",
    },
  };
}

function withDeterminations(base: ModelState, dets: readonly DeterminationElement[]): ModelState {
  const elements = { ...base.elements };
  for (const d of dets) elements[d.id] = d;
  return { ...base, elements };
}

function scriptRead(name: string, model: ModelState, input: unknown): unknown {
  const entry = ELECTRICAL_SCRIPT_READS.find((r) => r.id === name);
  if (!entry) throw new Error(`Missing script read ${name}`);
  return entry.run(model, input);
}

describe("#866 unified electrical code-of-record resolution", () => {
  const baseModel = referenceBuilding().head;

  it("falls back to CONNECTED_LOAD_ONLY only when no explicit arg or model determinations exist", () => {
    const resolved = resolveModelElectricalRules(baseModel, undefined);
    expect("refused" in resolved).toBe(false);
    if ("refused" in resolved) return;
    expect(resolved.source).toBe("connected_only");
    expect(resolved.edition).toBeNull();
    expect(resolved.rules.placeholder).toBe(true);

    const loads = scriptRead("electrical.loads", baseModel, { panel: "H1" }) as {
      rules: { placeholder: boolean; id: string };
    };
    expect(loads.rules.placeholder).toBe(true);
    expect(loads.rules.id).toBe("connected-only");

    const check = scriptRead("electrical.check", baseModel, {}) as {
      rules: { id: string; placeholder: boolean };
    };
    expect(check.rules.placeholder).toBe(true);
    expect(check.rules.id).toBe("connected-only");
  });

  it("reads active code_of_record.electrical determination automatically for loads, check, and feeder", () => {
    const m = withDeterminations(baseModel, [
      determination("det-old", "code_of_record.electrical", "NEC", { edition: "2020", status: "superseded" }),
      determination("det-nec", "code_of_record.electrical", "NEC", { edition: "2023" }),
    ]);

    const record = readModelElectricalCodeRecord(m);
    expect(record.adoption?.edition).toBe("2023");

    const resolved = resolveModelElectricalRules(m, undefined);
    expect("refused" in resolved).toBe(false);
    if ("refused" in resolved) return;
    expect(resolved.source).toBe("code_of_record");
    expect(resolved.edition?.edition).toBe("2023");
    expect(resolved.rules.placeholder).toBe(false);
    expect(resolved.note).toBeNull();

    const loads = scriptRead("electrical.loads", m, { panel: "H1" }) as {
      rules: { placeholder: boolean; id: string };
      codeNote?: string;
    };
    expect(loads.rules.placeholder).toBe(false);
    expect(loads.rules.id).toContain("2023");
    expect(loads.codeNote).toBeUndefined();

    const check = scriptRead("electrical.check", m, {}) as {
      rules: { id: string; placeholder: boolean };
      note?: string;
    };
    expect(check.rules.placeholder).toBe(false);
    expect(check.rules.id).toContain("2023");
    expect(check.note).toBeUndefined();

    const feeder = scriptRead("electrical.feeder_proposal", m, { panel: "H1" }) as {
      refused?: string;
    };
    expect(feeder.refused).toBeUndefined();
  });

  it("falls back to jurisdiction adopted NEC edition when code_of_record.electrical is absent", () => {
    const m = withDeterminations(baseModel, [
      determination("det-jur", "jurisdiction", "US-VA"),
    ]);

    const resolved = resolveModelElectricalRules(m, undefined);
    expect("refused" in resolved).toBe(false);
    if ("refused" in resolved) return;
    expect(resolved.source).toBe("jurisdiction");
    expect(resolved.edition?.edition).toBe("2020");
    expect(resolved.rules.placeholder).toBe(false);

    const loads = scriptRead("electrical.loads", m, { panel: "H1" }) as {
      rules: { placeholder: boolean; id: string };
    };
    expect(loads.rules.placeholder).toBe(false);
    expect(loads.rules.id).toContain("2020");
  });

  it("honors explicit nec_edition and appends a concise note when it differs from the model code", () => {
    const m = withDeterminations(baseModel, [
      determination("det-nec", "code_of_record.electrical", "NEC", { edition: "2020" }),
    ]);

    const same = resolveModelElectricalRules(m, "2020");
    expect("refused" in same).toBe(false);
    if (!("refused" in same)) {
      expect(same.source).toBe("explicit");
      expect(same.note).toBeNull();
    }

    const override = resolveModelElectricalRules(m, "2023");
    expect("refused" in override).toBe(false);
    if (!("refused" in override)) {
      expect(override.source).toBe("explicit");
      expect(override.edition?.edition).toBe("2023");
      expect(override.note).toContain("2023");
      expect(override.note).toContain("2020");
    }

    const loads = scriptRead("electrical.loads", m, { panel: "H1", nec_edition: "2023" }) as {
      rules: { id: string };
      demand: { notes: readonly string[] };
      codeNote?: string;
    };
    expect(loads.rules.id).toContain("2023");
    expect(loads.codeNote).toContain("2023");
    expect(loads.demand.notes.some((n) => n.includes("differs from model code_of_record.electrical"))).toBe(true);

    const check = scriptRead("electrical.check", m, { nec_edition: "2023" }) as {
      rules: { id: string };
      note?: string;
    };
    expect(check.rules.id).toContain("2023");
    expect(check.note).toContain("differs from model code_of_record.electrical");
  });
});
