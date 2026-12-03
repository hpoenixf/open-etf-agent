#!/usr/bin/env python3
"""Reconstruct the qualified local-only composition from public pinned objects.

Uses a private temporary Git index. No fetch, ref update, merge, push, tag,
deployment or mutation of the caller's working tree/index is performed.
An optional --worktree creates a new detached checkout after both hashes match.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

MAIN = '4f4b479279faed343520117fd4adef85d4c8119d'
INITIAL = [
    '7f139e7898dc0f150c7086920601f975f7ba3260',
    'bca5e40266d9e507fa67018fecfd39c1d5bfbb5a',
    '4c2ae1afb1a98d71944fe0b43b289113ec3b2621',
    '051b2818a8dd803fe0f52e4c58eb9409888945ce',
    '25c1b95ba7e429c53968036e0e5693a75c1f1a2c',
]
RECOVERY_CORE = 'c164a5ebb5ac12f93dd20c77a8918da8ca19a442'
RECOVERY_RECEIPTS = '8c954872e758b2b3cceda146f69f1dc7efb6b955'
PATCH_PATH = 'engineering/v124-fallback-v118-resolved.patch'
PATCH_SHA256 = 'a5227830cdc6ed406605f54ed7d6144ea75c52636cc1639127e308aae6545017'
TREE = '34f141b0360aa76d84407dc5f79007fa59922cad'
COMMIT = '04e3f57026257df138c643106dc579aba703e601'

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--repository', required=True, type=Path)
parser.add_argument('--worktree', type=Path, help='Optional NEW detached checkout path; existing paths are refused.')
options = parser.parse_args()
repo = options.repository.resolve()
destination = options.worktree.resolve() if options.worktree else None
if destination and destination.exists():
    raise SystemExit('Refusing an existing --worktree path')

def git(*arguments, data=None, env=None):
    result = subprocess.run(['git', '-C', str(repo), *arguments], input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    if result.returncode:
        raise SystemExit(result.stderr.decode('utf-8', errors='replace'))
    return result.stdout

for pin in [MAIN, *INITIAL, RECOVERY_CORE, RECOVERY_RECEIPTS]:
    git('cat-file', '-e', pin + '^{commit}')
patch = git('show', RECOVERY_RECEIPTS + ':' + PATCH_PATH)
if hashlib.sha256(patch).hexdigest() != PATCH_SHA256:
    raise SystemExit('Resolved fallback patch digest differs')

with tempfile.TemporaryDirectory(prefix='open-etf-composition-index-') as temporary:
    index_env = {**os.environ, 'GIT_INDEX_FILE': str(Path(temporary) / 'index')}
    git('read-tree', MAIN, env=index_env)
    for pin in INITIAL:
        delta = git('diff', '--binary', MAIN, pin)
        git('apply', '--cached', '--3way', '-', data=delta, env=index_env)
    git('apply', '--cached', '--3way', '-', data=patch, env=index_env)
    final_core_delta = git('diff', '--binary', INITIAL[1], RECOVERY_CORE)
    git('apply', '--cached', '--3way', '-', data=final_core_delta, env=index_env)
    actual_tree = git('write-tree', env=index_env).decode().strip()
    if actual_tree != TREE:
        raise SystemExit('Qualified source tree differs: ' + actual_tree)

# Recreate the original local commit object exactly; do not move any ref.
# These are the original coordinator's metadata, retained as evidence bytes.
commit_bytes = (
    'tree ' + TREE + '\nparent ' + MAIN + '\n'
    'author Codex <codex@openai.com> 1796255916 +0800\n'
    'committer Codex <codex@openai.com> 1796255916 +0800\n\n'
    'Local-only fixed five-candidate and fallback composition on stable v1.0.18\n'
).encode()
actual_commit = git('hash-object', '-t', 'commit', '--stdin', data=commit_bytes).decode().strip()
if actual_commit != COMMIT:
    raise SystemExit('Qualified local commit metadata differs: ' + actual_commit)
git('hash-object', '-w', '-t', 'commit', '--stdin', data=commit_bytes)
if destination:
    git('worktree', 'add', '--detach', str(destination), COMMIT)
print(json.dumps({'sourceCommit': COMMIT, 'sourceTree': TREE, 'patchSha256': PATCH_SHA256,
                  'worktree': str(destination) if destination else None,
                  'refUpdates': 0, 'remoteMutations': 0}, indent=2))
