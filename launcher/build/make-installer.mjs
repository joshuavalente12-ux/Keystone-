// Builds the Windows installer from dist/win-unpacked with NSIS's own compiler (no Wine).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const nsis = path.join(os.homedir(), ".cache", "electron-builder", "nsis", "nsis-3.0.4.1");
const makensis = process.platform === "win32" ? path.join(nsis, "Bin", "makensis.exe") : path.join(nsis, process.platform === "darwin" ? "mac" : "linux", "makensis");
if (!fs.existsSync(makensis)) throw new Error(`NSIS not found at ${nsis}: run "npx electron-builder --win nsis" once to download it.`);
fs.chmodSync(makensis, 0o755);
execFileSync(makensis, ["-V2", `-DVERSION=${pkg.version}`, "installer.nsi"], {
  cwd: path.join(root, "installer"),
  env: { ...process.env, NSISDIR: nsis },
  stdio: "inherit",
});
const out = path.join(root, "dist", `KeystoneLauncher-Setup-${pkg.version}.exe`);
console.log("installer:", out, `${(fs.statSync(out).size / 1048576).toFixed(1)} MB`);
