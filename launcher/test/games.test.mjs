// End-to-end test of the launcher's game library with a real Godot engine (this machine's
// build): a Godot project served as a zip in two parts, and the same game exported as a .pck.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { Library, pckVersion, projectInfo, godotUrl } = require("../src/games.js");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "kl-test-"));
const root = path.join(work, "data");
const proj = path.join(work, "proj");
fs.mkdirSync(proj, { recursive: true });

// A tiny Godot 4.3 project: writes a marker file (path from its command line) and quits.
fs.writeFileSync(
  path.join(proj, "project.godot"),
  `config_version=5

[application]
config/name="Launcher Test"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.3", "Forward Plus")
config/icon="res://icon.svg"
`,
);
fs.writeFileSync(
  path.join(proj, "main.gd"),
  `extends Node

func _ready():
	var tex = load("res://icon.svg")
	var marker = ""
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--marker="):
			marker = a.substr(9)
	var f = FileAccess.open(marker, FileAccess.WRITE)
	f.store_string("ran " + Engine.get_version_info().string + " icon=" + str(tex != null))
	f.close()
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
fs.writeFileSync(
  path.join(proj, "icon.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#7c3aed"/></svg>`,
);

// Zip it (as a creator would) and split it in two, like the site's 95 MB parts.
const zip = path.join(work, "game.zip");
execFileSync("python3", ["-c", `import shutil; shutil.make_archive(${JSON.stringify(zip.replace(/\.zip$/, ""))}, "zip", ${JSON.stringify(proj)})`]);
const bytes = fs.readFileSync(zip);
const half = Math.floor(bytes.length / 2);

const served = new Map([
  ["/game.zip.part1", bytes.subarray(0, half)],
  ["/game.zip.part2", bytes.subarray(half)],
]);
const server = createServer((req, res) => {
  const b = served.get(req.url);
  if (!b) return res.writeHead(404).end();
  res.writeHead(200, { "content-length": b.length }).end(b);
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const lib = new Library(root);
const phases = new Set();
const onProgress = (p) => phases.add(p.phase);

try {
  // 1. Project zip in two parts.
  assert.deepEqual(await projectInfo(path.join(proj, "project.godot")), { major: 4, minor: 3, patch: 0, csharp: false });
  console.log("engine url:", godotUrl({ major: 4, minor: 3, patch: 0 }, false));
  const game = {
    id: 7,
    title: "Launcher Test",
    fileUrl: `${base}/game.zip.part1`,
    fileParts: [`${base}/game.zip.part1`, `${base}/game.zip.part2`],
    fileName: "game.zip",
    fileSize: bytes.length,
  };
  const info = await lib.install(game, onProgress);
  assert.equal(info.launch.type, "project");
  assert.equal((await lib.status(7, game.fileUrl)).upToDate, true);
  assert.equal((await lib.status(7, "other")).upToDate, false, "a new upload counts as an update");

  const marker = path.join(work, "marker-project.txt");
  const t0 = Date.now();
  const child = await lib.launch(7, { onProgress, extraArgs: ["--headless", "--", `--marker=${marker}`] });
  const code = await new Promise((r) => child.once("exit", r));
  console.log(`project run: exit ${code} in ${((Date.now() - t0) / 1000).toFixed(1)} s (incl. engine download + first import)`);
  assert.ok(fs.existsSync(marker), "the Godot project ran");
  console.log("  game wrote:", fs.readFileSync(marker, "utf8"));
  assert.match(fs.readFileSync(marker, "utf8"), /icon=true/, "imported assets load");
  assert.ok(["download", "unpack", "engine", "prepare", "start"].every((p) => phases.has(p)), `phases seen: ${[...phases]}`);

  // Second launch: engine cached, no import.
  phases.clear();
  const marker2 = path.join(work, "marker-project2.txt");
  const t1 = Date.now();
  const c2 = await lib.launch(7, { onProgress, extraArgs: ["--headless", "--", `--marker=${marker2}`] });
  await new Promise((r) => c2.once("exit", r));
  console.log(`second run: ${((Date.now() - t1) / 1000).toFixed(1)} s, phases ${[...phases]}`);
  assert.ok(fs.existsSync(marker2) && !phases.has("engine") && !phases.has("prepare"));

  // 2. Export a .pck and run that.
  const godot = await lib.godot({ major: 4, minor: 3, patch: 0 }, false);
  fs.writeFileSync(
    path.join(proj, "export_presets.cfg"),
    `[preset.0]
name="Linux"
platform="Linux"
runnable=true
export_filter="all_resources"
export_path=""
`,
  );
  const pck = path.join(work, "game.pck");
  try {
    execFileSync(godot, ["--headless", "--path", proj, "--export-pack", "Linux", pck], { stdio: "pipe", timeout: 120000 });
  } catch (e) {
    // Godot may exit non-zero about missing templates even when the pack was written.
  }
  if (fs.existsSync(pck)) {
    const v = await pckVersion(pck);
    console.log("pck header version:", v);
    assert.equal(v.major, 4);
    served.set("/game.pck", fs.readFileSync(pck));
    const pckGame = { id: 8, title: "Pck Test", fileUrl: `${base}/game.pck`, fileName: "game.pck" };
    const i2 = await lib.install(pckGame);
    assert.equal(i2.launch.type, "pck");
    const marker3 = path.join(work, "marker-pck.txt");
    const c3 = await lib.launch(8, { extraArgs: ["--headless", "--", `--marker=${marker3}`] });
    await new Promise((r) => c3.once("exit", r));
    assert.ok(fs.existsSync(marker3), "the exported .pck ran");
    console.log("  pck game wrote:", fs.readFileSync(marker3, "utf8"));
  } else {
    console.log("pck export not available on this engine build: skipped");
  }

  await lib.uninstall(7);
  assert.equal((await lib.status(7)).installed, false);
  console.log("all launcher tests passed");
} finally {
  server.close();
}
