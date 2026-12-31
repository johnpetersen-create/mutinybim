/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MutinyThemeProvider } from "@permitzip/bim-ui";
import { AskAiOverlay } from "../client/AskAi";
import { STORAGE_KEY } from "../client/ai";

const model = { modelId: "hall", modelName: "Hall" };

function Bar() {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>Ask AI</button>
    {open && <AskAiOverlay model={model} onClose={() => setOpen(false)} />}
  </>;
}

function show() {
  render(
    <MutinyThemeProvider data-testid="mutiny-root">
      <Bar />
    </MutinyThemeProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
  return screen.getByTestId("ask-ai-panel");
}

afterEach(() => window.localStorage.clear());

test("the Ask AI panel opens inside the Mutiny root, so it wears the theme's font and text colour", () => {
  const panel = show();
  const root = screen.getByTestId("mutiny-root");
  expect(root).toContainElement(panel);
  // The root is where the theme sets the body font and text colour; document.body has neither.
  expect(root.style.fontFamily).toBe("var(--mutiny-font-body)");
  expect(root.style.color).toBe("var(--mutiny-text)");
});

test("without a key the panel says where to add one, and asks nothing", () => {
  const original = globalThis.fetch;
  const fetchSpy = jest.fn();
  globalThis.fetch = fetchSpy as never;
  const panel = show();
  expect(panel).toHaveTextContent("No AI key in this browser yet.");
  expect(screen.getByRole("link", { name: "Settings → Your AI" })).toHaveAttribute("href", "/settings#ai");
  expect(screen.queryByRole("textbox", { name: "Your question" })).toBeNull();
  expect(fetchSpy).not.toHaveBeenCalled();
  globalThis.fetch = original;
});

test("with a saved key the question box opens focused and Close or Escape shuts the panel", () => {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, provider: "anthropic", key: "placeholder-not-a-real-key", model: "", baseUrl: "" }));
  const panel = show();
  expect(panel).toHaveTextContent("directly to Anthropic");
  expect(screen.getByRole("textbox", { name: "Your question" })).toHaveFocus();
  expect(screen.getByRole("button", { name: "Ask" })).toBeDisabled();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByTestId("ask-ai-panel")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Ask AI" }));
  fireEvent.click(screen.getByRole("button", { name: "Close Ask AI" }));
  expect(screen.queryByTestId("ask-ai-panel")).toBeNull();
});
