import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from 'react';
import { History, KeyRound, Plus, RefreshCw, Server, Users } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { openOrbitCloudAccountSecurity, openOrbitTeamSettings } from '../../application/state/useOrbitCloudAccount';
import { watchOrbit } from '../../application/state/orbitLiveSync';
import { onOrbitTeamLock, runOrbitTeam } from '../../application/state/orbitTeamsBridge';
import type {
  OrbitInviteRole, OrbitTeam, OrbitTeamCommand, OrbitTeamDetails, OrbitTeamHost, OrbitTeamHostInput,
  OrbitTeamInvitation, OrbitTeamInvitePreview, OrbitTeamMember, OrbitTeamResponse, OrbitTeamVersion,
} from '../../domain/orbitTeams';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';

const EMPTY_TEAMS: OrbitTeam[] = [];
const sharingActive = (team?: OrbitTeam) => !!team && team.subscriptionActive !== false
  && (team.subscriptionExpiresAt == null || team.subscriptionExpiresAt > Date.now());
const INVITE_ROLES: OrbitInviteRole[] = ['member', 'viewer', 'admin'];

type Editor =
  | { kind: 'create' | 'join' | 'invite' | 'rename' | 'deleteTeam' }
  | { kind: 'transfer'; member: OrbitTeamMember }
  | { kind: 'host'; host?: OrbitTeamHost };

interface Confirmation {
  title: string;
  description: string;
  command: OrbitTeamCommand;
}

const messageKey = (error: unknown) => {
  const code = error instanceof Error ? error.message.match(/(TEAM_[A-Z_]+|SESSION_EXPIRED)$/)?.[0] : null;
  return code || 'TEAM_REQUEST_FAILED';
};

function TeamRow({ team, current, onSelect, disabled }: {
  team: OrbitTeam;
  current: boolean;
  onSelect: () => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <Button variant={current ? 'secondary' : 'ghost'} className="h-auto w-full justify-start gap-2 whitespace-normal py-2 text-left"
      aria-pressed={current} disabled={disabled} onClick={onSelect}>
      <Users size={15} className="shrink-0" />
      <span title={team.name} className="min-w-0 flex-1 break-words">{team.name}</span>
      <span className="text-xs text-muted-foreground">{t('orbitTeams.role.' + team.myRole)}</span>
    </Button>
  );
}

