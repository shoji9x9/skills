#!/usr/bin/env bash
set -euo pipefail

version=2.1.355
platform="$(uname -s | tr '[:upper:]' '[:lower:]')-${RUNNER_ARCH,,}"
release="https://downloads.claude.ai/claude-code-releases/$version"
claude="$(mktemp -d "$RUNNER_TEMP/claude-code.XXXXXXXX")/claude"
checksum="$(curl -fsSL --retry 3 "$release/manifest.json" |
	jq -er --arg platform "$platform" '.platforms[$platform].checksum | select(test("^[a-f0-9]{64}$"))')"
curl -fsSL --retry 3 "$release/$platform/claude" -o "$claude"
printf '%s  %s\n' "$checksum" "$claude" | shasum -a 256 --check
chmod +x "$claude"
installed="$("$claude" --version)"
echo "$installed"
[[ "$installed" == "$version (Claude Code)" ]]
printf 'executable=%s\n' "$claude" >>"$GITHUB_OUTPUT"
