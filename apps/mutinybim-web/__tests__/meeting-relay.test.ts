/** @jest-environment node */
import { meetingRelayAnswer, readConfig } from "../src/config";

test("only an unconfigured host advertises direct guest voice and returns an empty success", async () => {
  const plain = readConfig({});
  expect(plain.meetingIce).toBeUndefined();
  expect(readConfig({ MUTINYBIM_WEB_ICE_SERVERS: "[ ]" }).meetingIce).toBeUndefined();
  await expect(meetingRelayAnswer(plain.meetingIce, 100)).resolves.toEqual({ iceServers: [], expiresAt: 100 });
  await expect(meetingRelayAnswer(async () => [], 100)).resolves.toBeNull();
});

test("a malformed or expired provider does not downgrade guests to direct voice", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const malformed = readConfig({ MUTINYBIM_WEB_TURN_URLS: "turn:relay.test" });
    await expect(meetingRelayAnswer(malformed.meetingIce, 100)).resolves.toBeNull();
  } finally {
    error.mockRestore();
  }
  const configured = readConfig({ MUTINYBIM_WEB_TURN_URLS: "turn:relay.test", MUTINYBIM_WEB_TURN_SHARED_SECRET: "test" });
  await expect(meetingRelayAnswer(configured.meetingIce, 100)).resolves.toBeNull();
  const expiry = Date.now() + 60_000;
  await expect(meetingRelayAnswer(configured.meetingIce, expiry)).resolves.toMatchObject({
    iceServers: [{ urls: ["turn:relay.test"] }], expiresAt: expiry,
  });
});
