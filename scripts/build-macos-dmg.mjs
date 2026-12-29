import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildUpdateManifest,
  loadDefaultProjectUpdateConfig,
  verifyMinisignSignature,
} from "./generate-update-manifest.mjs";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const APP_NAME = "Dayweave";
const DEFAULT_LOCAL_KEY_PATH = path.join(homedir(), ".dayweave-signing", "dayweave.key");
const ALL_MAC_TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin"];

export function archLabelForTarget(target) {
  if (target === "aarch64-apple-darwin") return "aarch64";
  if (target === "x86_64-apple-darwin") return "x64";
  return target;
}

export function expandHomePath(rawPath, home = homedir()) {
  if (!rawPath) return rawPath;
  if (rawPath === "~") return home;
  if (rawPath.startsWith("~/")) return path.join(home, rawPath.slice(2));
  return rawPath;
}

export function updaterArtifactPaths(bundleDir, version, target, appName = APP_NAME) {
  const macosDir = path.join(bundleDir, "macos");
  const archLabel = archLabelForTarget(target);
  const rawTarball = path.join(macosDir, `${appName}.app.tar.gz`);
  const rawSig = `${rawTarball}.sig`;
  const tarball = path.join(macosDir, `${appName}_${version}_${archLabel}.app.tar.gz`);
  const sig = `${tarball}.sig`;
  return { macosDir, archLabel, rawTarball, rawSig, tarball, sig };
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function promptPasswordHidden(promptText) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    if (!stdin.isTTY) {
      reject(new Error("当前终端非交互模式，请通过 TAURI_SIGNING_PRIVATE_KEY_PASSWORD 环境变量传入私钥密码"));
      return;
    }

    let value = "";
    stdout.write(promptText);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    const cleanup = () => {
      stdin.removeListener("data", onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };

    const onData = (chunk) => {
      const str = chunk.toString("utf8");
      for (const ch of str) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          cleanup();
          stdout.write("\n");
          reject(new Error("已取消输入私钥密码"));
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };

    stdin.on("data", onData);
  });
}

function resolveSigningPrivateKey(explicitKeyPath) {
  if (explicitKeyPath) {
    const resolved = path.resolve(expandHomePath(explicitKeyPath));
    if (!existsSync(resolved)) {
      throw new Error(`找不到 --key 指定的私钥文件：${resolved}`);
    }
    return { content: readFileSync(resolved, "utf8").trim(), source: resolved };
  }

  const envKeyPath = process.env.TAURI_SIGNING_PRIVATE_KEY_PATH?.trim();
  if (envKeyPath) {
    const resolved = path.resolve(expandHomePath(envKeyPath));
    if (!existsSync(resolved)) {
      throw new Error(`找不到 TAURI_SIGNING_PRIVATE_KEY_PATH 指定的私钥文件：${resolved}`);
    }
    return { content: readFileSync(resolved, "utf8").trim(), source: resolved };
  }

  const envKey = process.env.TAURI_SIGNING_PRIVATE_KEY?.trim();
  if (envKey) {
    const expanded = expandHomePath(envKey);
    if (!envKey.includes("\n") && existsSync(expanded)) {
      const resolved = path.resolve(expanded);
      return { content: readFileSync(resolved, "utf8").trim(), source: resolved };
    }
    return { content: envKey, source: "TAURI_SIGNING_PRIVATE_KEY" };
  }

  if (existsSync(DEFAULT_LOCAL_KEY_PATH)) {
    console.log(`🔑 已自动发现本机签名私钥：${DEFAULT_LOCAL_KEY_PATH}`);
    return {
      content: readFileSync(DEFAULT_LOCAL_KEY_PATH, "utf8").trim(),
      source: DEFAULT_LOCAL_KEY_PATH,
    };
  }

  throw new Error(
    `启用签名更新打包需要提供私钥。请设置 TAURI_SIGNING_PRIVATE_KEY / TAURI_SIGNING_PRIVATE_KEY_PATH，传入 --key <路径>，或将私钥放置于 ${DEFAULT_LOCAL_KEY_PATH}`,
  );
}

