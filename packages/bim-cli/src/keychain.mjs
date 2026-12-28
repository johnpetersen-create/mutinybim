process.once("message", async ({ account, operation, value }) => {
  // Keep paths from native loader failures off stderr. Distinguish a broken
  // installation from a locked keychain without sending any raw errors.
  let Entry;
  try {
    ({ Entry } = await import("@napi-rs/keyring"));
    if (typeof Entry !== "function") throw new Error();
  } catch {
    process.exitCode = 2;
    return;
  }
  try {
    const entry = new Entry("MutinyBIM CLI", account);
    if (operation === "set") entry.setPassword(value);
    if (operation === "delete") entry.deleteCredential();
    process.send(operation === "get" ? entry.getPassword() : null);
  } catch {
    process.exitCode = 1;
  }
});
