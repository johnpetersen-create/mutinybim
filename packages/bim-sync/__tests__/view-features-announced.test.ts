/**
 * Every view property an older peer can't store has a feature, and both sides
 * say they read it. One left out of a list is refused as "an older version"
 * by a server and a page that are both current.
 */
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES } from "../src/protocol-version";

test("the model server and the page both announce every view feature", () => {
  const views = Object.values(PROTOCOL_FEATURES).filter((feature) => feature.startsWith("views:"));
  expect(views).toContain("views:surface_colors");
  expect(views.filter((feature) => !SERVER_FEATURES.includes(feature))).toEqual([]);
  expect(views.filter((feature) => !CLIENT_FEATURES.includes(feature))).toEqual([]);
});
