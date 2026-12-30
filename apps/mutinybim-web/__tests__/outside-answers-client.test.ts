/** @jest-environment node */
// Answers from this app's own server that an older or newer page can't read.
import { fetchSummary } from "../client/ask-model";
import { listDrawingFiles } from "../client/drawing-files";
import { hostedReferences } from "../client/ifc-references";

jest.mock("sonner", () => ({ toast: { warning: jest.fn() } }));

const file = (id: string, category = "drawing", sizeBytes = 10) => ({ id, name: `${id}.pdf`, category, sizeBytes });
const realFetch = globalThis.fetch;
let logged: jest.SpyInstance;
beforeEach(() => { logged = jest.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { logged.mockRestore(); globalThis.fetch = realFetch; });
const answers = (...bodies: unknown[]) => { globalThis.fetch = jest.fn(async () => Response.json(bodies.shift())) as never; };

it("doesn't tell the AI about a model whose summary it couldn't read", async () => {
  const page = (body: unknown) => async () => ({ ok: true, status: 200, json: async () => body });
  const summary = { revision: 3, elements: 2, byKind: { wall: 2 }, levels: ["L1"], connections: 0 };
  await expect(fetchSummary("m", undefined, page(summary))).resolves.toEqual(summary);
  await expect(fetchSummary("m", undefined, page({ revision: 3 }))).rejects.toThrow("The model summary could not be read");
});

it("lists drawings from every page, excludes plain-text briefs, preserves audience, and stops on a page it can't read", async () => {
  answers(
    { more: true, files: [file("a"), file("b", "model"), { id: "brief1", name: "brief.txt", category: "brief", sizeBytes: 1400, audience: "editors" }] },
    { more: false, files: [{ ...file("c"), audience: "editors" }, file("d", "drawing", 200 * 1024 ** 2)] },
  );
  await expect(listDrawingFiles("/uploads", new AbortController().signal)).resolves.toEqual([
    { id: "a", name: "a.pdf" },
    { id: "c", name: "c.pdf", audience: "editors" },
  ]);
  // Without `more` the old loop ended here and the list looked complete.
  answers({ files: [file("a")] });
  await expect(listDrawingFiles("/uploads", new AbortController().signal)).rejects.toThrow("Unable to list model drawings");
});

it("reports linked models it can't read instead of loading one with no placement", async () => {
  const { toast } = jest.requireMock<{ toast: { warning: jest.Mock } }>("sonner");
  const url = `/api/models/m/uploads/ifc/${"a".repeat(36)}`;
  const placed = [[1, 0, 0, 5], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const good = { id: "r", label: "Arch", discipline: "architecture", bytes: 4, url, ifcPlacement: null };
  const { sessionReferences } = hostedReferences("m", true);
  answers([good, { ...good, ifcPlacement: placed }]);
  await expect(sessionReferences("p")).resolves.toEqual([good, { ...good, ifcPlacement: placed }]);
  expect(toast.warning).not.toHaveBeenCalled();
  // Neither is a 4×4 matrix. The viewer would have loaded the link at the file's own origin.
  for (const ifcPlacement of ["identity", [[1]]]) {
    toast.warning.mockClear();
    answers([{ ...good, ifcPlacement }]);
    await expect(sessionReferences("p")).resolves.toEqual([]);
    expect(toast.warning).toHaveBeenCalledTimes(1);
  }
});
