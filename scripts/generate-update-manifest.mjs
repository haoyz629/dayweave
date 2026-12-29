import crypto from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEFAULT_RELEASE_BASE = "https://github.com/haoyz629/dayweave/releases/download";
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export const PLATFORM_SPECS = [
  { key: "windows-x86_64", flag: "win-x64", ext: ".exe", os: "windows" },
  { key: "darwin-aarch64", flag: "mac-arm64", ext: ".app.tar.gz", os: "macos" },
  { key: "darwin-x86_64", flag: "mac-x64", ext: ".app.tar.gz", os: "macos" },
];

export function normalizeVersion(raw) {
  return String(raw ?? "").trim().replace(/^v/, "");
}

export function decodeBase64Utf8(input, label) {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) {
    throw new Error(`${label} 不能为空`);
  }
  const normalized = trimmed.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+=*$/.test(normalized) || normalized.length % 4 !== 0) {
    throw new Error(`${label} 不是有效的 Base64 编码`);
  }
  return Buffer.from(normalized, "base64").toString("utf8");
}

export function parseMinisignPublicKey(pubkeyInput) {
  const trimmed = String(pubkeyInput ?? "").trim();
  const decoded = trimmed.startsWith("untrusted comment:")
    ? trimmed
    : decodeBase64Utf8(trimmed, "公钥");
  const lines = decoded.replace(/\r\n/g, "\n").trim().split("\n");
  if (lines.length < 2 || !lines[0].startsWith("untrusted comment:")) {
    throw new Error("公钥格式无效：缺少 minisign 注释头");
  }
  const raw = Buffer.from(lines[1].trim(), "base64");
  if (raw.length !== 42) {
    throw new Error(`公钥长度无效：期望 42 字节，实际 ${raw.length} 字节`);
  }
  const alg = raw.subarray(0, 2).toString("ascii");
  if (alg !== "Ed") {
    throw new Error(`不支持的公钥算法：${alg}`);
  }
  const keyId = raw.subarray(2, 10);
  const rawKey = raw.subarray(10, 42);
  const keyObject = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, rawKey]),
    format: "der",
    type: "spki",
  });
  return { keyId, rawKey, keyObject };
}

export function parseMinisignSignature(signatureInput) {
  const trimmed = String(signatureInput ?? "").trim();
  const decoded = trimmed.startsWith("untrusted comment:")
    ? trimmed
    : decodeBase64Utf8(trimmed, "签名");
  const lines = decoded.replace(/\r\n/g, "\n").trim().split("\n");
  if (lines.length < 4) {
    throw new Error("签名格式无效：minisign 签名应包含 4 行");
  }
  if (!lines[0].startsWith("untrusted comment:")) {
    throw new Error("签名格式无效：缺少 untrusted comment");
  }
  const sigBin = Buffer.from(lines[1].trim(), "base64");
  if (sigBin.length !== 74) {
    throw new Error(`签名体长度无效：期望 74 字节，实际 ${sigBin.length} 字节`);
  }
  const alg = sigBin.subarray(0, 2).toString("ascii");
  if (alg !== "ED" && alg !== "Ed") {
    throw new Error(`不支持的签名算法：${alg}`);
  }
  const keyId = sigBin.subarray(2, 10);
  const signature = sigBin.subarray(10, 74);

  const trustedPrefix = "trusted comment: ";
  if (!lines[2].startsWith(trustedPrefix)) {
    throw new Error("签名格式无效：缺少 trusted comment");
  }
  const trustedComment = lines[2].slice(trustedPrefix.length);
  const globalSignature = Buffer.from(lines[3].trim(), "base64");
  if (globalSignature.length !== 64) {
    throw new Error(`全局签名长度无效：期望 64 字节，实际 ${globalSignature.length} 字节`);
  }

  const fields = Object.fromEntries(
    trustedComment
      .split("\t")
      .map((part) => {
        const idx = part.indexOf(":");
        return idx >= 0 ? [part.slice(0, idx), part.slice(idx + 1)] : [part, ""];
      }),
  );

  return {
    alg,
    keyId,
    signature,
    trustedComment,
    globalSignature,
    signedVersion: fields.version ?? null,
    signedFile: fields.file ?? null,
    base64: trimmed.startsWith("untrusted comment:")
      ? Buffer.from(`${lines.slice(0, 4).join("\n")}\n`, "utf8").toString("base64")
      : trimmed.replace(/\s+/g, ""),
  };
}

