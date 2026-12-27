import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useServerBilling } from '../../application/state/useServerBilling';
import { useI18n } from '../../application/i18n/I18nProvider';
import { confirmBillingWorkspaceAccess } from '../../application/state/serverBillingAccess';
import { isAppLockOverlayActive } from '../../infrastructure/appLockOverlayDom';
import type { BillingDetachItem } from '../../domain/serverBilling';
import { Button } from '../ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { toast } from '../ui/toast';
type Request = {
  items: BillingDetachItem[];
  count: number;
  removalStarted?: boolean;
  preserveUnreadableLedger: boolean;
  remove: () => void | Promise<void>;
  finish: (done: boolean) => void;
};
type DeleteMode = 'keep' | 'archive';
/** Call after the normal host/group confirmation. The host-side transaction must throw on
 * missing or unconfirmed writes. Ledger changes follow only a durable host removal. */
export function useBillingHostDeletionGuard(enabled: boolean) {
  const { detachHostsAfterRemoval, error, ready, records } = useServerBilling(enabled);
  const { t } = useI18n();
  const [dialog, setDialog] = useState<Request | null>(null),
    [mode, setMode] = useState<DeleteMode>('archive'),
    [busy, setBusy] = useState(false);
  const request = useRef<Request | null>(null),
    live = useRef(false),
    working = useRef(false);
  useLayoutEffect(() => {
    live.current = enabled;
    return () => {
      live.current = false;
      const job = request.current;
      request.current = null;
      working.current = false;
      if (job && !job.removalStarted) job.finish(false);
    };
  }, [enabled]);
  useLayoutEffect(() => {
    if (!enabled) {
      setDialog(null);
      setBusy(false);
    }
  }, [enabled]);
  const finish = useCallback((job: Request, done: boolean) => {
    if (request.current === job) {
      request.current = null;
      working.current = false;
      setDialog(null);
      setBusy(false);
    }
    job.finish(done);
  }, []);
  const execute = useCallback(
    async (job: Request, mode: DeleteMode) => {
      if (working.current || request.current !== job) return;
      working.current = true;
      setBusy(true);
      const current = () => live.current && request.current === job && !isAppLockOverlayActive();
      const allowed = async () => current() && (await confirmBillingWorkspaceAccess()) && current();
      try {
        if (!(await allowed())) {
          finish(job, false);
          return;
        }
        if (job.preserveUnreadableLedger) {
          job.removalStarted = true;
          await job.remove();
          finish(job, true);
          return;
        }
        const outcome = await detachHostsAfterRemoval(job.items, mode, async () => {
          if (!(await allowed())) throw new Error('billing-locked');
          job.removalStarted = true;
          await job.remove();
        });
        if (outcome === 'billing-failed' && current()) toast.error(t('serverBilling.deleteBillPending'));
        finish(job, true);
      } catch {
        if (current()) toast.error(t('serverBilling.deleteFailure'));
        finish(job, false);
      }
    },
    [detachHostsAfterRemoval, finish, t],
  );
  const guardHostDeletion = useCallback(
    (ids: readonly string[], remove: () => void | Promise<void>): Promise<boolean> => {
      if (!live.current || request.current || isAppLockOverlayActive() || !ids.length)
        return Promise.resolve(false);
      const preserveUnreadableLedger = error === 'billing-no-secure-storage' || error === 'billing-unreadable';
      if (!preserveUnreadableLedger && (error || !ready)) {
        toast.error(t(error ? 'serverBilling.unavailable' : 'serverBilling.loading'));
        return Promise.resolve(false);
      }
      const byHost = new Map(records.filter((r) => r.hostId !== null).map((r) => [r.hostId, r]));
      const items = [...new Set(ids)].map((hostId) => ({
        hostId,
        expectedRevision: byHost.get(hostId)?.revision ?? null,
      }));
      const count = items.filter((x) => byHost.get(x.hostId)?.status === 'active').length;
      return new Promise((resolve) => {
        const job = { items, count, remove, finish: resolve, preserveUnreadableLedger };
        request.current = job;
        if (!count && !preserveUnreadableLedger) {
          void execute(job, 'archive');
          return;
        }
        setMode('archive');
        setDialog(job);
      });
    },
    [error, ready, records, execute, t],
  );
  const billingDeleteDialog = enabled && dialog && (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !working.current) finish(dialog, false);
      }}
    >
      <DialogContent className="bg-card">
        <DialogHeader>
          <DialogTitle>
            {t(dialog.preserveUnreadableLedger ? 'serverBilling.hostOnlyTitle' : 'serverBilling.deleteTitle')}
          </DialogTitle>
          <DialogDescription>
            {t(dialog.preserveUnreadableLedger ? 'serverBilling.hostOnlyHint' : 'serverBilling.deleteHint', {
              n: dialog.count,
            })}
          </DialogDescription>
        </DialogHeader>
        {!dialog.preserveUnreadableLedger && (
          <fieldset disabled={busy} className="space-y-2">
            {(['archive', 'keep'] as const).map((v) => (
              <label
                key={v}
                className={
                  'flex cursor-pointer items-start gap-3 rounded-lg border p-3 ' +
                  (v === mode ? 'border-primary/50 bg-primary/5' : 'border-border')
                }
              >
                <input
                  type="radio"
                  name="billing-delete-policy"
                  className="mt-1"
                  checked={v === mode}
                  onChange={() => setMode(v)}
                />
                <span className="space-y-1">
                  <span className="block text-sm font-medium">
                    {t(v === 'archive' ? 'serverBilling.deleteArchive' : 'serverBilling.deleteKeep')}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {t(v === 'archive' ? 'serverBilling.deleteArchiveHint' : 'serverBilling.deleteKeepHint')}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => finish(dialog, false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => void execute(dialog, mode)}>
            {t(
              dialog.preserveUnreadableLedger ? 'serverBilling.hostOnlyConfirm' : 'serverBilling.deleteConfirm',
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { guardHostDeletion, billingDeleteDialog };
}
