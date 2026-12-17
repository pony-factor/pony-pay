import assert from "node:assert/strict";

export function fakeWalletDynamo(tableName) {
  const rows = new Map(), calls = [];
  let error;
  const reject = () => {
    const failure = new Error("Conditional refusal");
    failure.name = "ConditionalCheckFailedException";
    throw failure;
  };
  const client = () => ({
    async send(command, options) {
      assert.ok(options.abortSignal instanceof AbortSignal);
      await Promise.resolve();
      const { input } = command;
      calls.push(input);
      if (command.constructor.name === "TransactWriteItemsCommand") {
        assert.equal(input.TransactItems.length, 2);
        const [{ Update: fence }, { Put: session }] = input.TransactItems;
        assert.equal(fence.TableName, tableName);
        assert.equal(session.TableName, tableName);
        assert.equal(session.ConditionExpression, "attribute_not_exists(id)");
        const values = fence.ExpressionAttributeValues;
        const existing = rows.get(fence.Key.id.S);
        const sessionId = session.Item.id.S;
        if (existing?.kind.S !== "consumed" || existing.scope.S !== values[":scope"].S ||
            existing.expires.N !== values[":attemptExpires"].N ||
            Number(existing.expires.N) <= Number(values[":now"].N) || rows.has(sessionId)) {
          const cancellation = new Error("Conditional transaction refused");
          cancellation.name = "TransactionCanceledException";
          cancellation.CancellationReasons = [{ Code: "ConditionalCheckFailed" }, { Code: "None" }];
          throw cancellation;
        }
        rows.set(fence.Key.id.S, { ...existing, kind: values[":active"], expires: values[":expires"],
          ttl: values[":ttl"], sessionId: values[":sessionId"] });
        rows.set(sessionId, structuredClone(session.Item));
        return {};
      }
      assert.equal(input.TableName, tableName);
      if (error) throw error;
      const id = input.Key?.id.S ?? input.Item?.id.S;
      const old = rows.get(id);
      if (command.constructor.name === "PutItemCommand") {
        assert.equal(input.ConditionExpression, "attribute_not_exists(id)");
        if (old) reject();
        rows.set(id, structuredClone(input.Item));
        return {};
      }
      if (command.constructor.name === "GetItemCommand") {
        assert.equal(input.ConsistentRead, true);
        return old ? { Item: structuredClone(old) } : {};
      }
      assert.equal(command.constructor.name, "UpdateItemCommand");
      const values = input.ExpressionAttributeValues;
      if (input.ReturnValues === "ALL_OLD") {
        assert.equal(input.ReturnValues, "ALL_OLD");
        assert.equal(input.ConditionExpression, "#kind = :kind AND #scope = :scope AND #expires > :now");
        if (old?.kind.S !== values[":kind"].S || old.scope.S !== values[":scope"].S ||
            Number(old.expires.N) <= Number(values[":now"].N)) reject();
        const kept = structuredClone(old);
        kept.kind = values[":consumed"];
        for (const name of ["account", "nonce", "challenge", "credentialId", "policyId"]) delete kept[name];
        rows.set(id, kept);
        return { Attributes: structuredClone(old) };
      }
      if (values[":cancelled"]) {
        if (!old || old.scope.S !== values[":scope"].S ||
            !["challenge", "consumed", "active", "cancelled"].includes(old.kind.S)) reject();
        const kept = structuredClone(old);
        kept.kind = values[":cancelled"];
        for (const name of ["account", "nonce", "challenge", "credentialId", "policyId", "sessionId"]) delete kept[name];
        rows.set(id, kept);
        return {};
      }
      if (values[":revoked"]) {
        assert.match(input.UpdateExpression, /REMOVE account$/);
        if (!old || old.scope.S !== values[":scope"].S || !["session", "revoked"].includes(old.kind.S)) reject();
        rows.set(id, { id: input.Key.id, kind: values[":revoked"], scope: values[":scope"],
          expires: values[":expires"], ttl: values[":ttl"] });
        return {};
      }
      assert.match(input.UpdateExpression, /ADD #count :one$/);
      assert.match(input.ConditionExpression, /#count < :limit\)$/);
      const count = Number(old?.count.N ?? "0");
      if (old && (old.kind.S !== values[":kind"].S || old.scope.S !== values[":scope"].S ||
        old.expires.N !== values[":expires"].N || count < 0 || count >= Number(values[":limit"].N))) reject();
      rows.set(id, { id: input.Key.id, kind: values[":kind"], scope: values[":scope"],
        expires: values[":expires"], ttl: values[":ttl"], count: { N: String(count + 1) } });
      return {};
    }
  });
  return { client, rows, calls, fail: reason => { error = reason; } };
}
