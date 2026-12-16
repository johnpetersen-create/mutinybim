import { Entry } from "@napi-rs/keyring";

process.once("message", ({ account, operation, value }) => {
  try {
    const entry = new Entry("MutinyBIM CLI", account);
    if (operation === "set") entry.setPassword(value);
    if (operation === "delete") entry.deleteCredential();
    process.send(operation === "get" ? entry.getPassword() : null);
  } catch {
    process.exitCode = 1;
  }
});
