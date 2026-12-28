"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { fingerprint, verifyInviteTag } = require("./orbitTeamCrypto.cjs");
const { isCredentialProtectionAvailable } = require("./credentialBridge.cjs");

function createTeamTrustStore({ directory, safeStorage, platform = process.platform }) {
  function fileFor(id) {
    return path.join(directory(), "orbit-team-trust-" + id + ".bin");
  }

  function read(id) {
    if (!isCredentialProtectionAvailable(safeStorage, true, platform)) {
      throw new Error("TEAM_KEYCHAIN_UNAVAILABLE");
    }
    let bytes;
    try {
      const file = fileFor(id);
      if (fs.statSync(file).size > 2 * 1024 * 1024) throw new Error("TEAM_KEYCHAIN_UNAVAILABLE");
      bytes = fs.readFileSync(file);
    } catch (error) {
      if (error.code === "ENOENT") return { pins: {}, invites: {}, rotation: {} };
      throw new Error("TEAM_KEYCHAIN_UNAVAILABLE");
    }
    try {
      return JSON.parse(safeStorage.decryptString(bytes));
    } catch {
      throw new Error("TEAM_KEYCHAIN_UNAVAILABLE");
    }
  }

  function update(id, change) {
    if (!isCredentialProtectionAvailable(safeStorage, true, platform)) {
      throw new Error("TEAM_KEYCHAIN_UNAVAILABLE");
    }
    const data = read(id);
    change(data);
    const file = fileFor(id);
    const staged = file + "." + randomUUID();
    try {
      fs.mkdirSync(directory(), { recursive: true, mode: 0o700 });
      fs.writeFileSync(staged, safeStorage.encryptString(JSON.stringify(data)), { mode: 0o600, flag: "wx" });
      fs.renameSync(staged, file);
    } catch {
      throw new Error("TEAM_KEYCHAIN_UNAVAILABLE");
    } finally {
      fs.rmSync(staged, { force: true });
    }
  }

  return {
    read,
    update,
    observe(accountId, teamId, members) {
      let annotated;
      update(accountId, data => {
        annotated = members.map(member => {
          const pin = data.pins[member.userId];
          if (!member.publicKey) return member;
          const current = fingerprint(member.publicKey);
          const invite = data.invites[member.joinCodeId];
          let verified = false;
          if (invite?.teamId === teamId) {
            const key = Buffer.from(invite.key, "base64");
            try {
              verified = verifyInviteTag(key, teamId, member.joinCodeId, member.userId, member.publicKey, member.joinTag);
            } finally {
              key.fill(0);
            }
          }
          if ((pin && pin.publicKey !== member.publicKey) || (invite?.teamId === teamId && !verified)) {
            return { ...member, fingerprint: current, pinState: "mismatch", previousFingerprint: pin && fingerprint(pin.publicKey) };
          }
          const pinState = verified || pin?.verified ? "verified" : "pinned";
          data.pins[member.userId] = { publicKey: member.publicKey, verified: pinState === "verified" };
          return { ...member, fingerprint: current, pinState };
        });
      });
      return annotated;
    },
    storeInvite(accountId, teamId, code, expiresAt) {
      update(accountId, data => {
        for (const [id, invite] of Object.entries(data.invites)) {
          if (invite.expiresAt < Date.now() - 30 * 86400_000) delete data.invites[id];
        }
        data.invites[code.id] = { teamId, key: code.key.toString("base64"), expiresAt };
      });
    },
    trustPeer(accountId, peer) {
      update(accountId, data => {
        data.pins[peer.userId] = { publicKey: peer.publicKey, verified: true };
        delete data.invites[peer.joinCodeId];
      });
    },
    setRotationRequired(accountId, teamId, required) {
      update(accountId, data => {
        if (required) data.rotation[teamId] = true;
        else delete data.rotation[teamId];
      });
    },
  };
}

module.exports = { createTeamTrustStore };
