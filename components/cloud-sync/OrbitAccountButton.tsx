import { useEffect, useState } from 'react';
import { ChevronDown, CircleUserRound, ExternalLink, Gift, LogOut } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { connectOrbitAccount, disconnectOrbitAccount, openOrbitCloudAccount, openOrbitRewards, takeFreshOrbitLogin } from '../../application/state/useOrbitCloudAccount';
import type { ProviderConnection } from '../../domain/sync';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { toast } from '../ui/toast';
import { OrbitCloudLoginDialog } from './OrbitCloudLoginDialog';

export function OrbitAccountButton({ connection, expired = false, sidebarCollapsed }: {
  connection?: ProviderConnection;
  expired?: boolean;
  sidebarCollapsed?: boolean;
}) {
  const { t } = useI18n();
  const [panel, setPanel] = useState<'login' | 'menu' | 'logout'>();
  const [busy, setBusy] = useState(false);
  const email = connection?.account?.email;
  const [failedAvatar, setFailedAvatar] = useState<string>();
  const sidebar = sidebarCollapsed !== undefined;
  const signedIn = !!connection && !expired;
  useEffect(() => {
    if (!sidebar || signedIn) return;
    void takeFreshOrbitLogin()?.then(fresh => {
      if (fresh) setPanel('login');
    }).catch(() => {});
  }, [sidebar, signedIn]);
  const avatar = sidebar && signedIn ? connection.account?.avatarUrl : undefined;
  const label = signedIn
    ? email || connection.account?.name || t('cloudSync.orbit.manageAccount')
    : expired ? t('cloudSync.orbit.signInAgain')
      : t(sidebar ? 'cloudSync.orbit.sidebarLogin' : 'cloudSync.orbit.loginTitle');
  const button = (
    <Button
      type="button"
      data-orbit-login={!signedIn || undefined}
      data-orbit-account={signedIn || undefined}
      aria-label={label}
      size={sidebar ? 'default' : 'sm'}
      variant={sidebar || signedIn ? 'ghost' : 'default'}
      className={sidebar
        ? `flex w-full min-w-0 shrink-0 focus-visible:ring-2 focus-visible:ring-ring ${sidebarCollapsed ? 'justify-center p-0' : 'justify-start gap-3'}`
        : 'min-w-0 gap-2'}
      onClick={signedIn ? undefined : () => setPanel('login')}
    >
      {avatar && avatar !== failedAvatar
        ? <img src={avatar} alt="" referrerPolicy="no-referrer" className="h-4 w-4 shrink-0 rounded-full object-cover" onError={() => setFailedAvatar(avatar)} />
        : <CircleUserRound aria-hidden size={16} className="shrink-0" />}
      {!sidebarCollapsed && <span className="min-w-0 truncate">{label}</span>}
      {!sidebar && signedIn && <ChevronDown size={13} className="shrink-0" />}
    </Button>
  );
  const trigger = signedIn ? <PopoverTrigger asChild>{button}</PopoverTrigger> : button;
  // Expanded sign-in already shows the full action label. A signed-in
  // account can still need the tooltip when its address is truncated.
  const showTooltip = sidebar && (sidebarCollapsed || signedIn);
  const entry = showTooltip ? (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  ) : trigger;

  if (!connection || expired) return (
    <>
      {entry}
      {panel === 'login' && (
        <OrbitCloudLoginDialog initialEmail={email} onClose={() => setPanel(undefined)}
          onConnect={connectOrbitAccount} />
      )}
    </>
  );

  return (
    <>
      <Popover open={panel === 'menu'} onOpenChange={open => setPanel(current => open ? 'menu' : current === 'menu' ? undefined : current)}>
        {entry}
        <PopoverContent side={sidebar ? 'right' : 'bottom'} align="end" className="w-60 p-1">
          <Button type="button" size="sm" variant="ghost" className="w-full justify-start gap-2" onClick={() => {
            setPanel(undefined);
            void openOrbitCloudAccount()?.catch(() => toast.error(t('cloudSync.orbit.openAccountFailed')));
          }}>
            <ExternalLink size={14} />{t('cloudSync.orbit.manageAccount')}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="w-full justify-start gap-2" onClick={() => {
            setPanel(undefined);
            void openOrbitRewards().catch(() => toast.error(t('cloudSync.orbit.openAccountFailed')));
          }}>
            <Gift size={14} />{t('cloudSync.orbit.invite')}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="w-full justify-start gap-2" onClick={() => setPanel('logout')}>
            <LogOut size={14} />{t('cloudSync.orbit.signOut')}
          </Button>
        </PopoverContent>
      </Popover>
      <ConfirmDialog open={panel === 'logout'} busy={busy} title={t('cloudSync.orbit.signOut')}
        message={t('cloudSync.orbit.signOutNote')} confirmLabel={t('cloudSync.orbit.signOut')}
        onOpenChange={open => { if (!busy && !open) setPanel(undefined); }}
        onConfirm={async () => {
          if (busy) return;
          setBusy(true);
          try { await disconnectOrbitAccount(connection); setPanel(undefined); }
          catch { toast.error(t('cloudSync.orbit.previousDisconnectFailed')); }
          finally { setBusy(false); }
        }} />
    </>
  );
}
