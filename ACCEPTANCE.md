# Android acceptance — V1.3.1 Phase 5C
Candidate source: 3f4477d415232413c5ca526f19794c27e58b3539, shell 1.3.1-3. Pages run 46498696844 succeeded; live bytes not independently retrieved. Open https://fideo-byte.github.io/turtle-club-bedrock-test/ in Android Chrome. Confirm header v1.3.1 and exact test URL. Record device, Android/Chrome version, installed vs browser and results. Never clear storage, uninstall or use production data. Export existing test backup externally first; if unavailable stop before edits. Use disposable named worlds.
1. Launch online; verify four cards and Settings; install only if desired and distinguish test from production by URL.
2. My World > Library/God Gear: use a new disposable world; save one progress item in each, switch to another disposable world, confirm independent progress; return and confirm retained.
3. Fresh placeholder setup (only in separate clean browser profile if available): browse catalogs, verify tracking blocked until profile confirmation. Do not reset existing profile.
4. Navigation: compare in-app Back and Android system Back from a card, nested screen and modal with unsaved draft. Expected: return one level, do not silently discard draft; at home OS exit is acceptable. Record exact sequence if different.
5. Export test backup externally; reopen and verify progress. Restore only in disposable profile after confirmation; verify restored data and undo. Skip if safe isolation unavailable.
6. With app loaded and offline setup ready, close/reopen in airplane mode; verify cards and progress; reconnect. Never clear cache.
7. If update banner appears, choose Later, verify saved data; only test Update now after backup and closing other test windows. If no update available mark not tested, not failed. Do not manufacture a deployment.
8. Existing unnamed-world and historical migration device checks only if safe representative data/profile available. Never import personal production backup into test without explicit consent.
Report PASS/FAIL/NOT TESTED per step, exact symptoms, screenshots if useful (redact seed/coordinates). Stop on data loss or wrong environment. No production changes.
## Source review finding
Navigation uses historyStack and popstate but no pushState/replaceState. Potential Android system Back mismatch; reproduce before changing behavior. Existing automated navigation tests do not establish real-device system Back. No confirmed regression requiring code changes yet.

## Owner result A
Online launch, version, dashboard and in-app Back passed. System Back from My World exited; Library/Gear not tested. Candidate fix requires CI and separately authorized test deployment before Android retest.
