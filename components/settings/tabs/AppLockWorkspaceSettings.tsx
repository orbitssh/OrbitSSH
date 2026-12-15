import { useAppLockWorkspace } from '../../../application/state/useAppLockWorkspace';
import { useI18n } from '../../../application/i18n/I18nProvider';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Select, SettingRow, Toggle } from '../settings-ui';

export function AppLockWorkspaceSettings({ enabled }: { enabled: boolean }) {
  const { t } = useI18n();
  const form = useAppLockWorkspace(enabled);
  if (!enabled || !form.available) return null;
  const clearing = form.mode === 'clear';

  return (
    <>
      <SettingRow
        label={t('settings.appLock.workspace.title')}
        description={t('settings.appLock.workspace.description')}
      >
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => form.open('clear')}>
            {t('settings.appLock.workspace.clear')}
          </Button>
          <Button type="button" size="sm" onClick={() => form.open('set')}>
            {t('settings.appLock.workspace.configure')}
          </Button>
        </div>
      </SettingRow>
      <Dialog open={Boolean(form.mode)} onOpenChange={(open) => { if (!open && !form.busy) form.open(); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>{t(clearing ? 'settings.appLock.workspace.clearTitle' : 'settings.appLock.workspace.title')}</DialogTitle>
            <DialogDescription>{t(clearing ? 'settings.appLock.workspace.clearDescription' : 'settings.appLock.workspace.description')}</DialogDescription>
          </DialogHeader>
          <form onSubmit={form.submit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="workspace-current">{t('settings.appLock.workspace.current')}</Label>
              <Input id="workspace-current" type="password" autoComplete="current-password" value={form.current}
                disabled={form.busy} required onChange={(event) => form.setCurrent(event.target.value)} />
            </div>
            {!clearing && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="workspace-password">{t('settings.appLock.workspace.new')}</Label>
                  <Input id="workspace-password" type="password" autoComplete="new-password" value={form.password}
                    minLength={8} disabled={form.busy} required onChange={(event) => form.setPassword(event.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="workspace-confirm">{t('settings.appLock.workspace.confirm')}</Label>
                  <Input id="workspace-confirm" type="password" autoComplete="new-password" value={form.confirm}
                    minLength={8} disabled={form.busy} required onChange={(event) => form.setConfirm(event.target.value)} />
                </div>
                <SettingRow label={t('settings.appLock.workspace.removeLocal')}
                  description={t('settings.appLock.workspace.removeLocalDescription')}>
                  <Toggle checked={form.removeLocal} disabled={form.busy} onChange={form.setRemoveLocal} />
                </SettingRow>
                {form.cloudAvailable && (
                  <>
                    <SettingRow label={t('settings.appLock.workspace.cloud')}>
                      <Select
                        value={form.cloud}
                        onChange={(value) => form.setCloud(value as 'none' | 'hide' | 'purge')}
                        options={['none', 'hide', 'purge'].map((value) => ({
                          value, label: t(`settings.appLock.workspace.cloud.${value}`),
                        }))}
                      />
                    </SettingRow>
                    {form.cloud === 'hide' && (
                      <SettingRow label={t('settings.appLock.workspace.hideDuration')}>
                        <Select
                          value={String(form.hideHours)}
                          onChange={(value) => form.setHideHours(Number(value))}
                          options={[24, 72, 168, 720, 0].map((hours) => ({
                            value: String(hours),
                            label: hours === 0 ? t('settings.appLock.workspace.hideUnlimited')
                              : t('settings.appLock.workspace.hideHours', { hours }),
                          }))}
                        />
                      </SettingRow>
                    )}
                    {form.cloud === 'purge' && (
                      <p className="text-sm text-destructive">{t('settings.appLock.workspace.cloudPurgeDescription')}</p>
                    )}
                  </>
                )}

              </>
            )}
            {form.error && <p role="alert" className="text-sm text-destructive">{form.error}</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={form.busy} onClick={() => form.open()}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" variant={clearing ? 'destructive' : 'default'} disabled={form.busy}>
                {t(clearing ? 'settings.appLock.workspace.clear' : 'settings.appLock.savePassword')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
