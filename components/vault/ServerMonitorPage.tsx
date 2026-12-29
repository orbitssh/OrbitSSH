import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Info, LayoutGrid, List, Pause, Play, Plus, Server } from "lucide-react";
import { useI18n } from "../../application/i18n/I18nProvider";
import type { ServerMonitorController } from "../../application/state/useServerMonitor";
import type { Host } from "../../domain/models";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { VaultHeaderSearch } from "./VaultPageHeader";
import { ServerMonitorDetail } from "./ServerMonitorDetail";
import { ServerMonitorSelection } from "./ServerMonitorSelection";
import { ServerMonitorRows, formSelect, pane, quiet } from "./ServerMonitorRows";
import { formatServerRate, compareRows, formatSampleTime, matchesHost, serverMonitorRow, type ServerSort } from "./serverMonitorPresentation";

type Props={hosts:Host[]; monitor:ServerMonitorController; onConnect?:(host:Host)=>void};
export function ServerMonitorPage({hosts,monitor:m,onConnect}:Props) {
  const {t,resolvedLocale}=useI18n();
  const [selecting,setSelecting]=useState(false), [query,setQuery]=useState(""), [sort,setSort]=useState<ServerSort>("cpu");
  const trigger=useRef<HTMLButtonElement>(null), container=useRef<HTMLElement>(null), returnTo=useRef<string|null>(null);
  const eligible=useMemo(()=>{const ids=new Set(m.eligibleIds);return hosts.filter(h=>ids.has(h.id));},[hosts,m.eligibleIds]);
  const all=useMemo(()=>{const byId=new Map(eligible.map(h=>[h.id,h]));return [...new Set(m.selectedIds)].flatMap(id=>{
    const host=byId.get(id);return host?[serverMonitorRow(host,m)]:[];});},[eligible,m]);
  const shown=useMemo(()=>all.filter(r=>matchesHost(r.host,query)).sort((a,b)=>compareRows(a,b,sort,resolvedLocale)),[all,query,sort,resolvedLocale]);
  const detail=all.find(r=>r.host.id===m.detailHostId);
  useEffect(()=>{
    if(!m.detailHostId && returnTo.current) {
      const id=returnTo.current;returnTo.current=null;
      const row=Array.from(container.current?.querySelectorAll<HTMLElement>("[data-monitor-host]")??[]).find(n=>n.dataset.monitorHost===id);
      (row?.querySelector("button")??trigger.current)?.focus();
    }
  },[m.detailHostId]);
  if(detail)return <ServerMonitorDetail row={detail} now={m.now} interval={m.interval}
    onBack={()=>m.setDetailHostId(null)} onConnect={onConnect?()=>onConnect(detail.host):undefined}
    onRetry={!m.paused&&!m.unavailable&&!m.localOffline?()=>m.retryHost(detail.host.id):undefined}/>;
  const active=!m.paused&&!m.localOffline&&!m.unavailable&&all.length>0;
  const healthy=all.filter(r=>r.status==="live").length;
  const issues=all.filter(r=>["error","disconnected","offline","stale","unsupported","limit"].includes(r.status)).length;
  const last=all.reduce<number|null>((v,r)=>r.at!=null && (v==null||r.at>v)?r.at:v,null);
  const open=(id:string)=>{returnTo.current=id;m.setDetailHostId(id);};
  const sampleState=m.paused?"serverMonitor.paused":(m.unavailable||m.localOffline)?"serverMonitor.sampleFailed":active?"serverMonitor.running":"serverMonitor.waiting";
  const manage=()=>setSelecting(true);
  return <section ref={container} className="@container h-full min-h-0 overflow-auto bg-background p-4 text-foreground lg:p-6" aria-label={t("serverMonitor.title")}>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-semibold tracking-tight">{t("serverMonitor.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("serverMonitor.intro")}</p></div>
      <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" disabled={!all.length}
        className="gap-2" onClick={()=>m.setPaused(!m.paused)}>{m.paused?<Play size={15}/>:<Pause size={15}/>}
        {t(m.paused?"serverMonitor.resume":"serverMonitor.pause")}</Button>
      <Button ref={trigger} type="button" size="sm" className="gap-2" onClick={manage}><Plus size={15}/>{t("serverMonitor.choose")}</Button></div></header>
    {m.selectionNeedsReview&&<div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-secondary p-3 text-sm">
      <span>{t("serverMonitor.selectionReviewRequired")}</span>
      <Button type="button" size="sm" variant="outline" onClick={manage}>{t("serverMonitor.selectionReviewAction")}</Button>
    </div>}
    {(m.localOffline||m.unavailable)&&<p role="status" className="mt-3 rounded-lg bg-secondary p-3 text-sm">{t(m.localOffline?"serverMonitor.localOffline":"monitor.unavailable")}</p>}
    <div className="mt-4 grid gap-3 @min-[48rem]:grid-cols-[minmax(0,1.7fr)_minmax(255px,1fr)]">
      <section className={cn(pane,"flex min-w-0 flex-col justify-between px-4 py-3")}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border/50 pb-2.5 text-xs">
          <strong className="inline-flex items-center gap-1.5"><span aria-hidden className={cn("h-2 w-2 rounded-full",active?"bg-emerald-400":"bg-muted-foreground")}/>{t(sampleState)}</strong>
          <span>{t("serverMonitor.selected",{count:all.length})}</span>
          <span>{t("serverMonitor.healthy",{count:healthy})}</span><span>{t("serverMonitor.issue",{count:issues})}</span>
          <span>{t("serverMonitor.auth",{count:all.filter(r=>r.status==="login").length})}</span></div>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
          <label className="flex items-center gap-2">{t("monitor.interval")}<select className={cn(formSelect,"h-8")} value={m.interval}
            onChange={e=>m.setIntervalSeconds(Number(e.target.value) as 15|30|60)}>{[15,30,60].map(n=><option key={n} value={n}>{t("monitor.seconds",{count:n})}</option>)}</select></label>
          <span className="inline-flex items-center gap-2" title={t("serverMonitor.bgHint")}>{t("serverMonitor.background")}
            <Switch aria-label={t("serverMonitor.background")} checked={m.background} onCheckedChange={m.setBackground}/></span>
          <span className="tabular-nums">{t("serverMonitor.latest")} {formatSampleTime(last,resolvedLocale)}</span></div></section>
      <section data-monitor-total className={cn(pane,"px-4 py-3")} title={t("serverMonitor.totalHint")}>
        <header className="flex items-center justify-between gap-2"><h2 className="flex items-center gap-1.5 text-sm font-medium"><ArrowUpDown size={14} aria-hidden/>{t("serverMonitor.total")}</h2>
          <span className="rounded bg-secondary px-2 py-1 text-[11px] text-muted-foreground">{t("serverMonitor.valid",{count:active?m.totals.reporting:0,total:m.totals.selected})}</span></header>
        <dl className="mt-2 grid grid-cols-2 divide-x divide-border/50">{([["rx","monitor.download"],["tx","monitor.upload"]] as const).map(([f,k],i)=>
          <div key={f} className={i?"pl-4":""}><dt className={cn(quiet,"flex items-center gap-1")}>{i?<ArrowUp size={12}/>:<ArrowDown size={12}/>}
            {t(k)}</dt><dd data-total={f} className="mt-1 text-xl font-semibold leading-none tabular-nums">{formatServerRate(active?m.totals[f]:null)}</dd></div>)}</dl>
      </section></div>
    <div className="my-3 flex flex-wrap items-center gap-2"><h2 className="mr-auto flex items-center gap-2 text-base font-semibold">
      {t("serverMonitor.room")}<span className="rounded bg-secondary px-2 py-0.5 text-xs text-muted-foreground">{all.length}</span></h2>
      <VaultHeaderSearch value={query} aria-label={t("serverMonitor.search")} placeholder={t("serverMonitor.search")}
        onChange={e=>setQuery(e.target.value)} inputClassName="h-9" className="w-40"/>
      <select aria-label={t("monitor.sort")} value={sort} className={formSelect} onChange={e=>setSort(e.target.value as ServerSort)}>
        {([["cpu","serverMonitor.sortCpu"],["memory","serverMonitor.sortMemory"],["net","serverMonitor.sortNet"],["name","monitor.sort.name"]] as const).map(([v,k])=>
          <option key={v} value={v}>{t(k)}</option>)}</select>
      <div role="group" aria-label={t("serverMonitor.view")} className="inline-flex gap-1 rounded-md border border-border/70 bg-card p-0.5">
        {(["list","cards"] as const).map(v=><Button type="button" key={v} className="h-8 gap-1.5" size="sm" aria-pressed={m.view===v}
          variant={m.view===v?"secondary":"ghost"} onClick={()=>m.setView(v)}>{v==="list"?<List size={14}/>:<LayoutGrid size={14}/>}
          {t(v==="list"?"monitor.list":"serverMonitor.cards")}</Button>)}</div></div>
    {shown.length ? <ServerMonitorRows rows={shown} view={m.view} onOpen={open}/> :
      <div className={cn(pane,"grid place-items-center px-4 py-10 text-center")}><Server aria-hidden size={26} className="mb-3 text-muted-foreground"/>
        <h3 className="font-medium">{t(all.length?"monitor.noMatches":"serverMonitor.empty")}</h3>
        {!all.length&&<p className="mt-1 max-w-lg text-sm text-muted-foreground">{t(eligible.length?"serverMonitor.emptyHint":"serverMonitor.noHostsHint")}</p>}
        <Button type="button" variant="outline" size="sm" className="mt-4" onClick={all.length?()=>setQuery(""):manage}>
          {t(all.length?"common.clear":"serverMonitor.choose")}</Button></div>}
    <footer className="mt-3 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5"><Info size={13} aria-hidden/>{t("serverMonitor.footer")}</span>
      <span>{t("serverMonitor.displayed",{count:shown.length,total:all.length})}</span></footer>
    {selecting&&<ServerMonitorSelection hosts={eligible} initialIds={m.selectedIds} snapshot={m.selectionSnapshot} trigger={trigger} onClose={()=>setSelecting(false)}
      onSave={m.setSelectedIds}/>}
  </section>;
}
