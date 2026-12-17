import { ApiError } from "./stellar-expert.js";
import { isContractAccount } from "./wallet-auth.js";

const tablePattern = /^[A-Za-z0-9_.-]{3,255}$/;
const invalid = () => new ApiError(400, "invalid_private_metadata");
const unavailable = () => new ApiError(503, "private_metadata_unavailable");

function keyFor(session) {
  if (!session || !["public", "testnet"].includes(session.network) || !isContractAccount(session.account)) {
    throw new ApiError(401, "wallet_session_required");
  }
  return { owner: { S: `wallet#${session.network}#${session.account}` } };
}

function parseLabel(input) {
  if (typeof input !== "string" || input !== input.trim() || !input.length ||
    Buffer.byteLength(input) > 96 || /[\p{C}\p{Zl}\p{Zp}]/u.test(input)) throw invalid();
  return input;
}

export function createPrivateMetadata({ client, tableName, GetItemCommand, PutItemCommand }) {
  const enabled = tablePattern.test(tableName ?? "") &&
    typeof client?.send === "function" && GetItemCommand && PutItemCommand;
  async function send(Command, input) {
    try {
      return await client.send(new Command({ TableName: tableName, ...input }), {
        abortSignal: AbortSignal.timeout(3500)
      });
    } catch (error) {
      if (Command === PutItemCommand && error?.name === "ConditionalCheckFailedException") {
        throw new ApiError(409, "private_metadata_version_conflict");
      }
      throw unavailable();
    }
  }

  return {
    async get(verifiedSession) {
      const key = keyFor(verifiedSession);
      if (!enabled) throw unavailable();
      const result = await send(GetItemCommand, {
        Key: key, ConsistentRead: true,
        ProjectionExpression: "owner, #version, #label",
        ExpressionAttributeNames: { "#version": "version", "#label": "label" }
      });
      if (!result || typeof result !== "object") throw unavailable();
      const { Item } = result;
      if (Item === undefined) return null;
      const rawVersion = Item?.version?.N;
      const version = Number(rawVersion);
      if (Item?.owner?.S !== key.owner.S || typeof rawVersion !== "string" ||
        !/^[1-9][0-9]*$/.test(rawVersion) || !Number.isSafeInteger(version)) throw unavailable();
      try {
        return { version, label: parseLabel(Item.label?.S) };
      } catch {
        throw unavailable();
      }
    },
    async replace(verifiedSession, input) {
      const key = keyFor(verifiedSession);
      if (!enabled) throw unavailable();
      if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).length !== 2 || !Object.hasOwn(input, "expectedVersion") ||
        !Object.hasOwn(input, "label")) throw invalid();
      const { expectedVersion } = input;
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
        expectedVersion >= Number.MAX_SAFE_INTEGER) throw invalid();
      const label = parseLabel(input.label);
      const version = expectedVersion + 1;
      await send(PutItemCommand, {
        Item: { ...key, version: { N: String(version) }, label: { S: label } },
        ...(expectedVersion === 0
          ? { ConditionExpression: "attribute_not_exists(owner)" }
          : {
              ConditionExpression: "#version = :expected",
              ExpressionAttributeNames: { "#version": "version" },
              ExpressionAttributeValues: { ":expected": { N: String(expectedVersion) } }
            })
      });
      return { version, label };
    }
  };
}

export async function createAwsPrivateMetadata(env = process.env) {
  const tableName = env.PONY_PAY_PRIVATE_METADATA_TABLE;
  const region = env.AWS_REGION;
  if (!/^[a-z]{2}(?:-[a-z0-9]+)+-[1-9][0-9]*$/.test(region ?? "") || !tablePattern.test(tableName ?? "")) {
    return createPrivateMetadata({});
  }
  const { DynamoDBClient, GetItemCommand, PutItemCommand } = await import("@aws-sdk/client-dynamodb");
  const client = new DynamoDBClient({ region, ignoreConfiguredEndpointUrls: true, maxAttempts: 1 });
  return createPrivateMetadata({ tableName, client, GetItemCommand, PutItemCommand });
}
