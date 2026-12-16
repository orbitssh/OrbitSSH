import React, { useId } from 'react';
import { Plus, TerminalSquare, Upload } from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { Button } from '../ui/button';

const actionClass = 'min-h-11 h-auto max-w-full gap-2 whitespace-normal py-2.5 text-center leading-tight focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

export function VaultLocalHostsWelcome({ onCreateHost, onImportHosts, disabled, importBusy }: {
  onCreateHost: () => void;
  onImportHosts: () => void;
  disabled: boolean;
  importBusy: boolean;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="mx-auto my-5 flex w-full max-w-lg flex-col items-center rounded-2xl border border-border/70 bg-muted/25 px-4 py-7 text-center">
      <div aria-hidden="true" className="mb-4 grid size-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
        <TerminalSquare size={22} />
      </div>
      <h3 id={titleId} className="text-base font-semibold text-foreground">{t('vault.hosts.localWelcome.title')}</h3>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">{t('vault.hosts.localWelcome.description')}</p>
      <div className="mt-5 flex w-full min-w-0 flex-wrap justify-center gap-2">
        <Button type="button" className={actionClass} disabled={disabled} onClick={onCreateHost}>
          <Plus aria-hidden="true" size={16} className="shrink-0" />
          {t('vault.hosts.newHost')}
        </Button>
        <Button type="button" variant="outline" className={actionClass} disabled={disabled || importBusy} onClick={onImportHosts}>
          <Upload aria-hidden="true" size={16} className="shrink-0" />
          {t('vault.hosts.import')}
        </Button>
      </div>
    </section>
  );
}
