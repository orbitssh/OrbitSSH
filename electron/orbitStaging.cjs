const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const PRODUCTION_ORIGIN = "https://orbitssh.com";
const STAGE_MARKER = "orbit-emergency-staging.json";
let activeStage = null;

// A build operator must supply exactly one DNS HTTPS origin. Never use an
// arbitrary setting, URL alias, IP address or production account endpoint.
function parseStagingOrigin(input) {
  if (input == null || input === "") return null;
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z][a-z0-9-]{1,62})$/.exec(input);
  if (typeof input !== "string" || !match || match[0] !== input || match[1].length > 253 || match[1].endsWith("-")
      || [PRODUCTION_ORIGIN, "https://www.orbitssh.com"].includes(input)) {
    throw new Error("Invalid OrbitSSH emergency staging HTTPS origin");
  }
  return input;
}

function readRendererStage(dist) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(dist, STAGE_MARKER), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const marker = JSON.parse(raw);
  if (marker?.version !== 1 || !Object.hasOwn(marker, "origin")
      || (marker.origin !== null && typeof marker.origin !== "string")) {
    throw new Error("Invalid OrbitSSH staging build marker");
  }
  return parseStagingOrigin(marker.origin);
}

function resolveRuntimeStage({ dist, packaged, packageOrigin, hasDevServer }) {
  const rendererStage = readRendererStage(dist);
  if ((packaged && rendererStage !== parseStagingOrigin(packageOrigin)) || (rendererStage && hasDevServer)) {
    throw new Error("OrbitSSH staging renderer/main configuration mismatch");
  }
  return rendererStage;
}

function configureOrbitStaging(options) {
  activeStage = resolveRuntimeStage(options);
  return activeStage;
}

function stagingProfileName(origin) {
  return "OrbitSSH Emergency Stage " + createHash("sha256").update(origin).digest("hex").slice(0, 16);
}

function orbitCloudOrigin() {
  return activeStage || PRODUCTION_ORIGIN;
}

function isOrbitStaging() {
  return activeStage !== null;
}

const AUTH_PATHS = new Set(["/api/auth/login", "/api/auth/login/totp", "/api/auth/login/yubiotp", "/api/auth/me", "/api/auth/logout"]);
const SYNC_PATHS = ["/api/teams", "/api/sync/desktop/v1/vault", "/api/sync/desktop/v1/protection", "/api/sync/mobile/v1/personal-hosts", "/api/sync/mobile/v1/team-hosts"];
function guardStagingFetch(fetch, stage) {
  if (!stage) return fetch;
  return (request, options) => {
    const url = new URL(request);
    if (url.origin !== stage || url.username || url.password) {
      throw new Error("OrbitSSH staging rejected a cross-origin cloud request");
    }
    const route = url.pathname;
    if (!AUTH_PATHS.has(route) && route !== "/api/identity"
        && !SYNC_PATHS.some(prefix => route === prefix || route.startsWith(prefix + "/"))) {
      throw new Error("OrbitSSH staging rejected a non-sync cloud request");
    }
    return fetch(request, { ...options, redirect: "error", credentials: "omit" });
  };
}

module.exports = {
  PRODUCTION_ORIGIN, STAGE_MARKER, parseStagingOrigin, readRendererStage,
  resolveRuntimeStage, configureOrbitStaging, stagingProfileName, orbitCloudOrigin,
  guardStagingFetch, isOrbitStaging,
};
