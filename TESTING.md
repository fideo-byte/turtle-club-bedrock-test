# Testing
Existing suites tests/phase1.test.cjs and tests/pwa.test.cjs; run node --test tests/*.test.cjs with full Git history and original icons. CI: Ubuntu 24.04, Node 22, Playwright 1.51.1, install chromium with dependencies, set PHASE1_CHROMIUM to require('playwright').chromium.executablePath(). Use synthetic fixtures and isolated contexts. Never skip or weaken tests to pass.
## Verified evidence
Run 48325807507: dependency installation failed on Ubuntu 26.04. Run 48326052030: 75/76, Page.getAppId undefined with default headless executable. Run 48326445592 at 23a6d593a005fe0f875f35f076f9af20cfa997f8: 76 passed, 0 failed, skipped or cancelled. Full Chromium resolved identity check. https://github.com/fideo-byte/turtle-club-bedrock-test/actions/runs/48326445592
Phase 4 run 48332391111 at d09a473a6d0ba92e8f6869427a523d9cf2ccda80: 76 passed, 0 failed, skipped or cancelled; verified job logs 148404121927. https://github.com/fideo-byte/turtle-club-bedrock-test/actions/runs/48332391111
## Acceptance
For each candidate record exact commit, CI run and counts, diff scope, device/browser/version, expected vs actual and owner decision. Require green CI on candidate. Android: verify installed launch, four-card navigation, hardware Back, fresh world confirmation, existing unnamed world progress, independent world progress, backup/restore, offline startup, update Later/Update now, draft preservation. Use disposable test data and external backup; never clear production storage. Real-device results pending. See RELEASE.md.

Stabilization baseline: run 48338160460 at e16f2a2982ca8ec01d906d50525c122c253f00bf, job 148424853345, 76 passed, zero failed/skipped/cancelled. Android procedure: ACCEPTANCE.md.
