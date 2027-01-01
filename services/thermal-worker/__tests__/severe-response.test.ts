// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createLambdaHandler } from "../src/lambda";

describe("POST /v1/run with a zero EnergyPlus exit code and tabular output", () => {
  const cause = "CheckWarmupConvergence: Zone 1 did not converge.";
  const post = async (severe: boolean) => {
    const handler = createLambdaHandler({
      apiKey: "test-key",
      requireAuth: true,
      execFileFn: async (_file, args, { cwd }) => {
        if (args.includes("--version")) return { stdout: "EnergyPlus, Version 26.1.0-6f2e40d102", stderr: "" };
        if (!cwd) throw new Error("Missing simulation directory");
        const log = [
          "Program Version,EnergyPlus, Version 26.1.0-6f2e40d102,",
          "   ** Warning ** Unused construction. " + "x".repeat(600),
          ...(severe ? ["   ** Severe  ** " + cause] : []),
          `   ************* EnergyPlus Completed Successfully-- 1 Warning; ${severe ? 1 : 0} Severe Errors;`,
        ];
        await writeFile(join(cwd, "eplusout.err"), log.join("\r\n"));
        await writeFile(join(cwd, "eplustbl.csv"), "Zone,Load\n" + "Zone 1,900\n".repeat(100));
        return { stdout: "EnergyPlus Completed Successfully.", stderr: "" };
      },
    });
    return handler({
      rawPath: "/v1/run",
      httpMethod: "POST",
      headers: { authorization: "Bearer test-key" },
      body: JSON.stringify({ epJson: { Version: { "Version 1": { version_identifier: "26.1" } } } }),
    });
  };

  it("returns the severe cause before HttpThermalSolver truncates the failure detail", async () => {
    const response = await post(true);
    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body)).toMatchObject({ ok: false, status: "failed", code: "simulation_failed" });
    expect(response.body.slice(0, 500)).toContain(cause);
  });

  it("still accepts warnings alone", async () => {
    const response = await post(false);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ ok: true, status: "succeeded", warnings: [expect.stringContaining("Unused construction")] });
  });
});