function tryPreflightSign({ keyContent, password, version, pubkey }) {
  const dir = mkdtempSync(path.join(tmpdir(), "dayweave-key-preflight-"));
  const probeFile = path.join(dir, "probe.bin");
  const probeBytes = Buffer.from("dayweave-preflight-check", "utf8");
  writeFileSync(probeFile, probeBytes);
  try {
    const res = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "scripts", "run-cargo-cli.mjs"),
        "tauri",
        "signer",
        "sign",
        "--app-version",
        version,
        probeFile,
      ],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          TAURI_SIGNING_PRIVATE_KEY: keyContent,
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
        },
        encoding: "utf8",
      },
    );
    if (res.status !== 0) {
      const detail = `${res.stderr ?? ""}\n${res.stdout ?? ""}`.trim();
      const needsPassword = /password|wrong password/i.test(detail);
      return { ok: false, needsPassword, detail };
    }
    const sigText = readFileSync(`${probeFile}.sig`, "utf8");
    verifyMinisignSignature({
      pubkey,
      signature: sigText,
      payloadBytes: probeBytes,
      expectedVersion: version,
    });
    return { ok: true };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function prepareSigningEnv({ explicitKeyPath, version, pubkey }) {
  const { content: keyContent, source } = resolveSigningPrivateKey(explicitKeyPath);
  const hasEnvPassword = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD !== undefined;
  let password = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "";

  let check = tryPreflightSign({ keyContent, password, version, pubkey });
  if (!check.ok && check.needsPassword && !hasEnvPassword && !process.env.CI && process.stdin.isTTY) {
    password = await promptPasswordHidden("🔐 请输入签名私钥密码（输入不回显）：");
    check = tryPreflightSign({ keyContent, password, version, pubkey });
  }

  if (!check.ok) {
    throw new Error(
      `签名私钥预检失败（来源：${source}）：${check.detail || "请检查私钥密码或与 tauri.update.conf.json 公钥是否配对"}`,
    );
  }

  console.log(`✅ 私钥与 tauri.update.conf.json 公钥匹配校验通过（来源：${source}）`);
  return {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: keyContent,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
  };
}

