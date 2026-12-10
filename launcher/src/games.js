/**
 * Installs and runs Keystone Arcade games on this computer. No Electron in here, so it can be
 * tested with plain Node.
 *
 * A game can be:
 *   - a PC build: a .exe (or a .zip with one), run as is;
 *   - a Godot game exported as a .pck (or a .zip with one), run with the matching Godot engine;
 *   - a Godot project: a .zip with project.godot inside, run straight from source with the
 *     matching Godot engine. The player never needs Godot installed: the launcher downloads the
 *     official engine build once per version and keeps it.
 *
 * Layout on disk (under the launcher's data folder):
 *   games/<id>/files/...        the game
 *   games/<id>/install.json     what's installed (its fileUrl is the version)
 *   engines/godot-<ver>[-mono]/ Godot engine builds
 */
"use strict";
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { Readable, Transform } = require("node:stream");
const extractZip = require("extract-zip");

const PLATFORM = process.platform; // win32 | linux | darwin

/** Downloads one URL to a file, reporting bytes as they arrive. */
async function downloadTo(fetchFn, url, dest, onBytes, signal) {
  const res = await fetchFn(url, { signal });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${path.basename(new URL(url).pathname)}`);
  const total = Number(res.headers.get("content-length")) || 0;
  let got = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      got += chunk.length;
      onBytes?.(chunk.length, got, total);
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(dest, { flags: "a" }));
  return got;
}

async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

async function walk(dir, depth = 0, out = []) {
  if (depth > 5) return out;
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === ".godot" || e.name === ".import" || e.name === "__MACOSX") continue;
      await walk(p, depth + 1, out);
    } else out.push(p);
  }
  return out;
}

// ---- Godot versions ------------------------------------------------------------------------

/** Reads the engine version a .pck was exported with (its header: "GDPC", format, major, minor, patch). */
async function pckVersion(file) {
  const fh = await fsp.open(file, "r");
  try {
    const buf = Buffer.alloc(20);
    await fh.read(buf, 0, 20, 0);
    if (buf.toString("latin1", 0, 4) !== "GDPC") return null;
    const major = buf.readUInt32LE(8);
    const minor = buf.readUInt32LE(12);
    const patch = buf.readUInt32LE(16);
    if (major < 3 || major > 9) return null;
    return { major, minor, patch };
  } finally {
    await fh.close();
  }
}

/** Reads the engine version and C# use from project.godot. */
async function projectInfo(file) {
  const text = await fsp.readFile(file, "utf8");
  const cfg = /config_version\s*=\s*(\d+)/.exec(text);
  const features = /config\/features\s*=\s*PackedStringArray\(([^)]*)\)/.exec(text);
  const list = features ? [...features[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]) : [];
  const ver = list.find((f) => /^\d+\.\d+$/.test(f));
  const dir = path.dirname(file);
  const csharp = list.includes("C#") || (await fsp.readdir(dir)).some((n) => /\.csproj$/i.test(n));
  if (ver) {
    const [major, minor] = ver.split(".").map(Number);
    return { major, minor, patch: 0, csharp };
  }
  // Godot 3 projects have config_version=4 and no version feature.
  if (cfg && Number(cfg[1]) <= 4) return { major: 3, minor: 6, patch: 0, csharp };
  return { major: 4, minor: 3, patch: 0, csharp };
}

const versionName = (v) => (v.patch ? `${v.major}.${v.minor}.${v.patch}` : `${v.major}.${v.minor}`);

/** Official Godot build for this computer (the editor build, which can also just run games). */
function godotAsset(v, mono) {
  const n = `Godot_v${versionName(v)}-stable`;
  if (PLATFORM === "win32") return mono ? `${n}_mono_win64.zip` : `${n}_win64.exe.zip`;
  if (PLATFORM === "darwin") return mono ? `${n}_mono_macos.universal.zip` : `${n}_macos.universal.zip`;
  if (v.major === 3) return mono ? `${n}_mono_x11_64.zip` : `${n}_x11.64.zip`;
  return mono ? `${n}_mono_linux_x86_64.zip` : `${n}_linux.x86_64.zip`;
}

const godotUrl = (v, mono) =>
  `https://github.com/godotengine/godot-builds/releases/download/${versionName(v)}-stable/${godotAsset(v, mono)}`;

// ---- what to run ---------------------------------------------------------------------------

/**
 * Looks at an installed game and decides how to start it:
 *   { type: "native", exe } | { type: "pck", pck, version } | { type: "project", dir, version }
 */
async function detectLaunch(filesDir) {
  const files = await walk(filesDir);
  const base = (f) => path.basename(f).toLowerCase();

  if (PLATFORM === "win32") {
    const exes = files.filter((f) => /\.exe$/i.test(f) && !/(console|unins|setup|crash|redist|vc_?redist|dxsetup|uninstall)/i.test(base(f)));
    if (exes.length) {
      // A Godot export: the .exe next to a .pck with the same name; otherwise the biggest .exe.
      const paired = exes.find((e) => files.includes(e.replace(/\.exe$/i, ".pck")));
      if (paired) return { type: "native", exe: paired };
      const sizes = await Promise.all(exes.map(async (e) => [(await fsp.stat(e)).size, e]));
      sizes.sort((a, b) => b[0] - a[0]);
      return { type: "native", exe: sizes[0][1] };
    }
  } else {
    // Linux/macOS builds (used for testing): an executable .x86_64 / .arm64 / .sh file.
    const bins = files.filter((f) => /\.(x86_64|arm64|sh)$/i.test(f));
    if (bins.length) return { type: "native", exe: bins[0] };
  }

  const project = files.filter((f) => base(f) === "project.godot").sort((a, b) => a.length - b.length)[0];
  const pck = files.find((f) => /\.pck$/i.test(f));
  if (pck && !project) {
    const version = await pckVersion(pck);
    if (!version) throw new Error("This .pck file isn't a Godot game pack the launcher can read.");
    return { type: "pck", pck, version, mono: files.some((f) => /\.dll$/i.test(f)) };
  }
  if (project) {
    const info = await projectInfo(project);
    if (info.csharp) throw new Error("This Godot project uses C#, which can't run from source. Ask the creator to upload a Windows export.");
    return { type: "project", dir: path.dirname(project), version: info, mono: false };
  }
  throw new Error(
    PLATFORM === "win32"
      ? "Nothing to run: this game has no Windows .exe, Godot .pck or Godot project."
      : "Nothing to run on this computer: the game has no build for it.",
  );
}

// ---- the library ---------------------------------------------------------------------------

class Library {
  /**
   * @param {string} root   data folder (e.g. %APPDATA%/Keystone Launcher)
   * @param {typeof fetch} fetchFn
   */
  constructor(root, fetchFn = globalThis.fetch) {
    this.root = root;
    this.fetch = fetchFn;
    this.running = new Map(); // game id -> child process
  }

  gameDir(id) {
    return path.join(this.root, "games", String(Number(id)));
  }

  async info(id) {
    try {
      return JSON.parse(await fsp.readFile(path.join(this.gameDir(id), "install.json"), "utf8"));
    } catch {
      return null;
    }
  }

  /** Installed? Up to date with the version on the site (its file address)? */
  async status(id, fileUrl) {
    const info = await this.info(id);
    return {
      installed: !!info,
      upToDate: !!info && (!fileUrl || info.fileUrl === fileUrl),
      running: this.running.has(Number(id)),
      installedAt: info?.installedAt ?? null,
      bytes: info?.bytes ?? 0,
    };
  }

  async list() {
    const dir = path.join(this.root, "games");
    if (!(await exists(dir))) return [];
    const out = [];
    for (const name of await fsp.readdir(dir)) {
      const info = await this.info(name);
      if (info) out.push(info);
    }
    return out;
  }

  /**
   * Downloads (all parts of) the game and unpacks it.
   * onProgress({ phase: "download" | "unpack", progress: 0..1 })
   */
  async install(game, onProgress, signal) {
    const dir = this.gameDir(game.id);
    const tmp = path.join(this.root, "downloads", `${Number(game.id)}-${Date.now()}`);
    await fsp.mkdir(path.dirname(tmp), { recursive: true });
    const urls = game.fileParts?.length ? game.fileParts : [game.fileUrl];
    const total = Number(game.fileSize) || 0;
    let done = 0;
    try {
      for (const url of urls) {
        await downloadTo(this.fetch, url, tmp, (n, _got, partTotal) => {
          done += n;
          const denom = total || partTotal * urls.length || 0;
          onProgress?.({ phase: "download", progress: denom ? Math.min(1, done / denom) : 0 });
        }, signal);
      }
      onProgress?.({ phase: "unpack", progress: 0 });
      const staging = `${dir}.new`;
      await fsp.rm(staging, { recursive: true, force: true });
      const files = path.join(staging, "files");
      await fsp.mkdir(files, { recursive: true });
      const name = game.fileName || path.basename(new URL(urls[0]).pathname);
      if (/\.zip$/i.test(name)) {
        let n = 0;
        await extractZip(tmp, {
          dir: files,
          onEntry: () => {
            if (++n % 25 === 0) onProgress?.({ phase: "unpack", progress: 0.5 });
          },
        });
      } else {
        await fsp.copyFile(tmp, path.join(files, path.basename(name)));
      }
      // Keep saves/imports from an older version's folder only if the game writes into it (Godot
      // keeps saves in user://, outside this folder, so a clean swap is safe).
      const launch = await detectLaunch(files);
      const info = {
        id: Number(game.id),
        title: String(game.title ?? "Game"),
        thumbUrl: game.thumbUrl ?? null,
        fileUrl: game.fileUrl,
        fileName: name,
        bytes: done,
        installedAt: new Date().toISOString(),
        launch: { ...launch, exe: launch.exe && path.relative(files, launch.exe), pck: launch.pck && path.relative(files, launch.pck), dir: launch.dir && path.relative(files, launch.dir) },
        imported: false,
      };
      await fsp.writeFile(path.join(staging, "install.json"), JSON.stringify(info, null, 2));
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rename(staging, dir);
      onProgress?.({ phase: "unpack", progress: 1 });
      return info;
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  }

  async uninstall(id) {
    if (this.running.has(Number(id))) throw new Error("Close the game first.");
    await fsp.rm(this.gameDir(id), { recursive: true, force: true });
  }

  /** The Godot engine for a version, downloaded once and kept. Returns the executable's path. */
  async godot(version, mono, onProgress, signal) {
    const dir = path.join(this.root, "engines", `godot-${versionName(version)}${mono ? "-mono" : ""}`);
    const find = async () => {
      if (!(await exists(dir))) return null;
      const files = await walk(dir);
      const pick =
        PLATFORM === "win32"
          ? files.find((f) => /godot.*\.exe$/i.test(path.basename(f)) && !/console/i.test(f))
          : PLATFORM === "darwin"
            ? files.find((f) => /Contents\/MacOS\/Godot$/i.test(f))
            : files.find((f) => /godot[^/]*\.(x86_64|64)$/i.test(path.basename(f)));
      return pick ?? null;
    };
    const have = await find();
    if (have) return have;

    const url = godotUrl(version, mono);
    const tmp = `${dir}.zip.part`;
    await fsp.mkdir(path.dirname(dir), { recursive: true });
    await fsp.rm(tmp, { force: true });
    try {
      await downloadTo(this.fetch, url, tmp, (_n, got, total) => onProgress?.({ phase: "engine", progress: total ? got / total : 0 }), signal);
    } catch (e) {
      throw new Error(`Couldn't get Godot ${versionName(version)}${mono ? " (C#)" : ""}: ${e.message}`);
    }
    await extractZip(tmp, { dir: dir });
    await fsp.rm(tmp, { force: true });
    const exe = await find();
    if (!exe) throw new Error(`The Godot ${versionName(version)} download didn't contain an engine for this computer.`);
    if (PLATFORM !== "win32") await fsp.chmod(exe, 0o755);
    return exe;
  }

  /**
   * Starts an installed game. Resolves with the child process once it has started.
   * extraArgs are passed to Godot (tests use --headless).
   */
  async launch(id, { onProgress, signal, extraArgs = [] } = {}) {
    const info = await this.info(id);
    if (!info) throw new Error("The game isn't installed.");
    if (this.running.has(info.id)) throw new Error("This game is already running.");
    const files = path.join(this.gameDir(id), "files");
    const l = info.launch;
    let cmd;
    let args;
    let cwd;
    if (l.type === "native") {
      cmd = path.join(files, l.exe);
      args = [];
      cwd = path.dirname(cmd);
      if (PLATFORM !== "win32") await fsp.chmod(cmd, 0o755);
    } else {
      const godot = await this.godot(l.version, !!l.mono, onProgress, signal);
      if (l.type === "pck") {
        const pck = path.join(files, l.pck);
        cmd = godot;
        args = ["--main-pack", pck, ...extraArgs];
        cwd = path.dirname(pck);
      } else {
        const dir = path.join(files, l.dir);
        if (!info.imported) {
          // First run of a project from source: let Godot import its assets once.
          onProgress?.({ phase: "prepare", progress: 0 });
          const importArgs =
            l.version.major >= 4 && (l.version.major > 4 || l.version.minor >= 2)
              ? ["--headless", "--path", dir, "--import"]
              : l.version.major >= 4
                ? ["--headless", "--path", dir, "--editor", "--quit"]
                : ["--no-window", "--path", dir, "--editor", "--quit"];
          await runToEnd(godot, importArgs, dir, 10 * 60_000);
          info.imported = true;
          await fsp.writeFile(path.join(this.gameDir(id), "install.json"), JSON.stringify(info, null, 2));
        }
        cmd = godot;
        args = ["--path", dir, ...extraArgs];
        cwd = dir;
      }
    }
    onProgress?.({ phase: "start", progress: 1 });
    const child = spawn(cmd, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], windowsHide: false });
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", (e) => reject(new Error(`Couldn't start the game: ${e.message}`)));
    });
    this.running.set(info.id, child);
    child.once("exit", () => this.running.delete(info.id));
    // Keep the pipes drained so the game never blocks writing logs.
    child.stdout.resume();
    child.stderr.resume();
    return child;
  }

  stop(id) {
    const c = this.running.get(Number(id));
    if (c) c.kill();
  }
}

/** Runs a command to completion (used for Godot's one-time import). */
function runToEnd(cmd, args, cwd, timeoutMs) {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { cwd, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let err = "";
    c.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    const t = setTimeout(() => {
      c.kill();
      reject(new Error("Preparing the game took too long."));
    }, timeoutMs);
    c.once("error", (e) => {
      clearTimeout(t);
      reject(e);
    });
    c.once("exit", () => {
      clearTimeout(t);
      resolve(err);
    });
  });
}

module.exports = { Library, detectLaunch, pckVersion, projectInfo, godotUrl, godotAsset, versionName };
