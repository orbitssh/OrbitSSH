"use strict";

const path = require("node:path");
const fs = require("node:fs");

let currentIconPath = null;

function resolveAppIconPath(appPath, preferPublic) {
  const publicPath = path.join(appPath, "public", "icon.png");
  const distPath = path.join(appPath, "dist", "icon.png");
  const [preferredPath, fallbackPath] = preferPublic ? [publicPath, distPath] : [distPath, publicPath];
  return fs.existsSync(preferredPath) || !fs.existsSync(fallbackPath) ? preferredPath : fallbackPath;
}

function initializeAppIconManager(appPath, options = {}) {
  currentIconPath = resolveAppIconPath(appPath, options.preferPublic === true);
  return currentIconPath;
}

function getAppIconPath(appPath) {
  return currentIconPath ?? initializeAppIconManager(appPath);
}

// AppKit keeps a rasterized copy of the Dock icon sized pointSize x backingScale.
// Declaring the PNG as @2x keeps every source pixel while quartering that copy
// on Retina displays (32 MiB -> 8 MiB for a 1024px icon).
const MAC_DOCK_ICON_SCALE_FACTOR = 2;

function createNativeImage(nativeImage, iconPath, options) {
  if (!nativeImage || !iconPath || !fs.existsSync(iconPath)) return null;
  try {
    // Read from disk so regenerated assets at the same path refresh immediately.
    const buffer = fs.readFileSync(iconPath);
    return options
      ? nativeImage.createFromBuffer(buffer, options)
      : nativeImage.createFromBuffer(buffer);
  } catch {
    try {
      return nativeImage.createFromPath(iconPath);
    } catch {
      return null;
    }
  }
}

function applyIconToWindow(win, iconPath, nativeImage) {
  if (!win || win.isDestroyed?.() || !iconPath || !win.setIcon) return;
  try {
    const image = createNativeImage(nativeImage, iconPath);
    if (image) {
      win.setIcon(image);
      return;
    }
    win.setIcon(iconPath);
  } catch {
    // ignore
  }
}

// Older renderers still pass a variant through IPC. They all use the OrbitSSH artwork.
function applyAppIconVariant(_variant, context) {
  const { app, BrowserWindow, nativeImage, appPath, isMac } = context;
  const iconPath = resolveAppIconPath(appPath, app?.isPackaged !== true);
  if (!fs.existsSync(iconPath)) {
    return false;
  }

  currentIconPath = iconPath;

  const windows = BrowserWindow?.getAllWindows?.() || [];
  for (const win of windows) {
    applyIconToWindow(win, iconPath, nativeImage);
  }

  if (isMac && app?.isPackaged !== true && app?.dock?.setIcon && nativeImage) {
    try {
      const dockImage = createNativeImage(nativeImage, iconPath, {
        scaleFactor: MAC_DOCK_ICON_SCALE_FACTOR,
      });
      if (dockImage) {
        app.dock.setIcon(dockImage);
      }
    } catch {
      // ignore
    }
  }

  return true;
}

module.exports = {
  initializeAppIconManager,
  getAppIconPath,
  applyAppIconVariant,
  applyIconToWindow,
};
