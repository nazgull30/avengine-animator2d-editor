#!/usr/bin/env bash
# Build-slot wrapper: acquire one of two shared build slots, run a command with
# a stable CARGO_TARGET_DIR, and release the slot on exit or failure.
#
#   scripts/with-build-slot.sh --slots /abs/shared-slots -- cargo test -p avengine-animator-runtime
#   scripts/with-build-slot.sh --slots /abs/shared-slots --target-dir /abs/target -- cargo build
#
# --slots must be an absolute shared directory, not a per-worktree default.
# --acquire-timeout is in seconds (default 1200). --target-dir defaults to
# <worktree>/target. The lock is a directory created atomically; the owner file
# records pid/command so a stale slot left by a killed process can be reclaimed.
set -euo pipefail

usage() {
    # Print this file's leading comment block (everything after the shebang up
    # to the first non-comment line), so the help text cannot drift from the
    # header and never includes the script body.
    awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
    exit 2
}

SLOTS=""
ACQUIRE_TIMEOUT=1200
TARGET_DIR=""
COMMAND=()
while [ "$#" -gt 0 ]; do
    case "$1" in
        --slots)
            [ "$#" -ge 2 ] || { echo "--slots needs a value" >&2; exit 2; }
            SLOTS="$2"
            shift 2
            ;;
        --acquire-timeout)
            [ "$#" -ge 2 ] || { echo "--acquire-timeout needs a value" >&2; exit 2; }
            ACQUIRE_TIMEOUT="$2"
            shift 2
            ;;
        --target-dir)
            [ "$#" -ge 2 ] || { echo "--target-dir needs a value" >&2; exit 2; }
            TARGET_DIR="$2"
            shift 2
            ;;
        --)
            shift
            COMMAND=("$@")
            break
            ;;
        -h|--help) usage ;;
        *) echo "unknown argument: $1" >&2; usage ;;
    esac
done

[ -n "$SLOTS" ] || { echo "--slots is required" >&2; exit 2; }
[ "${#COMMAND[@]}" -gt 0 ] || { echo "a command is required after --" >&2; exit 2; }
case "$SLOTS" in
    /*) ;;
    *) echo "--slots must be an absolute directory" >&2; exit 2 ;;
esac

WORKTREE="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
if [ -z "$TARGET_DIR" ]; then
    TARGET_DIR="$WORKTREE/target"
fi
case "$TARGET_DIR" in
    /*) ;;
    *) TARGET_DIR="$WORKTREE/$TARGET_DIR" ;;
esac
mkdir -p "$SLOTS" "$TARGET_DIR"

LEASE=""
release() {
    if [ -n "$LEASE" ]; then
        rm -rf "$LEASE"
        LEASE=""
    fi
}
trap release EXIT
trap 'exit 130' INT TERM HUP

slot_owner_alive() {
    local lock="$1" owner="$1/owner" pid
    [ -f "$owner" ] || return 0
    pid="$(sed -n 's/^pid=//p' "$owner" | head -1)"
    case "$pid" in
        ''|*[!0-9]*) return 0 ;;
    esac
    kill -0 "$pid" 2>/dev/null
}

acquire() {
    local deadline=$((SECONDS + ACQUIRE_TIMEOUT))
    local slot lock
    while :; do
        for slot in 0 1; do
            lock="$SLOTS/slot-$slot.lock"
            if mkdir "$lock" 2>/dev/null; then
                {
                    printf 'pid=%s\n' "$$"
                    printf 'started_utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
                    printf 'command=%s\n' "$*"
                } > "$lock/owner"
                LEASE="$lock"
                return 0
            fi
            if [ -d "$lock" ] && ! slot_owner_alive "$lock"; then
                # A killed process left an owner file with a dead pid. Remove
                # only that exact lock directory and retry immediately.
                rm -rf "$lock" 2>/dev/null || true
            fi
        done
        if [ "$SECONDS" -ge "$deadline" ]; then
            echo "timed out after ${ACQUIRE_TIMEOUT}s acquiring one of the two build slots in $SLOTS" >&2
            return 1
        fi
        sleep 0.25
    done
}

acquire "$SLOTS" "${COMMAND[@]}"
echo "build slot: $LEASE" >&2
echo "cargo target dir: $TARGET_DIR" >&2
export CARGO_TARGET_DIR="$TARGET_DIR"

"${COMMAND[@]}"
