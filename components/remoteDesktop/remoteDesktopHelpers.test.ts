import assert from 'node:assert/strict';
import test from 'node:test';
import {
  handleTerminalDataCaptureImpl,
  stampRemoteDesktopSessionEndTimes,
} from '../../application/app/AppHandlers';
import { selectConnectionLogForTerminalDataCapture } from '../../domain/connectionLog';
import type { ConnectionLog } from '../../domain/models';
import type { Host, TerminalSession } from '../../types';
import {
  buildRemoteDesktopStartPayload,
  buildSystemRemoteDesktopPayload,
  canOpenCompanionRemoteDesktopSftp,
  computeClipboardUploadProgress,
  formatRecordingDuration,
  formatTransferBytes,
} from './remoteDesktopHelpers';
import { resolveRemoteDesktopConnectionSpec } from '../../domain/remoteDesktop';
import { buildHostConnectionTestPlan } from '../../domain/hostConnectionTest';
import { resolveRemoteDesktopCertHost, trustKnownRemoteDesktopCert } from './knownRemoteDesktopCerts';

test('formatTransferBytes formats zero, bytes, KB, MB, and GB cleanly', () => {
  assert.equal(formatTransferBytes(0), '0 B');
  assert.equal(formatTransferBytes(-42), '0 B');
  assert.equal(formatTransferBytes(Number.NaN), '0 B');
  assert.equal(formatTransferBytes(512), '512 B');
  assert.equal(formatTransferBytes(1024), '1 KB');
  assert.equal(formatTransferBytes(1536), '1.5 KB');
  assert.equal(formatTransferBytes(1024 * 1024 * 2.5), '2.5 MB');
  assert.equal(formatTransferBytes(1024 * 1024 * 1024 * 1.25), '1.25 GB');
});

test('computeClipboardUploadProgress aggregates multi-file high-water offsets without NaN', () => {
  const files = [{ size: 1000 }, { size: 3000 }];
  const hw = new Map<number, number>([
    [0, 1000],
    [1, 1000],
  ]);
  assert.deepEqual(computeClipboardUploadProgress(files, hw), {
    transferredBytes: 2000,
    totalBytes: 4000,
    percent: 50,
  });

  // Clamps over-reported offsets to individual file size
  hw.set(0, 9999);
  hw.set(1, 3000);
  assert.deepEqual(computeClipboardUploadProgress(files, hw), {
    transferredBytes: 4000,
    totalBytes: 4000,
    percent: 100,
  });

  // 0-byte file completes cleanly without NaN
  assert.deepEqual(computeClipboardUploadProgress([{ size: 0 }], new Map()), {
    transferredBytes: 0,
    totalBytes: 0,
    percent: 0,
  });
  assert.deepEqual(computeClipboardUploadProgress([{ size: 0 }], new Map([[0, 0]])), {
    transferredBytes: 0,
    totalBytes: 0,
    percent: 100,
  });
});

test('canOpenCompanionRemoteDesktopSftp gates SSH/Mosh/ET companions vs standalone, telnet, and plugin hosts', () => {
  const host = (protocol?: Host['protocol']): Pick<Host, 'protocol'> => ({ protocol });

  assert.equal(canOpenCompanionRemoteDesktopSftp({ remoteDesktopCompanion: true }, host(undefined)), true);
  assert.equal(canOpenCompanionRemoteDesktopSftp({ remoteDesktopCompanion: true }, host('ssh')), true);
  assert.equal(canOpenCompanionRemoteDesktopSftp({ remoteDesktopCompanion: true }, host('mosh')), true);
  assert.equal(canOpenCompanionRemoteDesktopSftp({ remoteDesktopCompanion: true }, host('et')), true);

  assert.equal(canOpenCompanionRemoteDesktopSftp({ remoteDesktopCompanion: false }, host('ssh')), false);
  assert.equal(canOpenCompanionRemoteDesktopSftp({}, host('rdp')), false);
  assert.equal(canOpenCompanionRemoteDesktopSftp({}, host('vnc')), false);
  assert.equal(canOpenCompanionRemoteDesktopSftp({ remoteDesktopCompanion: true }, host('telnet')), false);
  assert.equal(
    canOpenCompanionRemoteDesktopSftp({ remoteDesktopCompanion: true }, host('plugin:acme:proto' as Host['protocol'])),
    false,
  );
});

test('formatRecordingDuration renders MM:SS and HH:MM:SS', () => {
  assert.equal(formatRecordingDuration(0), '00:00');
  assert.equal(formatRecordingDuration(-100), '00:00');
  assert.equal(formatRecordingDuration(65_000), '01:05');
  assert.equal(formatRecordingDuration(3_723_000), '1:02:03');
});

