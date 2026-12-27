#!/bin/sh
# The particle bridge is compiled against the classes in the editor of an installed Defold.
#   scripts/build-java.sh [folder with defold-*.jar]
# JAVA_OUT is another folder for the result.
set -e
packages="${1:-/Applications/Defold.app/Contents/Resources/packages}"
out="${JAVA_OUT:-resources/java}"
rm -f "$out"/*.class
javac --release 17 -d "$out" -cp "$(ls "$packages"/defold-*.jar | head -1)" java/*.java
