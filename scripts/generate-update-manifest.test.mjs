import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildUpdateManifest,
  validateInstallerUrl,
  verifyReleaseDirectory,
  resolveLocalMacUpdaterArtifacts,
  verifyMinisignSignature,
} from "./generate-update-manifest.mjs";
import {
  archLabelForTarget,
  expandHomePath,
  stageVersionedReleaseDir,
  updaterArtifactPaths,
} from "./build-macos-dmg.mjs";

// Same disposable Tauri CLI 2.13 test vector used in src-tauri/src/app_update_test.rs.
const TEST_PUBLIC_KEY =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEI0NkRFQjAwQzJBNEIzNzgKUldSNHM2VENBT3R0dEdLcnNQTGZCT3d6UUNsYzkxLzlKQzNGdWtMZm1ZNStnYzJYaU1meGZTb20K";
const TEST_SIGNATURE =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSNHM2VENBT3R0dElSK2pTaDJQMU1oSDllTmZwS0lXUUllUHM3K3g2SExNRUlxREc4Zm1UanZMWlNVUjEzdm9TMnR1OXp6VkNEL3c1YW10YjVuaFJJZ2FPMlFPamVFS1FZPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2MTkzOTI0CWZpbGU6" +
  "ZGF5d2VhdmVfMC4yLjVfeDY0LXNldHVwLmV4ZQl2ZXJzaW9uOjAuMi41CmdETlV2Vy9uV0p5T3pMODk2MVBYRDBMU0QzUnYyVW8weFVSY1BhQUpNYjZ4S29qUEJhaXJrUnBBQlV4aXY1N0w4TnUydFdwTWIxbWJPM0I2QllDRURRPT0K";
const TEST_PAYLOAD = Buffer.from("dayweave updater test bytes", "utf8");

test("verifyMinisignSignature validates payload, global signature, and bound version", () => {
  const verified = verifyMinisignSignature({
    pubkey: TEST_PUBLIC_KEY,
    signature: TEST_SIGNATURE,
    payloadBytes: TEST_PAYLOAD,
    expectedVersion: "0.2.5",
  });
  assert.equal(verified.signedVersion, "0.2.5");
  assert.equal(verified.signedFile, "dayweave_0.2.5_x64-setup.exe");

  assert.throws(
    () =>
      verifyMinisignSignature({
        pubkey: TEST_PUBLIC_KEY,
        signature: TEST_SIGNATURE,
        payloadBytes: Buffer.from("tampered payload", "utf8"),
        expectedVersion: "0.2.5",
      }),
    /不匹配/,
  );

  assert.throws(
    () =>
      verifyMinisignSignature({
        pubkey: TEST_PUBLIC_KEY,
        signature: TEST_SIGNATURE,
        payloadBytes: TEST_PAYLOAD,
        expectedVersion: "0.2.6",
      }),
    /不一致/,
  );
});

