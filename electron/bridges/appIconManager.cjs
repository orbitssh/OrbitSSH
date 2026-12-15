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

function createNativeImage(nativeImage, iconPath) {
  if (!nativeImage || !iconPath || !fs.existsSync(iconPath)) return null;
  try {
    // Read from disk so regenerated assets at the same path refresh immediately.
    return nativeImage.createFromBuffer(fs.readFileSync(iconPath));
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
      const dockImage = createNativeImage(nativeImage, iconPath);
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
