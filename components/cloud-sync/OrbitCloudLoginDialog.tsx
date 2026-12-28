import { useI18n } from '../../application/i18n/I18nProvider';
import { useOrbitCloudLogin, type OrbitCloudLoginOptions } from '../../application/state/useOrbitCloudLogin';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';

export function OrbitCloudLoginDialog(props: OrbitCloudLoginOptions) {
  const { t } = useI18n();
  const { onClose } = props;
  const { email, setEmail, password, setPassword, challenge, method, setMethod, code, setCode, busy, error, submit, human, openVerification } = useOrbitCloudLogin(props);

  return (
    <Dialog open onOpenChange={(open) => { if (!open && (!busy || human)) onClose(); }}>
      <DialogContent hideCloseButton={busy && !human} overlayClassName="z-[69] bg-black/35"
        className="z-[70] max-h-[90vh] w-[calc(100%-2rem)] gap-5 overflow-y-auto rounded-2xl p-6 sm:max-w-[398px] sm:rounded-2xl sm:p-7"
        onOpenAutoFocus={event => {
          event.preventDefault();
          document.getElementById(email ? 'orbit-cloud-password' : 'orbit-cloud-email')?.focus();
        }}>
        <DialogHeader>
          <img src="/icon.png" alt="" className="mb-2 h-11 w-11 self-center sm:self-start" />
          <DialogTitle className="text-xl">{t('cloudSync.orbit.loginTitle')}</DialogTitle>
          <DialogDescription>
            {challenge ? t('cloudSync.orbit.verifyDescription') : (
              <>{t('cloudSync.orbit.loginHint')}{' '}{t('cloudSync.orbit.entryNote')}</>
            )}
          </DialogDescription>
        </DialogHeader>
        <form aria-busy={busy} onSubmit={submit} className="space-y-4">
          {challenge ? (
            <>
              {challenge.methods.length > 1 && (
                <div className="flex gap-2">
                  {challenge.methods.map((item) => (
                    <Button key={item} type="button" size="sm" disabled={busy} aria-pressed={item === method}
                      variant={item === method ? 'secondary' : 'ghost'} onClick={() => { setMethod(item); setCode(''); }}>
                      {t(item === 'totp' ? 'cloudSync.orbit.totp' : 'cloudSync.orbit.yubiotp')}
                    </Button>
                  ))}
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="orbit-cloud-code">{t(method === 'totp' ? 'cloudSync.orbit.totp' : 'cloudSync.orbit.yubiotp')}</Label>
                <Input id="orbit-cloud-code" autoFocus autoComplete="one-time-code" value={code} disabled={busy} required
                  onChange={(event) => setCode(event.target.value)} />
              </div>
            </>
          ) : (
            <>
              <div className="space-y-2">
                <Label htmlFor="orbit-cloud-email">{t('cloudSync.orbit.email')}</Label>
                <Input id="orbit-cloud-email" autoCapitalize="none" spellCheck={false} type="email" autoComplete="username" value={email} disabled={busy || !!human} required
                  onChange={(event) => setEmail(event.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="orbit-cloud-password">{t('cloudSync.orbit.password')}</Label>
                <Input id="orbit-cloud-password" type="password" autoComplete="current-password" value={password}
                  disabled={busy} required onChange={(event) => setPassword(event.target.value)} />
              </div>
            </>
          )}
          {human && (
            <div className="space-y-3 rounded-lg border bg-muted/40 p-3">
              <div className="space-y-1" role="status">
                <p className="text-sm font-medium">{t('cloudSync.orbit.humanTitle')}</p>
                <p className="text-sm text-muted-foreground">{t('cloudSync.orbit.humanHint')}</p>
              </div>
              <Button type="button" variant="secondary" disabled={busy} onClick={openVerification}>
                {t('cloudSync.orbit.humanOpen')}
              </Button>
            </div>
          )}
          {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy && !human} onClick={onClose}>{t('common.cancel')}</Button>
            <Button className="min-w-24" type="submit" disabled={busy || (challenge ? !code.trim() : !email.trim() || !password)}>{t(busy ? 'cloudSync.orbit.connecting' : challenge ? 'cloudSync.orbit.verify' : 'cloudSync.orbit.signIn')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