test("buildUpdateManifest builds and merges Windows + macOS platforms with verification", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "dayweave-manifest-test-"));
  try {
    const winFile = path.join(dir, "dayweave_0.2.5_x64-setup.exe");
    const macArmFile = path.join(dir, "Dayweave_0.2.5_aarch64.app.tar.gz");
    const macX64File = path.join(dir, "Dayweave_0.2.5_x64.app.tar.gz");
    for (const file of [winFile, macArmFile, macX64File]) {
      writeFileSync(file, TEST_PAYLOAD);
      writeFileSync(`${file}.sig`, TEST_SIGNATURE);
    }

    // 1. Build Windows-only base manifest first.
    const winManifest = buildUpdateManifest({
      version: "0.2.5",
      pubkey: TEST_PUBLIC_KEY,
      artifacts: { "windows-x86_64": { filePath: winFile } },
    });
    assert.deepEqual(Object.keys(winManifest.platforms), ["windows-x86_64"]);
    assert.equal(
      winManifest.platforms["windows-x86_64"].url,
      "https://github.com/haoyz629/dayweave/releases/download/v0.2.5/dayweave_0.2.5_x64-setup.exe",
    );

    // 2. Merge both macOS architectures into the existing Windows manifest.
    const merged = buildUpdateManifest({
      version: "0.2.5",
      pubkey: TEST_PUBLIC_KEY,
      baseManifest: winManifest,
      artifacts: {
        "darwin-aarch64": { filePath: macArmFile },
        "darwin-x86_64": { filePath: macX64File },
      },
    });
    assert.deepEqual(Object.keys(merged.platforms), [
      "windows-x86_64",
      "darwin-aarch64",
      "darwin-x86_64",
    ]);
    assert.equal(
      merged.platforms["darwin-aarch64"].url,
      "https://github.com/haoyz629/dayweave/releases/download/v0.2.5/Dayweave_0.2.5_aarch64.app.tar.gz",
    );
    assert.equal(
      merged.platforms["darwin-x86_64"].url,
      "https://github.com/haoyz629/dayweave/releases/download/v0.2.5/Dayweave_0.2.5_x64.app.tar.gz",
    );

    const config = { version: "0.2.5", pubkey: TEST_PUBLIC_KEY };
    for (const [key, other] of [["darwin-aarch64", "darwin-x86_64"], ["darwin-x86_64", "darwin-aarch64"]]) {
      assert.throws(() => validateInstallerUrl(merged.platforms[other].url, config.version, key));
    }
    assert.throws(() => buildUpdateManifest({ ...config, artifacts: {
      "darwin-aarch64": { filePath: macX64File, url: merged.platforms["darwin-aarch64"].url },
    } }), /本地文件名/);
    const localMac = (target, file) => {
      const folder = path.join(dir, "src-tauri", "target", target, "release", "bundle", "macos");
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, path.basename(file)), TEST_PAYLOAD);
    };
    localMac("aarch64-apple-darwin", macArmFile);
    assert.throws(() => resolveLocalMacUpdaterArtifacts(config.version, dir), /两个更新包/);
    localMac("x86_64-apple-darwin", macX64File);
    assert.equal(Object.keys(resolveLocalMacUpdaterArtifacts(config.version, dir)).length, 2);
    const release = mkdtempSync(path.join(dir, "final-"));
    const verify = () => verifyReleaseDirectory(release, config);
    const manifestFile = path.join(release, "latest.json");
    for (const file of [winFile, macArmFile, macX64File]) {
      writeFileSync(path.join(release, path.basename(file)), TEST_PAYLOAD);
    }
    for (const arch of ["aarch64", "x64"]) writeFileSync(path.join(release, `Dayweave_0.2.5_${arch}.dmg`), "dmg");
    writeFileSync(manifestFile, JSON.stringify(winManifest));
    assert.throws(verify, /清单/);
    writeFileSync(manifestFile, JSON.stringify(merged));
    assert.equal(verify(), config.version);
    const win = path.join(release, path.basename(winFile));
    writeFileSync(win, "tampered");
    assert.throws(verify, /签名/);
    rmSync(win);
    assert.throws(verify, /缺少/);
    writeFileSync(win, TEST_PAYLOAD);
    writeFileSync(path.join(release, "extra.sig"), "extra");
    assert.throws(verify, /额外/);

    // 3. Merging a mismatched base version must be rejected.
    assert.throws(
      () =>
        buildUpdateManifest({
          version: "0.2.6",
          pubkey: TEST_PUBLIC_KEY,
          baseManifest: winManifest,
          artifacts: {},
        }),
      /不一致/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInstallerUrl enforces official GitHub release paths and OS extensions", () => {
  validateInstallerUrl(
    "https://github.com/haoyz629/dayweave/releases/download/v0.2.21/Dayweave_0.2.21_aarch64.app.tar.gz",
    "0.2.21",
    "darwin-aarch64",
  );
  assert.throws(
    () =>
      validateInstallerUrl(
        "https://github.com/haoyz629/dayweave/releases/download/v0.2.21/Dayweave_0.2.21_aarch64.dmg",
        "0.2.21",
        "darwin-aarch64",
      ),
    /\.app\.tar\.gz/,
  );
  assert.throws(
    () =>
      validateInstallerUrl(
        "https://gh-proxy.org/https://github.com/haoyz629/dayweave/releases/download/v0.2.21/Dayweave_0.2.21_aarch64.app.tar.gz",
        "0.2.21",
        "darwin-aarch64",
      ),
    /不符合客户端安全校验规则/,
  );
});

