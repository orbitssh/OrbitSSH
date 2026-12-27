import React, { useEffect, useMemo, useRef } from "react";
import { ArrowLeft, RefreshCw, Terminal } from "lucide-react";
import { useI18n } from "../../application/i18n/I18nProvider";
import { buildMonitorTrendGeometry, type MonitorTrendField } from "../../domain/monitorChart";
import type { MonitorPoint } from "../../domain/monitorRuntime";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { PercentBar, StatusPill, pane, quiet } from "./ServerMonitorRows";
import { formatServerRate, asPercent, formatSampleTime, formatUptime, metric, unknownValue, type MonitorRow } from "./serverMonitorPresentation";

function History({points,field,now,interval,detailStart,label}:{
  points:MonitorPoint[]; field:MonitorTrendField; now:number; interval:number; detailStart:number; label:string;
}) {
  const {t,resolvedLocale}=useI18n();
  const bounded=field==="cpu"||field==="memory";
  const {segments,max,start,end}=useMemo(()=>{
    const valid=points.flatMap((p,i)=>{
      const point={...p,[field]:metric(p[field],bounded?100:Infinity)}, previous=points[i-1];
      // Previous fleet measurements use the fleet cadence. A missing detail
      // measurement must not be bridged by a line calibrated for that slower cadence.
      if(previous&&previous.at>=detailStart&&p.at-previous.at>12500) {
        return [{...previous,at:previous.at+1,[field]:null},point];
      }
      return [point];
    });
    return buildMonitorTrendGeometry(valid,field,5,interval,now);
  },[field,interval,now,points,bounded,detailStart]);
  if(!segments.length)return <p className="grid min-h-24 place-items-center text-xs text-muted-foreground">{t("serverMonitor.noHistory")}</p>;
  return <div className="mt-3">
    <span className={quiet}>{bounded?"100%":formatServerRate(max)}</span>
    <svg role="img" aria-label={label} data-history={field} viewBox="0 0 300 64" preserveAspectRatio="none"
      className={cn("h-24 w-full",field==="memory"?"text-violet-400":field==="tx"?"text-emerald-400":"text-primary")}>
      <path d="M0 4 H300 M0 31 H300 M0 58 H300" className="stroke-border/70" strokeWidth="0.7" fill="none"/>
      {segments.map((s,i)=><g key={i}><path d={s.path} stroke="currentColor" fill="none" strokeWidth="1.7" vectorEffect="non-scaling-stroke"/>
        <circle cx={s.x} cy={s.y} r="1.8" fill="currentColor"/></g>)}</svg>
    <div className="flex justify-between font-mono text-[10px] text-muted-foreground"><span>{formatSampleTime(start,resolvedLocale)}</span>
    <span>{formatSampleTime(end,resolvedLocale)}</span></div>
  </div>;
}
const noPoints:MonitorPoint[]=[];
export function ServerMonitorDetail({row, now, interval, onBack, onConnect, onRetry}:{
  row:MonitorRow; now:number; interval:number; onBack:()=>void; onConnect?:()=>void; onRetry?:()=>void;
}) {
  const {t,resolvedLocale}=useI18n(), heading=useRef<HTMLHeadingElement>(null);
  const detailStart=useRef(now).current;
  useEffect(()=>{heading.current?.focus();},[row.host.id]);
  const points=row.state?.points??noPoints;
  const stats=row.stats;
  const diskUsed=metric(stats?.diskUsed), diskTotal=metric(stats?.diskTotal);
  const capacity=(n:number|null)=>n==null?unknownValue:n.toLocaleString(resolvedLocale,{maximumFractionDigits:1})+" GB";
  const percentCards=[["cpu","monitor.cpu",row.cpu],["memory","monitor.memory",row.memory]] as const;
  const rateCards=[["rx","monitor.download",row.rx],["tx","monitor.upload",row.tx]] as const;
  return <section className="h-full min-h-0 overflow-auto bg-background p-4 text-foreground lg:p-6">
    <Button type="button" variant="ghost" size="sm" className="mb-2 gap-1 px-1 text-muted-foreground" onClick={onBack}>
      <ArrowLeft size={15}/>{t("serverMonitor.title")}</Button>
    <div className="flex flex-wrap items-center gap-3"><h1 ref={heading} tabIndex={-1} className="break-all text-2xl font-semibold outline-none">{row.host.label||row.host.hostname}</h1>
      <StatusPill status={row.status}/><div className="ml-auto flex flex-wrap gap-2">
        {onRetry && ["login","error","disconnected","offline"].includes(row.status) && <Button type="button" size="sm" variant="outline" className="gap-2" onClick={onRetry}><RefreshCw size={15}/>{t("monitor.retry")}</Button>}
        {onConnect&&<Button type="button" size="sm" className="gap-2" onClick={onConnect}><Terminal size={15}/>{t("serverMonitor.open")}</Button>}</div></div>
    <p className="mt-1 break-all font-mono text-sm text-muted-foreground">{row.host.hostname}{stats?.osName?" · "+stats.osName:""}</p>
    {row.status==="login"&&<p className="mt-3 text-sm text-muted-foreground">{t("serverMonitor.retryHint")}</p>}
    <dl className={cn(pane,"mt-4 grid grid-cols-2 gap-3 p-4 lg:grid-cols-3")}>
      {([["systemManager.overview.uptime",formatUptime(row.uptime,t)],["monitor.interval",t("monitor.seconds",{count:5})],["serverMonitor.latest",formatSampleTime(row.at,resolvedLocale)]] as const)
        .map(([k,v])=><div key={k}><dt className={quiet}>{t(k)}</dt><dd className="mt-1 text-sm font-medium tabular-nums">{v}</dd></div>)}</dl>
    <p className="my-3 text-right text-xs text-muted-foreground">{t("serverMonitor.period")}</p>
    <div className="grid gap-3 md:grid-cols-2">{percentCards.map(([field,k,value])=><section key={field} className={cn(pane,"p-4")}>
      <header className="flex justify-between gap-2"><h2 className="text-sm font-medium">{t(k)}</h2><strong className="text-lg tabular-nums">{asPercent(value)}</strong></header>
      {field==="cpu"&&metric(stats?.cpuCores)!=null&&<p className={quiet}>{t("monitor.cores",{count:stats!.cpuCores})}</p>}
      {field==="memory"&&metric(stats?.memTotal)!=null&&metric(stats?.memUsed)!=null&&<p className={quiet}>{t("monitor.diskCapacity",{used:stats!.memUsed+" MB",total:stats!.memTotal+" MB"})}</p>}
      <History points={points} field={field} now={now} interval={interval} detailStart={detailStart} label={t(field==="cpu"?"monitor.cpuTrend":"monitor.memoryTrend")}/></section>)}
      <section className={cn(pane,"p-4")}><h2 className="mb-3 text-sm font-medium">{t("monitor.network")}</h2>
        <div className="grid gap-3 lg:grid-cols-2">{rateCards.map(([field,k,value])=><div key={field} className="min-w-0">
          <div className="flex flex-wrap justify-between gap-1 text-xs"><span>{t(k)}</span><strong>{formatServerRate(value)}</strong></div>
          <History points={points} field={field} now={now} interval={interval} detailStart={detailStart} label={t(k)}/></div>)}</div></section>
      <section className={cn(pane,"p-4")}><div className="flex items-baseline justify-between"><h2 className="text-sm font-medium">{t("monitor.rootDisk")}</h2>
        <strong className="text-lg">{asPercent(row.disk)}</strong></div><PercentBar value={row.disk} kind="disk"/>
        <dl className="mt-5 grid grid-cols-2 gap-3">{[["serverMonitor.used",capacity(diskUsed)],["monitor.diskIoTotal",capacity(diskTotal)]].map(([k,v])=>
          <div key={k}><dt className={quiet}>{t(k)}</dt><dd className="mt-1 text-base font-semibold tabular-nums">{v}</dd></div>)}</dl></section>
    </div></section>;
}
