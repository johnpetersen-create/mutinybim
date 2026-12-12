/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { ScrollStrip } from "../src/ui/scroll-strip";

test("keyboard focus stays on the end arrow, and changing tool sets resets the strip", () => {
  const strip = (key: string) => <ScrollStrip resetKey={key} label="tools" data-testid="strip">Tools</ScrollStrip>;
  const { rerender } = render(strip("model"));
  const view = screen.getByTestId("strip");
  expect(screen.queryByRole("button")).toBeNull();
  Object.defineProperty(view.parentElement, "clientWidth", { value: 240 });
  Object.defineProperty(view, "clientWidth", { value: 200 });
  Object.defineProperty(view.firstElementChild, "scrollWidth", { value: 360 });
  view.scrollBy = jest.fn();
  fireEvent.scroll(view);
  const next = screen.getByRole("button", { name: "Next tools" });
  next.focus();
  fireEvent.click(next);
  expect(view.scrollBy).toHaveBeenCalledWith({ left: 160 });
  view.scrollLeft = 160;
  fireEvent.scroll(view);
  expect(next).toHaveFocus();
  expect(next).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(next);
  expect(view.scrollBy).toHaveBeenCalledTimes(1);
  rerender(strip("annotate"));
  expect(view.scrollLeft).toBe(0);
  expect(screen.getByRole("button", { name: "Previous tools" })).toHaveAttribute("aria-disabled", "true");
});
