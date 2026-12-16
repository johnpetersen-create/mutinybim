# Keep measured conditions with component ratings

Pin a structured catalog before reviewing it. Use one exact variant and
keep each claim's distinct citation with its minimum, typical and maximum
values. An unknown bound stays unknown. The catalog checks unit kinds
before conversion. It does not interpret real power as apparent power or
treat a missing range endpoint as zero.

Select the exact operating mode, ambient condition, and any relevant inlet
temperature and pressure. Design comparison only shows evidence tied to
that condition set and a declared design or test basis. A nameplate rating
is a different lookup. Conflicting matching claims remain visible with no
winner. No interpolation, equipment selection, or certification is implied.

Run `npm run example -- component-ratings` or use the existing read-only
document kit. No model record is needed for a catalog entry.

## Tested extent and uncertainty

An operating test claim may carry further limits on ambient temperature, inlet temperature or pressure. Each declared interval must enclose the reported sample. An installation condition is exact when present, including environment, orientation and mounting. An omitted condition is unknown, not a match for a specified installation.

For example, the synthetic heating sample has a typical output of 9 kW at 7 °C with a separately declared absolute uncertainty of 0.25 kW. Its tested ambient extent is -7 to 12 °C. A request at -20 °C is outside that extent. A request at -7 °C without a measured sample at that point still yields no numeric result. A conflicting sample leaves both source rows, uncertainties and ranges visible without choosing a winner.

Coverage is not interpolation, a predicted rating, suitability, or certification. The reported uncertainty is neither reduced nor propagated by this comparison.
