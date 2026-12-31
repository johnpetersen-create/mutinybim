// SPDX-License-Identifier: Apache-2.0
//
// Proves that shared @permitzip/bim-ui and bim-editor Dialog / AlertDialog /
// BranchApprovalDialog components expose modal and approval semantics directly
// readable by `collectElementReachabilityProbe` and `collectHitStackProbe`.

import { render, screen } from "@testing-library/react";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import {
  Dialog as SharedDialog,
  DialogContent as SharedDialogContent,
  DialogDescription as SharedDialogDescription,
  DialogHeader as SharedDialogHeader,
  DialogTitle as SharedDialogTitle,
} from "@permitzip/bim-ui";
import {
  Dialog as EditorDialog,
  DialogContent as EditorDialogContent,
  DialogDescription as EditorDialogDescription,
  DialogHeader as EditorDialogHeader,
  DialogTitle as EditorDialogTitle,
} from "../../../packages/bim-editor/src/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../../packages/bim-editor/src/ui/alert-dialog";
import { BranchApprovalDialog } from "../../../packages/bim-editor/src/editor/branches/BranchApprovalDialog";
import {
  approvalUnderPoint,
  checkElementReachability,
  collectElementReachabilityProbe,
  collectHitStackProbe,
  DATA_MUTINY_APPROVAL_ATTR,
} from "../click-reachability";

function mockVisibleRect(el: Element, x: number, y: number, width = 140, height = 36): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x,
      y,
      width,
      height,
      top: y,
      left: x,
      right: x + width,
      bottom: y + height,
      toJSON: () => ({ x, y, width, height }),
    }),
  });
}

const VIEWPORT = { x: 0, y: 0, width: 1440, height: 900 } as const;

describe("shared bim-ui & bim-editor dialogs with click-reachability (#3499)", () => {
  it("@permitzip/bim-ui Dialog blocks background controls and allows controls inside itself", () => {
    render(
      <div>
        <button id="bg-btn" type="button">
          Background
        </button>
        <SharedDialog open>
          <SharedDialogContent id="shared-dialog">
            <SharedDialogHeader>
              <SharedDialogTitle>Export</SharedDialogTitle>
              <SharedDialogDescription>Choose format.</SharedDialogDescription>
            </SharedDialogHeader>
            <button id="inside-shared-btn" type="button">
              Export
            </button>
          </SharedDialogContent>
        </SharedDialog>
      </div>,
    );

    const bgBtn = document.getElementById("bg-btn")!;
    const insideBtn = document.getElementById("inside-shared-btn")!;
    mockVisibleRect(bgBtn, 20, 20);
    mockVisibleRect(insideBtn, 320, 240);

    const bgRes = checkElementReachability(
      collectElementReachabilityProbe(document, bgBtn, { viewport: VIEWPORT }),
    );
    expect(bgRes.allowed).toBe(false);
    expect(bgRes.code).toBe("obscured_by_modal");
    expect(bgRes.issueCode).toBe("blocked_by_modal");
    expect(bgRes.blockingModalId).toBe("shared-dialog");

    const insideRes = checkElementReachability(
      collectElementReachabilityProbe(document, insideBtn, { viewport: VIEWPORT }),
    );
    expect(insideRes.allowed).toBe(true);
    expect(insideRes.code).toBe("reachable");
  });

  it("stacked editor AlertDialog over editor Dialog allows only top modal controls", () => {
    const ui = (confirmOpen: boolean) => (
      <div>
        <button id="canvas-btn" type="button">
          Canvas
        </button>
        <EditorDialog open>
          <EditorDialogContent id="editor-dialog" style={{ zIndex: 80 }}>
            <EditorDialogHeader>
              <EditorDialogTitle>Settings</EditorDialogTitle>
              <EditorDialogDescription>Model settings.</EditorDialogDescription>
            </EditorDialogHeader>
            <button id="lower-modal-btn" type="button">
              Save
            </button>
            <AlertDialog open={confirmOpen}>
              <AlertDialogContent id="editor-confirm" style={{ zIndex: 90 }}>
                <AlertDialogHeader>
                  <AlertDialogTitle>Discard?</AlertDialogTitle>
                  <AlertDialogDescription>Unsaved edits.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel id="confirm-cancel">Cancel</AlertDialogCancel>
                  <AlertDialogAction id="confirm-ok">Discard</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </EditorDialogContent>
        </EditorDialog>
      </div>
    );

    const view = render(ui(false));
    view.rerender(ui(true));

    const canvasBtn = document.getElementById("canvas-btn")!;
    const lowerBtn = document.getElementById("lower-modal-btn")!;
    const topBtn = document.getElementById("confirm-ok")!;
    mockVisibleRect(canvasBtn, 20, 20);
    mockVisibleRect(lowerBtn, 300, 220);
    mockVisibleRect(topBtn, 500, 320);

    const bgRes = checkElementReachability(
      collectElementReachabilityProbe(document, canvasBtn, { viewport: VIEWPORT }),
    );
    expect(bgRes.allowed).toBe(false);
    expect(bgRes.issueCode).toBe("blocked_by_modal");
    expect(bgRes.blockingModalId).toBe("editor-confirm");

    const lowerRes = checkElementReachability(
      collectElementReachabilityProbe(document, lowerBtn, { viewport: VIEWPORT }),
    );
    expect(lowerRes.allowed).toBe(false);
    expect(lowerRes.issueCode).toBe("blocked_by_modal");
    expect(lowerRes.blockingModalId).toBe("editor-confirm");

    const topRes = checkElementReachability(
      collectElementReachabilityProbe(document, topBtn, { viewport: VIEWPORT }),
    );
    expect(topRes.allowed).toBe(true);
    expect(topRes.code).toBe("reachable");
  });

  it("BranchApprovalDialog refuses both hit-stack clicks inside it and reachability behind it", () => {
    const main: ModelState = {
      modelId: "m-approval",
      revision: asRevision(1),
      elements: {},
      connections: [],
      settings: DEFAULT_SETTINGS,
    };
    render(
      <div>
        <button id="behind-approval" type="button">
          Behind Approval
        </button>
        <BranchApprovalDialog
          main={main}
          pending={false}
          submit={() => null}
          onClose={() => {}}
        />
      </div>,
    );

    const dialog = screen.getByRole("dialog");
    const closeBtn = screen.getByRole("button", { name: "Close" });
    const behindBtn = document.getElementById("behind-approval")!;
    mockVisibleRect(closeBtn, 420, 360);
    mockVisibleRect(behindBtn, 20, 20);

    const hitSnap = collectHitStackProbe(
      document,
      { x: 450, y: 375 },
      { elementsFromPoint: () => [closeBtn, dialog, document.body] },
    );
    const hitRes = approvalUnderPoint(hitSnap);
    expect(hitRes.allowed).toBe(false);
    expect(hitRes.code).toBe("approval_under_point");
    expect(hitRes.policyReason).toBe("approval_control");
    expect(hitRes.matched?.attribute).toBe(DATA_MUTINY_APPROVAL_ATTR);
    expect(hitRes.matched?.value).toBe("branch-approvals");

    const behindRes = checkElementReachability(
      collectElementReachabilityProbe(document, behindBtn, { viewport: VIEWPORT }),
    );
    expect(behindRes.allowed).toBe(false);
    expect(behindRes.issueCode).toBe("blocked_by_modal");
    expect(behindRes.subReason).toBe("approval_modal");
  });
});
