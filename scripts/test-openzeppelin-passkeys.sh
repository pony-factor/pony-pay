#!/usr/bin/env bash
set -euo pipefail

pin=ddc327eb92d63709436da3a8455f641c2d5476c5
if [[ $# != 1 ]]; then
  echo "Usage: bash scripts/test-openzeppelin-passkeys.sh /path/to/stellar-contracts-v0.8.0" >&2
  exit 2
fi
root="$(cd "$(dirname "$0")/.." && pwd -P)"
source="$(cd "$1" && pwd -P)"
test "$(git -C "$source" rev-parse HEAD)" = "$pin"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
git -C "$source" archive "$pin" | tar -x -C "$scratch"
cat "$root/test-support/openzeppelin-passkey-probe.rs" >> "$scratch/packages/accounts/src/smart_account/test/auth_entries.rs"
cd "$scratch"
test=smart_account::test::auth_entries::pony_reference_mandatory_passkey_context
CARGO_PROFILE_TEST_DEBUG=0 cargo +stable test --offline --locked -p stellar-accounts \
  "$test" -- --exact | tee "$scratch/probe.log"
grep -Fq "test $test ... ok" "$scratch/probe.log"
