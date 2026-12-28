const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
  buildWindowsHelloHelper,
  normalizeWindowsHelperArch,
} = require("./build-windows-hello-helper.cjs");

const CURSOR_PLATFORM_PACKAGES = {
  darwin: ["@cursor/sdk-darwin-arm64", "@cursor/sdk-darwin-x64"],
  linux: ["@cursor/sdk-linux-arm64", "@cursor/sdk-linux-x64"],
  win32: ["@cursor/sdk-win32-x64"],
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function getCursorSdkVersion(projectDir) {
  const sdkPackagePath = path.join(projectDir, "node_modules", "@cursor", "sdk", "package.json");
  if (fs.existsSync(sdkPackagePath)) {
    return readJson(sdkPackagePath).version;
  }

  const lockPath = path.join(projectDir, "package-lock.json");
  if (fs.existsSync(lockPath)) {
    const lock = readJson(lockPath);
    const lockedVersion = lock.packages?.["node_modules/@cursor/sdk"]?.version;
    if (lockedVersion) return lockedVersion;
  }

  const packageJson = readJson(path.join(projectDir, "package.json"));
  const spec = packageJson.optionalDependencies?.["@cursor/sdk"];
  return typeof spec === "string" ? spec.replace(/^[^\d]*/, "") : null;
}

function npmInvocation({
  hostPlatform = process.platform,
  env = process.env,
  execPath = process.execPath,
  existsSync = fs.existsSync,
} = {}) {
  if (hostPlatform !== "win32") return { command: "npm", args: [] };
  // Windows .cmd shims are not executable via execFileSync without a shell.
  // npm run supplies the real npm-cli.js; standard Node/npm installations
  // provide it beside node.exe or in the user's global npm directory.
  const candidates = [
    env.npm_execpath,
    path.join(path.dirname(execPath), "node_modules", "npm", "bin", "npm-cli.js"),
    env.APPDATA && path.join(env.APPDATA, "npm", "node_modules", "npm", "bin", "npm-cli.js"),
  ].filter(Boolean);
  const npmCli = candidates.find((candidate) =>
    path.isAbsolute(candidate) && path.basename(candidate).toLowerCase() === "npm-cli.js"
      && existsSync(candidate));
  if (!npmCli) {
    throw new Error("[beforePackCursorSdk] npm-cli.js not found; use npm run pack:win-x64 with a working Node/npm installation");
  }
  // Invoke Node directly with a separate script argument; no cmd.exe/shell,
  // even when the npm or project path contains whitespace.
  return { command: execPath, args: [npmCli] };
}

function ensureCursorSdkPlatformPackages({
  projectDir,
  platform,
  hostPlatform = process.platform,
  env = process.env,
  execPath = process.execPath,
  run = execFileSync,
  logger = console,
}) {
  const packages = CURSOR_PLATFORM_PACKAGES[platform] || [];
  if (packages.length === 0) return [];

  const version = getCursorSdkVersion(projectDir);
  if (!version) {
    logger.warn("[beforePackCursorSdk] Cursor SDK version not found; skipping platform package install.");
    return [];
  }

  const missingPackages = packages.filter((packageName) => (
    !fs.existsSync(path.join(projectDir, "node_modules", ...packageName.split("/"), "package.json"))
  ));
  if (missingPackages.length === 0) return [];

  const packageSpecs = missingPackages.map((packageName) => `${packageName}@${version}`);
  logger.log(`[beforePackCursorSdk] Installing Cursor SDK platform packages: ${packageSpecs.join(", ")}`);
  const invocation = npmInvocation({ hostPlatform, env, execPath });
  run(invocation.command, [...invocation.args, "install", "--no-save", "--force", "--ignore-scripts", ...packageSpecs], {
    cwd: projectDir,
    stdio: "inherit",
  });

  return missingPackages;
}

function beforePackCursorSdk(context = {}) {
  const projectDir = context.appDir || process.cwd();
  const platform = context.electronPlatformName || process.platform;
  const hostPlatform = context.hostPlatform || process.platform;
  const arch = normalizeWindowsHelperArch(context.arch ?? process.env.npm_config_arch ?? process.arch);
  const ensureCursor = context.ensureCursorSdkPlatformPackages || ensureCursorSdkPlatformPackages;
  ensureCursor({ projectDir, platform, hostPlatform });
  const buildHelper = context.buildWindowsHelloHelper || buildWindowsHelloHelper;
  if (platform === "win32") {
    if (hostPlatform !== "win32" || process.env.NETCATTY_SKIP_WINDOWS_HELLO_HELPER === "1") {
      console.warn("[windowsHelloHelper] Skipped for cross-platform packaging");
      return;
    }
    const result = buildHelper({ projectDir, platform, arch });
    if (result?.skipped) {
      throw new Error(`Windows Hello helper was not built: ${result.reason || "unknown"}`);
    }
  }
}

module.exports = beforePackCursorSdk;
module.exports.default = beforePackCursorSdk;
module.exports.beforePackCursorSdk = beforePackCursorSdk;
module.exports.ensureCursorSdkPlatformPackages = ensureCursorSdkPlatformPackages;
module.exports.CURSOR_PLATFORM_PACKAGES = CURSOR_PLATFORM_PACKAGES;
module.exports.npmInvocation = npmInvocation;
