import assert from "node:assert/strict";
import test from "node:test";
import { createAwsPrivateMetadata } from "../src/private-metadata.js";
import { mockMetadata } from "../test-support/private-metadata-fixture.js";

const account = "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";
const principal = { network: "testnet", account, token: "must not persist" };

test("private DynamoDB metadata scopes records to the wallet and network", async () => {
  const { store, calls } = mockMetadata();
  await store.replace(principal, { expectedVersion: 0, label: "Private" });
  assert.deepEqual(await store.get(principal), { version: 1, label: "Private" });
  assert.equal(await store.get({ ...principal, network: "public" }), null);
  assert.ok(!JSON.stringify(calls).includes(principal.token));
});

test("stale and concurrent writes never overwrite the winning metadata", async () => {
  const { store } = mockMetadata();
  await store.replace(principal, { expectedVersion: 0, label: "Original" });
  await assert.rejects(store.replace(principal, { expectedVersion: 0, label: "Duplicate" }), { status: 409 });
  const both = await Promise.allSettled(["First", "Second"].map(label =>
    store.replace(principal, { expectedVersion: 1, label })));
  assert.equal(both.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(both.find(result => result.status === "rejected").reason.status, 409);
  assert.deepEqual(await store.get(principal), both.find(result => result.status === "fulfilled").value);
});

test("invalid fields and unauthenticated principal never call AWS", async () => {
  const { store, calls } = mockMetadata();
  await assert.rejects(store.get(undefined), { status: 401 });
  for (const input of [
    { expectedVersion: 0, label: "🚀".repeat(25) }, { expectedVersion: 0, label: "One\nTwo" },
    { expectedVersion: 0, label: "Memo", owner: "not allowed" }, { expectedVersion: 0, label: " Wallet" },
    { expectedVersion: -1, label: "Wallet" }, { expectedVersion: 1.5, label: "Wallet" },
    { expectedVersion: Number.MAX_SAFE_INTEGER, label: "Wallet" }, { expectedVersion: "0", label: "Wallet" }
  ]) await assert.rejects(store.replace(principal, input), { status: 400 });
  assert.equal(calls.length, 0);
});

test("no AWS config, corrupt rows, and provider failures fail closed", async () => {
  const disabled = await createAwsPrivateMetadata({});
  await assert.rejects(disabled.get(principal), { status: 503 });
  await assert.rejects(disabled.replace(principal, { expectedVersion: 0, label: "Wallet" }), { status: 503 });
  const { store, client } = mockMetadata();
  client.send = async () => ({ Item: { owner: { S: "wrong owner" }, version: { N: "1" }, label: { S: "secret" } } });
  await assert.rejects(store.get(principal), { status: 503, message: "private_metadata_unavailable" });
  client.send = async () => { throw new Error("private AWS diagnostic"); };
  await assert.rejects(store.get(principal), { status: 503, message: "private_metadata_unavailable" });
});
