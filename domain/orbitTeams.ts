import type { Host, KeyType } from './models';

export type OrbitTeamRole = 'owner' | 'admin' | 'member' | 'viewer';
export type OrbitInviteRole = Exclude<OrbitTeamRole, 'owner'>;

export interface OrbitTeam {
  id: string;
  name: string;
  ownerId: string;
  myRole: OrbitTeamRole;
  memberCount: number;
  seatsUsed?: number;
  seatLimit?: number;
  revision?: number;
  vaultVersion?: number;
  keyEpoch?: number;
  rotationRequired?: boolean;
  subscriptionActive?: boolean;
  subscriptionExpiresAt?: number | null;
}

export interface OrbitTeamInvitation {
  teamId: string;
  teamName: string;
  role: OrbitTeamRole;
  invitedBy?: string | null;
  invitedAt: number;
}

export interface OrbitTeamInviteCode {
  codeId: string;
  role: OrbitInviteRole;
  expiresAt: number;
  usedAt?: number | null;
}

export interface OrbitTeamInvitePreview {
  teamId: string;
  teamName: string;
  role: OrbitInviteRole;
  expiresAt: number;
}

export interface OrbitTeamMember {
  userId: string;
  email: string;
  role: OrbitTeamRole;
  pending?: boolean;
  fingerprint?: string;
  previousFingerprint?: string;
  pinState?: 'verified' | 'pinned' | 'mismatch';
}

export interface OrbitTeamHost {
  id: string;
  label: string;
  address: string;
  username: string;
  port: number;
  protocol: string;
}

export interface OrbitTeamHostInput {
  id?: string;
  label: string;
  address: string;
  username: string;
  port: number;
  password?: string;
  privateKey?: string;
}

export interface OrbitTeamConnectHost extends OrbitTeamHost {
  password?: string;
  privateKey?: string;
  keyType?: KeyType;
}

export function createOrbitTeamEphemeralHost(input: OrbitTeamConnectHost, id: string, now: number): Host {
  return {
    id, label: input.label, hostname: input.address, port: input.port, username: input.username,
    protocol: 'ssh', tags: [], os: 'linux', createdAt: now, ephemeral: true, savePassword: false,
    password: input.password,
    ...(input.privateKey ? {
      authMethod: 'key',
      identityFileId: id,
      ephemeralSshKey: {
        id, label: input.label, type: input.keyType ?? 'ED25519', privateKey: input.privateKey,
        source: 'imported', category: 'key', created: now,
      },
    } : { authMethod: input.password ? 'password' : 'auto' }),
  };
}

export interface OrbitTeamList {
  teams: OrbitTeam[];
  invites: OrbitTeamInvitation[];
  unlocked: boolean;
}

export interface OrbitTeamVersion {
  version: number;
  updatedAt: number;
  size: number;
  current: boolean;
}

export interface OrbitTeamMobileReceipt { teamId: string; grantId: string; deviceKeyId: string; expiresAtMs: number }
export interface OrbitTeamMobileGrant extends OrbitTeamMobileReceipt {
  recipientUserId: string; recipientKeyId: string; revokedAtMs: number | null; projectionRevision: number;
}

export interface OrbitTeamDetails {
  mobileProjectionAvailable?: boolean;
  members: OrbitTeamMember[];
  codes: OrbitTeamInviteCode[];
  hosts: OrbitTeamHost[];
  version: number;
  updatedAt: number | null;
  role: OrbitTeamRole;
  rotationRequired: boolean;
}

type TeamCommand<K extends string> = { kind: K; teamId: string };

export type OrbitTeamCommand =
  | { kind: 'list' | 'poll' | 'lock' }
  | { kind: 'unlock'; password: string }
  | { kind: 'create'; name: string }
  | { kind: 'peekInvite'; code: string }
  | (TeamCommand<'join'> & { code: string; role: OrbitInviteRole })
  | TeamCommand<'history' | 'inspect' | 'mobileList'>
  | (TeamCommand<'mobileRevoke'> & { grantId: string })
  | (TeamCommand<'mobilePublish'> & { recipientUserId: string; grantId?: string; baseVersion: number; pairing: string; fingerprints: Record<string,string> })
  | (TeamCommand<'restore'> & { version: number; baseVersion: number })
  | TeamCommand<'details' | 'accept' | 'decline' | 'leave' | 'rotate'>
  | (TeamCommand<'deleteTeam'> & { password: string })
  | (TeamCommand<'transfer'> & { userId: string; password: string })
  | (TeamCommand<'rename'> & { name: string })
  | (TeamCommand<'createInvite'> & { role: OrbitInviteRole })
  | (TeamCommand<'revokeInvite'> & { codeId: string })
  | (TeamCommand<'setRole'> & { userId: string; role: OrbitInviteRole })
  | (TeamCommand<'removeMember'> & { userId: string })
  | (TeamCommand<'trustMember'> & { userId: string; fingerprint: string })
  | (TeamCommand<'saveHost'> & { baseVersion: number; host: OrbitTeamHostInput })
  | (TeamCommand<'removeHost'> & { baseVersion: number; hostId: string })
  | (TeamCommand<'openHost'> & { hostId: string });

export type OrbitTeamResponse<T extends OrbitTeamCommand> =
  T extends { kind: 'list' | 'poll' } ? OrbitTeamList :
  T extends { kind: 'create' } ? OrbitTeam :
  T extends { kind: 'peekInvite' | 'join' } ? OrbitTeamInvitePreview :
  T extends { kind: 'history' } ? OrbitTeamVersion[] :
  T extends { kind: 'mobileList' } ? { grants: OrbitTeamMobileGrant[] } :
  T extends { kind: 'mobilePublish' } ? { grantId: string; projectionRevision: number; publishedCount: number; grant: OrbitTeamMobileReceipt } :
  T extends { kind: 'details' | 'inspect' } ? OrbitTeamDetails :
  T extends { kind: 'createInvite' } ? { code: string; role: OrbitInviteRole; expiresAt: number } :
  null;
