---
name: capture-screenshots
description: Generate deterministic 2000x1250 Raycast Store screenshots in metadata/ using an isolated opentodo-demo copy and local mock OpenTodo server. Use when preparing or refreshing Store screenshots after UI changes.
---

# Capture Raycast Store Screenshots

Regenerates reproducible `2000×1250px` PNG screenshots in `metadata/` without touching the user's real `opentodo` preferences, cache, or personal OpenTodo data.

## Prerequisites

- macOS with `Raycast.app` running, `python3` with Pillow (`PIL`), and Screen Recording permission granted to the terminal host running `screencapture`.
- If Screen Recording is not granted, run with `--interactive` and use Raycast's built-in **Take Screenshot** (`⌘⇧S`).

## Procedure

1. Run the automated capture pipeline from the repo root:
   ```bash
   npm run screenshots
   ```
   This starts `scripts/demo-server.mjs` (`http://127.0.0.1:18787`), registers an isolated temporary `opentodo-demo` copy with pre-filled demo preferences, opens each target command via `raycast://`, captures the Raycast window, frames each onto a `2000×1250px` canvas in `metadata/`, and deletes `opentodo-demo` when done.
   - Pass `--delay 2500` if any view needs extra render time.
   - Pass `--interactive` to keep `opentodo-demo` + mock server alive for manual `⌘⇧S` captures.

2. Verify dimensions and file list:
   ```bash
   sips -g pixelWidth -g pixelHeight metadata/*.png
   ```
   Every image must report `pixelWidth: 2000` and `pixelHeight: 1250` (at most 6 files for the Raycast Store).

3. Visually inspect every generated image in `metadata/` using `read_file`:
   - Confirm zero loading spinners, zero error states, zero empty preference prompts, and zero personal data (must show only demo data: *Personal* / *Work* / *Family* workspaces, *Home Studio*, *Morning Run*, etc.).
   - Confirm `~/.config/raycast/extensions/opentodo-demo` was removed so no duplicate demo extension remains in Raycast.

## Customizing Demo Data

Edit `scripts/demo-server.mjs` (all dates are generated relative to `today`) or adjust the `SHOTS` list in `scripts/capture-screenshots.mjs` (max 6 screenshots for Raycast Store).
