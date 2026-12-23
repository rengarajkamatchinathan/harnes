# Genie brand: "Chevron Trine"

Three code chevrons pinwheeling around one centre. It carries the forward motion of a slash command without being a literal glyph, and its three-fold symmetry means a 120° turn reads as a full turn, which the thinking state uses. Pure stroked geometry (stroke 10 of 120, 13 below 28 px), so it stays sharp at any size. Stroke is the violet → cyan brand gradient (`#7c3aed` → `#06b6d4` on light, `#8b5cf6` → `#06b6d4` on dark tiles and backgrounds), matching `--brand-from`/`--brand-to`; app-icon tile violet-black `#15121f`, corner radius 28 of 120.

- `genie-mark*.svg`: the mark (`-mono` uses `currentColor`). `-idle` pulses softly; `-thinking` tick-rotates in 8 steps like a terminal spinner. Both are CSS-animated and honour reduced motion.
- `genie-app-icon.svg`: full-bleed app icon (Windows/Linux). `genie-app-icon-macos.svg`: squircle tile inset to the macOS icon grid, mark at 72%.
- `genie-favicon.svg`: tile with thicker strokes for 32 px and below.
- In the app the mark is `src/ui/GenieMark.tsx`; its colour is `--genie-accent` in `src/app.css`.

Regenerating `src-tauri/icons/` (the CLI writes extra platform files; keep only the five in `tauri.conf.json`):

```sh
bun tauri icon brand/genie-app-icon.svg -o /tmp/genie-icons        # 32x32.png, 128x128.png, icon.png, icon.ico
bun tauri icon brand/genie-app-icon-macos.svg -o /tmp/genie-icons-mac  # icon.icns
```
