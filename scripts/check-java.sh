#!/bin/sh
# Fails when the compiled helpers in resources/java are not what java/ gives. Use JDK 25, with which they were made: another one may write other bytes.
#   scripts/check-java.sh [folder with defold-*.jar]
set -e
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
JAVA_OUT="$out" sh scripts/build-java.sh "$@"
if ! diff -r -x '*.clj' "$out" resources/java; then
  echo 'resources/java is out of date: run npm run build:java and commit the result' >&2
  exit 1
fi