/**
 * Cryptographically verifies a Minisign signature (including trusted-comment global
 * signature and Tauri's `version:<ver>` binding) using Node's built-in Ed25519 + Blake2b-512.
 * When `payloadBytes` is null, only key ID, global signature, and signed version are checked.
 */
export function verifyMinisignSignature({
  pubkey,
  signature,
  payloadBytes = null,
  expectedVersion = null,
}) {
  const pub = parseMinisignPublicKey(pubkey);
  const sig = parseMinisignSignature(signature);

  if (!sig.keyId.equals(pub.keyId)) {
    throw new Error(
      `签名密钥 ID 不匹配：签名为 ${sig.keyId.toString("hex")}，公钥为 ${pub.keyId.toString("hex")}`,
    );
  }

  if (payloadBytes !== null) {
    const message =
      sig.alg === "ED"
        ? crypto.createHash("blake2b512").update(payloadBytes).digest()
        : payloadBytes;
    const payloadOk = crypto.verify(null, message, pub.keyObject, sig.signature);
    if (!payloadOk) {
      throw new Error("安装包内容与 Minisign 签名不匹配（文件可能已损坏或被修改）");
    }
  }

  const globalData = Buffer.concat([sig.signature, Buffer.from(sig.trustedComment, "utf8")]);
  const globalOk = crypto.verify(null, globalData, pub.keyObject, sig.globalSignature);
  if (!globalOk) {
    throw new Error("签名 trusted comment 全局校验失败");
  }

  if (expectedVersion !== null) {
    if (!sig.signedVersion) {
      throw new Error(
        "签名缺少版本绑定（trusted comment 中无 version 字段），客户端 requireSignedVersion 会拒绝该包；请使用 Tauri CLI 2.13.0+ 重新签名",
      );
    }
    const want = normalizeVersion(expectedVersion);
    const got = normalizeVersion(sig.signedVersion);
    if (want !== got) {
      throw new Error(`签名绑定版本 (${got}) 与清单版本 (${want}) 不一致`);
    }
  }

  return sig;
}

export function buildReleaseDownloadUrl(version, filename, releaseBase = DEFAULT_RELEASE_BASE) {
  const ver = normalizeVersion(version);
  const base = releaseBase.replace(/\/+$/, "");
  return `${base}/v${ver}/${filename}`;
}

export function installerFilename(version, platformKey) {
  switch (platformKey) {
    case "windows-x86_64": return `dayweave_${version}_x64-setup.exe`;
    case "darwin-aarch64": return `Dayweave_${version}_aarch64.app.tar.gz`;
    case "darwin-x86_64": return `Dayweave_${version}_x64.app.tar.gz`;
    default: throw new Error(`不支持的更新平台：${platformKey}`);
  }
}

export function validateInstallerUrl(rawUrl, version, platformKey) {
  const spec = PLATFORM_SPECS.find((item) => item.key === platformKey);
  if (!spec) {
    throw new Error(`不支持的更新平台：${platformKey}`);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`下载地址无效：${rawUrl}`);
  }
  const ver = normalizeVersion(version);
  const expectedPrefix = `/haoyz629/dayweave/releases/download/v${ver}/`;
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    parsed.hostname !== "github.com" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !parsed.pathname.startsWith(expectedPrefix)
  ) {
    throw new Error(
      `平台 ${platformKey} 的下载地址不符合客户端安全校验规则（需为 https://github.com${expectedPrefix}<文件名>）：${rawUrl}`,
    );
  }
  const expected = installerFilename(ver, platformKey);
  if (rawUrl !== buildReleaseDownloadUrl(ver, expected)) {
    throw new Error(`平台 ${platformKey} 的安装包必须为 ${expected}：${rawUrl}`);
  }
}

