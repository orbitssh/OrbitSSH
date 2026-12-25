import { useId, useState } from 'react';
import { Cloud, ExternalLink, RefreshCw } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { useOrbitAI, useOrbitAIAccount } from '../../application/state/useOrbitAI';
import { openOrbitCloudAccount } from '../../application/state/useOrbitCloudAccount';
import { decodeTerminalSelectionAttachment } from '../../application/state/terminalSelectionAttachment';
import type { UploadedFile } from '../../infrastructure/ai/types';
import { OrbitAccountButton } from '../cloud-sync/OrbitAccountButton';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { toast } from '../ui/toast';

function Workspace({ account, selection }: {
  account: ReturnType<typeof useOrbitAIAccount>;
  selection?: UploadedFile;
}) {
  const { t, resolvedLocale } = useI18n();
  const noteId = useId();
  const { quota, answer, error, sending, loading, refresh, send, cancel } = useOrbitAI(account.loadQuota);
  const [text, setText] = useState(() => selection ? decodeTerminalSelectionAttachment(selection) || '' : '');
  const [explain, setExplain] = useState(!!selection);
  const login = !account.connection || error === 'login';
  const problem = error || (quota && (!quota.available ? 'unavailable' : !quota.remaining ? 'empty' : undefined));
  return (
    <div className="min-w-0 space-y-3" data-orbit-ai="">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate">{account.connection?.account?.email || 'Orbit Cloud AI'}</span>
        {quota && <span data-orbit-balance="" className="break-all font-medium">{quota.model} · {t('orbitAI.balance')} {quota.remaining.toLocaleString(resolvedLocale)}</span>}
        {!login && <>
          <Button type="button" variant="ghost" size="sm" aria-label={t('common.refresh')} disabled={loading || sending} onClick={refresh}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </Button>
          <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => {
            void openOrbitCloudAccount()?.catch(() => toast.error(t('cloudSync.orbit.openAccountFailed')));
          }}><ExternalLink size={13} />{t('orbitAI.buy')}</Button>
        </>}
      </div>
      {login && <OrbitAccountButton connection={account.connection} expired={error === 'login'} />}
      {problem && <p role="status" className="text-sm text-muted-foreground">{t(problem === 'privacy' ? 'ai.privacy.requestFailed' : 'orbitAI.' + problem)}</p>}
      {!login && loading && !quota && <p role="status" className="text-xs text-muted-foreground">{t('orbitAI.loadingBalance')}</p>}
      <p id={noteId} className="text-xs text-muted-foreground">{t('orbitAI.note')}</p>
      <textarea data-orbit-prompt="" aria-label={t('orbitAI.ask')} aria-describedby={noteId} placeholder={t('orbitAI.ask')}
        className="block min-h-24 w-full resize-y rounded-md border bg-background p-3 text-sm"
        value={text} disabled={sending} onChange={e => setText(e.target.value)} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={explain} disabled={sending} onChange={e => setExplain(e.target.checked)} />
          {t('orbitAI.explain')}
        </label>
        {sending ? <Button type="button" variant="outline" onClick={cancel}>{t('common.cancel')}</Button>
          : <Button type="button" data-orbit-send="" size="sm"
            disabled={!quota?.available || !quota.remaining || loading || !text.trim() || text.length > 32000}
            onClick={() => void send(text, explain, resolvedLocale)}>{t('orbitAI.send')}</Button>}
      </div>
      {text.length > 32000 && <p role="alert">{t('orbitAI.invalid')}</p>}
      {sending && <p role="status" className="text-xs">{t('orbitAI.wait')}</p>}
      {answer && <div className="space-y-2 rounded-md bg-muted p-3" aria-live="polite">
        <p className="text-xs text-muted-foreground">{answer.model} · {t('orbitAI.cost')} {answer.billed}</p>
        <div data-orbit-answer="" className="max-h-64 select-text overflow-auto whitespace-pre-wrap break-words text-sm">{answer.content}</div>
      </div>}
    </div>
  );
}

function AccountWorkspace({ selection }: { selection?: UploadedFile }) {
  const account = useOrbitAIAccount();
  return <Workspace key={account.revision} account={account} selection={account.revision <= 1 ? selection : undefined} />;
}

export function OrbitAISettings() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <section className="space-y-3 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-medium"><Cloud size={17} />Orbit Cloud AI</h3>
      <Button type="button" size="sm" variant="outline" data-orbit-choose="" aria-expanded={open}
        onClick={() => setOpen(!open)}>{open ? t('common.close') : t('orbitAI.choose')}</Button>
    </div>
    {open ? <AccountWorkspace /> : <p className="text-xs text-muted-foreground">{t('orbitAI.note')}</p>}
  </section>;
}

export function OrbitAIChat({ files }: { files: UploadedFile[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const selection = files.filter(file => file.terminalSelection).at(-1);
  const descriptionId = useId();
  return <>
    <Button type="button" variant="ghost" size="sm" data-orbit-chat="" className="w-full shrink-0 gap-2"
      onClick={() => setOpen(true)}><Cloud size={15} />Orbit Cloud AI{selection && ' · ' + t('orbitAI.explain')}</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90vh] min-w-0 overflow-y-auto" aria-describedby={descriptionId}
        onPointerDownOutside={(event) => event.preventDefault()}>
        <DialogTitle>Orbit Cloud AI</DialogTitle>
        <DialogDescription id={descriptionId}>{t('orbitAI.accountCredits')}</DialogDescription>
        {open && <AccountWorkspace selection={selection} />}
      </DialogContent>
    </Dialog>
  </>;
}
