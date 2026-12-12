/**
 * @jest-environment node
 *
 * Wave 3 (#866): Local MCP calc-tool model adoption discovery (`readModelCodeAdoptions`).
 */
import {
  DEFAULT_SETTINGS,
  GLOBAL_PARTITION,
  asElementId,
  asRevision,
  type DeterminationElement,
  type ModelState,
} from "@permitzip/bim-kernel";
import { readModelCodeAdoptions } from "../src/local";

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

function modelWith(dets: readonly DeterminationElement[]): ModelState {
  const elements: Record<string, DeterminationElement> = {};
  for (const d of dets) elements[d.id] = d;
  return {
    modelId: "wave3-local-adoptions",
    revision: asRevision(1),
    elements,
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("#866 local MCP readModelCodeAdoptions", () => {
  it("extracts model code_of_record.* and jurisdiction adoptions for local MCP calc tools", () => {
    const fromCodes = readModelCodeAdoptions(
      modelWith([
        determination("d1", "code_of_record.electrical", "NEC", { edition: "2023" }),
        determination("d2", "code_of_record.plumbing", "IPC", { edition: "2021" }),
        determination("d3", "code_of_record.fuel_gas", "IFGC", { edition: "2021" }),
        determination("d4", "jurisdiction", "US-VA"),
      ]),
    );
    expect(fromCodes.electrical?.edition).toBe("2023");
    expect(fromCodes.plumbing?.edition).toBe("2021");
    expect(fromCodes.fuelGas?.edition).toBe("2021");
    expect(fromCodes.stateCode).toBe("VA");

    const fromJurisdictionOnly = readModelCodeAdoptions(
      modelWith([determination("d-va", "jurisdiction", "US-VA")]),
    );
    expect(fromJurisdictionOnly.electrical?.edition).toBe("2020");
    expect(fromJurisdictionOnly.stateCode).toBe("VA");
  });
});
