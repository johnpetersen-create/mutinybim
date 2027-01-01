# Price the live model with a private book

In the hosted editor, ask your connected assistant to link a price book
to the model and branch you are editing. Check the preview and approve
the change. When you open the model, **Loading estimate…** means the
editor is checking your linked book and waiting for live quantities.
The ribbon shows the amount automatically. **Add estimate** lets you
start an estimate if you have no linked book. If you see **Check estimate**,
open the panel to check access or pricing. The kernel prices live quantities
again as you edit, even with the panel closed.

Click the amount to see included trades, missing groups and warnings.
Expand **Cost components** for known labor hours and costs. Expand
**Construction stages and planned dates** for timing and totals by stage.
Work without a stage appears under **Unassigned**.

In **Project → 5D Pricing & Bids** or the takeoff schedule, **Price with**
opens on the private linked book for the same account and branch. The price,
cost components and stages use the same live takeoff as the ribbon. Check
quantity, hours, material, unit price and amount on each line. The private
book is separate from company books and never enters bid comparisons.
You can choose another book to compare its prices without changing the
ribbon. Return to **Private** to resume the linked estimate.

The hosted service keeps this book for your account on this model and
branch. Reloading restores the linked book. Select **Trade allowances**
to try a separate estimate, then choose the linked book to resume.
Ask your assistant to clear the link to remove the saved book.
See the [hosted script instructions](../../apps/mutinybim-web/README.md#link-a-private-estimate-to-construction-cost)
for the status, preview, approval, readback and clear steps. Ask for **live estimate totals** to check the saved model revision, hours and costs. **Read my rates** sends your full book to the connected assistant. Send only rates you
can share with the assistant and host.

## Try the sample

On the sample building, ask the assistant to link this fictional book on
Main. Door D104 on A-103 has the Studio type. One door at 25,000 US cents
gives **$250** including $100 of labor and $150 of materials. The remaining
unpriced groups are excluded. See G-953 for the related rate table exercise.

```json
{
  "name": "Sample doors",
  "currency": "USD",
  "effectiveDate": "2026-01-01",
  "rates": [{
    "typeId": "type-door-studio",
    "measure": "qto.count",
    "per": "ea",
    "unitRate": { "minor": 25000, "currency": "USD" },
    "breakdown": {
      "labor": {
        "hoursPerUnit": 2.5,
        "ratePerHour": { "minor": 4000, "currency": "USD" }
      },
      "material": { "minor": 15000, "currency": "USD" }
    },
    "provenance": {
      "ownedBy": { "party": "local" },
      "source": "Sample",
      "date": "2026-01-01"
    }
  }]
}
```

| Light mode | Dark mode |
| --- | --- |
| ![The partial estimate for D104 in light mode](images/local-price-book-light.png) | ![The same estimate in dark mode](images/local-price-book-dark.png) |
| ![The same door priced in 5D in light mode](images/linked-pricing-light.png) | ![The 5D takeoff and ribbon in dark mode](images/linked-pricing-dark.png) |

## Check the scope

- Each rate uses a [CostRate](../reference/script-kit/cost.md#costprice).
  Match the exact `typeId`, `classId`, `groupKey` or `classification` (system
  and code). Use a matching measure and unit, such as `qto.length` and `ft`.
  Use `stageId`, `sizeGroup`, `systemId` and `systemKind` to narrow a rate.
  An individual element ID is not a rate selector.
- The book covers work after Existing. Set `phaseId` on the book for one
  phase. Put `"work": "demolition"` on removal rates.
- Enter whole minor units in one currency. Optional `breakdown` amounts for
  `material`, `equipment` and `subcontract` have the same shape as `unitRate`.
  Labor uses `labor.hoursPerUnit` and `labor.ratePerHour`. Set `indirectPct`
  and `markupPct` between 0 and 100. The total uses the all-in unit rate.
  Review any breakdown gaps and duplicate pricing before sharing.
- Use up to 5,000 rates and eight classification systems per book.
  The hosted script accepts up to 128 KiB of JSON. A repeated selector and measure for the same work is refused.

## Use a file in this tab

For rates you want to keep on your device, open **Add estimate** or
the current amount. If a linked book is active, expand **Use a local
price book instead**. Choose **Load local price book (JSON)** and a file
up to 4 MiB. You can save the sample above as `sample-door.json` to try it.
The local file stays in this tab. **Unload local book** or reload the page
to discard it. This leaves any hosted book unchanged.

## Share a summary

A meeting host can explicitly send the displayed
summary with **Show in Meet**. Later edits and unloading do not change a
shared snapshot. Use **Stop sharing** to remove it from the meeting.
