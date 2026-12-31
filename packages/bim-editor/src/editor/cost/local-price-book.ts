// SPDX-License-Identifier: Apache-2.0
import { privatePriceBook, type PrivatePriceBook } from '@permitzip/bim-editor-contracts/bim/cost-source/private-book'

export async function readLocalPriceBook(file: File): Promise<PrivatePriceBook | string> {
  if (file.size > 4 * 1024 * 1024) return 'Choose a JSON price book of 4 MiB or less.'
  try {
    const data: unknown = JSON.parse(await file.text())
    const parsed = privatePriceBook.safeParse(data)
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path
      const row = path?.[1]
      return typeof row === 'number'
        ? `Check rate ${row + 1} in the JSON file. Include a selector, measure, unit, price and provenance.`
        : 'Check the JSON price book. Include a name, currency, effectiveDate (YYYY-MM-DD) and 1–5,000 rates.'
    }
    return parsed.data
  } catch {
    // A JSON parser error can include private file contents.
    return 'Could not read the price book. Choose a valid JSON file.'
  }
}
