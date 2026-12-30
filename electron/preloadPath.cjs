"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PRELOAD_BUNDLE_FILENAME = "preload.bundle.cjs";
const PRELOAD_SOURCE_FILENAME = "preload.cjs";

function isBundledPreloadPath(preloadPath) {
  return (
    typeof preloadPath === "string"
    && path.basename(preloadPath) === PRELOAD_BUNDLE_FILENAME
  );
}

/**
 * Prefer the single-file esbuild preload bundle (which runs with sandbox: true).
 * Fall back to the multi-file source preload.cjs if the bundle has not been
 * generated yet (e.g., direct source execution or unit test fixtures).
 */
function resolvePreloadPath(electronDir = __dirname) {
  const bundled = path.join(electronDir, PRELOAD_BUNDLE_FILENAME);
  if (fs.existsSync(bundled)) {
    return bundled;
  }
  return path.join(electronDir, PRELOAD_SOURCE_FILENAME);
}

/**
 * Derive sandbox and additionalArguments for a BrowserWindow webPreferences
 * block. Bundled preload requires zero Node.js runtime in the renderer process,
 * saving ~10-14 MiB Private_Dirty per window while keeping getWindowsPtyInfo()
 * working via `--netcatty-os-release=...`.
 */
function readPreferredSystemLanguages() {
  // This runs only when opening an app window (after Electron is ready).
  try { return require("electron").app.getPreferredSystemLanguages(); } catch { return []; }
}

function resolvePreloadWebPreferences(preloadPath, preferredLanguages = readPreferredSystemLanguages()) {
  // Pass only language tags to the trusted app preload, never the full environment.
  const tags = (Array.isArray(preferredLanguages) ? preferredLanguages : [])
    .filter((tag) => typeof tag === "string")
    .map((tag) => tag.split(/[.@]/, 1)[0].replace(/_/g, "-"))
    .filter((tag) => /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(tag) && tag.length <= 128)
    .slice(0, 32);
  return {
    sandbox: isBundledPreloadPath(preloadPath),
    additionalArguments: [
      `--netcatty-os-release=${os.release()}`,
      ...(tags.length ? [`--orbitssh-ui-languages=${[...new Set(tags)].join(",")}`] : []),
    ],
  };
}

module.exports = {
  PRELOAD_BUNDLE_FILENAME,
  PRELOAD_SOURCE_FILENAME,
  isBundledPreloadPath,
  resolvePreloadPath,
  resolvePreloadWebPreferences,
};