function buildSingleTarget({ target, version, pubkey, reuseApp, withUpdate, buildEnv, cargoPassthrough }) {
  const bundleDir = path.join(ROOT, "src-tauri", "target", target, "release", "bundle");
  const appPath = path.join(bundleDir, "macos", `${APP_NAME}.app`);
  const dmgDir = path.join(bundleDir, "dmg");
  const artifacts = updaterArtifactPaths(bundleDir, version, target, APP_NAME);
  const dmgPath = path.join(dmgDir, `${APP_NAME}_${version}_${artifacts.archLabel}.dmg`);

  console.log(`\n📦 开始构建 macOS ${artifacts.archLabel} (${target})${withUpdate ? " [含签名自动更新]" : ""}...`);

  if (!reuseApp || !existsSync(appPath)) {
    for (const stale of [artifacts.rawTarball, artifacts.rawSig, artifacts.tarball, artifacts.sig]) {
      if (existsSync(stale)) rmSync(stale, { force: true });
    }

    const buildArgs = [
      path.join(ROOT, "scripts", "run-cargo-cli.mjs"),
      "tauri",
      "build",
      "--target",
      target,
      "--bundles",
      "app",
      ...(withUpdate ? ["--config", path.join(ROOT, "src-tauri", "tauri.update.conf.json")] : []),
      ...cargoPassthrough,
    ];
    const res = spawnSync(process.execPath, buildArgs, {
      cwd: ROOT,
      env: buildEnv,
      stdio: "inherit",
    });
    if (res.status !== 0) {
      process.exit(res.status ?? 1);
    }
  }

  if (!existsSync(appPath)) {
    throw new Error(`未找到编译产物：${appPath}`);
  }

  // Verify the ad-hoc / configured bundle signature is intact before packaging DMG.
  const executable = execFileSync("/usr/bin/plutil", [
    "-extract", "CFBundleExecutable", "raw", path.join(appPath, "Contents", "Info.plist"),
  ], { encoding: "utf8" }).trim();
  const arch = execFileSync("/usr/bin/lipo", [
    "-archs", path.join(appPath, "Contents", "MacOS", executable),
  ], { encoding: "utf8" }).trim();
  const expected = target === "aarch64-apple-darwin" ? "arm64" : "x86_64";
  if (arch !== expected) throw new Error(`应用架构错误，目标 ${expected}，实际 ${arch}`);

  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], {
    stdio: "inherit",
  });

  if (withUpdate) {
    if (existsSync(artifacts.rawTarball)) {
      renameSync(artifacts.rawTarball, artifacts.tarball);
    }
    if (existsSync(artifacts.rawSig)) {
      renameSync(artifacts.rawSig, artifacts.sig);
    }
    if (!existsSync(artifacts.tarball) || !existsSync(artifacts.sig)) {
      throw new Error(
        `未找到 macOS 更新产物：${artifacts.tarball} 或 ${artifacts.sig}（请确认已使用 tauri.update.conf.json 与私钥打包）`,
      );
    }

    verifyMinisignSignature({
      pubkey,
      signature: readFileSync(artifacts.sig, "utf8"),
      payloadBytes: readFileSync(artifacts.tarball),
      expectedVersion: version,
    });
    console.log(
      `✅ 更新包已重命名并通过验签：${path.basename(artifacts.tarball)} (${formatMiB(statSync(artifacts.tarball).size)})`,
    );
  }

  mkdirSync(dmgDir, { recursive: true });
  const staging = mkdtempSync(path.join(tmpdir(), "dayweave-dmg-"));
  try {
    // Use ditto to preserve macOS bundle symlinks, permissions, extended attributes, and codesign seal.
    execFileSync("/usr/bin/ditto", [appPath, path.join(staging, `${APP_NAME}.app`)], {
      stdio: "inherit",
    });
    symlinkSync("/Applications", path.join(staging, "Applications"));
    if (existsSync(dmgPath)) {
      rmSync(dmgPath, { force: true });
    }
    // ULMO uses native LZMA compression (supported since macOS 10.15; minimumSystemVersion is 13.3).
    execFileSync(
      "/usr/bin/hdiutil",
      [
        "create",
        "-volname",
        APP_NAME,
        "-srcfolder",
        staging,
        "-ov",
        "-format",
        "ULMO",
        dmgPath,
      ],
      { stdio: "inherit" },
    );
    console.log(`✅ DMG 打包完成（ULMO/LZMA）：${dmgPath} (${formatMiB(statSync(dmgPath).size)})`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  return {
    target,
    archLabel: artifacts.archLabel,
    dmgPath,
    tarballPath: withUpdate ? artifacts.tarball : null,
    sigPath: withUpdate ? artifacts.sig : null,
  };
}

export function platformKeyForTarget(target) {
  if (target === "aarch64-apple-darwin") return "darwin-aarch64";
  if (target === "x86_64-apple-darwin") return "darwin-x86_64";
  return null;
}

export function stageVersionedReleaseDir({
  version,
  pubkey,
  results,
  releaseDir,
  withUpdate,
}) {
  mkdirSync(releaseDir, { recursive: true });

  const stagedFiles = [];
  const artifacts = {};
  for (const item of results) {
    if (item.dmgPath && existsSync(item.dmgPath)) {
      const destDmg = path.join(releaseDir, path.basename(item.dmgPath));
      copyFileSync(item.dmgPath, destDmg);
      stagedFiles.push(destDmg);
    }
    if (withUpdate && item.tarballPath && existsSync(item.tarballPath)) {
      const destTarball = path.join(releaseDir, path.basename(item.tarballPath));
      copyFileSync(item.tarballPath, destTarball);
      stagedFiles.push(destTarball);
      const platformKey = platformKeyForTarget(item.target);
      if (platformKey) {
        artifacts[platformKey] = {
          filePath: item.tarballPath,
          sigPath: item.sigPath ?? `${item.tarballPath}.sig`,
        };
      }
    }
  }

  let manifestPath = null;
  if (withUpdate && Object.keys(artifacts).length > 0) {
    manifestPath = path.join(releaseDir, "latest.json");
    let baseManifest = null;
    if (existsSync(manifestPath)) {
      const existing = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (String(existing?.version ?? "").replace(/^v/, "") === String(version).replace(/^v/, "")) {
        baseManifest = existing;
      }
    }
    const manifest = buildUpdateManifest({
      version,
      pubkey,
      baseManifest,
      artifacts,
    });
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    stagedFiles.push(manifestPath);
  }

  return { releaseDir, stagedFiles, manifestPath };
}

async function runCli() {
  const args = process.argv.slice(2);
  const passthroughIdx = args.indexOf("--");
  const scriptArgs = passthroughIdx >= 0 ? args.slice(0, passthroughIdx) : args;
  const cargoPassthrough = passthroughIdx >= 0 ? args.slice(passthroughIdx) : [];

  const getOption = (flag) => {
    const idx = scriptArgs.indexOf(flag);
    if (idx < 0) return null;
    if (idx + 1 >= scriptArgs.length) {
      throw new Error(`参数 ${flag} 缺少取值`);
    }
    return scriptArgs[idx + 1];
  };

  const targetArg =
    getOption("--target") ?? (process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin");
  const targets = targetArg === "all" ? ALL_MAC_TARGETS : [targetArg];
  const reuseApp = scriptArgs.includes("--reuse-app");
  const explicitKeyPath = getOption("--key");
  const withUpdate =
    scriptArgs.includes("--update") ||
    Boolean(explicitKeyPath) ||
    Boolean(process.env.TAURI_SIGNING_PRIVATE_KEY?.trim()) ||
    Boolean(process.env.TAURI_SIGNING_PRIVATE_KEY_PATH?.trim());

  const { version, pubkey } = loadDefaultProjectUpdateConfig(ROOT);
  const buildEnv = withUpdate
    ? await prepareSigningEnv({ explicitKeyPath, version, pubkey })
    : process.env;

  const results = [];
  for (const target of targets) {
    results.push(
      buildSingleTarget({
        target,
        version,
        pubkey,
        reuseApp,
        withUpdate,
        buildEnv,
        cargoPassthrough,
      }),
    );
  }

  const releaseDirArg = getOption("--release-dir");
  const releaseDir = releaseDirArg
    ? path.resolve(expandHomePath(releaseDirArg))
    : path.join(ROOT, "artifacts", `v${version}`);

  const staged = stageVersionedReleaseDir({
    version,
    pubkey,
    results,
    releaseDir,
    withUpdate,
  });

  console.log("\n🎉 macOS 构建汇总：");
  for (const item of results) {
    console.log(`  - [${item.archLabel}] DMG: ${item.dmgPath}`);
    if (item.tarballPath) {
      console.log(`  - [${item.archLabel}] 更新包: ${item.tarballPath}`);
      console.log(`  - [${item.archLabel}] 签名:   ${item.sigPath}`);
    }
  }
  console.log(`\n📁 macOS 中间产物已整理，合并 Windows 后需运行 npm run update:verify：${staged.releaseDir}`);
  for (const file of staged.stagedFiles) {
    console.log(`  - ${path.basename(file)} (${formatMiB(statSync(file).size)})`);
  }
  if (withUpdate) {
    console.log(
      `\n💡 下一步可合并 Windows 的 latest.json 到同一版本目录：\n   npm run update:manifest -- --base <Windows的latest.json> --auto-mac -o ${path.join(staged.releaseDir, "latest.json")} --force`,
    );
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  runCli().catch((error) => {
    console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
