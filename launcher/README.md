# Keystone Launcher

Windows app for Keystone Arcade: installs PC games from the site and runs them natively
(full GPU/CPU), like Steam. A loading splash shows from the moment Play is pressed.

What it runs (decided after download, in `src/games.js`):
- a Windows build: `.exe`, or a `.zip` containing one (a Godot export's `.exe` next to its `.pck` is preferred);
- a Godot `.pck`: started with the official Godot engine matching the version in the pack header;
- a zipped Godot project (`project.godot` inside): imported once, then run from source with the
  matching official Godot engine. Players never install Godot; engines are downloaded once per
  version from github.com/godotengine/godot-builds and kept. (C# projects need a Windows export.)

The site talks to it through `window.keystoneLauncher` (see `src/preload.js`, only exposed on
keystonearcade.com / keystone-arcade.floot.app). Game files may only come from the site.

Data folder: `%APPDATA%\keystone-launcher\` (`games\<id>\`, `engines\godot-<version>\`).

## Develop
    npm install
    npm start                      # KEYSTONE_SITE=http://localhost:5173/ to point at another site
    npm test                       # library test with a real Godot engine (downloads it)
    xvfb-run -a node test/app.test.mjs   # full app test (needs Playwright on NODE_PATH)

## Build the Windows installer (works on Linux, no Wine)
    npm run dist:win               # -> dist/KeystoneLauncher-Setup-<version>.exe
`pack:win` packs the app with electron-builder, `build/set-icon.mjs` sets the exe icon and
version, and `build/make-installer.mjs` compiles `installer/installer.nsi` with NSIS.
The installer is per-user (no admin) and is not code-signed, so Windows SmartScreen shows
"More info > Run anyway" until it is signed.
