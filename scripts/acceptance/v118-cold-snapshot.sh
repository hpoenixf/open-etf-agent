#!/usr/bin/env bash
set -euo pipefail
exec bash "$(dirname "$0")/v118-admission-history.sh" --cold-snapshot "$@"
