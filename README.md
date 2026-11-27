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

## V1.3.1 Phase 2 test data and recovery

The test app stores worlds, global Library and God Gear together in `turtle-club:bedrock-test:state:v1`. It validates the whole record before every save. A deployment-specific Web Lock serializes cooperating tabs, and each writer compares the stored record with the version it opened. If the data changed, the app keeps the editor open and asks the user to preserve the draft before reopening the app. Browsers without Web Locks can read and export data, and saving is disabled.

A new test instance opens a blank world with zero Library or God Gear progress. The blank world is saved on the first successful edit. This version has no earlier deployment-owned storage schema to migrate in place. To bring data over from V1.2.1 or V1.3.0, restore a JSON backup explicitly. Restoring the same backup again replaces the state as a unit. The app never reads, overwrites or deletes the shared keys used by earlier builds.

Settings shows **Restore previous state** and its snapshot date when available. Import and undo stage a recovery record under `turtle-club:bedrock-test:recovery:v1` before writing the replacement. Until the replacement commits, the earlier snapshot stays usable. The saved state's recovery identifier selects the new snapshot after commit, even if the browser closes before cleanup. After cleanup, one previous saved state remains. Undo follows the same process, so it can itself be undone. If startup finds unreadable saved data, the app labels the empty view as unsaved. Settings can download the original bytes, and a confirmed recovery or backup restore retains those bytes in the recovery record until a later successful replacement.

Storage keys scoped by deployment prevent accidental collisions. GitHub Pages paths on the same origin share browser storage and do not provide a browser security boundary. Web Locks protect cooperating app tabs on that origin. They cannot coordinate older builds, developer tools, or other scripts that ignore the lock. Browser eviction, profile deletion, and device failures can remove both records. A failed quota write can also prevent a restore when there is too little space for the recovery record. Keep an exported JSON backup outside browser storage.

### Future production migration

Use a separate, owner-approved production namespace. Before rollout, export a backup from the current production app. In the production build only, offer a confirmed migration when the destination is absent. Prefer the validated multi-world record and fall back to a validated single-world record only if the multi-world key is absent. Validate Library and Gear as part of the same candidate. Recheck the destination under the production lock, write once, and preserve every source key. A valid destination makes a retry a no-op. If source validation or persistence fails, retain the source and offer explicit backup restore. Until legacy writers are retired, close older production tabs before migration because they cannot participate in the new lock.

The Phase 1 test command above now also runs Phase 2 storage and recovery tests in isolated Chromium contexts.

## V1.3.1 Phase 3 offline shell and updates

The test worker registers only at `/turtle-club-bedrock-test/`. It prepares an offline shell from the HTML, manifest, and two existing PNG icons. It serves the shell for navigation to the app root or `index.html` and leaves requests for other paths, backups, unknown assets, and external sites to the browser. It does not cache runtime requests. World Tools remains available offline, and its external finder links require a connection.

Each shell has a cache under `tc:bedrock-test:shell:<version>-<build>`. Activation removes older caches matching that reserved format only. The worker opens its own release cache for lookups. It does not delete shared legacy caches or claim production paths. Same-origin storage is still shared. An older production worker or previously installed test worker can continue running its original behavior until replaced in its own scope. Separate origins would provide browser-enforced isolation.

An installed version serves its own cached HTML while the next worker prepares and waits. **Later** hides the notice for that release in the current tab session, and Settings can reopen it. **Update now** waits until editors are closed, saves are complete, coordinate input is cleared, and other test windows are closed. Only the requesting page reloads after the controller changes. When all controlled windows close, the browser can activate a waiting worker naturally for the next launch. Saved data and recovery records are independent of shell caches. Offline startup requires a successful first online preparation and can be lost if browser storage is evicted.

The manifest retains the existing effective install ID at `/turtle-club-bedrock-test/`, relative start URL, standalone display, and original icons. Explicit scope is the test directory. The app name and icon are shared branding, so launcher labels can look alike even though the installed identity is path-specific.

For each new shell, increment both `RELEASE` in `sw.js` and the `turtle-club-release` HTML metadata together. Serve the complete set together under the test path. An incomplete or mismatched release leaves the previous worker active. Run `node --test tests/*.test.cjs` with the Chromium setup described above. The PWA suite serves the test path on loopback, creates synthetic sibling caches and releases, and compares dashboard screenshots to the approved baseline. Android Chrome and installed-PWA acceptance require real-device testing.
