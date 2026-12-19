// Runs the real launcher app (Electron) against a local test page: the page asks it to play a
// Godot project, the splash shows while it downloads (slowly, on purpose), and the game runs.
// Run with a display, e.g.:  xvfb-run -a node test/app.test.mjs
import { createRequire } from "node:module";
// Playwright comes from the machine (NODE_PATH), not from this package.
const { _electron: electron } = createRequire(import.meta.url)("playwright");
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const here = path.dirname(new URL(import.meta.url).pathname);
const appDir = path.join(here, "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "kl-app-"));
const shots = process.env.SHOTS || work;

// Godot project that writes a file into its user:// folder and quits.
const proj = path.join(work, "proj");
fs.mkdirSync(proj);
fs.writeFileSync(
  path.join(proj, "project.godot"),
  `config_version=5

[application]
config/name="Splash Test"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.3", "GL Compatibility")

[rendering]
renderer/rendering_method="gl_compatibility"
`,
);
fs.writeFileSync(
  path.join(proj, "main.gd"),
  `extends Node

func _ready():
	var f = FileAccess.open("user://ran.txt", FileAccess.WRITE)
	f.store_string("ran " + Engine.get_version_info().string)
	f.close()
	await get_tree().create_timer(1.0).timeout
	get_tree().quit()
`,
);
fs.writeFileSync(
  path.join(proj, "main.tscn"),
  `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://main.gd" id="1"]

[node name="Main" type="Node"]
script = ExtResource("1")
`,
);
// Padding so the download takes a few seconds and the splash shows progress.
fs.writeFileSync(path.join(proj, "padding.bin"), process.env.FAST ? Buffer.alloc(3_000_000, 7) : (await import("node:crypto")).randomBytes(3_000_000));
const zipBase = path.join(work, "game");
execFileSync("python3", ["-c", `import shutil; shutil.make_archive(${JSON.stringify(zipBase)}, "zip", ${JSON.stringify(proj)})`]);
const zip = fs.readFileSync(`${zipBase}.zip`);
const cover = fs.readFileSync(path.join(appDir, "build", "icon.png"));

const page = `<!doctype html><title>Test site</title><body style="background:#111;color:#eee">
<p id="has"></p><script>document.getElementById("has").textContent = "launcher: " + typeof window.keystoneLauncher;</script>`;

const server = createServer(async (req, res) => {
  if (req.url.split("?")[0] === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page);
  if (req.url === "/cover.png") return res.writeHead(200, { "content-type": "image/png" }).end(cover);
  if (req.url === "/game.zip") {
    res.writeHead(200, { "content-length": zip.length, "content-type": "application/zip" });
    for (let i = 0; i < zip.length; i += 64 * 1024) {
      res.write(zip.subarray(i, i + 64 * 1024));
      await new Promise((r) => setTimeout(r, 60));
    }
    return res.end();
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const site = `http://127.0.0.1:${server.address().port}/`;
const home = path.join(work, "home");
// This test machine reaches the internet through a proxy Electron doesn't trust, so the Godot
// engine is fetched ahead of time with Node into the launcher's data folder.
const { Library } = createRequire(import.meta.url)("../src/games.js");
await new Library(path.join(work, "userdata")).godot({ major: 4, minor: 3, patch: 0 }, false);
fs.mkdirSync(home);

const app = await electron.launch({
  executablePath: createRequire(import.meta.url)("electron"),
  args: [appDir, `--user-data-dir=${path.join(work, "userdata")}`, "--no-sandbox"],
  env: { ...process.env, KEYSTONE_SITE: site, HOME: home, XDG_DATA_HOME: path.join(home, ".local/share") },
});
app.process().stderr.on("data", (d) => process.env.DEBUG && process.stderr.write("[electron] " + d));
app.process().stdout.on("data", (d) => process.env.DEBUG && process.stderr.write("[electron] " + d));
app.process().on("exit", (c, sig) => process.env.DEBUG && console.log("electron exited", c, sig));
try {
  const win = await app.firstWindow();
  await win.waitForLoadState("domcontentloaded");
  assert.equal(await win.textContent("#has"), "launcher: object", "the site sees the launcher");

  const splashPromise = app.waitForEvent("window");
  const played = win.evaluate(
    (origin) =>
      window.keystoneLauncher.play({
        id: 42,
        title: "Splash Test",
        fileUrl: origin + "game.zip",
        fileName: "game.zip",
        thumbUrl: origin + "cover.png",
      }),
    site,
  );
  const splash = await splashPromise;
  await splash.waitForLoadState("domcontentloaded");
  await splash.waitForTimeout(1500);
  await splash.screenshot({ path: path.join(shots, "splash-downloading.png") });
  const midText = await splash.textContent("#text");
  console.log("splash says:", midText, await splash.textContent("#pct"));
  assert.match(midText, /Downloading|Installing|engine|Preparing|Starting/i);

  const result = await played;
  assert.deepEqual(result, { ok: true });
  const marker = path.join(home, ".local/share/godot/app_userdata/Splash Test/ran.txt");
  for (let i = 0; i < 40 && !fs.existsSync(marker); i++) await new Promise((r) => setTimeout(r, 250));
  assert.ok(fs.existsSync(marker), "the game ran");
  console.log("game wrote:", fs.readFileSync(marker, "utf8"));
  const status = await win.evaluate((origin) => window.keystoneLauncher.status(42, origin + "game.zip"), site);
  console.log("status:", status);
  assert.equal(status.installed && status.upToDate, true);
  console.log("launcher app test passed; screenshot in", shots);
} finally {
  await app.close();
  server.close();
}