test('stampRemoteDesktopSessionEndTimes and handleTerminalDataCaptureImpl stamp endTime on RDP/VNC close', async () => {
  const updates: Array<{ id: string; patch: Partial<ConnectionLog> }> = [];
  const logs: ConnectionLog[] = [
    {
      id: 'log-rdp',
      sessionId: 'sess-rdp',
      hostId: 'h1',
      hostLabel: 'Win RDP',
      hostname: '10.0.0.10',
      username: 'admin',
      protocol: 'rdp',
      startTime: 1000,
      localUsername: 'u',
      localHostname: 'l',
      saved: false,
    },
    {
      id: 'log-ssh',
      sessionId: 'sess-ssh',
      hostId: 'h2',
      hostLabel: 'Linux SSH',
      hostname: '10.0.0.11',
      username: 'root',
      protocol: 'ssh',
      startTime: 1000,
      localUsername: 'u',
      localHostname: 'l',
      saved: false,
    },
  ];
  const sessions = [
    { id: 'sess-rdp', protocol: 'rdp', hostname: '10.0.0.10' },
    { id: 'sess-ssh', protocol: 'ssh', hostname: '10.0.0.11' },
  ] as unknown as TerminalSession[];

  const stamped = stampRemoteDesktopSessionEndTimes(
    () => ({
      sessions,
      connectionLogs: logs,
      updateConnectionLog: (id: string, patch: Partial<ConnectionLog>) => {
        updates.push({ id, patch });
      },
    }),
    ['sess-rdp', 'sess-ssh'],
  );

  assert.equal(stamped, 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 'log-rdp');
  assert.ok(typeof updates[0].patch.endTime === 'number' && updates[0].patch.endTime > 0);
  assert.equal('terminalData' in updates[0].patch, false);

  updates.length = 0;
  await handleTerminalDataCaptureImpl(
    () => ({
      IS_DEV: false,
      sessions,
      connectionLogs: logs,
      selectConnectionLogForTerminalDataCapture,
      updateConnectionLog: (id: string, patch: Partial<ConnectionLog>) => {
        updates.push({ id, patch });
      },
    }),
    'sess-rdp',
    '',
  );
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 'log-rdp');
  assert.ok(typeof updates[0].patch.endTime === 'number' && updates[0].patch.endTime > 0);
  assert.equal('terminalData' in updates[0].patch, false);
});

test('buildSystemRemoteDesktopPayload passes RDP password via payload without embedding it in rdpContent', () => {
  const rdpHost = {
    id: 'rdp-1',
    label: 'Prod Win',
    hostname: '10.10.0.5',
    port: 3389,
    username: 'CORP\\alice',
    password: 'VaultedPassword123!',
    group: '',
    tags: [],
    os: 'windows',
    protocol: 'rdp',
  } as unknown as Host;

  const vaultedPayload = buildSystemRemoteDesktopPayload({
    host: rdpHost,
    protocol: 'rdp',
    keys: [],
    identities: [],
  });

  assert.equal(vaultedPayload.protocol, 'rdp');
  assert.equal(vaultedPayload.username, 'alice');
  assert.equal(vaultedPayload.domain, 'CORP');
  assert.equal(vaultedPayload.password, 'VaultedPassword123!');
  assert.ok(vaultedPayload.rdpContent);
  assert.equal(vaultedPayload.rdpContent.includes('VaultedPassword123!'), false);
  assert.match(vaultedPayload.rdpContent, /^prompt for credentials:i:1\r?$/m);

  // Runtime credentials override (typed in auth dialog)
  const runtimePayload = buildSystemRemoteDesktopPayload({
    host: rdpHost,
    protocol: 'rdp',
    keys: [],
    identities: [],
    credentials: {
      username: 'localadmin',
      domain: '',
      password: 'TypedRuntimePassword!',
    },
  });

  assert.equal(runtimePayload.username, 'localadmin');
  assert.equal(runtimePayload.domain, undefined);
  assert.equal(runtimePayload.password, 'TypedRuntimePassword!');
  assert.ok(runtimePayload.rdpContent);
  assert.equal(runtimePayload.rdpContent.includes('TypedRuntimePassword!'), false);
  assert.match(runtimePayload.rdpContent, /^username:s:localadmin\r?$/m);

  // VNC never passes password on the system client payload
  const vncHost = {
    ...rdpHost,
    id: 'vnc-1',
    port: 5900,
    protocol: 'vnc',
  } as unknown as Host;

  const vncPayload = buildSystemRemoteDesktopPayload({
    host: vncHost,
    protocol: 'vnc',
    keys: [],
    identities: [],
    credentials: {
      username: 'bob',
      domain: '',
      password: 'VncPasswordShouldNotPass',
    },
  });

  assert.equal(vncPayload.protocol, 'vnc');
  assert.equal(vncPayload.password, undefined);
  assert.equal(vncPayload.rdpContent, undefined);
});

