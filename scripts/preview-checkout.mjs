import { previewCheckout } from "../src/checkout-preview.js";
import { clock, createFixtureIntent, merchant } from "../test-support/checkout-preview-fixture.js";

console.log("Offline synthetic Testnet checkout preview. Not signed, authorized, or settled.");
console.log(JSON.stringify(previewCheckout(createFixtureIntent(), merchant, clock), null, 2));