test("macOS build helpers produce non-colliding arch-specific updater filenames", () => {
  assert.equal(archLabelForTarget("aarch64-apple-darwin"), "aarch64");
  assert.equal(archLabelForTarget("x86_64-apple-darwin"), "x64");
  assert.equal(expandHomePath("~/keys/a.key", "/Users/demo"), path.join("/Users/demo", "keys", "a.key"));

  const arm = updaterArtifactPaths("/tmp/bundle", "0.2.21", "aarch64-apple-darwin");
  const x64 = updaterArtifactPaths("/tmp/bundle", "0.2.21", "x86_64-apple-darwin");

  assert.equal(path.basename(arm.rawTarball), "Dayweave.app.tar.gz");
  assert.equal(path.basename(arm.tarball), "Dayweave_0.2.21_aarch64.app.tar.gz");
  assert.equal(path.basename(arm.sig), "Dayweave_0.2.21_aarch64.app.tar.gz.sig");
  assert.equal(path.basename(x64.tarball), "Dayweave_0.2.21_x64.app.tar.gz");
  assert.equal(path.basename(x64.sig), "Dayweave_0.2.21_x64.app.tar.gz.sig");
  assert.notEqual(path.basename(arm.tarball), path.basename(x64.tarball));
});

test("stageVersionedReleaseDir collects DMGs, tarballs, and merged latest.json into v<version>", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "dayweave-stage-test-"));
  try {
    const srcDir = path.join(dir, "src");
    const releaseDir = path.join(dir, "artifacts", "v0.2.5");
    writeFileSync(path.join(dir, "keep"), "");
    const armDmg = path.join(dir, "Dayweave_0.2.5_aarch64.dmg");
    const armTar = path.join(dir, "Dayweave_0.2.5_aarch64.app.tar.gz");
    const x64Dmg = path.join(dir, "Dayweave_0.2.5_x64.dmg");
    const x64Tar = path.join(dir, "Dayweave_0.2.5_x64.app.tar.gz");
    for (const f of [armDmg, x64Dmg]) writeFileSync(f, Buffer.from("dmg-bytes"));
    for (const f of [armTar, x64Tar]) {
      writeFileSync(f, TEST_PAYLOAD);
      writeFileSync(`${f}.sig`, TEST_SIGNATURE);
    }

    // Stage arm64 first, then x64 incrementally — both platforms must be preserved in latest.json.
    stageVersionedReleaseDir({
      version: "0.2.5",
      pubkey: TEST_PUBLIC_KEY,
      releaseDir,
      withUpdate: true,
      results: [{ target: "aarch64-apple-darwin", dmgPath: armDmg, tarballPath: armTar, sigPath: `${armTar}.sig` }],
    });
    const staged = stageVersionedReleaseDir({
      version: "0.2.5",
      pubkey: TEST_PUBLIC_KEY,
      releaseDir,
      withUpdate: true,
      results: [{ target: "x86_64-apple-darwin", dmgPath: x64Dmg, tarballPath: x64Tar, sigPath: `${x64Tar}.sig` }],
    });

    assert.equal(staged.manifestPath, path.join(releaseDir, "latest.json"));
    const manifest = JSON.parse(readFileSync(staged.manifestPath, "utf8"));
    assert.deepEqual(Object.keys(manifest.platforms), ["darwin-aarch64", "darwin-x86_64"]);
    assert.ok(existsSync(path.join(releaseDir, "Dayweave_0.2.5_aarch64.dmg")));
    assert.ok(existsSync(path.join(releaseDir, "Dayweave_0.2.5_x64.dmg")));
    assert.ok(existsSync(path.join(releaseDir, "Dayweave_0.2.5_aarch64.app.tar.gz")));
    assert.ok(existsSync(path.join(releaseDir, "Dayweave_0.2.5_x64.app.tar.gz")));
    void srcDir;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
