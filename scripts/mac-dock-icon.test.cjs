const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const config = require("../electron-builder.config.cjs");

const projectRoot = path.join(__dirname, "..");

function readAsset(name) {
  return fs.readFileSync(path.join(projectRoot, name));
}

function pngSize(png) {
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR");
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

function icnsEntries(icns) {
  assert.equal(icns.subarray(0, 4).toString("ascii"), "icns");
  assert.equal(icns.readUInt32BE(4), icns.length);

  const entries = new Map();
  for (let offset = 8; offset < icns.length;) {
    const type = icns.subarray(offset, offset + 4).toString("ascii");
    const length = icns.readUInt32BE(offset + 4);
    assert.ok(length >= 8 && offset + length <= icns.length, `Invalid ${type} entry`);
    entries.set(type, icns.subarray(offset + 8, offset + length));
    offset += length;
  }
  return entries;
}

test("macOS packages the OrbitSSH ICNS with small and Retina representations", () => {
  assert.equal(config.mac.icon, "build/icon.icns");
  const entries = icnsEntries(readAsset(config.mac.icon));
  assert.ok(entries.has("ic04"));
  assert.ok(entries.has("ic05"));
  assert.deepEqual(pngSize(entries.get("ic11")), [32, 32]);
  assert.deepEqual(pngSize(entries.get("ic12")), [64, 64]);
  assert.deepEqual(entries.get("ic09"), readAsset(config.icon));
});

test("Windows packages the same multiresolution ICO used by the tray", () => {
  assert.equal(config.win.icon, "public/tray-icon.ico");
  const ico = readAsset(config.win.icon);
  assert.equal(ico.readUInt32LE(0), 0x00010000);
  const count = ico.readUInt16LE(4);
  const sizes = new Set();
  for (let index = 0; index < count; index++) {
    const offset = 6 + index * 16;
    const width = ico[offset] || 256;
    const height = ico[offset + 1] || 256;
    assert.equal(width, height);
    sizes.add(width);
  }
  for (const size of [16, 32, 256]) {
    assert.ok(sizes.has(size), `Missing ${size}px ICO representation`);
  }
});

test("macOS and Linux tray assets use the small OrbitSSH launcher images", () => {
  for (const [file, size] of [["tray-icon.png", 16], ["tray-icon@2x.png", 32]]) {
    const png = readAsset(`public/${file}`);
    assert.deepEqual(pngSize(png), [size, size]);
    assert.deepEqual(png, readAsset(`build/icons/${size}x${size}.png`));
  }
});
