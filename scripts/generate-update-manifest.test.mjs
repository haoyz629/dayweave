import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildUpdateManifest,
  validateInstallerUrl,
  verifyMinisignSignature,
} from "./generate-update-manifest.mjs";
import {
  archLabelForTarget,
  expandHomePath,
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
  assert.equal(expandHomePath("~/keys/a.key", "/Users/demo"), "/Users/demo/keys/a.key");

  const arm = updaterArtifactPaths("/tmp/bundle", "0.2.21", "aarch64-apple-darwin");
  const x64 = updaterArtifactPaths("/tmp/bundle", "0.2.21", "x86_64-apple-darwin");

  assert.equal(path.basename(arm.rawTarball), "Dayweave.app.tar.gz");
  assert.equal(path.basename(arm.tarball), "Dayweave_0.2.21_aarch64.app.tar.gz");
  assert.equal(path.basename(arm.sig), "Dayweave_0.2.21_aarch64.app.tar.gz.sig");
  assert.equal(path.basename(x64.tarball), "Dayweave_0.2.21_x64.app.tar.gz");
  assert.equal(path.basename(x64.sig), "Dayweave_0.2.21_x64.app.tar.gz.sig");
  assert.notEqual(path.basename(arm.tarball), path.basename(x64.tarball));
});
