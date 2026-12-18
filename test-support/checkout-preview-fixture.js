// Synthetic classic account public identifiers only. No keys or merchant records.
export const merchant = Object.freeze({
  recipient: "GAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQDZ7H",
  issuer: "GABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEJXA",
  code: "DEMO"
});
export const clock = 1700000000;
export function createFixtureIntent(overrides = {}) {
  return JSON.stringify({
    version: 1, network: "testnet", recipient: merchant.recipient,
    asset: { code: merchant.code, issuer: merchant.issuer }, amount: "123456789012.0000001",
    reference: "a1".repeat(16), expiresAtUnix: clock + 300, ...overrides
  });
}
