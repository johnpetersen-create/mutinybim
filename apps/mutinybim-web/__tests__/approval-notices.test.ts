/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import { createElement } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ApprovalNotices } from "../client/ApprovalNotices";
import { Approvals, fetchWaitingApprovals } from "../client/approvals";

const request = { assistant: "Example assistant", modelId: "hall", modelName: "Hall", title: "Repaint the lobby", askedAt: 1 };
const OUTDATED = "A later change touched the same items, so this request can't be approved any more. Nothing was saved.";
const original = globalThis.fetch;

/** Answers the two addresses the bar uses; what is posted is kept. */
function serve(waiting: () => unknown, ended: () => unknown = () => ({ state: "declined", outcome: "You declined it. Nothing changed." })) {
  const posted: string[] = [];
  const reply = (body: unknown) => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body }) as Response;
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return reply(waiting());
    posted.push(`${url} ${String(init.body)}`);
    return reply(ended());
  }) as never;
  return posted;
}
const show = (approvals = new Approvals("hall")) => render(createElement(ApprovalNotices, { approvals, modelId: "hall", modelName: "Hall", onSignedOut: jest.fn() }));

afterEach(() => { globalThis.fetch = original; });

test("the editor counts and shows only this model and its branches while the account retains every request", async () => {
  const waiting = [
    { ...request, id: "other", modelId: "hall-east~study", title: "Merge Hall", href: "/approvals/other" },
    { ...request, id: "library", modelId: "", title: "Save a script", href: "/approvals/library" },
    { ...request, id: "main", title: "Move the wall", href: "/approvals/main" },
    { ...request, id: "copy", modelId: "hall~study", title: "Adjust the door", href: "/approvals/copy", hasPlan: true },
  ];
  serve(() => ({ waiting }));
  const approvals = new Approvals("hall");
  show(approvals);
  const notices = await screen.findAllByTestId("approval-notice");
  expect(notices).toHaveLength(2);
  expect(notices[0]).toHaveTextContent("Move the wall");
  expect(notices[1]).toHaveTextContent("Adjust the door");
  expect(within(notices[1]!).getByRole("link")).toHaveAttribute("href", "/approvals/copy");
  expect(screen.queryByText(/more waiting/)).toBeNull();
  expect(document.title).toBe("(2) Hall · MutinyBIM");
  expect(approvals.waiting().map(item => item.id)).toEqual(["main", "copy"]);
  expect((await fetchWaitingApprovals()).map(item => item.id)).toEqual(["other", "library", "main", "copy"]);
});

test("a refresh with only another model waiting clears the editor and tab count", async () => {
  let modelId = "hall";
  serve(() => ({ waiting: [{ ...request, modelId, id: "pending", href: "/approvals/pending" }] }));
  const approvals = new Approvals("hall");
  show(approvals);
  await screen.findByTestId("approval-notice");
  modelId = "hall-east";
  approvals.refresh();
  await waitFor(() => expect(screen.queryByTestId("approval-notices")).toBeNull());
  expect(document.title).toBe("Hall · MutinyBIM");
});

test("a missing Approve button is always explained", async () => {
  serve(() => ({ waiting: [
    { ...request, id: "plain", href: "/approvals/plain" },
    { ...request, id: "plan", href: "/approvals/plan", hasPlan: true, addedByANewerServer: 1 },
  ] }));
  show();
  const [plain, plan] = await screen.findAllByTestId("approval-notice");
  expect(within(plain!).getByRole("button", { name: "Approve" })).toBeVisible();
  expect(within(plain!).queryByTestId("approval-why")).toBeNull();
  expect(within(plan!).queryByRole("button", { name: "Approve" })).toBeNull();
  expect(within(plan!).getByTestId("approval-why")).toHaveTextContent("on the review page");
  expect(within(plan!).getByRole("link", { name: "Review before and after" })).toHaveAttribute("href", "/approvals/plan");
  expect(within(plan!).getByRole("button", { name: "Decline" })).toBeVisible();
});

