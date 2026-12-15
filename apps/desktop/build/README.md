# Desktop build resources

- `icon.svg`: the source artwork (256x256, custom design).
- `icon.png`: **not committed.** `electron-builder.yml` points at `build/icon.png`. Render it from
  `icon.svg` before packaging (for example at 256x256 or 512x512 with Inkscape or `rsvg-convert`).
  electron-builder converts the PNG to the Windows icon format during the NSIS build.

Packaging without `icon.png` fails at the icon step, so render it first.
