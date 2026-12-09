# Pin and replay a converted budget view

The existing **cost.convertCurrency** interprets a quote in major units.
A quote of 150.25 Japanese yen per US dollar gives 150 whole yen for one
dollar, not 15,025 yen. Conversion rounds once in the target currency.
The approved amount remains in its original units. The quote direction,
as-of date, source reference and source digest stay in the output.

Use **cost.prepareCurrencyEvidence** to retain a multi-line scenario with
an explicit decimal rate, effective date, publication date, source reference
and rounding rule. The receipt includes approved and derived amounts side by
side. Pick common rounding or half-even explicitly. A quote not available at
the requested date is refused. There is no network lookup or inverse-rate
guess.

Use **cost.reopenCurrencyEvidence** with the retained receipt. It recomputes
using only the old embedded quote and rejects altered results or a mismatched
digest. A new quote creates another receipt. These functions do not
authenticate the referenced files, sign a budget, or store prices in the model.
