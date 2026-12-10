#!/usr/bin/env bash
# Copy herdr-mod/sidebar-coach into herdr's mods folder (design.md D5). Re-run after every change.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$repo/herdr-mod/sidebar-coach"
dest="$HOME/.config/herdr-app/mods/sidebar-coach"

mkdir -p "$dest"
for f in "$src"/*; do
  case "$(basename "$f")" in
    *.test.js | RECIPE.md | preview.png) continue ;;
  esac
  cp -f "$f" "$dest/"
done
echo "installed to $dest"
