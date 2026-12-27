import { useEffect, useState } from 'react';
import { ChevronRight, Cloud, History, Monitor } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import type { CloudSyncHook } from '../../application/state/useCloudSync';
import { watchOrbit, loadOrbitDevices } from '../../application/state/orbitLiveSync';
import { Switch } from '../ui/switch';
import { cn } from '../../lib/utils';

export function OrbitSyncSummary({ token, sync, onRestore }: {
  token: string; sync: CloudSyncHook; onRestore: () => void;
}) {
  const { t, resolvedLocale } = useI18n();
  const [link, setLink] = useState<'connecting' | 'ready' | 'retrying' | 'expired'>('connecting');
  const [expanded, setExpanded] = useState(false);
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof loadOrbitDevices>> | null>();
  const replicaPaused = sync.convergentSyncConfig.initialized && !sync.convergentSyncConfig.enabled;
  const active = sync.autoSyncEnabled && !replicaPaused;
  useEffect(() => {
    setLink('connecting');
    if (!active) return;
    return watchOrbit(token, hint => {
      if (hint === 'ready' || hint === 'retrying' || hint === 'expired') setLink(hint);
    });
  }, [token, active]);
  useEffect(() => {
    if (!expanded) return;
    let current = true;
    setDevices(undefined);
    void loadOrbitDevices(token).then(items => { if (current) setDevices(items); })
      .catch(() => { if (current) setDevices(null); });
    return () => { current = false; };
  }, [expanded, token]);
  const needsReview = sync.overallSyncStatus === 'conflict' || sync.overallSyncStatus === 'blocked' || sync.convergentConflicts.length > 0;
  const status = !active ? 'cloudSync.live.paused'
    : link === 'expired' ? 'cloudSync.orbit.signInAgain'
    : needsReview ? 'cloudSync.live.attention'
    : sync.isSyncing ? 'sync.syncing'
    : sync.overallSyncStatus === 'error' ? 'sync.error'
    : link === 'retrying' ? 'cloudSync.live.retrying'
    : sync.pendingLocalSync ? 'sync.pending' : 'cloudSync.live.' + link;
  const time = (ms: number) => new Date(ms).toLocaleString(resolvedLocale || undefined,
    { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const last = sync.providers.webdav.lastSync;
  const row = 'flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-muted/40 disabled:opacity-60';
  return <section className="divide-y divide-border/70 overflow-hidden rounded-xl border bg-card">
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-3">
        <Cloud className="shrink-0 text-muted-foreground" size={19} />
        <span className="flex-1 font-medium">{t('cloudSync.live.title')}</span>
        <Switch aria-label={t('cloudSync.live.title')} checked={active} disabled={sync.isSyncing}
          onCheckedChange={value => {
            if (value && replicaPaused) sync.setConvergentSyncEnabled(true);
            sync.setAutoSync(value);
          }} />
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" role="status">
        <span className={cn('size-2 rounded-full', !active ? 'bg-muted-foreground/50'
          : status === 'cloudSync.live.ready' ? 'bg-emerald-500' : 'bg-amber-500')} />
        <span>{t(status)}</span>
        {last && <span className="ml-auto">{t('cloudSync.live.last')} {time(last)}</span>}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('cloudSync.live.desc')}</p>
    </div>
    <div>
      <button className={row} type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Monitor size={16} />{t('cloudSync.live.devices')}
        <ChevronRight size={15} className={cn('ml-auto', expanded && 'rotate-90')} />
      </button>
      {expanded && <div className="space-y-2 px-4 pb-4 text-xs text-muted-foreground">
        {devices === undefined ? t('common.loading') : !devices ? t('cloudSync.live.unavailable') :
          devices.map((item, index) => <div key={index} className="flex flex-wrap justify-between gap-1">
            <span>{item.name} {item.current && ' · ' + t('cloudSync.live.current')}</span>
            <span>{t('cloudSync.live.session')} {time(item.lastSeenAt)}</span>
          </div>)}
      </div>}
    </div>
    {!sync.convergentSyncConfig.initialized && <button type="button" className={row} onClick={onRestore} disabled={sync.isSyncing}>
      <History size={16} />{t('cloudSync.live.history')}<ChevronRight size={15} className="ml-auto" />
    </button>}
  </section>;
}
