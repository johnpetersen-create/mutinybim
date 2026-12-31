// SPDX-License-Identifier: Apache-2.0
import { render, screen } from "@testing-library/react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../src/ui/dialog";

describe("@permitzip/bim-ui Dialog modal semantics (#3499)", () => {
  it("exposes role=dialog, aria-modal=true, data-slot=dialog-content, and data-state=open by default", () => {
    render(
      <Dialog open>
        <DialogContent id="shared-modal">
          <DialogHeader>
            <DialogTitle>Confirm Export</DialogTitle>
            <DialogDescription>Export selected sheets.</DialogDescription>
          </DialogHeader>
          <button id="modal-action" type="button">
            Export Now
          </button>
        </DialogContent>
      </Dialog>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("data-slot", "dialog-content");
    expect(dialog).toHaveAttribute("data-state", "open");
  });

  it("omits aria-modal when Dialog is rendered with modal={false}", () => {
    render(
      <Dialog open modal={false}>
        <DialogContent id="non-modal-dialog">
          <DialogHeader>
            <DialogTitle>Inspector</DialogTitle>
            <DialogDescription>Non-modal floating dialog.</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).not.toHaveAttribute("aria-modal", "true");
  });

  it("respects an explicit aria-modal prop override on DialogContent", () => {
    render(
      <Dialog open>
        <DialogContent aria-modal={false}>
          <DialogHeader>
            <DialogTitle>Override Test</DialogTitle>
            <DialogDescription>Caller override.</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "false");
  });
});
