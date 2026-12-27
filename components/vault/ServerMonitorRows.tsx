import React from "react";
import { ArrowDown, ArrowUp, Clock3, Server } from "lucide-react";
import { useI18n } from "../../application/i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { formatServerRate, asPercent, formatSampleTime, formatUptime, statusKey, type MonitorRow } from "./serverMonitorPresentation";

export const pane = "rounded-xl border border-border/60 bg-card";
export const quiet = "text-xs text-muted-foreground";
export const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1";
export const formSelect = "h-9 max-w-full rounded-md border border-border/70 bg-secondary px-2 text-xs text-foreground " + focusRing;
export const barColors = {cpu:"bg-primary", memory:"bg-violet-400", disk:"bg-primary"};

export function PercentBar({ value, kind }: { value: number | null; kind: keyof typeof barColors }) {
  return <div aria-hidden className="mt-1.5 h-[3px] w-full max-w-24 overflow-hidden rounded-full bg-muted">
    {value != null && <div className={cn("h-full rounded-full", kind === "disk" && value >= 80 ? "bg-amber-400" : barColors[kind])}
      style={{ width: value + "%" }} />}
  </div>;
}
export function StatusPill({ status }: { status: MonitorRow["status"] }) {
  const { t } = useI18n();
  const palette = status === "live" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" :
    ["error","offline","disconnected","login","stale","limit"].includes(status) ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" :
    "bg-secondary text-muted-foreground";
  return <span className={cn("inline-flex max-w-full items-center rounded px-2 py-1 text-[11px] font-medium leading-tight", palette)}>
    {t(statusKey(status))}</span>;
}
function HostLabel({row}: {row: MonitorRow}) {
  return <span className="flex min-w-0 items-center gap-2.5">
    <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-secondary text-muted-foreground"><Server size={15}/></span>
    <span className="min-w-0 text-left"><span className="block truncate text-sm font-medium">{row.host.label || row.host.hostname}</span>
      <span className="block truncate font-mono text-[11px] font-normal text-muted-foreground">{row.host.hostname}</span></span></span>;
}
function Speed({up, value}: {up?:boolean; value:number|null}) {
  const { t } = useI18n();
  const Icon = up ? ArrowUp : ArrowDown;
  return <span aria-label={t(up ? "monitor.upload" : "monitor.download") + ": " + formatServerRate(value)}
    title={t(up ? "monitor.upload" : "monitor.download")}
    className="inline-flex items-center gap-1 whitespace-nowrap font-mono text-xs tabular-nums">
    <Icon aria-hidden size={13} className={up ? "text-emerald-600 dark:text-emerald-300" : "text-primary"}/>{formatServerRate(value)}</span>;
}
const fields = ["cpu","memory","disk"] as const;
const labels = {cpu:"monitor.cpu", memory:"monitor.memory", disk:"serverMonitor.disk"};
export function ServerMonitorRows({rows, view, onOpen}:{
  rows:MonitorRow[]; view:"list"|"cards"; onOpen:(id:string)=>void;
}) {
  const { t, resolvedLocale } = useI18n();
  const updated = (r:MonitorRow) => <span title={r.at ? t("serverMonitor.seen",{time:new Date(r.at).toLocaleString(resolvedLocale)}) : undefined}
    className={cn("whitespace-nowrap tabular-nums",!r.fresh && "text-muted-foreground")}>{formatSampleTime(r.at,resolvedLocale)}</span>;
  return view === "list" ? <div className={cn(pane,"overflow-x-auto")}>
    <table className="w-full min-w-[800px] text-left text-xs">
      <thead className="bg-secondary/75 text-muted-foreground"><tr>
        {["monitor.host","monitor.status",...fields.map(f=>labels[f]),"monitor.network","systemManager.overview.uptime","monitor.updated"].map(k=>
          <th key={k} scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">{t(k)}</th>)}
      </tr></thead><tbody className="divide-y divide-border/50">{rows.map(r=>
        <tr key={r.host.id} data-monitor-host={r.host.id} className="hover:bg-secondary/35">
          <th scope="row" className="w-[23%] min-w-40 max-w-72 px-3 py-2">
            <button type="button" className={cn("w-full min-w-0 rounded-md",focusRing)} onClick={()=>onOpen(r.host.id)}><HostLabel row={r}/></button>
          </th><td className="px-3 py-2"><StatusPill status={r.status}/></td>
          {fields.map(f=><td key={f} data-metric={f} className="min-w-16 px-3 py-2 font-semibold tabular-nums">
            {asPercent(r[f])}<PercentBar value={r[f]} kind={f}/></td>)}
          <td className="px-3 py-2"><span className="flex flex-col gap-1"><Speed value={r.rx}/><Speed value={r.tx} up/></span></td>
          <td className="whitespace-nowrap px-3">{formatUptime(r.uptime,t)}</td><td className="px-3">{updated(r)}</td>
        </tr>)}</tbody></table>
  </div> : <div className="grid grid-cols-1 gap-3 @min-[33rem]:grid-cols-2 @min-[50rem]:grid-cols-3">
    {rows.map(r=><article key={r.host.id} data-monitor-host={r.host.id} className={cn(pane,"min-w-0 overflow-hidden")}>
      <div className="flex items-center justify-between gap-2 p-3"><button type="button"
        onClick={()=>onOpen(r.host.id)} className={cn("min-w-0 rounded-md",focusRing)}><HostLabel row={r}/></button><StatusPill status={r.status}/></div>
      <dl className="mx-3 grid grid-cols-3 gap-3 border-y border-border/50 py-3">{fields.map(f=>
        <div key={f}><dt className={quiet}>{t(labels[f])}</dt><dd data-metric={f} className="mt-1 text-xl font-semibold leading-none tabular-nums">
          {asPercent(r[f])}<PercentBar value={r[f]} kind={f}/></dd></div>)}</dl>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"><Speed value={r.rx}/><Speed up value={r.tx}/></div>
      <div className="flex flex-wrap justify-between gap-1 bg-secondary/50 px-3 py-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1" title={t("systemManager.overview.uptime")}><Clock3 size={12} aria-hidden/>{formatUptime(r.uptime,t)}</span>
        <span>{t("monitor.updated")} {updated(r)}</span></div></article>)}
  </div>;
}
