import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowDownUp,
  Banknote,
  Bell,
  BellOff,
  CalendarDays,
  Check,
  Clock3,
  Ellipsis,
  History,
  Plus,
  Search,
  Server,
  Undo2,
} from 'lucide-react';
import { useI18n } from '../../application/i18n/I18nProvider';
import { useServerBilling } from '../../application/state/useServerBilling';
import { useBillingReminderSettings } from '../../application/state/useServerBillingReminders';
import {
  billingToday,
  formatBillingAmount,
  summarizeServerBilling,
  type ServerBillingRecord,
} from '../../domain/serverBilling';
import type { Host } from '../../types';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog';
import { Dropdown, DropdownContent, DropdownTrigger } from '../ui/dropdown';
import { BillingRecordDialog, ReminderSettingsDialog, type BillAction } from './BillingDialogs';
import { dueDistance, filterBills, type BillingFilter } from './billingFormModel';

type Props = { hosts: Host[]; onAddHost?: () => void; onEditHost?: (host: Host) => void; enabled?: boolean };
type Selection = { record: ServerBillingRecord; name: string; action: BillAction };
const filters: BillingFilter[] = ['all', 'due', 'undated', 'archiveList'];
const cell = 'border-b border-border/60 px-3 py-2.5 text-start align-middle';
const heading =
  'whitespace-nowrap bg-muted/60 px-3 py-2 text-start text-xs font-semibold text-muted-foreground';
