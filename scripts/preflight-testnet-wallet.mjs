import { createHash } from "node:crypto";
import { constants, realpathSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const pins = JSON.parse(await readFile(new URL("../config/testnet-wallet.json", import.meta.url), "utf8"));
const wasmHeader = Buffer.from("0061736d01000000", "hex");

export function verifyArtifact(bytes, pin) {
  const data = Buffer.from(bytes);
  if (data.length !== pin.bytes || !data.subarray(0, 8).equals(wasmHeader) ||
      createHash("sha256").update(data).digest("hex") !== pin.sha256) {
    throw new Error("artifact_does_not_match_pin");
  }
}

async function readArtifact(path, pin) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== pin.bytes) throw new Error("artifact_does_not_match_pin");
    // Read a bounded amount, even if the file changes after stat.
    const buffer = Buffer.alloc(pin.bytes + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, filled);
      if (!bytesRead) break;
      filled += bytesRead;
    }
    verifyArtifact(buffer.subarray(0, filled), pin);
  } finally {
    await file.close();
  }
}

export async function preflight(args) {
  if (args.length !== 3 || args[0] !== "testnet" || args.slice(1).some(path => !path || path.startsWith("-"))) {
    throw new Error("usage: node scripts/preflight-testnet-wallet.mjs testnet ACCOUNT.wasm VERIFIER.wasm");
  }
  await readArtifact(args[1], pins.account);
  await readArtifact(args[2], pins.verifier);
  return {
    status: "local_artifacts_match_upstream_pins",
    network: "testnet",
    accountWasmHash: pins.account.sha256,
    verifierWasmHash: pins.verifier.sha256,
    chainVerified: false,
    signInAvailable: false
  };
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    // macOS can resolve /tmp to /private/tmp in the module URL but not argv.
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    console.log(JSON.stringify(await preflight(process.argv.slice(2))));
  } catch (error) {
    // Filesystem errors may contain local paths; never echo them.
    console.error(error.code ? "cannot_read_local_artifact" : error.message);
    process.exitCode = 1;
  }
}