test('buildRemoteDesktopStartPayload merges ephemeral extraKnownCertFingerprints without altering expectedCertFingerprint', () => {
  const rdpHost = {
    id: 'rdp-grd',
    label: 'Ubuntu GRD',
    hostname: '192.168.242.142',
    port: 3389,
    username: 'alice',
    password: 'pw',
    group: '',
    tags: [],
    os: 'ubuntu',
    protocol: 'rdp',
  } as unknown as Host;

  const spec = resolveRemoteDesktopConnectionSpec(rdpHost, 'rdp', []);
  const payload = buildRemoteDesktopStartPayload({
    sessionId: 'sess-grd',
    host: rdpHost,
    spec,
    credentials: { username: 'grd-handover', password: 'otp', domain: '' },
    keys: [],
    identities: [],
    extraKnownCertFingerprints: ['aa:bb:cc:dd', 'AA:BB:CC:DD', '  '],
  });

  assert.deepEqual(payload.knownCertFingerprints, ['AA:BB:CC:DD']);
  assert.equal(payload.expectedCertFingerprint, undefined);
});

test('live tunnel payload trusts only the resolved SSH route and inner desktop target', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
  });
  try {
    const host = {
      id: 'ssh-gateway', label: 'Gateway', hostname: 'gateway.example', port: 2222,
      username: 'alice', protocol: 'ssh',
      rdpConfig: { tunnelViaHostSsh: true, tunnelTargetHost: '10.0.0.10', port: 3389 },
    } as unknown as Host;
    trustKnownRemoteDesktopCert('rdp', 'gateway.example', 3389, { fingerprintSha256: 'aa:bb' });
    trustKnownRemoteDesktopCert('rdp', '10.0.0.10', 3389, { fingerprintSha256: 'aa:bb' });
    const toPayload = (selected: Host, selectedSpec = resolveRemoteDesktopConnectionSpec(selected, 'rdp', [])) =>
      buildRemoteDesktopStartPayload({
        sessionId: 'test', host: selected, spec: selectedSpec,
        credentials: { username: 'alice', password: 'dummy', domain: '' }, keys: [], identities: [],
      });
    const payload = toPayload(host);
    assert.deepEqual(payload.knownCertFingerprints, []);
    const certHost = resolveRemoteDesktopCertHost(payload);
    trustKnownRemoteDesktopCert('rdp', certHost, 3389, { fingerprintSha256: 'cc:dd' });
    assert.equal(toPayload(host).expectedCertFingerprint, 'CC:DD');
    const other = { ...host, rdpConfig: { ...host.rdpConfig, tunnelTargetHost: '10.0.0.11' } } as Host;
    assert.deepEqual(toPayload(other).knownCertFingerprints, []);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('probe and live payloads resolve the same routed certificate pin for ordinary jumps', () => {
  const jump = {
    id: 'jump-a', label: 'Jump A', hostname: 'gateway.example', port: 2222,
    username: 'ops', protocol: 'ssh', tags: [],
  } as Host;
  const host = {
    id: 'desktop-a', label: 'Desktop A', hostname: '10.0.0.10', port: 3389,
    username: 'alice', protocol: 'rdp', tags: [], hostChain: { hostIds: [jump.id] },
  } as Host;
  const plan = buildHostConnectionTestPlan({
    host, hosts: [host, jump], keys: [], identities: [], sessionId: 'probe', bootEpoch: 1,
  });
  assert.ok(plan.ok && plan.kind === 'remote-desktop');
  const live = buildRemoteDesktopStartPayload({
    sessionId: 'live', host, spec: resolveRemoteDesktopConnectionSpec(host, 'rdp'),
    credentials: { username: 'alice', password: 'dummy', domain: '' },
    chainHosts: [jump], keys: [], identities: [],
  });
  assert.equal(resolveRemoteDesktopCertHost(plan.options), resolveRemoteDesktopCertHost(live));
  const differentJump = { ...jump, hostname: 'other.gateway' };
  const changed = buildRemoteDesktopStartPayload({
    sessionId: 'live', host, spec: resolveRemoteDesktopConnectionSpec(host, 'rdp'),
    credentials: { username: 'alice', password: 'dummy', domain: '' },
    chainHosts: [differentJump], keys: [], identities: [],
  });
  assert.notEqual(resolveRemoteDesktopCertHost(changed), resolveRemoteDesktopCertHost(live));
});
