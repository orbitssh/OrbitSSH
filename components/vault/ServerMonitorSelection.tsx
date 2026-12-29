import React, { useMemo, useState } from "react";
import { Folder, Server } from "lucide-react";
import { useI18n } from "../../application/i18n/I18nProvider";
import type { Host } from "../../domain/models";
import type { MonitorSelectionSnapshot, MonitorSelectionSave } from "../../application/state/useServerMonitor";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { VaultHeaderSearch } from "./VaultPageHeader";
import { formSelect, quiet } from "./ServerMonitorRows";
import { matchesHost } from "./serverMonitorPresentation";

export function ServerMonitorSelection({hosts,initialIds,snapshot,onSave,onClose,trigger}:{
  hosts:Host[]; initialIds:string[]; snapshot:MonitorSelectionSnapshot; onSave:(ids:string[],expected:MonitorSelectionSnapshot)=>Promise<MonitorSelectionSave>; onClose:()=>void; trigger:React.RefObject<HTMLButtonElement|null>;
}) {
  const {t,resolvedLocale}=useI18n();
  const [query,setQuery]=useState(""), [group,setGroup]=useState<string | null>(null);
  const [ids,setIds]=useState<Set<string>>(()=>new Set(initialIds));
  const [expected,setExpected]=useState(()=>snapshot);
  const [saving,setSaving]=useState(false), [error,setError]=useState<MonitorSelectionSave|null>(null);
  const reload=()=>{setExpected(snapshot);setIds(new Set(initialIds));setError(null);};
  const save=async()=>{
    setSaving(true);setError(null);
    try {
      const result=await onSave(hosts.filter(h=>ids.has(h.id)).map(h=>h.id),expected);
      if(result==='saved')onClose();
      else setError(result);
    } catch {setError('storage-error');}
    finally {setSaving(false);}
  };
  const groups=useMemo(()=>[...new Set(hosts.map(h=>h.group ?? ""))].sort((a,b)=>a.localeCompare(b,resolvedLocale)),[hosts,resolvedLocale]);
  const visible=useMemo(()=>hosts.filter(h=>(group===null || (h.group ?? "")===group) && matchesHost(h,query)),[hosts,group,query]);
  const selectedCount=hosts.reduce((n,h)=>n+(ids.has(h.id)?1:0),0);
  const toggle=(id:string)=>setIds(prev=>{const next=new Set(prev);if(next.has(id))next.delete(id);else next.add(id);return next;});
  return <Dialog open onOpenChange={open=>{if(!open&&!saving)onClose();}}>
    <DialogContent className="flex max-h-[85vh] w-[min(95vw,40rem)] max-w-none flex-col overflow-hidden"
      onCloseAutoFocus={e=>{e.preventDefault();trigger.current?.focus();}}>
      <DialogHeader><DialogTitle>{t("serverMonitor.selectTitle")}</DialogTitle><DialogDescription>{t("serverMonitor.selectHint")}</DialogDescription></DialogHeader>
      <div className="flex flex-wrap gap-2"><VaultHeaderSearch className="flex-1" inputClassName="h-9"
        value={query} onChange={e=>setQuery(e.target.value)} aria-label={t("serverMonitor.searchHint")} placeholder={t("serverMonitor.searchHint")}/>
        <select aria-label={t("serverMonitor.group")} className={formSelect} value={group===null?"all":"g:"+group}
          onChange={e=>setGroup(e.target.value==="all"?null:e.target.value.slice(2))}>
          <option value="all">{t("serverMonitor.groups")}</option>{groups.map(g=><option key={g} value={"g:"+g}>{g||t("serverMonitor.ungrouped")}</option>)}
        </select></div>
      <div className="min-h-12 overflow-auto rounded-lg border border-border/60">
      {visible.length ? <table className="w-full text-left text-sm"><thead className="sticky top-0 bg-secondary text-xs text-muted-foreground">
        <tr><th className="px-3 py-2">{t("monitor.host")}</th><th className="px-3 py-2">{t("serverMonitor.group")}</th></tr></thead>
        <tbody className="divide-y divide-border/50">{visible.map(h=><tr key={h.id}><td className="px-3 py-1">
          <label className="flex cursor-pointer items-center gap-2 py-1"><input type="checkbox" className="h-4 w-4 accent-primary"
            checked={ids.has(h.id)} disabled={saving||error==="conflict"} onChange={()=>toggle(h.id)} aria-label={(h.label || h.hostname)+" · "+h.hostname}/>
            <Server size={15} className="shrink-0 text-muted-foreground"/><span className="min-w-0"><span className="block break-all font-medium">{h.label||h.hostname}</span>
            <span className={cn(quiet,"block break-all font-mono")}>{h.hostname}</span></span></label></td>
          <td className="px-3 text-xs text-muted-foreground"><span className="inline-flex items-center gap-1.5"><Folder aria-hidden size={13}/>{h.group||t("serverMonitor.ungrouped")}</span></td>
        </tr>)}</tbody></table> : <p className="p-4 text-sm text-muted-foreground">{t(hosts.length?"monitor.noMatches":"serverMonitor.noHostsHint")}</p>}</div>
      <div className="flex flex-wrap items-center gap-2"><Button type="button" variant="outline" size="sm" disabled={saving||error==="conflict"||!visible.some(h=>!ids.has(h.id))}
        onClick={()=>setIds(prev=>new Set([...prev,...visible.map(h=>h.id)]))}>{t("serverMonitor.selectFiltered")}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={saving||error==="conflict"||!selectedCount} onClick={()=>setIds(new Set())}>{t("serverMonitor.clear")}</Button>
        <span className="ml-auto text-xs font-medium" aria-live="polite">{t("serverMonitor.selected",{count:selectedCount})}</span></div>
      {error && <p role="alert" className="text-sm text-destructive">{t(error==="conflict"?"serverMonitor.selectionConflict":"serverMonitor.selectionError")}</p>}
      <DialogFooter><Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t("common.cancel")}</Button>
        {error==="conflict" ? <Button type="button" onClick={reload}>{t("serverMonitor.selectionReload")}</Button>
          : <Button type="button" disabled={saving} onClick={()=>void save()}>{t("serverMonitor.save")}</Button>}</DialogFooter>
    </DialogContent>
  </Dialog>;
}
