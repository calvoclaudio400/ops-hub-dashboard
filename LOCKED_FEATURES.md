# LOCKED FEATURES (Do Not Revert Without Explicit Approval)

Last updated: 2026-03-31 (SGT)

## Hard Rule
- Never remove, downgrade, or revert any listed feature unless user explicitly requests that exact revert.
- For every new change: run regression checks against this list before declaring done.

## Local Scraper
- Keyword/ZIP parser uses one input box with parse results panel on the right.
- Keyword filter dropdown exists and filters parse table rows.
- Select All button is toggle behavior (Select All / Unselect All).
- Apply Selected is removed.
- Parser builds keyword × ZIP combinations.

## Run Controls / Presets
- Apply Safe Browser Preset is popup-driven (not direct one-click silently).
- Popup includes user-editable fields + Reset Defaults.
- Save Settings button removed from Run Controls.

## Request / Output
- Compact labels above numeric fields.
- Save directory has dedicated small Save Dir button and persists after refresh.
- Proxy test auto-suggests thread range and auto-sets recommended default threads.

## Overview
- Tasks header uses normal wording: Active / Queued.
- Restart Gateway button removed from Tasks header.
- Human-readable task descriptions remain enabled.
- Tavily card label is "Tavily" (not "Tavily Credits Left").

## Versioning Policy
- Maintain separate versions:
  - Overview UI version
  - Local Scraper UI version
- Bump version on every change and report in user update.