test("a picture can only be approved after opening the full review", async () => {
  serve(() => ({ waiting: [{ ...request, id: "crop", href: "/approvals/crop", hasPicture: true }] }));
  show();
  const notice = within(await screen.findByTestId("approval-notice"));
  expect(notice.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(notice.getByRole("link", { name: "Review picture" })).toHaveAttribute("href", "/approvals/crop");
  expect(notice.getByRole("button", { name: "Decline" })).toBeVisible();
});

test("a request the model has moved past says why, and can only be dismissed", async () => {
  let left: unknown[] = [{ ...request, id: "old", href: "/approvals/old", hasPlan: true, outdated: OUTDATED }];
  const posted = serve(() => ({ waiting: left }));
  show();
  const notice = await screen.findByTestId("approval-notice");
  expect(within(notice).getByTestId("approval-why")).toHaveTextContent(OUTDATED);
  expect(within(notice).getAllByRole("button").map((b) => b.textContent)).toEqual(["Dismiss"]);
  expect(within(notice).getByRole("link", { name: "See what changed" })).toHaveAttribute("href", "/approvals/old");
  left = [];
  fireEvent.click(within(notice).getByRole("button", { name: "Dismiss" }));
  await waitFor(() => expect(screen.queryByTestId("approval-notices")).toBeNull());
  expect(posted).toEqual(["/approvals/old decision=decline"]);
});

test("the meeting and the bar share one list, and one rule for what may be approved outside the review page", async () => {
  serve(() => ({ waiting: [
    { ...request, id: "plain", href: "/approvals/plain" },
    { ...request, id: "plan", href: "/approvals/plan", hasPlan: true },
    { ...request, id: "old", href: "/approvals/old", outdated: OUTDATED },
  ] }));
  const approvals = new Approvals("hall");
  show(approvals);
  await screen.findAllByTestId("approval-notice");
  expect(approvals.waiting().map(({ id, here }) => [id, here])).toEqual([["plain", true], ["plan", false], ["old", false]]);
  const list = approvals.waiting();
  approvals.refresh();
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
  // Nothing new, so nothing is drawn again.
  expect(approvals.waiting()).toBe(list);
});

const APPLYING = "Approved. Applying it now.";
const DECLINED = "You declined it. Nothing changed.";
const EXPIRED = "Nobody approved it within 30 minutes, so it was dropped. Nothing changed.";
test.each([
  ["Decline", "declined", DECLINED, true, DECLINED],
  ["Decline", "approved", APPLYING, false, `You already answered this. ${APPLYING}`],
  ["Decline", "landed", "Applied.", false, "You already answered this. Applied."],
  ["Decline", "failed", "It couldn't be applied.", false, "You already answered this. It couldn't be applied."],
  ["Decline", "expired", EXPIRED, false, EXPIRED],
  ["Approve", "approved", APPLYING, true, APPLYING],
  ["Approve", "landed", "Applied.", true, "Applied."],
  ["Approve", "declined", DECLINED, false, `You already answered this. ${DECLINED}`],
  ["Approve", "failed", "It couldn't be applied.", false, "It couldn't be applied."],
  ["Approve", "a state from a newer server", "", false, "Open Approvals to see how it ended."],
] as const)("%s, when the request turns out %s, is told as it is", async (button, state, outcome, ok, words) => {
  let left: unknown[] = [{ ...request, id: "one", href: "/approvals/one" }];
  serve(() => ({ waiting: left }), () => ({ state, outcome }));
  const approvals = new Approvals("hall");
  const answer = jest.spyOn(approvals, "answer");
  show(approvals);
  const notice = await screen.findByTestId("approval-notice");
  left = [];
  fireEvent.click(within(notice).getByRole("button", { name: button }));
  const said = await screen.findByText(words);
  expect(said.className.includes("danger")).toBe(!ok);
  expect(await answer.mock.results[0]!.value).toEqual({ ok, words });
  // The list is read again, so the stale request leaves.
  await waitFor(() => expect(screen.queryByTestId("approval-notice")).toBeNull());
});

test("an answer this page can't read is a problem, never an empty list", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  serve(() => ({ waiting: [{ id: "damaged" }] }));
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent("can't read the server's answer");
  jest.restoreAllMocks();
});

test("a slow inbox poll finishes across timer ticks and a confirmed answer leaves before the next poll", async () => {
  const poll = Promise.withResolvers<unknown>();
  const stale = Promise.withResolvers<unknown>();
  const after = Promise.withResolvers<unknown>();
  let current = poll.promise;
  serve(() => current);
  const approvals = new Approvals("hall");
  approvals.refresh();
  approvals.refresh();
  approvals.refresh();
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  const originalList = { waiting: [{ ...request, id: "one", href: "/approvals/one" }] };
  poll.resolve(originalList);
  await waitFor(() => expect(approvals.waiting()).toHaveLength(1));
  current = stale.promise;
  approvals.refresh();
  current = after.promise;
  await approvals.answer("one", "decline");
  expect(approvals.waiting()).toEqual([]);
  expect(globalThis.fetch).toHaveBeenCalledTimes(4);
  after.resolve({ waiting: [{ ...request, id: "two", href: "/approvals/two" }] });
  await waitFor(() => expect(approvals.waiting().map(item => item.id)).toEqual(["two"]));
  // Even if the transport completes after cancellation, its old list cannot win.
  stale.resolve(originalList);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(approvals.waiting().map(item => item.id)).toEqual(["two"]);
});

test("the meeting and the approval bar cannot submit overlapping answers", async () => {
  const saved = Promise.withResolvers<unknown>();
  const posted = serve(() => ({ waiting: [] }), () => saved.promise);
  const approvals = new Approvals("hall");
  const first = approvals.answer("one", "decline");
  const second = approvals.answer("two", "decline");
  expect(posted).toEqual(["/approvals/one decision=decline"]);
  await expect(second).resolves.toMatchObject({ ok: false, words: expect.stringContaining("Try again") });
  expect(approvals.snapshot().busy).toBe("one");
  saved.resolve({ state: "declined" });
  await expect(first).resolves.toMatchObject({ ok: true });
  expect(approvals.snapshot().busy).toBeNull();
  await expect(approvals.answer("two", "decline")).resolves.toMatchObject({ ok: true });
  expect(posted).toEqual(["/approvals/one decision=decline", "/approvals/two decision=decline"]);
});
