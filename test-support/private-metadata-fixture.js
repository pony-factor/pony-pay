import assert from "node:assert/strict";
import { GetItemCommand, PutItemCommand } from "@aws-sdk/client-dynamodb";
import { createPrivateMetadata } from "../src/private-metadata.js";

export function mockMetadata() {
  const rows = new Map(), calls = [];
  const client = { async send(command, options) {
    calls.push(command.input);
    assert.equal(command.input.TableName, "private-test");
    assert.ok(options.abortSignal instanceof AbortSignal);
    const input = command.input;
    if (command instanceof GetItemCommand) {
      assert.equal(input.ConsistentRead, true);
      const row = rows.get(input.Key.owner.S);
      return row ? { Item: structuredClone(row) } : {};
    }
    assert.ok(command instanceof PutItemCommand);
    assert.deepEqual(Object.keys(input.Item).sort(), ["label", "owner", "version"]);
    const key = input.Item.owner.S;
    const previous = rows.get(key);
    const acceptable = input.ConditionExpression === "attribute_not_exists(owner)"
      ? !previous
      : input.ConditionExpression === "#version = :expected" &&
        previous?.version.N === input.ExpressionAttributeValues[":expected"].N;
    if (!acceptable) throw Object.assign(new Error("private AWS diagnostic"), { name: "ConditionalCheckFailedException" });
    rows.set(key, structuredClone(input.Item));
    return {};
  } };
  const store = createPrivateMetadata({ client, tableName: "private-test", GetItemCommand, PutItemCommand });
  return { store, calls, client };
}
