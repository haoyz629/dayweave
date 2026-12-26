import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const targetIdx = args.indexOf("--target");
const target = targetIdx >= 0 ? args[targetIdx + 1] : "x86_64-apple-darwin";
const reuseApp = args.includes("--reuse-app");
const withUpdate = args.includes("--update") || Boolean(process.env.TAURI_SIGNING_PRIVATE_KEY);
const passthroughIdx = args.indexOf("--");
const cargoPassthrough = passthroughIdx >= 0 ? args.slice(passthroughIdx) : [];

const archLabel = target === "aarch64-apple-darwin" ? "aarch64" : target === "x86_64-apple-darwin" ? "x64" : target;
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const appName = "Dayweave";

const bundleDir = path.join(root, "src-tauri", "target", target, "release", "bundle");
const appPath = path.join(bundleDir, "macos", `${appName}.app`);
const dmgDir = path.join(bundleDir, "dmg");
const dmgPath = path.join(dmgDir, `${appName}_${version}_${archLabel}.dmg`);

if (!reuseApp || !existsSync(appPath)) {
  const buildArgs = [
    path.join(root, "scripts", "run-cargo-cli.mjs"),
    "tauri",
    "build",
    "--target",
    target,
    "--bundles",
    "app",
    ...(withUpdate ? ["--config", path.join(root, "src-tauri", "tauri.update.conf.json")] : []),
    ...cargoPassthrough,
  ];
  const res = spawnSync(process.execPath, buildArgs, { cwd: root, stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

if (!existsSync(appPath)) {
  console.error(`未找到编译产物：${appPath}`);
  process.exit(1);
}

mkdirSync(dmgDir, { recursive: true });
const staging = mkdtempSync(path.join(tmpdir(), "dayweave-dmg-"));
try {
  // Use ditto to preserve macOS bundle symlinks, permissions, and extended attributes.
  execFileSync("/usr/bin/ditto", [appPath, path.join(staging, `${appName}.app`)], { stdio: "inherit" });
  symlinkSync("/Applications", path.join(staging, "Applications"));
  if (existsSync(dmgPath)) {
    rmSync(dmgPath, { force: true });
  }
  execFileSync(
    "/usr/bin/hdiutil",
    [
      "create",
      "-volname",
      appName,
      "-srcfolder",
      staging,
      "-ov",
      "-format",
      "UDZO",
      "-imagekey",
      "zlib-level=9",
      dmgPath,
    ],
    { stdio: "inherit" },
  );
  console.log(`\n✅ DMG 打包完成：${dmgPath}`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