export function buildUpdateManifest({
  version,
  pubkey,
  baseManifest = null,
  artifacts = {},
  notes = undefined,
  pubDate = undefined,
  releaseBase = DEFAULT_RELEASE_BASE,
}) {
  const ver = normalizeVersion(version);
  if (!ver) {
    throw new Error("缺少版本号");
  }

  const mergedPlatforms = {};

  if (baseManifest) {
    const baseVer = normalizeVersion(baseManifest.version);
    if (baseVer !== ver) {
      throw new Error(
        `基础清单版本 (${baseVer || "空"}) 与目标版本 (${ver}) 不一致，禁止混用不同版本的 latest.json`,
      );
    }
    const basePlatforms = baseManifest.platforms ?? {};
    for (const [platformKey, entry] of Object.entries(basePlatforms)) {
      if (!entry || typeof entry.url !== "string" || typeof entry.signature !== "string") {
        throw new Error(`基础清单平台 ${platformKey} 条目格式无效`);
      }
      validateInstallerUrl(entry.url, ver, platformKey);
      const verified = verifyMinisignSignature({
        pubkey,
        signature: entry.signature,
        payloadBytes: null,
        expectedVersion: ver,
      });
      mergedPlatforms[platformKey] = {
        signature: verified.base64,
        url: entry.url,
      };
    }
  }

  for (const spec of PLATFORM_SPECS) {
    const item = artifacts[spec.key];
    if (!item) continue;

    if (!item.filePath || !existsSync(item.filePath)) {
      throw new Error(`未找到平台 ${spec.key} 的安装包：${item.filePath ?? "(未指定)"}`);
    }
    const sigPath = item.sigPath ?? `${item.filePath}.sig`;
    if (!existsSync(sigPath)) {
      throw new Error(`未找到平台 ${spec.key} 的签名文件：${sigPath}`);
    }

    const payloadBytes = readFileSync(item.filePath);
    const sigText = readFileSync(sigPath, "utf8");
    const verified = verifyMinisignSignature({
      pubkey,
      signature: sigText,
      payloadBytes,
      expectedVersion: ver,
    });

    const filename = path.basename(item.filePath);
    if (filename !== installerFilename(ver, spec.key)) {
      throw new Error(`平台 ${spec.key} 与本地文件名不匹配：${filename}`);
    }
    const url = item.url ?? buildReleaseDownloadUrl(ver, filename, releaseBase);
    validateInstallerUrl(url, ver, spec.key);

    mergedPlatforms[spec.key] = {
      signature: verified.base64,
      url,
    };
  }

  // Deterministic platform key ordering: windows-x86_64, darwin-aarch64, darwin-x86_64
  const orderedPlatforms = {};
  for (const spec of PLATFORM_SPECS) {
    if (mergedPlatforms[spec.key]) {
      orderedPlatforms[spec.key] = mergedPlatforms[spec.key];
    }
  }
  for (const [key, value] of Object.entries(mergedPlatforms)) {
    if (!(key in orderedPlatforms)) {
      orderedPlatforms[key] = value;
    }
  }

  if (Object.keys(orderedPlatforms).length === 0) {
    throw new Error("未提供任何平台安装包或有效的基础清单，无法生成 latest.json");
  }

  const manifest = { version: ver };
  const resolvedNotes = notes !== undefined ? notes : baseManifest?.notes;
  const resolvedPubDate = pubDate !== undefined ? pubDate : baseManifest?.pub_date;
  if (resolvedNotes !== undefined) manifest.notes = resolvedNotes;
  if (resolvedPubDate !== undefined) manifest.pub_date = resolvedPubDate;
  manifest.platforms = orderedPlatforms;
  return manifest;
}

export function loadDefaultProjectUpdateConfig(rootDir = ROOT) {
  const tauriConf = JSON.parse(
    readFileSync(path.join(rootDir, "src-tauri", "tauri.conf.json"), "utf8"),
  );
  const updateConf = JSON.parse(
    readFileSync(path.join(rootDir, "src-tauri", "tauri.update.conf.json"), "utf8"),
  );
  return {
    version: normalizeVersion(tauriConf.version),
    pubkey: String(updateConf?.plugins?.updater?.pubkey ?? "").trim(),
  };
}

