# Phase 2 restructuring rollback plan

This restructuring preserves the existing dirty worktree and performs only one-to-one directory moves plus path-reference updates.

## Path map

| Before | After |
| --- | --- |
| `apps/mobile` | `frontend/mobile` |
| `apps/api` | `backend/api` |
| `services/ai-worker` | `backend/services/ai-worker` |
| `services/edge-gateway` | `backend/services/edge-gateway` |
| `backend/services/ai-worker/research` | `research` |

The AI worker's active `models` directory remains with the production worker. Offline datasets, candidates, imports, and experiments move to the root `research` directory.

## Rollback procedure

1. Stop local API, Expo, AI-worker, edge-gateway, and Docker Compose processes.
2. Reverse the path map from bottom to top, using filesystem moves rather than copies.
3. Revert only path changes introduced by Phase 2 in root workspace files, lockfiles, Docker Compose, ignore rules, training utilities, and documentation.
4. Do not reset, clean, stash, or overwrite the pre-existing uncommitted source changes.
5. Confirm that the original directories exist, the Phase 2 destinations do not, and run the same reference and configuration checks recorded in the Phase 2 report.

Git commands must use an explicit work tree if the local shell reports that the repository is not a worktree:

```powershell
git --git-dir="$PWD\.git" --work-tree="$PWD" status --short
```

