# Application backlog — prioritized proposal, 2026-12-09
Completed transition infrastructure and non-deployment validation; Phase 4 76/76.
1. P0 — V1.3.1 Phase 5C release-readiness and Android acceptance: verify existing test deployment identity, prepare disposable-data acceptance checklist, verify world setup/progress, backup/restore, hardware Back, offline and installed update behavior. No deployment without approval. Fixes require scoped approval; distinguish browser automation from device evidence.
2. P0 — Production migration design and isolated verification: production-specific namespace, worker/manifest scope, historical V1.2.1 and V1.3 sources, explicit progress assignment, backup/recovery, idempotence and rollback compatibility. Production release separately authorized.
3. P1 — Historical backup variants: obtain sanitized evidence for retired catalog keys and orphaned references; preserve rejection of unsupported inputs until verified.
4. P2 — External finder URL parameters: validate provider support and explicit user-controlled sharing; retain copy-only behavior unless approved.
Deferred/unapproved: player-specific progress, modularization, synchronization. No issues or PRs found on 2026-12-09; original roadmap beyond application Phase 5C not recovered. Priorities are recommendations, not recovered owner approvals.
