# Prepare two review variants from one saved model

Use this local preview when the owner and a submission need different pages or deliberately different plan content. It does not issue, publish, share, or sign either PDF. The existing drawing-set issue workflow and approval rules are unchanged.

In Showcase, open General sheets **G-903, Variant review source** and **G-904, Variant owner appendix source**. They are synthetic sources, not issued sets. The `issue-variants` script example drafts the same kind of review source and reports two preflights plus the selection JSON you can reuse. It cannot print, pin the whole model, approve, or issue from an agent's working slice.

1. Save one complete model file through your normal local model workflow.
2. Run `mutiny variants pin <model.json>` and retain the reported `snapshot` digest.
3. Review the two positive inclusion lists. Save them as one JSON array in `variants.json`.
4. Prepare into a new local directory using the exact retained digest.

```sh
mutiny variants prepare <model.json> --spec variants.json --snapshot sha256:<retained-digest> --out <new-directory>
```

Each array row names a lowercase public `id`, `name`, `projectLabel`, explicit `monochrome`, and ordered `sheets`. The two variants need distinct IDs and names. A sheet row names the exact native `sheetId`, public `number` and `title`, `views` (zero or one record with `viewportId`, a public `title`, and chosen `wallIds`), and the exact `noteIds` to carry. Empty selections do not mean all. A notes-only page can have an empty `views` array. Use the script's reported JSON as a worked starting point.

Each `out/<id>` directory contains only `review.pdf` and `receipt.json`. The receipt names the same source revision and snapshot digest, actual page count as its numbered entries, plotting choice, the page appearance digests, and the exact PDF byte count and hash. Neither receipt lists its sibling variant or omitted content. Do not send the parent directory to either audience. These receipts identify review artifacts, not authorization to release them.

Supported preview content is intentionally narrow. One plain level floor plan per page can show selected straight, unprofiled walls (including validated wall recesses) in its rectangular viewport, or a page can show selected static sheet notes. Notes carry only their plain text and basic font flags. Linked backgrounds, schedules and other dynamic tables, view templates, rotated/phase-dependent crops, custom title blocks, images and rich note geometry are not supported. An unsupported selection fails closed. Source content not selected is absent from the model projected for that page. Unselected sheets, views, geometry, native title fields and notes do not enter the writer or the downloaded metadata.

A positive list is not content classification. Read the selected text and check the actual PDFs before deciding what to distribute. This workflow does not claim that a selected note is safe for its audience, and it does not replace an audience-specific content preflight.
