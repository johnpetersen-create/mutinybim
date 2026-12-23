/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import { createElement } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ApprovalNotices } from "../client/ApprovalNotices";

const request = { assistant: "Example assistant", modelId: "hall", modelName: "Hall", title: "Repaint the lobby", askedAt: 1 };
const OUTDATED = "A later change touched the same items, so this request can't be approved any more. Nothing was saved.";
const original = globalThis.fetch;

/** Answers the two addresses the bar uses; what is posted is kept. */
function serve(waiting: () => unknown) {
  const posted: string[] = [];
  const reply = (body: unknown) => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body }) as Response;
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return reply(waiting());
    posted.push(`${url} ${String(init.body)}`);
    return reply({ state: "declined", outcome: "You declined it. Nothing changed." });
  }) as never;
  return posted;
}
const show = () => render(createElement(ApprovalNotices, { modelId: "hall", modelName: "Hall", onSignedOut: jest.fn() }));

afterEach(() => { globalThis.fetch = original; });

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

test("an answer this page can't read is a problem, never an empty list", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  serve(() => ({ waiting: [{ id: "damaged" }] }));
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent("can't read the server's answer");
  jest.restoreAllMocks();
});
