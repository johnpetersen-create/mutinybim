/**
 * Lists and people in much of the world write a decimal comma ("4,57 kW").
 * A comma groups thousands only before exactly three digits, after one to
 * three that don't start with 0, so every other single comma is a decimal
 * one: "4,57", "12,5", "0,750", "1234,567".
 */
const ONE_COMMA = /^([+-]?)(\d+),(\d+)$/;

/** The number with a decimal point when its comma can only be a decimal one; any other text as it came. */
export function pointForComma(number: string): string {
  return ONE_COMMA.test(number) && !readsBothWays(number) ? number.replace(",", ".") : number;
}

/** Whether a number is 2250 to one reader and 2.25 to another ("2,250"). */
export function readsBothWays(number: string): boolean {
  return /^[+-]?[1-9]\d{0,2},\d{3}$/.test(number);
}
