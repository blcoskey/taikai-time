#!/bin/sh
# Copies the shared taikai logic (the SHIAI CORE block of apps-script/Code.gs) into src/core.js
# as an ES module. Run from kendo-everything/ when the core changes in the old app.
set -e
src=../apps-script/Code.gs
start=$(grep -n "SHIAI CORE" "$src" | head -1 | cut -d: -f1)
end=$(grep -n "SHEET SIDE" "$src" | head -1 | cut -d: -f1)
{
  echo "// Generated from apps-script/Code.gs (SHIAI CORE) by scripts/extract-core.sh. Edit there, then re-run."
  sed -n "${start},$((end - 1))p" "$src"
  printf '\nexport {\n'
  sed -n "${start},$((end - 1))p" "$src" | grep -oE "^(function|var) [A-Za-z_]+" | awk '{print "  " $2 ","}'
  printf '};\n'
} > src/core.js