const amountStyle = 'whitespace-nowrap font-semibold tabular-nums';
function Amounts({ values, locale }: { values: { currency: string; minor: number }[]; locale: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5 text-xl font-semibold tabular-nums">
      {values.length ? (
        values.map(({ currency, minor }) => (
          <span key={currency} className="whitespace-nowrap">
            {formatBillingAmount(minor, currency, locale)}
          </span>
        ))
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </div>
  );
}
function RowActions({
  record,
  name,
  select,
}: {
  record: ServerBillingRecord;
  name: string;
  select: (s: Selection) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const go = (action: BillAction) => {
    setOpen(false);
    select({ record, name, action });
  };
  if (record.status === 'archived')
    return (
      <Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => go('restore')}>
        <Undo2 size={13} />
        {t('serverBilling.restore')}
      </Button>
    );
  return (
    <div className="flex items-center gap-1">
      <Button size="sm" variant="outline" className="h-7 gap-1.5 px-2.5 text-xs" onClick={() => go('renew')}>
        <Check size={13} />
        {t('serverBilling.renew')}
      </Button>
      <Dropdown open={open} onOpenChange={setOpen}>
        <DropdownTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label={t('serverBilling.more', { name })}
          >
            <Ellipsis size={16} />
          </Button>
        </DropdownTrigger>
        <DropdownContent className="min-w-36 rounded-md border border-border bg-popover p-1 shadow-lg">
          {(['edit', 'archive'] as const).map((a) => (
            <button
              type="button"
              key={a}
              className="block w-full rounded px-3 py-2 text-start text-sm hover:bg-accent focus-visible:bg-accent"
              onClick={() => go(a)}
            >
              {t('serverBilling.' + a)}
            </button>
          ))}
        </DropdownContent>
      </Dropdown>
    </div>
  );
}
function PickHost({ hosts, close, edit }: { hosts: Host[]; close: () => void; edit: (host: Host) => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const options = hosts.filter((h) =>
    (h.label + ' ' + h.hostname).toLocaleLowerCase().includes(q.trim().toLocaleLowerCase()),
  );
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className="bg-card">
        <DialogHeader>
          <DialogTitle>{t('serverBilling.pickHost')}</DialogTitle>
          <DialogDescription>{t('serverBilling.pickPrompt')}</DialogDescription>
        </DialogHeader>
        <Input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label={t('serverBilling.search')}
          placeholder={t('serverBilling.search')}
        />
        <div className="max-h-72 overflow-y-auto">
          {options.length ? (
            options.map((h) => (
              <button
                type="button"
                key={h.id}
                onClick={() => {
                  close();
                  edit(h);
                }}
                className="flex w-full items-center gap-2 rounded px-3 py-2 text-start text-sm hover:bg-muted"
              >
                <Server size={14} />
                <span className="truncate">{h.label || h.hostname}</span>
              </button>
            ))
          ) : (
            <p className="p-2 text-muted-foreground">{t('serverBilling.noMatches')}</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
export default function ServerBillingDashboard({ enabled = true, ...props }: Props) {
  return enabled ? <UnlockedBilling {...props} /> : null;
}
function UnlockedBilling({ hosts, onAddHost, onEditHost }: Props) {
  const { t, resolvedLocale } = useI18n();
  const ledger = useServerBilling(true);
  const { settings } = useBillingReminderSettings();
  const [today, setToday] = useState(billingToday),
    [query, setQuery] = useState(''),
    [descending, setDescending] = useState(false);
  const [filter, setFilter] = useState<BillingFilter | 'history'>('all'),
    [selection, setSelection] = useState<Selection | null>(null),
    [settingsOpen, setSettingsOpen] = useState(false),
    [chooseHost, setChooseHost] = useState(false);
  useEffect(() => {
    const tick = () => setToday(billingToday());
    const timer = window.setInterval(tick, 60000);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, []);
  const hostMap = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);
  const labels = useMemo(() => new Map(hosts.map((h) => [h.id, h.label + ' ' + h.hostname])), [hosts]);
  const nameFor = (r: ServerBillingRecord) => (r.hostId && hostMap.get(r.hostId)?.label) || r.label;
  const rows = ledger.records,
    active = useMemo(() => rows.filter((r) => r.status === 'active'), [rows]),
    totals = useMemo(() => summarizeServerBilling(rows, today, 7), [rows, today]);
  const stats = useMemo(() => {
    let overdue = 0,
      soon = 0,
      undated = 0;
    const activeCurrencies = new Set<string>(),
      urgentCurrencies = new Set<string>();
    for (const r of active) {
      activeCurrencies.add(r.currency);
      const d = dueDistance(r, today);
      if (d === null) undated++;
      else if (d <= 7) {
        urgentCurrencies.add(r.currency);
        if (d < 0) overdue++;
        else soon++;
      }
    }
    return { overdue, soon, undated, activeCurrencies, urgentCurrencies };
  }, [active, today]);
  const counts = {
    all: active.length,
    due: stats.soon + stats.overdue,
    undated: stats.undated,
    archiveList: rows.length - active.length,
  };
  const filtered = useMemo(
    () =>
      filterBills(rows, { today, filter: filter === 'history' ? 'all' : filter, query, descending, labels }),
    [rows, today, filter, query, descending, labels],
  );
  const history = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return rows
      .flatMap((r) => r.renewals.map((entry) => ({ record: r, entry })))
      .filter(
        ({ record: r }) =>
          !q || [r.label, r.hostId ? labels.get(r.hostId) : ''].some((v) => v?.toLocaleLowerCase().includes(q)),
      )
      .sort(
        (a, b) =>
          b.entry.recordedDate.localeCompare(a.entry.recordedDate) ||
          b.entry.dueDate.localeCompare(a.entry.dueDate) ||
          a.entry.id.localeCompare(b.entry.id),
      );
  }, [query, rows, labels]);
  const paidCurrencies = useMemo(
    () => new Set(rows.flatMap((r) => r.renewals.filter((e) => e.paidDate).map((e) => e.currency))),
    [rows],
  );
  const untracked = useMemo(() => {
    const linked = new Set(rows.map((r) => r.hostId));
    return hosts.filter((h) => !linked.has(h.id) && h.protocol !== 'serial' && h.protocol !== 'local');
  }, [hosts, rows]);
  const setTab = (k: BillingFilter | 'history') => {
    setFilter(k);
    setQuery('');
  };
  return (
    <section
      aria-label={t('serverBilling.title')}
      className="h-full min-h-0 min-w-0 overflow-auto bg-background px-4 py-5 text-foreground lg:px-7"
    >
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('serverBilling.title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('serverBilling.subtitle')}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="gap-2" onClick={() => setSettingsOpen(true)}>
            <Bell size={15} />
            {t('serverBilling.settings')}
          </Button>
          {onAddHost && (
            <Button size="sm" className="gap-1.5" onClick={onAddHost}>
              <Plus size={15} />
              {t('serverBilling.newHost')}
            </Button>
          )}
        </div>
      </header>
      {ledger.error ? (
        <p role="alert" className="rounded-lg border border-border p-4 text-sm">
          {t(
            ledger.error === 'billing-no-secure-storage'
              ? 'serverBilling.keychain'
              : 'serverBilling.unavailable',
          )}
        </p>
      ) : !ledger.ready ? (
        <p role="status" className="text-muted-foreground">
          {t('serverBilling.loading')}
        </p>
      ) : (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {(['month', 'year', 'urgent'] as const).map((k) => {
              const Icon = k === 'month' ? Banknote : k === 'year' ? CalendarDays : Clock3;
              const values = totals
                .filter((r) =>
                  (k === 'urgent' ? stats.urgentCurrencies : stats.activeCurrencies).has(r.currency),
                )
                .map((r) => ({
                  currency: r.currency,
                  minor:
                    k === 'month'
                      ? r.monthlyMinor
                      : k === 'year'
                        ? r.annualMinor
                        : r.overdueMinor + r.upcomingMinor,
                }));
              return (
                <div key={k} className="min-w-0 space-y-3 rounded-xl border border-border bg-card px-4 py-3.5">
                  <h2 className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                    <Icon size={15} />
                    {t('serverBilling.' + k)}
                  </h2>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    {k === 'urgent' && (
                      <div className="flex items-center gap-2 border-e border-border pe-3">
                        <strong className="text-2xl tabular-nums">{counts.due}</strong>
                        <span className="flex flex-col text-[11px]">
                          <span className="text-red-600 dark:text-red-400">
                            {t('serverBilling.overdueCount', { n: stats.overdue })}
                          </span>
                          <span className="text-amber-700 dark:text-amber-400">
                            {t('serverBilling.soonCount', { n: stats.soon })}
                          </span>
                        </span>
                      </div>
                    )}
                    <Amounts values={values} locale={resolvedLocale} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{t('serverBilling.inventory')}</h2>
            {onEditHost && untracked.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 text-xs"
                onClick={() => setChooseHost(true)}
              >
                <Plus size={12} />
                {t('serverBilling.pickHost')}
              </Button>
            )}
          </div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {([...filters, 'history'] as const).map((k) => (
                <Button
                  key={k}
                  type="button"
                  size="sm"
                  aria-pressed={k === filter}
                  variant={k === filter ? 'secondary' : 'ghost'}
                  className="h-8 gap-1.5 px-2.5 text-xs"
                  onClick={() => setTab(k)}
                >
                  {k === 'archiveList' ? <Archive size={13} /> : k === 'history' ? <History size={13} /> : null}
                  {t('serverBilling.' + k)}
                  {k !== 'history' && <span className="tabular-nums">{counts[k]}</span>}
                </Button>
              ))}
            </div>
            <div className="flex max-w-full items-center gap-2">
              <label className="relative min-w-0">
                <Search
                  size={14}
                  className="pointer-events-none absolute start-2 top-2.5 text-muted-foreground"
                />
                <Input
                  type="search"
                  aria-label={t('serverBilling.search')}
                  placeholder={t('serverBilling.search')}
                  className="h-8 w-44 ps-7"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              {filter !== 'history' && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-2 text-xs"
                  onClick={() => setDescending((v) => !v)}
                >
                  <ArrowDownUp size={13} />
                  {t(descending ? 'serverBilling.descending' : 'serverBilling.ascending')}
                </Button>
              )}
            </div>
          </div>
          {filter === 'history' ? (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-3">
                <span className="text-sm text-muted-foreground">{t('serverBilling.paidTotal')}</span>
                <Amounts
                  values={totals
                    .filter((v) => paidCurrencies.has(v.currency))
                    .map((v) => ({ currency: v.currency, minor: v.paidMinor }))}
                  locale={resolvedLocale}
                />
              </div>
              <div className="overflow-x-auto rounded-xl border border-border bg-card">
                {history.length ? (
                  <table className="w-full text-sm">
                    <thead>
                      <tr>
                        {['server', 'historyDate', 'previousDate', 'newDate', 'price', 'paidDate'].map((k) => (
                          <th key={k} className={heading} scope="col">
                            {t('serverBilling.' + k)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {history.map(({ record, entry }) => (
                        <tr key={record.id + ':' + entry.id}>
                          <td className={cell}>{nameFor(record)}</td>
                          <td className={cell}>{entry.recordedDate}</td>
                          <td className={cell}>{entry.previousDueDate || '—'}</td>
                          <td className={cell}>{entry.dueDate}</td>
                          <td className={cell + ' ' + amountStyle}>
                            {formatBillingAmount(entry.amountMinor, entry.currency, resolvedLocale)}
                          </td>
                          <td className={cell}>{entry.paidDate || t('serverBilling.notPaid')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="p-7 text-center text-sm text-muted-foreground">
                    {t(query ? 'serverBilling.noMatches' : 'serverBilling.noHistory')}
                  </p>
                )}
              </div>
              <p className="mt-3 text-xs text-muted-foreground">{t('serverBilling.historyHint')}</p>
            </>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              {filtered.length ? (
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      {['server', 'date', 'status', 'price', 'period', 'reminders', 'actions'].map((k) => (
                        <th key={k} scope="col" className={heading}>
                          {t('serverBilling.' + k)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((r) => {
                      const days = dueDistance(r, today),
                        name = nameFor(r),
                        host = r.hostId ? hostMap.get(r.hostId) : null;
                      const reminder =
                        r.status === 'active' &&
                        r.remindersEnabled &&
                        !!r.dueDate &&
                        (r.reminderDays ?? settings.days).length > 0 &&
                        (settings.inApp || settings.system);
                      const severity =
                        r.status === 'active' && days !== null && days <= 7
                          ? days < 0
                            ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                            : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                          : 'bg-muted text-muted-foreground';
                      return (
                        <tr key={r.id} className="last:[&>td]:border-0 hover:bg-accent/25">
                          <td className={cell}>
                            <div className="flex items-center gap-2">
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted/60 text-muted-foreground">
                                <Server size={14} />
                              </span>
                              <div className="min-w-0">
                                <div className="max-w-64 truncate font-medium" title={name}>
                                  {name}
                                </div>
                                <div className="max-w-56 truncate text-xs text-muted-foreground">
                                  {host?.hostname || t('serverBilling.detached')}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className={cell + ' whitespace-nowrap tabular-nums'}>{r.dueDate || '—'}</td>
                          <td className={cell}>
                            <span
                              className={
                                'inline-block whitespace-nowrap rounded-md px-2 py-1 text-xs ' + severity
                              }
                            >
                              {r.status === 'archived'
                                ? t('serverBilling.archiveList')
                                : days === null
                                  ? t('serverBilling.noDate')
                                  : days === 0
                                    ? t('serverBilling.today')
                                    : t(days < 0 ? 'serverBilling.overdue' : 'serverBilling.daysLeft', {
                                        n: Math.abs(days),
                                      })}
                            </span>
                          </td>
                          <td className={cell + ' ' + amountStyle}>
                            {formatBillingAmount(r.amountMinor, r.currency, resolvedLocale)}
                          </td>
                          <td className={cell + ' whitespace-nowrap'}>
                            {r.period === 'custom'
                              ? t('serverBilling.days', { n: r.customDays })
                              : t('serverBilling.' + r.period)}
                          </td>
                          <td className={cell}>
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
                              {reminder ? <Bell size={13} className="text-primary" /> : <BellOff size={13} />}
                              {t(
                                !r.dueDate
                                  ? 'serverBilling.noDate'
                                  : reminder
                                    ? 'serverBilling.on'
                                    : 'serverBilling.off',
                              )}
                            </span>
                          </td>
                          <td className={cell}>
                            <RowActions record={r} name={name} select={setSelection} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="space-y-1.5 p-8 text-center">
                  <p className="font-medium">
                    {t(
                      !rows.length && !query && filter === 'all'
                        ? 'serverBilling.emptyTitle'
                        : filter === 'archiveList' && !query
                          ? 'serverBilling.noArchived'
                          : 'serverBilling.noMatches',
                    )}
                  </p>
                  {!rows.length && filter === 'all' && !query && (
                    <p className="text-sm text-muted-foreground">{t('serverBilling.emptyBody')}</p>
                  )}
                </div>
              )}
            </div>
          )}
          <footer className="mt-3 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>{t('serverBilling.currencyHint')}</span>
            <span>{t('serverBilling.localOnly')}</span>
          </footer>
        </>
      )}
      {settingsOpen && <ReminderSettingsDialog close={() => setSettingsOpen(false)} />}
      {selection && (
        <BillingRecordDialog
          key={selection.record.id + selection.action}
          {...selection}
          ledger={ledger}
          close={() => setSelection(null)}
        />
      )}
      {chooseHost && onEditHost && (
        <PickHost hosts={untracked} close={() => setChooseHost(false)} edit={onEditHost} />
      )}
    </section>
  );
}
