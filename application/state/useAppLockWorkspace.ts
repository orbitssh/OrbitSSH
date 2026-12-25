import { useEffect, useState, type FormEvent } from 'react';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import { useCloudSync } from './useCloudSync';
import { isOrbitCloudConnection } from '../../domain/orbitCloudBackup';
import type { WebDAVConfig } from '../../domain/sync';
import { useI18n } from '../i18n/I18nProvider';

type WorkspaceMode = 'set' | 'clear';

const errorKey: Record<string, string> = {
  'empty-current': 'settings.appLock.validation.currentRequired',
  incorrect: 'settings.appLock.validation.incorrect',
  length: 'settings.appLock.workspace.length',
  cloud: 'settings.appLock.workspace.cloudUnavailable',
  'cloud-state-uncertain': 'settings.appLock.workspace.cloudStateUncertain',
  'password-conflict': 'settings.appLock.workspace.conflict',
};

export function useAppLockWorkspace(enabled: boolean) {
  const { t } = useI18n();
  const [available, setAvailable] = useState(false);
  const [mode, setMode] = useState<WorkspaceMode>();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [removeLocal, setRemoveLocal] = useState(false);
  const [cloud, setCloud] = useState<'none' | 'hide' | 'purge'>('none');
  const [hideHours, setHideHours] = useState(24);
  const sync = useCloudSync();
  const cloudConnection = sync.providers.webdav.config as WebDAVConfig | undefined;
  const cloudToken = isOrbitCloudConnection(cloudConnection) ? cloudConnection?.token : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bridge = netcattyBridge.get();

  useEffect(() => {
    let cancelled = false;
    setAvailable(false);
    if (enabled) {
      void bridge?.getAppLockWorkspaceAvailable?.().then((allowed) => {
        if (!cancelled) setAvailable(allowed);
      }).catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [bridge, enabled]);

  function open(next?: WorkspaceMode) {
    setCurrent('');
    setPassword('');
    setConfirm('');
    setRemoveLocal(false);
    setCloud('none');
    setHideHours(24);
    setError('');
    setMode(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mode || busy || !bridge?.configureAppLockWorkspace) return;
    if (mode === 'set' && password !== confirm) {
      setError(t('settings.appLock.validation.mismatch'));
      return;
    }
    if (mode === 'set' && cloud !== 'none' && !cloudToken) {
      setError(t('settings.appLock.workspace.cloudUnavailable'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await bridge.configureAppLockWorkspace({
        currentPassword: current,
        password: mode === 'set' ? password : null,
        removeLocal,
        ...(cloudToken
          ? { cloud: { action: mode === 'set' ? cloud : 'none', hideHours, token: cloudToken } }
          : {}),
      });
      if (!result.ok) {
        const reason = 'error' in result ? result.error : undefined;
        setError(t((reason && errorKey[reason]) ?? 'settings.appLock.workspace.failed'));
        return;
      }
      open();
    } catch {
      setError(t('settings.appLock.workspace.failed'));
    } finally {
      setBusy(false);
    }
  }

  return {
    available, mode, open, current, setCurrent, password, setPassword, confirm,
    setConfirm, removeLocal, setRemoveLocal, cloudAvailable: Boolean(cloudToken),
    cloud, setCloud, hideHours, setHideHours, busy, error, submit,
  };
}
