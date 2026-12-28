// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { fetchCodeChangeNoticesFrom } from "@permitzip/bim-editor-contracts/bim/code-change/client"
import { CODE_OF_RECORD_DISCIPLINE_LABELS } from "@permitzip/bim-editor-contracts/bim/code-change/words"
import { EditorServiceUnavailableError } from "@permitzip/bim-editor-contracts/host/unavailable"
import { fetchCodeChangeNoticesFrom as fromEditor } from "../src/contracts/bim/code-change/client"
import { EditorServiceUnavailableError as fromHost, isEditorServiceUnavailable } from "../src/host/unavailable"

it("keeps the same client and unavailable error across editor and standalone contract imports", async () => {
  expect(fromEditor).toBe(fetchCodeChangeNoticesFrom)
  expect(fromHost).toBe(EditorServiceUnavailableError)
  await expect(fetchCodeChangeNoticesFrom(undefined)).rejects.toBeInstanceOf(fromHost)
  expect(isEditorServiceUnavailable(new EditorServiceUnavailableError("Code changes"))).toBe(true)
  expect(CODE_OF_RECORD_DISCIPLINE_LABELS["structural.tms402"]).toBe("Structural · TMS 402")
})
