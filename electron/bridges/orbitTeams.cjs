"use strict";

const { randomBytes } = require("node:crypto");
const { readCaptcha } = require("./orbitCloudHumanLogin.cjs");
class TeamLoginCaptcha extends Error {
  constructor(flow) { super("TEAM_CAPTCHA_REQUIRED"); this.flow = flow; }
}
const { ORBIT_CLOUD_ORIGIN } = require("./orbitCloudAuth.cjs");
const {
  createIdentity, restoreIdentity, deriveAccountKey, sealFor, openTeamKey, newInviteCode,
  inviteSecrets, sealInvite, openInvite, inviteTag, fingerprint,
} = require("./orbitTeamCrypto.cjs");
const {
  openVault, sealVault, protectCredentials, listHosts, writeHost, removeHost, readHostCredentials,
} = require("./orbitTeamVault.cjs");

const SESSION_IDLE_MS = 15 * 60_000;
const INVITE_TTL_MS = 7 * 86400_000;
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const ROLES = ["owner", "admin", "member", "viewer"];
const teamManager = (role) => role === "owner" || role === "admin";

function uuid(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error("TEAM_INVALID_REQUEST");
  }
  return value;
}

function inviteId(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{32}$/.test(value)) throw new Error("TEAM_INVALID_REQUEST");
  return value;
}

function teamIdSegment(value) {
  if (typeof value !== "string" || !/^t-[0-9a-f]{32}$/.test(value)) throw new Error("TEAM_INVALID_REQUEST");
  return value;
}

function inviteRole(role) {
  if (role === "owner" || !ROLES.includes(role)) throw new Error("TEAM_INVALID_REQUEST");
  return role;
}

function nameInput(value) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 100) {
    throw new Error("TEAM_INVALID_NAME");
  }
  return value.trim();
}

function rejectCode(response, body, authCheck) {
  if (authCheck && response.status === 401) return "TEAM_BAD_PASSWORD";
  if (response.status === 401) return "SESSION_EXPIRED";
  if (response.status === 402) return "TEAM_SUBSCRIPTION_EXPIRED";
  if (response.status === 403 && body?.code === "EMAIL_VERIFICATION_REQUIRED") return "TEAM_EMAIL_VERIFICATION_REQUIRED";
  if (response.status === 403) return "TEAM_PERMISSION_DENIED";
  if (response.status === 404) return "TEAM_NOT_FOUND";
  if (["TEAM_ROTATION_REQUIRED", "TEAM_SEAT_LIMIT", "TEAM_INVITE_LIMIT", "TEAM_OWNER_LIMIT", "TEAM_TRANSFER_UNAVAILABLE"].includes(body?.code)) return body.code;
  if (response.status === 409 || response.status === 412) return "TEAM_CONFLICT";
  if (response.status === 429) return "TEAM_RATE_LIMITED";
  if (body?.code === "ACCOUNT_SUSPENDED") return "TEAM_PERMISSION_DENIED";
  return "TEAM_REQUEST_FAILED";
}

async function readJson(response) {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new Error("TEAM_RESPONSE_TOO_LARGE");
  }
  const parts = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new Error("TEAM_RESPONSE_TOO_LARGE");
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    return null;
  }
}