export function verifyReleaseDirectory(directory, config = loadDefaultProjectUpdateConfig()) {
  const { version, pubkey } = config;
  const files = new Set(["latest.json"]);
  for (const { key, os } of PLATFORM_SPECS) {
    const filename = installerFilename(version, key);
    files.add(filename);
    if (os === "macos") files.add(filename.replace(".app.tar.gz", ".dmg"));
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!files.delete(entry.name) || !entry.isFile() || !statSync(path.join(directory, entry.name)).size) {
      throw new Error(`发布目录含额外、空或非常规文件：${entry.name}`);
    }
  }
  if (files.size) throw new Error(`发布目录缺少：${[...files].join(", ")}`);
  const manifest = JSON.parse(readFileSync(path.join(directory, "latest.json"), "utf8"));
  if (manifest.version !== version || Object.keys(manifest.platforms ?? {}).length !== PLATFORM_SPECS.length) {
    throw new Error("发布清单必须与源码版本一致，且仅包含 Windows x64 和两种 macOS 架构");
  }
  for (const { key } of PLATFORM_SPECS) {
    const entry = manifest.platforms[key];
    if (!entry?.signature) throw new Error(`缺少平台或签名：${key}`);
    validateInstallerUrl(entry.url, version, key);
    verifyMinisignSignature({
      pubkey,
      signature: entry.signature,
      expectedVersion: version,
      payloadBytes: readFileSync(path.join(directory, installerFilename(version, key))),
    });
  }
  return version;
}

export function resolveLocalMacUpdaterArtifacts(version, rootDir = ROOT) {
  const ver = normalizeVersion(version);
  const candidates = {
    "darwin-aarch64": path.join(
      rootDir,
      "src-tauri",
      "target",
      "aarch64-apple-darwin",
      "release",
      "bundle",
      "macos",
      `Dayweave_${ver}_aarch64.app.tar.gz`,
    ),
    "darwin-x86_64": path.join(
      rootDir,
      "src-tauri",
      "target",
      "x86_64-apple-darwin",
      "release",
      "bundle",
      "macos",
      `Dayweave_${ver}_x64.app.tar.gz`,
    ),
  };
  const found = {};
  for (const [platformKey, filePath] of Object.entries(candidates)) {
    if (existsSync(filePath)) {
      found[platformKey] = { filePath, sigPath: `${filePath}.sig` };
    }
  }
  if (Object.keys(found).length !== 2) {
    throw new Error("--auto-mac 需要当前版本的 Apple Silicon 和 Intel 两个更新包，单架构请显式指定文件");
  }
  return found;
}

function parseCliArgs(argv) {
  const opts = {
    version: null,
    pubkey: null,
    base: null,
    output: null,
    notes: undefined,
    pubDate: undefined,
    autoMac: false,
    force: false,
    help: false,
    artifacts: {},
  };

  const ensureArtifact = (platformKey) => {
    if (!opts.artifacts[platformKey]) opts.artifacts[platformKey] = {};
    return opts.artifacts[platformKey];
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`参数 ${arg} 缺少取值`);
      }
      i += 1;
      return argv[i];
    };

    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--version") {
      opts.version = next();
    } else if (arg === "--pubkey") {
      opts.pubkey = next();
    } else if (arg === "--base") {
      opts.base = next();
    } else if (arg === "--output" || arg === "-o") {
      opts.output = next();
    } else if (arg === "--notes") {
      opts.notes = next();
    } else if (arg === "--pub-date") {
      opts.pubDate = next();
    } else if (arg === "--auto-mac") {
      opts.autoMac = true;
    } else if (arg === "--force") {
      opts.force = true;
    } else {
      const matched = PLATFORM_SPECS.find(
        (spec) =>
          arg === `--${spec.flag}` ||
          arg === `--${spec.flag}-sig` ||
          arg === `--${spec.flag}-url`,
      );
      if (!matched) {
        throw new Error(`未知参数：${arg}（使用 --help 查看用法）`);
      }
      const entry = ensureArtifact(matched.key);
      if (arg === `--${matched.flag}`) {
        entry.filePath = path.resolve(next());
      } else if (arg === `--${matched.flag}-sig`) {
        entry.sigPath = path.resolve(next());
      } else {
        entry.url = next();
      }
    }
  }

  return opts;
}

