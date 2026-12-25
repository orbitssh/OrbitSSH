import { useI18n } from '../../../application/i18n/I18nProvider';
import type { usePluginManager } from '../../../application/state/usePluginManager';
import { usePluginSources } from '../../../application/state/usePluginSources';
import { Button } from '../../ui/button';
import { PluginMarketplace } from './PluginMarketplace';

export function NetcattySourcePane({ manager, toolbarContainer }: {
  manager: Pick<ReturnType<typeof usePluginManager>, 'available' | 'busy' | 'plugins' | 'credentialStorageAvailable' | 'setEnabled'>;
  toolbarContainer?: HTMLElement | null;
}) {
  const { t } = useI18n();
  const { sources, update, busy, error } = usePluginSources();
  const source = sources.find((item) => item.id === 'official' && item.kind === 'official');
  const enabled = source?.enabled === true;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border p-4">
        <div className="min-w-0 flex-1 basis-64 space-y-1">
          <h3 className="text-sm font-medium">{t('settings.plugins.sources.official')}</h3>
          <p className="text-sm text-muted-foreground">{t('settings.plugins.market.note')}</p>
          {source?.origin && (
            <details className="mt-1 text-xs text-muted-foreground">
              <summary className="cursor-pointer">{t('settings.plugins.sources.source')}</summary>
              <code className="break-all">{source.origin}</code>
            </details>
          )}
          {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
        </div>
        <Button
          type="button"
          variant={enabled ? 'outline' : 'default'}
          aria-busy={busy}
          disabled={!source || !manager.available || busy}
          onClick={() => { if (source) void update(source, source.name, !enabled); }}
        >
          {t(enabled ? 'settings.plugins.sources.upstreamDisable' : 'settings.plugins.sources.upstreamEnable')}
        </Button>
      </div>
      {source && enabled && (
        <PluginMarketplace
          source={source}
          installed={manager.plugins}
          toolbarContainer={toolbarContainer}
          noVault={manager.credentialStorageAvailable === false}
          onToggleEnabled={manager.setEnabled}
          managerBusy={manager.busy || busy}
        />
      )}
    </div>
  );
}
