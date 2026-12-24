#!/bin/sh
# The particle bridge is compiled against the classes in the editor of an installed Defold.
#   scripts/build-java.sh [folder with defold-*.jar]
set -e
packages="${1:-/Applications/Defold.app/Contents/Resources/packages}"
rm -f resources/java/*.class
javac --release 17 -d resources/java -cp "$(ls "$packages"/defold-*.jar | head -1)" java/*.java
