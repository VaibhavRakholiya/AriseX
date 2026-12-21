#!/usr/bin/env bash
#
# Opens a new Terminal.app tab for every enabled FlowBoard agent, running
# `claude` and feeding it `/loop 10m /start-agent <slug>` so the agent keeps
# polling its queue on a 10-minute cadence instead of running once and
# exiting. The loop is meant to keep running even when an agent currently
# has no tasks or is waiting on a reply — don't cancel it just because a
# tick comes back idle.
#
# If an agent has pending work across multiple projects (e.g. Igris assigned
# to both "Crush Test" and "Big Font"), one tab is opened per project, each
# cd'd into that project's repo (mcp-server/scripts/repo-paths.json). Falls
# back to this repo if none of the agent's projects resolve to a path.
#
# Usage: mcp-server/scripts/open-agent-terminal.sh [slug]
#   With no argument, opens a terminal (one per project) for every enabled
#   agent. With a slug, opens terminals for just that one agent.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [[ "$(uname)" != "Darwin" ]]; then
    echo "This script drives Terminal.app via osascript and only works on macOS." >&2
    exit 1
fi

OPENED_WINDOW=""

AGENTS_TSV="$(node "$REPO_DIR/mcp-server/scripts/list-agents.js")"

if [[ -z "$AGENTS_TSV" ]]; then
    echo "No enabled FlowBoard agents found." >&2
    exit 1
fi

SLUG="${1:-}"

declare -a SLUGS
if [[ -n "$SLUG" ]]; then
    if ! grep -q "^${SLUG}"$'\t' <<< "$AGENTS_TSV"; then
        echo "No enabled agent with slug \"$SLUG\"." >&2
        exit 1
    fi
    SLUGS=("$SLUG")
else
    while IFS=$'\t' read -r slug name role status; do
        SLUGS+=("$slug")
    done <<< "$AGENTS_TSV"
fi

open_terminals_for_agent() {
    local slug="$1"

    local PROJECTS_TSV
    PROJECTS_TSV="$(node "$REPO_DIR/mcp-server/scripts/list-agent-projects.js" "$slug")"

    local -a REPO_PATHS=()
    if [[ -n "$PROJECTS_TSV" ]]; then
        while IFS=$'\t' read -r project_name repo_path; do
            REPO_PATHS+=("$repo_path")
        done <<< "$PROJECTS_TSV"
    fi

    if [[ ${#REPO_PATHS[@]} -eq 0 ]]; then
        REPO_PATHS=("$REPO_DIR")
    fi

    local dir
    for dir in "${REPO_PATHS[@]}"; do
        # Terminal's AppleScript has no "new tab" command, so later tabs are opened with ⌘T.
        local open_tab='set newTab to do script ""'
        if [[ -n "$OPENED_WINDOW" ]]; then
            open_tab='tell application "System Events" to keystroke "t" using command down
    delay 1
    set newTab to selected tab of front window'
        fi
        osascript <<EOF
tell application "Terminal"
    activate
    $open_tab
    do script "cd $(printf '%q' "$dir")" in newTab
    delay 3
    do script "claude" in newTab
    delay 5
    do script "/loop 10m /start-agent $(printf '%q' "$slug")" in newTab
end tell
EOF
        OPENED_WINDOW=1
    done
}

for slug in "${SLUGS[@]}"; do
    open_terminals_for_agent "$slug"
done
