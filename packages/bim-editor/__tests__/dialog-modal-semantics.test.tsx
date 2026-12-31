// SPDX-License-Identifier: Apache-2.0
import { render, screen } from "@testing-library/react";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../src/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../src/ui/alert-dialog";
import { BranchApprovalDialog } from "../src/editor/branches/BranchApprovalDialog";

describe("bim-editor shared dialog modal & approval semantics (#3499)", () => {
  it("editor Dialog and AlertDialog expose role, aria-modal=true, and data-slot attributes", () => {
    const ui = (confirmOpen: boolean) => (
      <Dialog open>
        <DialogContent id="editor-dialog">
          <DialogHeader>
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription>Model settings.</DialogDescription>
          </DialogHeader>
          <AlertDialog open={confirmOpen}>
            <AlertDialogContent id="editor-confirm">
              <AlertDialogHeader>
                <AlertDialogTitle>Discard changes?</AlertDialogTitle>
                <AlertDialogDescription>Unsaved work will be lost.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel id="confirm-cancel">Cancel</AlertDialogCancel>
                <AlertDialogAction id="confirm-ok">Discard</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </DialogContent>
      </Dialog>
    );

    const view = render(ui(false));
    view.rerender(ui(true));

    const dialog = document.getElementById("editor-dialog")!;
    const alertDialog = document.getElementById("editor-confirm")!;
    expect(dialog).toHaveAttribute("role", "dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("data-slot", "dialog-content");
    expect(dialog).toHaveAttribute("data-state", "open");
    expect(alertDialog).toHaveAttribute("role", "alertdialog");
    expect(alertDialog).toHaveAttribute("aria-modal", "true");
    expect(alertDialog).toHaveAttribute("data-slot", "alert-dialog-content");
    expect(alertDialog).toHaveAttribute("data-state", "open");
  });

  it("omits aria-modal when editor Dialog is rendered with modal={false}", () => {
    render(
      <Dialog open modal={false}>
        <DialogContent id="editor-non-modal">
          <DialogHeader>
            <DialogTitle>Floating</DialogTitle>
            <DialogDescription>Non-modal.</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );

    const dialog = document.getElementById("editor-non-modal")!;
    expect(dialog).toHaveAttribute("role", "dialog");
    expect(dialog).not.toHaveAttribute("aria-modal", "true");
  });

  it("BranchApprovalDialog exposes aria-modal=true and data-mutiny-approval=branch-approvals", () => {
    const main: ModelState = {
      modelId: "m-approval",
      revision: asRevision(1),
      elements: {},
      connections: [],
      settings: DEFAULT_SETTINGS,
    };
    render(
      <BranchApprovalDialog
        main={main}
        pending={false}
        submit={() => null}
        onClose={() => {}}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("data-slot", "dialog-content");
    expect(dialog).toHaveAttribute("data-mutiny-approval", "branch-approvals");
  });
});
