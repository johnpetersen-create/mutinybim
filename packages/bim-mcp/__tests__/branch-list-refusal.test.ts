/** @jest-environment node */
import { listSessionBranches } from "../src/branches";

describe("branch inventory before choosing or starting a branch", () => {
  it("does not report a refused list as zero visible branches", async () => {
    await expect(listSessionBranches({
      branchesAvailable: () => true,
      request: async () => ({ type: "request_refused", requestId: "r", reason: "Try again later." }),
    })).rejects.toThrow(/list branches.*Try again later/);
  });

  it("refuses an unrelated reply instead of claiming there are no branches", async () => {
    await expect(listSessionBranches({
      branchesAvailable: () => true,
      request: async () => ({ type: "versions", requestId: "r", head: 0, versions: [] }),
    })).rejects.toThrow(/list branches/);
  });

  it("accepts a successful list with no visible branches", async () => {
    await expect(listSessionBranches({
      branchesAvailable: () => true,
      request: async () => ({ type: "branches", requestId: "r", branches: [] }),
    })).resolves.toEqual([]);
  });

  it("does not ask a server without branch support", async () => {
    await expect(listSessionBranches({
      branchesAvailable: () => false,
      request: async () => { throw new Error("Unexpected branch request"); },
    })).resolves.toEqual([]);
  });
});