function printHelp() {
  console.log(`用法：node scripts/generate-update-manifest.mjs [选项]

生成跨平台 Tauri 更新清单（latest.json）。本地更新包逐个验签，--base 仅核对签名元数据。发布前运行 npm run update:verify。

选项：
  --version <版本>         版本号（默认读取 src-tauri/tauri.conf.json）
  --pubkey <公钥或路径>    Minisign 公钥（默认读取 src-tauri/tauri.update.conf.json）
  --base <路径>            已有 latest.json（例如先由 Windows 生成），在此基础上合并其他平台
  --win-x64 <路径>         Windows x64 .exe 安装包路径（默认读取同目录同名 .sig）
  --win-x64-sig <路径>     显式指定 Windows .exe.sig 路径
  --win-x64-url <URL>      显式指定 Windows 下载地址
  --mac-arm64 <路径>       macOS Apple Silicon .app.tar.gz 路径
  --mac-arm64-sig <路径>   显式指定 macOS arm64 .sig 路径
  --mac-arm64-url <URL>    显式指定 macOS arm64 下载地址
  --mac-x64 <路径>         macOS Intel .app.tar.gz 路径
  --mac-x64-sig <路径>     显式指定 macOS x64 .sig 路径
  --mac-x64-url <URL>      显式指定 macOS x64 下载地址
  --auto-mac               自动读取本机 target 下当前版本的 arm64 / x64 更新产物
  --notes <文本>           可选：更新说明
  --pub-date <RFC3339>     可选：发布时间
  -o, --output <路径>      输出 latest.json 路径（省略则打印到标准输出）
  --force                  允许覆盖已存在的输出文件
  -h, --help               显示帮助

示例：
  # 1) 在 Windows 已生成 latest.json 后，于 Mac 本地合并两个 macOS 架构：
  node scripts/generate-update-manifest.mjs --base ./latest-win.json --auto-mac -o ./latest.json --force

  # 2) 一次性传入三端产物生成完整 latest.json：
  node scripts/generate-update-manifest.mjs \\
    --win-x64 ./dayweave_0.2.21_x64-setup.exe \\
    --mac-arm64 ./Dayweave_0.2.21_aarch64.app.tar.gz \\
    --mac-x64 ./Dayweave_0.2.21_x64.app.tar.gz \\
    -o ./latest.json
`);
}

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const defaults = loadDefaultProjectUpdateConfig(ROOT);
  const version = normalizeVersion(opts.version ?? defaults.version);
  const pubkey =
    opts.pubkey && existsSync(opts.pubkey)
      ? readFileSync(opts.pubkey, "utf8").trim()
      : (opts.pubkey ?? defaults.pubkey);

  const artifacts = { ...opts.artifacts };
  if (opts.autoMac) {
    const discovered = resolveLocalMacUpdaterArtifacts(version, ROOT);
    for (const [key, item] of Object.entries(discovered)) {
      if (!artifacts[key]) {
        artifacts[key] = item;
      }
    }
  }

  if (opts.base) console.error("基础清单仅核对签名元数据，上传前请对最终目录运行 npm run update:verify。");
  const baseManifest = opts.base
    ? JSON.parse(readFileSync(path.resolve(opts.base), "utf8"))
    : null;

  const manifest = buildUpdateManifest({
    version,
    pubkey,
    baseManifest,
    artifacts,
    notes: opts.notes,
    pubDate: opts.pubDate,
  });

  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  if (opts.output) {
    const outPath = path.resolve(opts.output);
    if (existsSync(outPath) && !opts.force) {
      throw new Error(`输出文件已存在：${outPath}（如需覆盖请传入 --force）`);
    }
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, json, "utf8");
    const platforms = Object.keys(manifest.platforms).join(", ");
    console.log(`已生成更新清单：${outPath}（v${manifest.version}，平台：${platforms}）`);
  } else {
    process.stdout.write(json);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    runCli();
  } catch (error) {
    console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
