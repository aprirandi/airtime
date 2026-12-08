#!/usr/bin/env bash
# Airtime fixer agent (first version): runs OpenCode with a free model on a COPY of a theme folder and leaves a patch.
# It never pushes, publishes or deploys anything. You read the patch and decide.
#
#   agent/fix.sh <theme-folder> <prompt-file> [model]
#
# <theme-folder>  a pulled copy of a non-live theme (shopify theme pull --theme <id>), never the live one
# <prompt-file>   the fix prompt copied from the Airtime page ("Copy prompt")
# [model]         default opencode/deepseek-v4.1-flash-free; see them with: opencode models opencode
set -euo pipefail

dir="${1:?theme folder}"; prompt="${2:?prompt file}"; model="${3:-${AIRTIME_AGENT_MODEL:-opencode/deepseek-v4.1-flash-free}}"
[ -d "$dir" ] || { echo "not a folder: $dir" >&2; exit 2; }
[ -f "$prompt" ] || { echo "not a file: $prompt" >&2; exit 2; }
command -v opencode >/dev/null || { echo "opencode is not installed (npm i -g opencode-ai)" >&2; exit 2; }

cd "$dir"
# a baseline so the change can be shown as a diff and undone with one command
if [ ! -d .git ]; then git init -q && git add -A && git -c user.email=airtime@local -c user.name=airtime commit -qm "before Airtime agent"; fi
if [ -n "$(git status --porcelain)" ]; then echo "the folder has uncommitted changes; commit or stash them first so the patch shows only the agent's work" >&2; exit 2; fi

guard="You are working only inside the current folder, a copy of a Shopify theme. Edit files in this folder only. Do not run network commands, do not install anything, do not push or deploy. Change only what the problem needs and keep the design, text and behaviour. If you cannot fix it inside this folder, say so and change nothing."
opencode run -m "$model" "$guard

$(cat "$prompt")"

git diff > airtime-fix.patch
echo
if [ -s airtime-fix.patch ]; then
  git diff --stat
  echo "Patch saved in $PWD/airtime-fix.patch. Read it. To undo everything: git checkout . && rm airtime-fix.patch"
else
  echo "The agent changed nothing."
fi
