// Puts the Keystone icon and version info into the packed Windows .exe (normally done with
// Wine/rcedit; resedit does it in plain JavaScript, so this works on any OS).
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const ResEdit = require("resedit");
const PE = require("pe-library");

const root = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const exePath = path.join(root, "dist", "win-unpacked", "Keystone Launcher.exe");
const icoPath = path.join(root, "build", "icon.ico");

const exe = PE.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = PE.NtExecutableResource.from(exe);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const groupId = groups.length ? groups[0].id : 1;
const lang = groups.length ? groups[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, ico.icons.map((i) => i.data));

const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
if (vi) {
  const [a, b, c] = pkg.version.split(".").map(Number);
  vi.setFileVersion(a, b, c, 0, 1033);
  vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      ProductName: "Keystone Launcher",
      FileDescription: "Keystone Launcher",
      CompanyName: "Keystone Arcade",
      LegalCopyright: "Keystone Arcade",
      OriginalFilename: "Keystone Launcher.exe",
      InternalName: "Keystone Launcher",
    },
  );
  vi.outputToResourceEntries(res.entries);
}
res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log("icon and version set on", path.basename(exePath));
