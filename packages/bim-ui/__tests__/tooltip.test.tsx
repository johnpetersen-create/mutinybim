/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Button, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../src";

beforeAll(() => {
  if (!globalThis.ResizeObserver) globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

function Hint({ label }: { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild><Button>{label}</Button></TooltipTrigger>
      <TooltipContent>{label} help</TooltipContent>
    </Tooltip>
  );
}

const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

test("every control waits for a deliberate hover, including a neighbor after dismissal", () => {
  render(<TooltipProvider><Hint label="Left" /><Hint label="Right" /></TooltipProvider>);
  for (const trigger of screen.getAllByRole("button")) {
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });
    advance(499);
    expect(screen.queryByRole("tooltip")).toBeNull();
    advance(1);
    const content = screen.getByRole("tooltip").closest('[data-slot="tooltip-content"]');
    expect(content).toHaveAttribute("data-side", "bottom");
    expect(content).toHaveClass("pointer-events-none");
    expect(content?.parentElement?.style.pointerEvents).toBe("none");
    fireEvent.pointerLeave(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();
  }
});

test("standalone keyboard help appears immediately and honors the explicit portal", () => {
  const portal = document.createElement("div");
  render(
    <Tooltip>
      <TooltipTrigger asChild><Button>Standalone</Button></TooltipTrigger>
      <TooltipContent container={portal} side="right">Help</TooltipContent>
    </Tooltip>,
  );
  fireEvent.focus(screen.getByRole("button"));
  expect(portal.querySelector('[role="tooltip"]')).toHaveTextContent("Help");
  expect(portal.querySelector('[data-slot="tooltip-content"]')).toHaveAttribute("data-side", "right");
});

test("a host can override timing and enable hoverable content without a nested provider resetting it", () => {
  render(<TooltipProvider delayDuration={100} disableHoverableContent={false}><Hint label="Custom" /></TooltipProvider>);
  fireEvent.pointerMove(screen.getByRole("button"), { pointerType: "mouse" });
  advance(100);
  const content = screen.getByRole("tooltip").closest('[data-slot="tooltip-content"]');
  expect(content).not.toHaveClass("pointer-events-none");
  expect(content?.parentElement?.style.pointerEvents).not.toBe("none");
});
