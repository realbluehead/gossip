#!/bin/sh
# Publica una versió nova de Gossip (semver).
#   ./release.sh patch "Arregla …"    → 1.2.3 → 1.2.4  (correccions)
#   ./release.sh minor "Afegeix …"    → 1.2.3 → 1.3.0  (funcionalitats noves)
#   ./release.sh major "…"            → 1.2.3 → 2.0.0  (canvis grans / incompatibles)
#   ./release.sh 1.4.0 "…"            → versió concreta
# Canvia la versió a app.js, sw.js i version.json, fa commit i push a main (GitHub Pages ho publica).
# Les apps obertes detecten version.json nou, avisen i es recarreguen soles.
set -e
cd "$(dirname "$0")"

bump=${1:?Indica patch, minor, major o una versió X.Y.Z}
msg=${2:?Indica el missatge del commit}
cur=$(sed -n 's/.*"version": *"\([0-9.]*\)".*/\1/p' version.json)
IFS=. read -r MA MI PA <<EOF
$cur
EOF
case "$bump" in
  patch) new="$MA.$MI.$((PA + 1))" ;;
  minor) new="$MA.$((MI + 1)).0" ;;
  major) new="$((MA + 1)).0.0" ;;
  [0-9]*.[0-9]*.[0-9]*) new="$bump" ;;
  *) echo "Versió no vàlida: $bump" >&2; exit 1 ;;
esac

echo "Gossip $cur → $new"
printf '{ "version": "%s" }\n' "$new" > version.json
sed -i '' "s/^const VERSION = '.*';/const VERSION = '$new';/" app.js
sed -i '' "s/^const CACHE = 'gossip-.*';/const CACHE = 'gossip-$new';/" sw.js
grep -q "const VERSION = '$new'" app.js && grep -q "gossip-$new" sw.js || { echo "No s'ha pogut canviar la versió" >&2; exit 1; }

git add -A
git commit -q -m "v$new: $msg

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
git tag "v$new"
git push -q origin HEAD --tags
echo "Publicada la v$new"
