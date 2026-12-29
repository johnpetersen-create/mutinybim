/** @jest-environment node */
import { createApp } from "../src/app";
import { readConfig } from "../src/config";

const local = { MUTINYBIM_WEB_SCRIPTS: "local" };

describe("local script listener", () => {
  it.each(["", "0.0.0.0", "::", "[::]", "192.0.2.1", "2001:db8::1", "example.test", "127.0.0.1.example.test"])(
    "rejects %j before any request headers can reach the server", (host) => {
      const env = { ...local, MUTINYBIM_WEB_HOST: host };
      expect(() => readConfig(env)).toThrow(/MUTINYBIM_WEB_HOST/);
      expect(() => readConfig({ ...env, MUTINYBIM_WEB_ORIGIN: "http://localhost:3100" })).toThrow(/MUTINYBIM_WEB_HOST/);
    },
  );

  it("binds local scripts to literal loopback addresses and still checks the advertised origin", () => {
    expect(readConfig(local).host).toBe("127.0.0.1");
    expect(readConfig({ ...local, MUTINYBIM_WEB_HOST: "localhost" }).host).toBe("127.0.0.1");
    expect(readConfig({ ...local, MUTINYBIM_WEB_HOST: "::1", MUTINYBIM_WEB_ORIGIN: "http://[::1]:3100" }).host).toBe("::1");
    expect(() => readConfig({ ...local, MUTINYBIM_WEB_ORIGIN: "https://example.test" })).toThrow(/MUTINYBIM_WEB_ORIGIN/);
  });

  it("checks the listener again when an embedder supplies its own configuration", () => {
    const config = readConfig(local);
    expect(() => createApp({ ...config, host: "0.0.0.0" })).toThrow(/MUTINYBIM_WEB_HOST/);
  });

  it("keeps remote listeners available with sealed or disabled scripts", () => {
    expect(readConfig({ MUTINYBIM_WEB_HOST: "0.0.0.0" }).scripts?.mode).toBe("sealed");
    expect(readConfig({ MUTINYBIM_WEB_HOST: "::", MUTINYBIM_WEB_SCRIPTS: "off" }).host).toBe("::");
  });
});
