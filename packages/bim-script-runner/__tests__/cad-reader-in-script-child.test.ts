/** @jest-environment node */
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = path.resolve(__dirname, "../../..");
const FIXTURE = path.join(__dirname, "fixtures/cad-reader-in-script-child.ts");

// The script child is one esbuild bundle. Bundle the CAD reader the same way
// in plain Node, outside Jest's transforms, and check it reads a DXF (its
// $INSUNITS, version and entities) exactly as the source does.
describe("the CAD reader inside the script child's bundle", () => {
  it("reads a DXF the same as the source reader", async () => {
    try {
      await run(process.execPath, ["--import", "tsx", FIXTURE], { cwd: ROOT });
    } catch (err) {
      const result = err as Error & { stdout?: string; stderr?: string };
      throw new Error(`${result.message}\n${result.stdout ?? ""}\n${result.stderr ?? ""}`);
    }
  }, 60_000);
});