export function OrbitTeamsPanel({ token, canCreate, workspace = false }: { token: string; canCreate: boolean; workspace?: boolean }) {
  const { t, resolvedLocale } = useI18n();
  const [teams, setTeams] = useState(EMPTY_TEAMS);
  const [invites, setInvites] = useState<OrbitTeamInvitation[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [captchaId, setCaptchaId] = useState<string>();
  const [selected, setSelected] = useState('');
  const [details, setDetails] = useState<OrbitTeamDetails>();
  const [error, setError] = useState('');
  const [editor, setEditor] = useState<Editor>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [history, setHistory] = useState<OrbitTeamVersion[]>();
  const [managing, setManaging] = useState(false);
  const [query, setQuery] = useState('');
  const active = useRef(true);
  const operation = useRef<symbol | undefined>(undefined);
  const epoch = useRef(0);
  const unlockId = useId();
  const hostSearchRef = useRef<HTMLInputElement>(null);
  const team = teams.find(item => item.id === selected);
  const atCapacity = !!team?.seatLimit && (team.seatsUsed ?? team.memberCount) >= team.seatLimit;
  const visibleHosts = details?.hosts.filter(host => [host.label, host.address, host.username]
    .some(value => value.toLowerCase().includes(query.trim().toLowerCase()))) ?? [];
  const canManage = details?.role === 'owner' || details?.role === 'admin';
  const activeSubscription = sharingActive(team);
  const mayCreate = canCreate && !teams.some(item => item.myRole === 'owner');
  const canEdit = unlocked && details && details.role !== 'viewer' && activeSubscription && !details.rotationRequired;
  const roleName = (role: string) => t('orbitTeams.role.' + role);
  const command = useCallback(<T extends OrbitTeamCommand,>(input: T) => runOrbitTeam(token, input), [token]);

  const resetProtected = useCallback(() => {
    ++epoch.current;
    setUnlocked(false);
    setCaptchaId(undefined);
    setHistory(undefined);
    setQuery('');
    setManaging(false);
    setDetails(undefined);
    setEditor(undefined);
    setConfirmation(undefined);
  }, []);

  const refresh = useCallback(async (preferId?: string) => {
    const generation = epoch.current;
    const current = await runOrbitTeam(token, { kind: 'list' });
    if (!active.current || generation !== epoch.current) return;
    setTeams(current.teams);
    setInvites(current.invites);
    setUnlocked(current.unlocked);
    setLoaded(true);
    const id = current.teams.some(item => item.id === preferId) ? preferId! : current.teams[0]?.id ?? '';
    setSelected(id);
    setHistory(undefined);
    setDetails(undefined);
    if (id && current.unlocked && sharingActive(current.teams.find(item => item.id === id))) {
      const snapshot = await runOrbitTeam(token, { kind: 'details', teamId: id });
      if (active.current && generation === epoch.current) setDetails(snapshot);
    }
  }, [token]);

  const perform = useCallback(async (task: () => Promise<void>) => {
    if (operation.current) return false;
    const generation = epoch.current;
    const id = Symbol();
    operation.current = id;
    setBusy(true);
    setError('');
    try {
      await task();
      return active.current && generation === epoch.current;
    } catch (failure) {
      if (active.current && generation === epoch.current) {
        const code = messageKey(failure);
        if (code === 'TEAM_LOCKED' || code === 'SESSION_EXPIRED') resetProtected();
        if (code === 'TEAM_CAPTCHA_EXPIRED' || code === 'TEAM_BAD_PASSWORD') setCaptchaId(undefined);
        setError(code);
      }
      return false;
    } finally {
      if (operation.current === id) {
        operation.current = undefined;
        if (active.current) setBusy(false);
      }
    }
  }, [resetProtected]);

  useEffect(() => {
    active.current = true;
    setLoaded(false);
    setTeams(EMPTY_TEAMS);
    setInvites([]);
    setBusy(false);
    setSelected('');
    setError('');
    resetProtected();
    const timer = window.setTimeout(() => { void perform(() => refresh()); }, 0);
    const unsubscribe = onOrbitTeamLock(resetProtected);
    return () => {
      active.current = false;
      operation.current = undefined;
      window.clearTimeout(timer);
      unsubscribe?.();
      void runOrbitTeam(token, { kind: 'lock' }).catch(() => {});
    };
  }, [token, refresh, perform, resetProtected]);

  // Updating the list must not tear down an in-flight detail request.
  // Read the current view after the network round-trip, including any open form.
  const pollingView = useEffectEvent(() => ({ editor, confirmation, team, selected, details }));

  // While editing, poll for access changes but keep the original base version.
  // Creating or joining a team does not depend on the currently selected team.
  useEffect(() => {
    if (!loaded || !unlocked || busy) return;
    let stopped = false;
    let pending = false;
    let queued = false;
    const poll = async () => {
      if (pending) { queued = true; return; }
      if (stopped || document.hidden || operation.current || !active.current) return;
      const generation = epoch.current;
      pending = true;
      try {
        const latest = await command({ kind: 'poll' });
        if (stopped || operation.current || !active.current || generation !== epoch.current) return;
        if (!latest.unlocked) { resetProtected(); return; }
        const { editor, confirmation, team, selected, details } = pollingView();
        const next = latest.teams.find(item => item.id === selected) ?? latest.teams[0];
        setInvites(latest.invites);
        setError(previous => previous === 'TEAM_NETWORK_ERROR' ? '' : previous);
        const independentForm = editor?.kind === 'create' || editor?.kind === 'join';
        if ((editor || confirmation) && team && next?.id === team.id && next.myRole === team.myRole
            && next.keyEpoch === team.keyEpoch && next.subscriptionActive === team.subscriptionActive
            && next.rotationRequired === team.rotationRequired) {
          // Keep the original base version while editing.
          return;
        }
        setTeams(latest.teams);
        if (!independentForm && (editor || confirmation)) { setEditor(undefined); setConfirmation(undefined); }
        if (next && details && team && next.id === team.id && team.revision != null &&
          next.keyEpoch === team.keyEpoch && next.revision === team.revision && next.vaultVersion === team.vaultVersion &&
          next.myRole === team.myRole && next.subscriptionActive === team.subscriptionActive &&
          next.rotationRequired === team.rotationRequired) return;
        setSelected(next?.id ?? '');
        setDetails(undefined);
        setHistory(undefined);
        if (!sharingActive(next)) return;
        const snapshot = await command({ kind: 'inspect', teamId: next.id });
        if (!stopped && !operation.current && active.current && generation === epoch.current) setDetails(snapshot);
      } catch (failure) {
        if (stopped || operation.current || !active.current || generation !== epoch.current) return;
        const code = messageKey(failure);
        if (code === 'TEAM_BUSY') return;
        if (code === 'TEAM_LOCKED' || code === 'SESSION_EXPIRED') resetProtected();
        setError(code);
      } finally {
        pending = false;
        if (queued && !stopped) { queued = false; void poll(); }
      }
    };
    const stop = watchOrbit(token, event => {
      if (event === 'teams' || event === 'ready' || event === 'all' || event === 'expired') void poll();
    });
    const timer = window.setInterval(() => void poll(), 15000);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      stopped = true;
      stop?.();
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [command, loaded, unlocked, busy, resetProtected, token]);

  const runAndRefresh = async (input: OrbitTeamCommand) => {
    const ok = await perform(async () => {
      try {
        await runOrbitTeam(token, input);
      } catch (failure) {
        if (['TEAM_ROTATION_REQUIRED', 'TEAM_CONFLICT', 'TEAM_PERMISSION_DENIED', 'TEAM_SUBSCRIPTION_EXPIRED'].includes(messageKey(failure))) await refresh(selected);
        throw failure;
      }
      await refresh(selected);
    });
    if (ok) {
      setEditor(undefined);
      setConfirmation(undefined);
    }
    return ok;
  };

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = new FormData(form).get('password');
    form.reset();
    if (typeof password !== 'string' || !password) return;
    await perform(async () => {
      const generation = epoch.current;
      const result = await runOrbitTeam(token, { kind: 'unlock', password, ...(captchaId ? { captchaId } : {}) });
      if (!active.current || generation !== epoch.current) return;
      if (result?.type === 'human') { setCaptchaId(result.challengeId); return; }
      setCaptchaId(undefined);
      await refresh(selected);
    });
  }

  function confirmMemberChange(member: OrbitTeamMember, role?: OrbitInviteRole) {
    if (!team) return;
    setConfirmation(role ? {
      title: t('orbitTeams.changeRole'),
      description: t(role === 'viewer' ? 'orbitTeams.demoteConfirm' : 'orbitTeams.roleConfirm', {
        email: member.email, role: roleName(role),
      }),
      command: { kind: 'setRole', teamId: team.id, userId: member.userId, role },
    } : {
      title: t('orbitTeams.removeMember'),
      description: t('orbitTeams.removeMemberConfirm', { email: member.email }),
      command: { kind: 'removeMember', teamId: team.id, userId: member.userId },
    });
  }

  const captchaErrors: Record<string, string> = {
    TEAM_CAPTCHA_PENDING: 'cloudSync.orbit.humanPending', TEAM_CAPTCHA_EXPIRED: 'cloudSync.orbit.challengeExpired',
    TEAM_CAPTCHA_UNAVAILABLE: 'cloudSync.orbit.humanUnavailable', TEAM_CAPTCHA_BROWSER_FAILED: 'cloudSync.orbit.humanBrowserFailed',
  };
  const errorText = t(captchaErrors[error] ?? 'orbitTeams.error.' + error);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold">{t('orbitTeams.title')}</h3>
          <p className="text-sm text-muted-foreground">{t('orbitTeams.desc')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" className="gap-1.5" disabled={busy} onClick={() => void perform(() => refresh(selected))}>
            <RefreshCw size={14} /> {t('orbitTeams.refresh')}
          </Button>
          {unlocked && <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditor({ kind: 'join' })}>
              {t('orbitTeams.join')}
            </Button>
            {mayCreate && <Button size="sm" className="gap-1.5" disabled={busy} onClick={() => setEditor({ kind: 'create' })}>
              <Plus size={14} /> {t('orbitTeams.create')}
            </Button>}
          </>}
        </div>
      </div>

      {error && !editor && <p role="alert" className="rounded-md border border-destructive/30 px-3 py-2 text-sm text-destructive">{errorText}</p>}
      {error === 'TEAM_EMAIL_VERIFICATION_REQUIRED' && !editor && <VerifyTeamEmail busy={busy} />}

      {!error && (!loaded || (busy && unlocked && teams.length > 0 && !details)) && (
        <div role="status" className="flex items-center gap-2 rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
          <RefreshCw size={16} aria-hidden="true" className="shrink-0 motion-safe:animate-spin" />
          {t('orbitTeams.loading')}
        </div>
      )}

      {loaded && !unlocked && (
        <form onSubmit={unlock} className="@container rounded-lg border bg-card p-4">
          <div className="grid grid-cols-1 gap-x-2 gap-y-1.5 @min-[30rem]:grid-cols-[minmax(0,1fr)_auto]">
            <Label className="col-span-full" htmlFor={unlockId}>{t('cloudSync.orbit.password')}</Label>
            <Input id={unlockId} aria-describedby={unlockId + '-help'} name="password" type="password"
              autoComplete="current-password" disabled={busy} required />
            <p id={unlockId + '-help'} className="col-span-full text-xs text-muted-foreground">{t('orbitTeams.unlockHelp')}</p>
            {captchaId && <div className="col-span-full my-2 space-y-2">
              <p role="status" className="text-sm">{t('cloudSync.orbit.humanTeamHint')}</p>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void perform(async () => {
                await command({kind: 'openUnlockVerification', captchaId});
              })}>{t('cloudSync.orbit.humanOpen')}</Button>
            </div>}
            <Button type="submit" disabled={busy}
              className="mt-1.5 h-auto min-h-10 gap-1.5 whitespace-normal px-3 @min-[30rem]:col-start-2 @min-[30rem]:row-start-2 @min-[30rem]:mt-0">
              <KeyRound size={15} aria-hidden="true" className="shrink-0" />
              <span>{t('orbitTeams.unlock')}</span>
            </Button>
          </div>
        </form>
      )}

      {unlocked && invites.length > 0 && <section className="divide-y rounded-lg border bg-card">
        <h4 className="px-3 py-2 text-sm font-medium">{t('orbitTeams.invites')}</h4>
        {invites.map(invite => (
          <div key={invite.teamId} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{invite.teamName}</div>
              <div className="break-words text-xs text-muted-foreground">
                {[roleName(invite.role), invite.invitedBy].filter(Boolean).join(' · ')}
              </div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" disabled={busy}
                onClick={() => void runAndRefresh({ kind: 'decline', teamId: invite.teamId })}>{t('orbitTeams.decline')}</Button>
              <Button size="sm" variant="outline" disabled={busy}
                onClick={() => void runAndRefresh({ kind: 'accept', teamId: invite.teamId })}>{t('orbitTeams.accept')}</Button>
            </div>
          </div>
        ))}
      </section>}

      {loaded && teams.length === 0 && unlocked && (
        <p className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">
          {t(canCreate ? 'orbitTeams.empty' : 'orbitTeams.emptyJoin')}
        </p>
      )}

      {teams.length > 0 && (
        <div className="grid items-start gap-3 xl:grid-cols-[14rem_minmax(0,1fr)]">
          <div className="space-y-1 rounded-lg border bg-card p-2">
            {teams.map(item => <TeamRow key={item.id} team={item} current={item.id === selected} disabled={busy}
              onSelect={() => void perform(async () => { setQuery(''); await refresh(item.id); })} />)}
          </div>
          {team && !activeSubscription && (
            <div className="space-y-2 rounded-lg border bg-card p-4">
              <h4 className="break-words font-semibold">{team.name}</h4>
              <p className="text-sm text-muted-foreground">{t('orbitTeams.teamExpired')}</p>
              <Button size="sm" variant="outline" onClick={() => void perform(openOrbitTeamSettings)}>
                {t('orbitTeams.manage')}
              </Button>
            </div>
          )}
          {team && activeSubscription && details && (
            <div className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-card p-3">
                <div className="min-w-0">
                  <h4 className="break-words font-semibold">{team.name}</h4>
                  <p className="text-xs text-muted-foreground">
                    {roleName(details.role)} · {t('orbitTeams.membersCount', { count: team.memberCount })}
                    {team.seatLimit ? ' · ' + t('orbitTeams.seats', { used: team.seatsUsed ?? team.memberCount, total: team.seatLimit }) : ''}
                    {details.updatedAt ? ' · ' + new Date(details.updatedAt).toLocaleString(resolvedLocale) : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1">
                  {canManage && activeSubscription && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditor({ kind: 'rename' })}>
                    {t('orbitTeams.rename')}
                  </Button>}
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
                    resetProtected();
                    void runOrbitTeam(token, { kind: 'lock' }).catch(() => {});
                  }}>{t('orbitTeams.lock')}</Button>
                </div>
              </div>

              {details.rotationRequired && <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                <span>{t('orbitTeams.error.TEAM_ROTATION_REQUIRED')}</span>
                {canManage && <Button size="sm" disabled={busy || !activeSubscription}
                  onClick={() => void runAndRefresh({ kind: 'rotate', teamId: team.id })}>{t('orbitTeams.rotate')}</Button>}
              </div>}

              {workspace && <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 rounded-lg bg-muted p-1">
                  <Button size="sm" className="gap-1.5" variant={!managing ? 'outline' : 'ghost'} aria-pressed={!managing} onClick={() => setManaging(false)}>
                    <Server size={14} />{t('orbitTeams.hosts')}
                  </Button>
                  <Button size="sm" className="gap-1.5" variant={managing ? 'outline' : 'ghost'} aria-pressed={managing} onClick={() => setManaging(true)}>
                    <Users size={14} />{t('orbitTeams.manage')}
                  </Button>
                </div>
                {!managing && <Input ref={hostSearchRef} className="ml-auto h-8 max-w-xs" placeholder={t('orbitTeams.search')}
                  aria-label={t('orbitTeams.search')} value={query} onChange={event => setQuery(event.target.value)} />}
              </div>}
              {(!workspace || !managing) && <>
              <section className="divide-y rounded-lg border bg-card">
                <div className="flex items-center justify-between gap-2 px-3 py-2">
                  <h4 className="text-sm font-medium">{workspace ? t('orbitTeams.hostCount', { count: visibleHosts.length }) : t('orbitTeams.hosts')}</h4>
                  {canEdit && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditor({ kind: 'host' })}>
                    <Plus size={14} /> {t('orbitTeams.addHost')}
                  </Button>}
                </div>
                {details.hosts.length === 0 && <p className="px-3 py-4 text-sm text-muted-foreground">{t('orbitTeams.noHosts')}</p>}
                {details.hosts.length > 0 && !visibleHosts.length && (
                  <div className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <p role="status" className="text-sm text-muted-foreground">{t('orbitTeams.noMatch')}</p>
                    <Button type="button" size="sm" variant="ghost" onClick={() => {
                      setQuery('');
                      hostSearchRef.current?.focus();
                    }}>{t('common.clear')}</Button>
                  </div>
                )}
                {visibleHosts.map(host => (
                  <div key={host.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <Server size={16} className="text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{host.label}</div>
                      <div className="truncate font-mono text-xs text-muted-foreground">
                        {[host.username, host.address].filter(Boolean).join('@')}:{host.port}
                      </div>
                    </div>
                    {details.role !== 'viewer' && host.protocol === 'ssh' && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform(async () => {
                        await runOrbitTeam(token, { kind: 'openHost', teamId: team.id, hostId: host.id });
                      })}>{t('orbitTeams.connectHost')}</Button>
                    )}
                    {canEdit && <>
                      {host.protocol === 'ssh' && <Button size="sm" variant="ghost" disabled={busy}
                        onClick={() => setEditor({ kind: 'host', host })}>{t('action.edit')}</Button>}
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmation({
                        title: t('orbitTeams.removeHost'),
                        description: t('orbitTeams.removeHostConfirm', { name: host.label }),
                        command: { kind: 'removeHost', teamId: team.id, baseVersion: details.version, hostId: host.id },
                      })}>{t('orbitTeams.remove')}</Button>
                    </>}
                  </div>
                ))}
              </section>

              {canManage && details.version > 0 && <section className="divide-y rounded-lg border bg-card">
                <Button className="w-full justify-start gap-2" variant="ghost" size="sm" disabled={busy} aria-expanded={!!history}
                  onClick={() => {
                    if (history) { setHistory(undefined); return; }
                    void perform(async () => {
                      const generation = epoch.current;
                      const rows = await command({ kind: 'history', teamId: team.id });
                      if (generation === epoch.current) setHistory(rows);
                    });
                  }}><History size={15} />{t('orbitTeams.history')} · v{details.version}</Button>
                {history && <p className="px-3 py-2 text-xs text-muted-foreground">{t('orbitTeams.historyHint')}</p>}
                {history?.map(row => <div key={row.version} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="font-medium">v{row.version}</span>
                  <span className="flex-1 text-xs text-muted-foreground">{new Date(row.updatedAt).toLocaleString(resolvedLocale)} · {Math.ceil(row.size / 1024)} KB</span>
                  {row.current ? t('orbitTeams.current') : canEdit && <Button size="sm" variant="outline" disabled={busy}
                    onClick={() => setConfirmation({
                      title: t('orbitTeams.restore'),
                      description: t('orbitTeams.restoreConfirm', { version: row.version, name: team.name, current: details.version }),
                      command: { kind: 'restore', teamId: team.id, version: row.version, baseVersion: details.version },
                    })}>{t('orbitTeams.restore')}</Button>}
                </div>)}
              </section>}
              </>}
              {(!workspace || managing) && <>
              <section className="divide-y rounded-lg border bg-card">
                <div className="flex items-center justify-between gap-2 px-3 py-2">
                  <h4 className="text-sm font-medium">{t('orbitTeams.members')}</h4>
                  {canManage && canEdit && atCapacity && <span className="text-xs text-muted-foreground">{t('orbitTeams.full')}</span>}
                  {canManage && canEdit && !atCapacity && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditor({ kind: 'invite' })}>
                    <Plus size={14} /> {t('orbitTeams.invite')}
                  </Button>}
                </div>
                {details.members.map(member => {
                  const canChange = canManage && member.role !== 'owner'
                    && (details.role !== 'admin' || member.role !== 'admin');
                  return (
                    <div key={member.userId} className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="break-words text-sm font-medium">{member.email}</div>
                        <div className="break-words text-xs text-muted-foreground">
                          {member.pending ? t('orbitTeams.pending') + ' · ' : ''}
                          {member.fingerprint ?? ''}
                        </div>
                        {member.pinState === 'mismatch' && (
                          <div className="break-all text-xs text-destructive">
                            {t('orbitTeams.peerChanged')}{member.previousFingerprint ? ' · ' + member.previousFingerprint : ''}
                          </div>
                        )}
                      </div>
                      {canManage && member.pinState === 'mismatch' && member.fingerprint && (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmation({
                          title: t('orbitTeams.trustPeer'),
                          description: t('orbitTeams.trustConfirm', { fingerprint: member.fingerprint! }),
                          command: { kind: 'trustMember', teamId: team.id, userId: member.userId, fingerprint: member.fingerprint! },
                        })}>{t('orbitTeams.trustPeer')}</Button>
                      )}
                      {canChange ? <>
                        <Select value={member.role} disabled={busy || !canEdit} onValueChange={role => confirmMemberChange(member, role as OrbitInviteRole)}>
                          <SelectTrigger aria-label={t('orbitTeams.changeRole') + ' · ' + member.email} className="h-8 w-auto min-w-24"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {INVITE_ROLES.map(role => (
                              <SelectItem key={role} value={role}>{roleName(role)}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {canEdit && details.role === 'owner' && !member.pending && member.role !== 'viewer' && (
                          <Button size="sm" variant="ghost" disabled={busy}
                            onClick={() => setEditor({ kind: 'transfer', member })}>{t('orbitTeams.transfer')}</Button>
                        )}
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => confirmMemberChange(member)}>{t('orbitTeams.remove')}</Button>
                      </> : <span className="text-xs text-muted-foreground">{roleName(member.role)}</span>}
                    </div>
                  );
                })}
                {canManage && details.codes.filter(code => !code.usedAt && code.expiresAt > Date.now()).map(code => (
                  <div key={code.codeId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
                    <span className="min-w-0 break-words">{t('orbitTeams.activeInvite', { role: roleName(code.role), date: new Date(code.expiresAt).toLocaleDateString(resolvedLocale) })}</span>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void runAndRefresh({
                      kind: 'revokeInvite', teamId: team.id, codeId: code.codeId,
                    })}>{t('orbitTeams.revoke')}</Button>
                  </div>
                ))}
              </section>

              <div className="flex flex-wrap justify-end gap-2">
                {canManage && activeSubscription && !details.rotationRequired && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmation({
                    title: t('orbitTeams.rotate'),
                    description: t('orbitTeams.rotateConfirm'),
                    command: { kind: 'rotate', teamId: team.id },
                  })}>{t('orbitTeams.rotate')}</Button>
                )}
                {details.role === 'owner' ? (
                  <Button size="sm" variant="ghost" className="text-destructive" disabled={busy}
                    onClick={() => setEditor({ kind: 'deleteTeam' })}>{t('orbitTeams.deleteTeam')}</Button>
                ) : (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmation({
                    title: t('orbitTeams.leave'),
                    description: t('orbitTeams.leaveConfirm', { name: team.name }),
                    command: { kind: 'leave', teamId: team.id },
                  })}>{t('orbitTeams.leave')}</Button>
                )}
              </div>
              </>}
            </div>
          )}
        </div>
      )}

      {confirmation && <ConfirmDialog open title={confirmation.title} message={confirmation.description}
        confirmLabel={t('orbitTeams.confirm')} busy={busy}
        destructive={['removeHost', 'removeMember', 'leave'].includes(confirmation.command.kind)}
        onOpenChange={open => { if (!open && !busy) setConfirmation(undefined); }}
        onConfirm={() => { const input = confirmation.command; setConfirmation(undefined); void runAndRefresh(input); }} />}

      {editor && <TeamEditorDialog editor={editor} team={team} details={details} busy={busy} error={error ? errorText : ''}
        needsEmailVerification={error === 'TEAM_EMAIL_VERIFICATION_REQUIRED'}
        onClose={() => { setEditor(undefined); setError(''); }} command={command} perform={perform}
        onDone={async (id) => { setEditor(undefined); await refresh(id ?? selected); }} />}
    </div>
  );
}

