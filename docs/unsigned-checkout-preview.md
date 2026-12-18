# Offline merchant checkout preview

Run `node scripts/preview-checkout.mjs` to see a synthetic merchant generate an
unsigned intent, serialize it, and hand it to a local review renderer. The
renderer does not connect to a wallet, open an iframe, call a provider, build
a transaction, or send a callback. Nothing is signed, authorized, or settled.

Version 1 accepts compact JSON (maximum 1 KiB), strictly scoped to Testnet.
It binds the expected classic account recipient and exact issued asset
code and classic issuer to a separate test fixture. Both addresses must pass
StrKey checksums; an address does not prove ownership or identify a network.
The amount is a positive decimal string with exactly seven fractional digits
and a signed 64-bit base-unit ceiling. The expiration is a Unix second strictly
in the future, at most ten minutes away at validation. The 32 lowercase
hex reference is opaque correlation only. Duplicate delivery still previews:
this demo has no store, replay claim, or idempotency guarantee.

Caller-supplied intent data is untrusted. Matching a local fixture checks scope,
not merchant authority. A future handoff needs independent merchant identity,
verification of the exact signed invoice, fresh replay state, explicit wallet
confirmation, and separate authoritative settlement reconciliation.

## Local merchant frame

Run `node examples/checkout-embed/server.mjs`, open the printed loopback URL,
and click **Show unsigned preview** after the frame loads. The two ephemeral
loopback origins are intentionally different. The preview only accepts messages
from its configured merchant origin and actual parent window. The parent sends
to the exact preview origin; the one-use per-frame token binds the demo session,
not merchant identity or transaction replay across frame loads. Invalid inputs
leave the preview unchanged. There is no reply, wallet, callback, or payment.
This example is not part of the deployed site or its API.

For an optional Chromium smoke test, use a local Chromium executable and an
existing Puppeteer Core module entry point:

```sh
PUPPETEER_MODULE=/absolute/path/to/puppeteer-core.js \
  CHROMIUM_BINARY=/absolute/path/to/chromium \
  node examples/checkout-embed/browser-smoke.mjs
```

The default Node test suite does not require a browser or a driver.
