import test from "node:test";
import assert from "node:assert/strict";
import type { Host } from "../types";
import { planSshProtocolRemoval, resolveSelectedHostTestProtocol } from "./HostDetailsPanel.helpers";

const host = (overrides: Partial<Host> = {}): Host => ({
  id: "synthetic", label: "Test host", hostname: "test.example.invalid",
  port: 2222, username: "ssh-user", tags: [], os: "linux", protocol: "ssh",
  ...overrides,
});

test("removing SSH cannot discard multiple other protocols", () => {
  const value = host({
    rdpConfig: { enabled: true, port: 3390, tunnelViaHostSsh: false },
    vncConfig: { enabled: true, port: 5901, tunnelViaHostSsh: false },
    telnetEnabled: true, telnetPort: 2323,
  });
  const before = structuredClone(value);
  assert.deepEqual(planSshProtocolRemoval(value, value), { ok: false, reason: "multiple" });
  assert.deepEqual(value, before);
});

test("removing SSH cannot silently turn tunneled RDP/VNC into a direct destination", () => {
  const rdp = host({ rdpConfig: { enabled: true, tunnelTargetHost: "inside.example.invalid" } });
  const vnc = host({ vncConfig: { enabled: true, tunnelViaHostSsh: true } });
  assert.deepEqual(planSshProtocolRemoval(rdp, rdp), { ok: false, reason: "tunnel" });
  assert.deepEqual(planSshProtocolRemoval(vnc, vnc), { ok: false, reason: "tunnel" });
});

test("direct companion promotion uses its own port and identity, not the SSH credential", () => {
  const value = host({
    username: "ssh-user", identityId: "old-ssh-identity", password: "synthetic-old-ssh",
    rdpConfig: { enabled: true, port: 3390, identityId: "rdp-identity", tunnelViaHostSsh: false },
  });
  const plan = planSshProtocolRemoval(value, value);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.protocol, "rdp");
  assert.equal(plan.patch.port, 3390);
  assert.equal(plan.patch.identityId, "rdp-identity");
  assert.equal(plan.patch.password, undefined);
});

test("direct companion without shared credentials never carries the SSH password or identity", () => {
  const value = host({
    password: "synthetic-ssh", identityId: "ssh-identity",
    vncConfig: { enabled: true, username: "desktop-user", useHostCredentials: false, tunnelViaHostSsh: false },
  });
  const plan = planSshProtocolRemoval(value, value);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.patch.port, 5900);
  assert.equal(plan.patch.username, "desktop-user");
  assert.equal(plan.patch.identityId, "");
  assert.equal(plan.patch.password, undefined);
  assert.equal(plan.patch.savePassword, false);
  const draftPlan = planSshProtocolRemoval(value, value, { vnc: { username: "draft-user", password: "synthetic-vnc" } });
  assert.equal(draftPlan.ok, true);
  if (!draftPlan.ok) return;
  assert.equal(draftPlan.patch.password, "synthetic-vnc");
  assert.equal(draftPlan.patch.username, "draft-user");
});

test("sole Telnet promotion keeps its port and filters the SSH entry", () => {
  const value = host({ telnetEnabled: true, telnetPort: 2323, protocols: [{ protocol: "ssh", enabled: true, port: 2222 }] });
  const plan = planSshProtocolRemoval(value, value);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.protocol, "telnet");
  assert.equal(plan.patch.port, 2323);
  assert.equal(plan.patch.telnetPort, 2323);
  assert.deepEqual(plan.patch.protocols, []);
});

test("test connection never substitutes SSH for enabled Telnet or an inactive tab", () => {
  const value = host({ telnetEnabled: true, rdpConfig: { enabled: true } });
  assert.equal(resolveSelectedHostTestProtocol(value, "telnet"), null);
  assert.equal(resolveSelectedHostTestProtocol(value, "vnc"), null);
  assert.equal(resolveSelectedHostTestProtocol(value, "rdp"), "rdp");
  assert.equal(resolveSelectedHostTestProtocol(value, "ssh"), "ssh");
  const primary = host({ protocol: "telnet", port: 2323, protocols: [{ protocol: "ssh", enabled: true, port: 2222 }] });
  assert.equal(resolveSelectedHostTestProtocol(primary, "ssh"), null);
});