interface TeamEditorProps {
  editor: Editor;
  team?: OrbitTeam;
  details?: OrbitTeamDetails;
  busy: boolean;
  error: string;
  needsEmailVerification: boolean;
  onClose: () => void;
  command: <T extends OrbitTeamCommand>(input: T) => Promise<OrbitTeamResponse<T>>;
  perform: (task: () => Promise<void>) => Promise<boolean>;
  onDone: (id?: string) => Promise<void>;
}

// Shared by pending-invite acceptance (outside the editor) and team creation.
function VerifyTeamEmail({ busy }: { busy: boolean }) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  return <>
    <Button type="button" variant="secondary" disabled={busy} onClick={() => {
      setFailed(false);
      void openOrbitCloudAccountSecurity().catch(() => setFailed(true));
    }}>{t('orbitTeams.verifyEmail')}</Button>
    {failed && <p role="alert" className="text-sm text-destructive">{t('cloudSync.orbit.openAccountFailed')}</p>}
  </>;
}

function TeamEditorDialog({ editor, team, details, busy, error, needsEmailVerification, onClose, command, perform, onDone }: TeamEditorProps) {
  const { t } = useI18n();
  const [role, setRole] = useState<OrbitInviteRole>('member');
  const [preview, setPreview] = useState<OrbitTeamInvitePreview>();
  const [shareCode, setShareCode] = useState('');
  const [copied, setCopied] = useState(false);
  const id = useId();
  const host = editor.kind === 'host' ? editor.host : undefined;
  const labelKey = {
    create: 'create', join: 'join', invite: 'invite', rename: 'rename', deleteTeam: 'deleteTeam',
    transfer: 'transfer',
    host: host ? 'editHost' : 'addHost',
  }[editor.kind];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const value = (key: string) => String(values.get(key) ?? '');
    void perform(async () => {
      if (editor.kind === 'create') {
        const created = await command({ kind: 'create', name: value('name') });
        await onDone(created.id);
      } else if (editor.kind === 'join') {
        const code = value('code');
        if (!preview) {
          setPreview(await command({ kind: 'peekInvite', code }));
        } else {
          const joined = await command({ kind: 'join', code, teamId: preview.teamId, role: preview.role });
          await onDone(joined.teamId);
        }
      } else if (team && details) {
        if (editor.kind === 'invite') {
          const result = await command({ kind: 'createInvite', teamId: team.id, role });
          setShareCode(result.code);
        } else if (editor.kind === 'rename') {
          await command({ kind: 'rename', teamId: team.id, name: value('name') });
          await onDone(team.id);
        } else if (editor.kind === 'deleteTeam') {
          await command({ kind: 'deleteTeam', teamId: team.id, password: value('password') });
          await onDone();
        } else if (editor.kind === 'transfer') {
          await command({ kind: 'transfer', teamId: team.id, userId: editor.member.userId, password: value('password') });
          await onDone(team.id);
        } else if (editor.kind === 'host') {
          const password = value('password');
          const keyFile = values.get('privateKey');
          let privateKey = value('removeKey') ? '' : undefined;
          if (keyFile instanceof File && keyFile.size > 0) {
            if (keyFile.size > 128 * 1024) throw new Error('TEAM_INVALID_SSH_KEY');
            privateKey = (await keyFile.text()).trim();
            if (!privateKey) throw new Error('TEAM_INVALID_SSH_KEY');
          }
          const input: OrbitTeamHostInput = {
            id: host?.id, label: value('label'), address: value('address'), username: value('username'),
            port: Number(value('port')), privateKey, ...(password || value('removePassword') ? { password } : {}),
          };
          await command({ kind: 'saveHost', teamId: team.id, baseVersion: details.version, host: input });
          await onDone(team.id);
        }
      }
    });
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto overscroll-contain sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{t('orbitTeams.' + labelKey)}</DialogTitle>
          <DialogDescription>
            {t(editor.kind === 'deleteTeam' ? 'orbitTeams.deleteHelp'
              : editor.kind === 'transfer' ? 'orbitTeams.transferHelp'
              : editor.kind === 'join' || editor.kind === 'invite' ? 'orbitTeams.inviteHelp' : 'orbitTeams.desc')}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={submit}>
          {(editor.kind === 'create' || editor.kind === 'rename') && <div className="space-y-1.5">
            <Label htmlFor={id}>{t('orbitTeams.name')}</Label>
            <Input id={id} name="name" defaultValue={editor.kind === 'rename' ? team?.name : ''} maxLength={100} required disabled={busy} />
          </div>}
          {editor.kind === 'join' && <div className="space-y-1.5">
            <Label htmlFor={id}>{t('orbitTeams.code')}</Label>
            <Input id={id} name="code" className="font-mono" maxLength={128} required readOnly={Boolean(preview)} disabled={busy} />
            {preview && <p className="rounded bg-muted/40 px-3 py-2 text-sm">
              {t('orbitTeams.joinPreview', { name: preview.teamName, role: t('orbitTeams.role.' + preview.role) })}
            </p>}
          </div>}
          {editor.kind === 'invite' && (shareCode ? (
            <div className="space-y-2">
              <output className="block rounded border bg-muted/50 px-3 py-2 font-mono text-base">{shareCode}</output>
              <Button type="button" size="sm" variant="outline" onClick={() => {
                void navigator.clipboard.writeText(shareCode).then(() => setCopied(true), () => setCopied(false));
              }}>{t(copied ? 'orbitTeams.copied' : 'orbitTeams.copy')}</Button>
            </div>
          ) : <div className="space-y-1.5">
            <Label htmlFor={id}>{t('orbitTeams.roleLabel')}</Label>
            <Select value={role} onValueChange={value => setRole(value as OrbitInviteRole)} disabled={busy}>
              <SelectTrigger id={id}><SelectValue /></SelectTrigger>
              <SelectContent>
                {INVITE_ROLES.map(item => (
                  <SelectItem key={item} value={item}>{t('orbitTeams.role.' + item)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>)}
          {(editor.kind === 'deleteTeam' || editor.kind === 'transfer') && <div className="space-y-1.5">
            {editor.kind === 'transfer' && <p className="break-words text-sm font-medium">{editor.member.email}</p>}
            <Label htmlFor={id}>{t('cloudSync.orbit.password')}</Label>
            <Input id={id} name="password" type="password" autoComplete="current-password" disabled={busy} required />
          </div>}
          {editor.kind === 'host' && <>
            <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
              <div className="col-span-2 space-y-1.5">
                <Label htmlFor={id}>{t('orbitTeams.hostLabel')}</Label>
                <Input id={id} name="label" maxLength={120} required disabled={busy} defaultValue={host?.label} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={id + '-address'}>{t('orbitTeams.address')}</Label>
                <Input id={id + '-address'} name="address" maxLength={255} required disabled={busy} defaultValue={host?.address} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={id + '-port'}>{t('orbitTeams.port')}</Label>
                <Input id={id + '-port'} name="port" type="number" min={1} max={65535} required disabled={busy} defaultValue={host?.port ?? 22} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id + '-username'}>{t('orbitTeams.username')}</Label>
              <Input id={id + '-username'} name="username" maxLength={120} required disabled={busy} defaultValue={host?.username} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id + '-password'}>{t('orbitTeams.hostPassword')}</Label>
              <Input id={id + '-password'} name="password" type="password" autoComplete="off" maxLength={4096} disabled={busy} />
              {host && <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input name="removePassword" type="checkbox" disabled={busy} /> {t('orbitTeams.removePassword')}
              </label>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={id + '-key'}>{t('orbitTeams.hostPrivateKey')}</Label>
              <Input id={id + '-key'} name="privateKey" type="file" disabled={busy} />
              {host && <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input name="removeKey" type="checkbox" disabled={busy} /> {t('orbitTeams.removeKey')}
              </label>}
            </div>
          </>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {needsEmailVerification && <VerifyTeamEmail busy={busy} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => {
              if (shareCode && team) void perform(() => onDone(team.id));
              else onClose();
            }} disabled={busy}>{t(shareCode ? 'orbitTeams.done' : 'common.cancel')}</Button>
            {!shareCode && <Button type="submit" disabled={busy}
              variant={editor.kind === 'deleteTeam' || editor.kind === 'transfer' ? 'destructive' : 'default'}>
              {t(editor.kind === 'join' && !preview ? 'orbitTeams.preview' : 'orbitTeams.' + labelKey)}
            </Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