function createOrbitTeams({ fetch, trust, origin = ORBIT_CLOUD_ORIGIN, openHost, openExternal }) {
  const sessions = new Map();
  const captchas = new Map();
  const inFlight = new Map();
  const inFlightTokens = new WeakMap();
  const background = new WeakSet();

  function clearSession(id) {
    const session = sessions.get(id);
    clearTimeout(session?.timer);
    sessions.delete(id);
  }

  function lock(id) {
    captchas.delete(id);
    clearSession(id);
    inFlight.get(id)?.abort();
  }

  function lockToken(id, token) {
    if (captchas.get(id)?.token === token) captchas.delete(id);
    if (sessions.get(id)?.token === token) clearSession(id);
    const request = inFlight.get(id);
    if (request && inFlightTokens.get(request) === token) request.abort();
  }

  function revokeToken(token) {
    for (const id of new Set([...sessions.keys(), ...inFlight.keys(), ...captchas.keys()])) lockToken(id, token);
  }

  function lockAll() {
    for (const id of new Set([...sessions.keys(), ...inFlight.keys(), ...captchas.keys()])) lock(id);
  }

  function touchSession(id, session) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => clearSession(id), SESSION_IDLE_MS);
    session.timer.unref?.();
  }

  function makeRequest(token, signal) {
    return async (path, method = "GET", body, authCheck = false, requestToken = token) => {
      let response;
      try {
        response = await fetch(new URL(path, origin).href, {
          method,
          headers: {
            Accept: "application/json",
            Authorization: "Bearer " + requestToken,
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
        });
      } catch {
        signal.throwIfAborted();
        throw new Error("TEAM_NETWORK_ERROR");
      }
      const result = await readJson(response);
      signal.throwIfAborted();
      if (authCheck && path === "/api/auth/login" && response.status === 403 && result?.code === "captcha_required") {
        let flow;
        try { flow = readCaptcha(result.captcha, origin); } catch { throw new Error("TEAM_CAPTCHA_UNAVAILABLE"); }
        throw new TeamLoginCaptcha(flow);
      }
      if (path === "/api/auth/login/captcha/poll" && [400,410].includes(response.status)) throw new Error("TEAM_CAPTCHA_EXPIRED");
      if (!response.ok) throw new Error(rejectCode(response, result, authCheck));
      if (response.status !== 204 && result === null) throw new Error("TEAM_REQUEST_FAILED");
      return result;
    };
  }

  async function unlockIdentity(request, password, captchaProof) {
    const account = await request("/api/auth/me");
    const id = uuid(account.id);
    if (typeof account.email !== "string" || !account.email) throw new Error("TEAM_REQUEST_FAILED");
    const remote = await request("/api/identity");
    const syncKey = await deriveAccountKey(password, account.email, "sync");
    try {
      if (remote.publicKey || remote.encPrivateKey) {
        return { id, email: account.email, identity: restoreIdentity(syncKey, remote) };
      }
      // A new account has no encrypted private key with which to verify the
      // password. Authenticate it before creating an identity that cannot be replaced.
      const authKey = await deriveAccountKey(password, account.email, "auth");
      try {
        const proof = await request("/api/auth/login", "POST", {
          email: account.email, authKey: authKey.toString("base64"), ...(captchaProof ? {captchaProof} : {}), deviceName: "OrbitSSH Team identity",
        }, true);
        if (proof.token) {
          // A password-only account issued an extra session during the check.
          try {
            if (proof.user?.id !== id) throw new Error("TEAM_IDENTITY_INVALID");
          } finally {
            await request("/api/auth/logout", "POST", undefined, false, proof.token).catch(() => {});
          }
        } else if (proof.totpRequired !== true || typeof proof.challenge !== "string") {
          throw new Error("TEAM_BAD_PASSWORD");
        }
      } finally {
        authKey.fill(0);
      }
      const fresh = createIdentity(syncKey);
      try {
        await request("/api/identity", "PUT", {
          publicKey: fresh.identity.publicKey, encPrivateKey: fresh.encPrivateKey,
        });
        return { id, email: account.email, identity: fresh.identity };
      } catch (error) {
        if (error.message !== "TEAM_CONFLICT") throw error;
        const current = await request("/api/identity");
        return { id, email: account.email, identity: restoreIdentity(syncKey, current) };
      }
    } finally {
      syncKey.fill(0);
    }
  }

  async function withKeys(request, session, teamPath, use) {
    const envelope = await request(teamPath + "/keys");
    if (!ROLES.includes(envelope.role)) throw new Error("TEAM_INVALID_REQUEST");
    let team;
    let credential;
    try {
      team = openTeamKey(session.identity, envelope.sealedTeamKey);
      if (envelope.role !== "viewer" && envelope.sealedCredKey) {
        credential = openTeamKey(session.identity, envelope.sealedCredKey);
      }
      return await use({
        team, credential, role: envelope.role,
        keyEpoch: envelope.keyEpoch ?? 0,
        rotationRequired: envelope.rotationRequired,
      });
    } finally {
      team?.fill(0);
      credential?.fill(0);
    }
  }

  async function loadVault(request, teamPath, key) {
    const snapshot = await request(teamPath + "/vault");
    if (!Number.isSafeInteger(snapshot.version) || snapshot.version < 0) {
      throw new Error("TEAM_INVALID_VAULT");
    }
    return {
      vault: openVault(key, snapshot.ciphertext, snapshot.version),
      version: snapshot.version,
      updatedAt: snapshot.updatedAt,
    };
  }

  async function listMembers(request, session, teamId, teamPath) {
    const members = await request(teamPath + "/members");
    return trust.observe(session.id, teamId, members.map(member => {
      if (!ROLES.includes(member.role)) throw new Error("TEAM_INVALID_REQUEST");
      return { ...member, userId: uuid(member.userId) };
    }));
  }

  function trustedKey(member, session) {
    if (!member?.publicKey || member.pinState === "mismatch" ||
      (member.userId === session.id && member.publicKey !== session.identity.publicKey)) {
      throw new Error("TEAM_PEER_KEY_CHANGED");
    }
    return member.publicKey;
  }

  function requireManager(keys) {
    if (!teamManager(keys.role) || !keys.credential) throw new Error("TEAM_PERMISSION_DENIED");
  }

  function needsRotation(keys, session, teamId) {
    // Older servers do not report rotation state. Keep a pre-migration
    // interruption until the server confirms a successful key change.
    return keys.rotationRequired === true ||
      ((!keys.keyEpoch || keys.rotationRequired == null) && Boolean(trust.read(session.id).rotation[teamId]));
  }

  function requireWriter(keys, session, teamId) {
    if (!keys.credential) throw new Error("TEAM_PERMISSION_DENIED");
    if (needsRotation(keys, session, teamId)) throw new Error("TEAM_ROTATION_REQUIRED");
  }

  async function rotate(request, session, teamId, teamPath, keys, members, current) {
    requireManager(keys);
    const nextTeam = randomBytes(32);
    const nextCredential = randomBytes(32);
    try {
      const sealed = members.map(member => {
        const publicKey = trustedKey(member, session);
        return {
          userId: member.userId,
          sealedTeamKey: sealFor(publicKey, nextTeam),
          sealedCredKey: member.role === "viewer" ? null : sealFor(publicKey, nextCredential),
        };
      });
      protectCredentials(current.vault, nextCredential, keys.credential);
      const ciphertext = sealVault(nextTeam, current.vault);
      const invites = keys.rotationRequired == null ? await request(teamPath + "/invite-codes") : [];
      // A code issued before rotation carries the old vault key. Revoke all
      // unused codes before sending the replacement keys.
      for (const invite of invites) {
        if (invite.usedAt == null && invite.expiresAt > Date.now()) {
          await request(teamPath + "/invite-codes/" + inviteId(invite.codeId), "DELETE");
        }
      }
      await request(teamPath + "/rotate", "POST", {
        baseVersion: current.version, ciphertext, members: sealed,
      });
      trust.setRotationRequired(session.id, teamId, false);
    } finally {
      nextTeam.fill(0);
      nextCredential.fill(0);
    }
  }

  async function run(senderId, token, command) {
    if (command?.kind === "lock") {
      if (typeof token === "string" && token) lockToken(senderId, token);
      return null;
    }
    if (typeof token !== "string" || !/^[A-Za-z0-9._-]{1,8192}$/.test(token)) {
      throw new Error("SESSION_EXPIRED");
    }
    const previous = inFlight.get(senderId);
    const passive = command?.kind === "poll" || command?.kind === "inspect";
    if (previous && !previous.signal.aborted) {
      if (passive || !background.has(previous)) throw new Error("TEAM_BUSY");
      previous.abort();
    }
    const controller = new AbortController();
    if (passive) background.add(controller);
    inFlightTokens.set(controller, token);
    inFlight.set(senderId, controller);
    const request = makeRequest(token, controller.signal);
    try {
      let session = sessions.get(senderId);
      if (session?.token !== token) {
        clearSession(senderId);
        session = undefined;
      }
      let stored = captchas.get(senderId);
      if (stored && (stored.token !== token || stored.flow.expiresAt <= Date.now())) {
        captchas.delete(senderId);
        stored = undefined;
      }
      if (command?.kind === "openUnlockVerification") {
        if (!stored || stored.flow.challengeId !== command.captchaId) throw new Error("TEAM_CAPTCHA_EXPIRED");
        try { await openExternal(stored.flow.url); } catch { throw new Error("TEAM_CAPTCHA_BROWSER_FAILED"); }
        return null;
      }
      if (command?.kind === "unlock") {
        clearSession(senderId);
        let captchaProof;
        if (command.captchaId !== undefined) {
          if (!stored || stored.flow.challengeId !== command.captchaId) throw new Error("TEAM_CAPTCHA_EXPIRED");
          captchaProof = {challengeId: stored.flow.challengeId, pollToken: stored.flow.pollToken};
          const status = await request("/api/auth/login/captcha/poll", "POST", captchaProof);
          if (status?.status !== "ready") throw new Error(status?.status === "pending" ? "TEAM_CAPTCHA_PENDING" : "TEAM_CAPTCHA_UNAVAILABLE");
        }
        captchas.delete(senderId); // single-use, never replay if the password request times out
        try {
          session = { ...await unlockIdentity(request, command.password, captchaProof), token };
        } catch (err) {
          if (!(err instanceof TeamLoginCaptcha)) throw err;
          controller.signal.throwIfAborted();
          captchas.set(senderId, {token, flow: err.flow});
          return {type: "human", challengeId: err.flow.challengeId, expiresAt: err.flow.expiresAt};
        }
        controller.signal.throwIfAborted();
        sessions.set(senderId, session);
        touchSession(senderId, session);
        return null;
      }
      if (command?.kind === "list" || command?.kind === "poll") {
        const [teams, invites] = await Promise.all([request("/api/teams"), request("/api/teams/invites")]);
        return { teams, invites, unlocked: sessions.get(senderId) === session && Boolean(session) };
      }
      if (!session) throw new Error("TEAM_LOCKED");
      // Background inspection never extends the idle timeout.
      if (command.kind !== "inspect") touchSession(senderId, session);

      if (command.kind === "create") {
        const name = nameInput(command.name);
        const team = randomBytes(32);
        const credential = randomBytes(32);
        try {
          return await request("/api/teams", "POST", {
            name, sealedTeamKey: sealFor(session.identity.publicKey, team),
            sealedCredKey: sealFor(session.identity.publicKey, credential),
          });
        } finally {
          team.fill(0);
          credential.fill(0);
        }
      }
      if (command.kind === "peekInvite" || command.kind === "join") {
        const code = inviteSecrets(command.code);
        try {
          const { teamId, teamName, role, encKeys, expiresAt } = await request("/api/teams/join/peek", "POST", {
            codeId: code.id,
          });
          teamIdSegment(teamId);
          inviteRole(role);
          const keys = openInvite(code.key, teamId, role, encKeys);
          try {
            if (command.kind === "join") {
              if (command.teamId !== teamId || command.role !== role) throw new Error("TEAM_INVITE_CHANGED");
              const publicKey = session.identity.publicKey;
              await request("/api/teams/join", "POST", {
                codeId: code.id,
                sealedTeamKey: sealFor(publicKey, keys.team),
                sealedCredKey: keys.credential && sealFor(publicKey, keys.credential),
                joinTag: inviteTag(code.key, teamId, code.id, session.id, publicKey),
              });
            }
            return { teamId, teamName, role, expiresAt };
          } finally {
            keys.team.fill(0);
            keys.credential?.fill(0);
          }
        } finally {
          code.key.fill(0);
        }
      }

      const teamId = teamIdSegment(command.teamId);
      const teamPath = "/api/teams/" + teamId;
      if (command.kind === "accept" || command.kind === "decline" || command.kind === "leave") {
        await request(teamPath + "/" + command.kind, "POST", {});
        return null;
      }
      if (command.kind === "deleteTeam" || command.kind === "transfer") {
        const authKey = await deriveAccountKey(command.password, session.email, "auth");
        try {
          const proof = authKey.toString("base64");
          if (command.kind === "deleteTeam") await request(teamPath, "DELETE", { authKey: proof }, true);
          else await request(teamPath + "/transfer", "POST", { authKey: proof, toUserId: uuid(command.userId) }, true);
          return null;
        } finally {
          authKey.fill(0);
        }
      }
      return await withKeys(request, session, teamPath, async keys => {
        switch (command.kind) {
          case "inspect":
          case "details": {
            const [members, codes] = await Promise.all([
              listMembers(request, session, teamId, teamPath),
              teamManager(keys.role) ? request(teamPath + "/invite-codes") : [],
            ]);
            const { vault, version, updatedAt } = await loadVault(request, teamPath, keys.team);
            if (sessions.get(senderId) !== session) throw new Error("TEAM_LOCKED");
            return {
              members: members.map(({ publicKey: _key, joinTag: _tag, ...member }) => member),
              codes, hosts: listHosts(vault), version, updatedAt, role: keys.role,
              rotationRequired: needsRotation(keys, session, teamId),
            };
          }
          case "history": {
            requireManager(keys);
            const rows = await request(teamPath + "/vault/versions");
            if (!Array.isArray(rows)) throw new Error("TEAM_INVALID_VAULT");
            return rows.filter(row => Number.isSafeInteger(row.version) && row.version >= Math.max(keys.keyEpoch, 1))
              .map(({ version, updatedAt, size, current }) => ({ version, updatedAt, size, current }));
          }
          case "restore": {
            requireManager(keys);
            requireWriter(keys, session, teamId);
            const { version, baseVersion } = command;
            if (!Number.isSafeInteger(version) || !Number.isSafeInteger(baseVersion) ||
              version < Math.max(1, keys.keyEpoch) || version >= baseVersion) throw new Error("TEAM_CONFLICT");
            const snapshot = await request(teamPath + "/vault/versions/" + version);
            if (snapshot.version !== version || snapshot.current) throw new Error("TEAM_CONFLICT");
            const vault = openVault(keys.team, snapshot.ciphertext, version);
            if (vault.credsProtected !== true) protectCredentials(vault, keys.credential);
            // Never roll back the revision or replace a concurrent update.
            await request(teamPath + "/vault", "POST", { baseVersion, ciphertext: sealVault(keys.team, vault) });
            return null;
          }
          case "createInvite": {
            requireManager(keys);
            requireWriter(keys, session, teamId);
            const role = inviteRole(command.role);
            const displayCode = newInviteCode();
            const code = inviteSecrets(displayCode);
            const expiresAt = Date.now() + INVITE_TTL_MS;
            try {
              trust.storeInvite(session.id, teamId, code, expiresAt);
              await request(teamPath + "/invite-codes", "POST", {
                codeId: code.id, role, expiresAt, keyEpoch: keys.keyEpoch,
                encKeys: sealInvite(code.key, teamId, role, keys.team, keys.credential),
              });
              return { code: displayCode, role, expiresAt };
            } finally {
              code.key.fill(0);
            }
          }
          case "revokeInvite":
            requireManager(keys);
            await request(teamPath + "/invite-codes/" + inviteId(command.codeId), "DELETE");
            return null;
          case "rename":
            requireManager(keys);
            await request(teamPath, "POST", { name: nameInput(command.name) });
            return null;
          case "setRole":
          case "removeMember":
          case "trustMember":
          case "rotate": {
            requireManager(keys);
            const members = await listMembers(request, session, teamId, teamPath);
            if (command.kind === "rotate") {
              await rotate(request, session, teamId, teamPath, keys, members, await loadVault(request, teamPath, keys.team));
              return null;
            }
            const target = members.find(member => member.userId === uuid(command.userId));
            if (!target) throw new Error("TEAM_NOT_FOUND");
            if (command.kind === "trustMember") {
              if (!target.publicKey || fingerprint(target.publicKey) !== command.fingerprint) {
                throw new Error("TEAM_PEER_KEY_CHANGED");
              }
              trust.trustPeer(session.id, target);
              return null;
            }
            if (target.userId === session.id || target.role === "owner" ||
              (keys.role === "admin" && target.role === "admin")) {
              throw new Error("TEAM_PERMISSION_DENIED");
            }
            const role = command.kind === "setRole" ? inviteRole(command.role) : null;
            if (role === target.role) return null;
            const rotates = !target.pending && (role === null || (role === "viewer" && target.role !== "viewer"));
            const rotationMembers = role === null ? members.filter(member => member !== target)
              : members.map(member => member === target ? { ...member, role } : member);
            const current = rotates ? await loadVault(request, teamPath, keys.team) : null;
            if (rotates) {
              rotationMembers.forEach(member => trustedKey(member, session));
              if (keys.rotationRequired == null) trust.setRotationRequired(session.id, teamId, true);
            }
            const memberPath = teamPath + "/members/" + target.userId;
            if (role === null) {
              await request(memberPath, "DELETE");
            } else {
              const sealedCredKey = role === "viewer" || target.role !== "viewer" ? null
                : sealFor(trustedKey(target, session), keys.credential);
              await request(memberPath, "POST", { role, sealedCredKey, keyEpoch: keys.keyEpoch });
            }
            if (rotates) {
              try {
                await rotate(request, session, teamId, teamPath, keys, rotationMembers, current);
              } catch (error) {
                if (error.message === "TEAM_SUBSCRIPTION_EXPIRED") return null;
                // The membership change may have succeeded. Preserve the
                // rotation marker and require a retry before writing.
                throw new Error("TEAM_ROTATION_REQUIRED");
              }
            }
            return null;
          }
          case "saveHost":
          case "removeHost": {
            requireWriter(keys, session, teamId);
            const { vault, version } = await loadVault(request, teamPath, keys.team);
            if (version !== command.baseVersion) throw new Error("TEAM_CONFLICT");
            if (vault.credsProtected !== true) protectCredentials(vault, keys.credential);
            if (command.kind === "saveHost") writeHost(vault, command.host, keys.credential);
            else removeHost(vault, command.hostId);
            await request(teamPath + "/vault", "POST", { baseVersion: version, ciphertext: sealVault(keys.team, vault) });
            return null;
          }
          case "openHost": {
            if (keys.role === "viewer" || !keys.credential) throw new Error("TEAM_PERMISSION_DENIED");
            const { vault } = await loadVault(request, teamPath, keys.team);
            const host = readHostCredentials(vault, command.hostId, keys.credential);
            controller.signal.throwIfAborted();
            await openHost(host, controller.signal);
            return null;
          }
          default:
            throw new Error("TEAM_INVALID_REQUEST");
        }
      });
    } catch (error) {
      if (passive && controller.signal.aborted) throw new Error("TEAM_BUSY");
      if (error.message === "SESSION_EXPIRED" && inFlight.get(senderId) === controller) clearSession(senderId);
      if (/^(TEAM_[A-Z_]+|SESSION_EXPIRED)$/.test(error.message)) throw error;
      throw new Error("TEAM_REQUEST_FAILED");
    } finally {
      if (inFlight.get(senderId) === controller) inFlight.delete(senderId);
    }
  }

  return { run, lock, lockToken, revokeToken, lockAll };
}

module.exports = { createOrbitTeams };
