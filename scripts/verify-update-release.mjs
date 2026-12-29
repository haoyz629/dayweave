import { verifyReleaseDirectory } from "./generate-update-manifest.mjs";

try {
  if (process.argv.length !== 3) throw new Error("用法：npm run update:verify -- <最终发布目录>");
  const version = verifyReleaseDirectory(process.argv[2]);
  console.log(`v${version} 发布目录完整，三个更新包均通过文件验签。DMG 仍需在 macOS 上验证。`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
