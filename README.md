# Turtle Club Bedrock Companion v1.3.0

Multi-world local-first PWA. Four-card home, Library, God Gear, World Tools, Settings and backup/restore.

## Safe deployment from Android
1. On the CURRENT installed V1.2.1 app, export a fresh backup JSON and keep it safe outside the browser.
2. Download this ZIP and extract it. Upload the SIX deployment files to the ROOT of GitHub repository `fideo-byte/turtle-club-bedrock-companion` on `main`, replacing existing files, then commit.
3. Open the deployed URL in the SAME browser installation; do not clear browser data or uninstall.
4. Verify world profile, projects, tasks, librarian trades and God Gear. Export another backup after verifying.
5. On a separate browser/device with no existing local data, verify the app starts with an unnamed empty world (no personal seed).

## Data and privacy
V1.3 saves to `tc-worlds-v13`, preserving the legacy `tc-world-db-v12` key unchanged. Library (`tc-libs`) and God Gear (`tc-gear-v11`) remain device-wide for this release. There is no sync and GitHub Pages is public. The app does not automatically send seeds to external finder sites; it provides copy controls.

## Known limitations
World/player-specific Library and God Gear are deferred. External finder URLs open their standard home pages; URL parameters have not been validated. Android hardware back behavior and storage migration require real-device acceptance testing before treating this as a verified stable release.

## V1.3.1 Phase 1 regression baseline

The review checkout targets `v1.3.1-security` in `fideo-byte/turtle-club-bedrock-test`. Use a local server and a fresh browser context with synthetic data for this phase. The V1.3.0 production deployment instructions above are historical.

| Area | Baseline behavior to preserve |
| --- | --- |
| Home | Dark green theme, emerald shell, My World, Library, God Gear and World Tools cards, and the Settings gear in the header. Header Back returns through app views. |
| My World | Create, edit, archive and switch worlds. Profiles, locations, projects, phases, tasks, checklists and dependencies belong to their world. Archived entries remain stored. |
| Library and God Gear | Library acquisitions and recommended gear enchantment checkboxes persist globally across world switches. |
| World Tools | Display the active world and offer explicit seed and coordinate copy controls and fixed external finder links. |
| Backup | Export all worlds and global progress as version 3 JSON. Restore supported backups from Settings after confirmation. A version 1 import wraps its single world in the multi-world format. |
| Persistence and installation | Use existing browser storage keys, manifest, icons and service worker. Test offline, installation and update behavior in later acceptance testing. |

### Compatibility evidence

The synthetic fixtures in `tests/fixtures` use the version 1 envelope recognized by the baseline importer and the version 3 envelope emitted by the baseline exporter. They cover large string seeds and coordinates, nested records, archived references and global progress. They were constructed from source and contain no real user data.

The owner-provided `v1.2.1-historical-sanitized.json` was derived from an actual V1.2.1 export. The suite checks exact preservation of the world record, including locations and migration metadata, plus Library and God Gear progress through a version 3 export, reimport, and reload. This fixture verifies one historical shape. Other variants, including retired catalog keys and orphaned references, still need evidence. The importer preserves opaque archive and migration payloads and unknown fields within stored world data. It rejects unverified formats and values without changing saved data. Numeric seeds and coordinates are rejected because converting a parsed number to text cannot recover precision already lost in JSON parsing. Archived references are accepted if the referenced records exist.

### Running the Phase 1 checks

With Node.js, Playwright and Chromium already available, run `node --test tests/phase1.test.cjs`. Set `PHASE1_PLAYWRIGHT` to a Playwright module path if it is installed outside Node's usual module search path, and set `PHASE1_CHROMIUM` to an existing Chromium executable if needed. The tests use a loopback server, separate Chromium contexts, blocked service workers and no live site data. Android Chrome, installed PWA and offline acceptance are separate.
