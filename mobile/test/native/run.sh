#!/usr/bin/env bash
# Tests the plain-Java part of the phone's encrypted storage on this computer: no phone needed.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
javac -d "$out" "$here/../../plugins/vault/android/src/main/java/com/shotgn16/hearth/vault/Store.java" "$here/StoreTest.java"
java -Dstdout.encoding=UTF-8 -cp "$out" com.shotgn16.hearth.vault.StoreTest
