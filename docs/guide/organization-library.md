# Use an organization library

Open a new or existing sheet in the web editor. Choose **Organization library** and select an organization you belong to. The picker lists all revisions, newest first for each ID. Sharing a model grants no library access.

## Use a revision

Choose a revision to inspect the layout or part definition. Scroll the title strip or choose **Show full sheet** to see its position on the page. Previews use sample values. If the layout offers discipline choices, select one to review it.

- **Use revision** selects a title block. Save the sheet to keep that copy. Cancel to leave the sheet as it was.
- **Download revision** saves a single title block or part type as a library file. Keep the file somewhere private.

Anyone with access to the model can see a layout copied into it. Removing a member stops future library requests. It cannot recall saved copies, downloads or issued documents.

## Publish or update items

Every member can add new items. Only owners and admins can publish a new revision of an existing ID, even if you added the original. If your file mixes new and existing IDs, separate the new items or ask an owner or admin to publish the whole file.

| Before adding items | After adding two title blocks |
| --- | --- |
| ![A member can choose a file in an empty library](images/organization-library-member-light.png) | ![Both title blocks appear in the member’s library](images/organization-library-member-dark.png) |

Choose a `.mutinylib.json` file smaller than 2 MB with up to 50 title blocks and part types. Use stable IDs and include only reusable definitions. Avoid embedding project values in text or pictures.

1. Check the selected organization, each ID, paper size or part key, and proposed revision. A new item keeps its file revision. An existing ID in the selected organization gets the next revision.
2. Choose **Publish** to add all revisions together. If someone updated an item after your preview, reopen the library and review the file again.
3. To update a saved sheet, choose the newer revision and save the sheet. Publishing leaves defaults and other sheets alone.

| New items | Updating existing items |
| --- | --- |
| ![Two built-in example layouts ready to publish](images/organization-library-light.png) | ![Two example layouts moving from revision one to two](images/organization-library-dark.png) |
