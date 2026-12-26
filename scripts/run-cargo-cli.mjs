import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const [mode, ...extraArgs] = process.argv.slice(2);

if (!mode || !["cargo", "tauri"].includes(mode)) {
  console.error("Usage: node scripts/run-cargo-cli.mjs <cargo|tauri> [args...]");
  process.exit(1);
}

const isWin = process.platform === "win32";
const sep = isWin ? ";" : ":";
const cargoBin = path.join(homedir(), ".cargo", "bin");
const env = { ...process.env };
const currentPath = env.PATH || env.Path || "";
if (existsSync(cargoBin) && !currentPath.split(sep).includes(cargoBin)) {
  env.PATH = `${cargoBin}${sep}${currentPath}`;
  if (isWin && "Path" in env) env.Path = env.PATH;
}

let cmd;
let args;
let cwd = root;

if (mode === "cargo") {
  cmd = isWin ? "cargo.exe" : "cargo";
  args = extraArgs;
  cwd = path.join(root, "src-tauri");
} else {
  const localTauri = path.join(root, "node_modules", ".bin", isWin ? "tauri.cmd" : "tauri");
  cmd = existsSync(localTauri) ? localTauri : isWin ? "tauri.cmd" : "tauri";
  args = extraArgs;
}

const child = spawn(cmd, args, {
  cwd,
  env,
  stdio: "inherit",
  shell: isWin && cmd.endsWith(".cmd"),
});

child.on("error", (err) => {
  if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
    console.error(
      `找不到命令 "${cmd}"。请先安装 Rust 工具链（https://rustup.rs）并确认 ~/.cargo/bin 在 PATH 中。`,
    );
  } else {
    console.error(err);
  }
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 0);
  }
});
