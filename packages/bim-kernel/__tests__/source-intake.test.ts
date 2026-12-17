import { reviewSourceIntake, sourceAliasKey, type SourceAliasRequest } from "../src/coordination/source-intake";

describe("source intake review", () => {
  it("selects only one proven candidate and exposes no private provider metadata", () => {
    const out = reviewSourceIntake({ requests: [], occupiedAliases: [], mounts: [
      { id: "ambiguous", pinnedFileIds: [], candidates: [{ id: "a", status: "available" }, { id: "b", status: "read-only" }] },
      { id: "missing", pinnedFileIds: [], candidates: [{ id: "a", status: "missing" }] },
      { id: "disconnected", pinnedFileIds: [], candidates: [{ id: "a", status: "disconnected" }] },
      { id: "wrong", pinnedFileIds: [], candidates: [{ id: "a", status: "wrong" }] },
      { id: "bound", pinnedFileIds: [], candidates: [{ id: "a", status: "available", physical: "secret-root" } as never] },
    ] });
    expect(out.mounts.map(({ status, candidateId }) => [status, candidateId])).toEqual([
      ["ambiguous", undefined], ["missing", undefined], ["disconnected", undefined], ["wrong", undefined], ["available", "a"],
    ]);
    expect(JSON.stringify(out)).not.toContain("secret-root");
  });

  it("requires distinct nonblank file IDs within each mount and permits reuse across mounts", () => {
    const review = (pinnedFileIds: string[]) => reviewSourceIntake({
      mounts: [
        { id: "survey", pinnedFileIds, candidates: [{ id: "root", status: "available" }] },
        { id: "civil", pinnedFileIds: ["plan"], candidates: [{ id: "root", status: "read-only" }] },
      ],
      requests: [
        { id: "one", mountId: "survey", fileId: "plan", destination: "Survey.dxf", transfer: "link" },
        { id: "two", mountId: "civil", fileId: "plan", destination: "Civil.dxf", transfer: "copy" },
      ],
      occupiedAliases: [],
    });
    expect(() => review(["plan", "plan"])).toThrow("pinned file");
    expect(() => review(["plan", " "])).toThrow("pinned file");
    expect(review(["plan"]).status).toBe("ready");
  });

  it("does not select a known match when a possible second match was not checked", () => {
    const review = reviewSourceIntake({
      mounts: [{ id: "survey", pinnedFileIds: ["plan"], candidates: [
        { id: "checked", status: "available" }, { id: "later", status: "not-checked" },
      ] }],
      requests: [{ id: "one", mountId: "survey", fileId: "plan", destination: "Review/Plan.dxf", transfer: "link" }],
      occupiedAliases: [],
    });
    expect(review.mounts[0]).toMatchObject({ status: "not-checked" });
    expect(review.mounts[0]).not.toHaveProperty("candidateId");
    expect(review.rows[0]).toMatchObject({ status: "source-unavailable" });
  });

  it("rejects duplicate, occupied and overlapping path aliases row by row and leaves unrelated rows ready", () => {
    const destinations = ["Civil/Plan.dxf", "civil/plan.DXF", "Reserved/Note.txt", "Bundle", "bundle/sheet.pdf",
      "Safe/Review.txt", "Aux.txt", "A/../escape", "Unpinned.txt", "Unavailable.txt"];
    const requests: SourceAliasRequest[] = destinations.map((destination, i) => ({
      id: String(i), destination, transfer: "link", mountId: i === 9 ? "offsite" : "survey", fileId: i === 8 ? "not-pinned" : "plan",
    }));
    const out = reviewSourceIntake({ occupiedAliases: ["reserved"], requests, mounts: [
      { id: "survey", pinnedFileIds: ["plan"], candidates: [{ id: "share", status: "read-only" }] },
    ] });
    expect(out.status).toBe("partial");
    expect(out.rows.map(({ status }) => status)).toEqual([
      "collision", "collision", "collision", "collision", "collision", "ready", "invalid-destination", "invalid-destination", "file-not-pinned", "source-unavailable",
    ]);
    expect(sourceAliasKey("CAFÉ/Drawings")).toBe(sourceAliasKey("cafe\u0301/drawings"));
  });
});
