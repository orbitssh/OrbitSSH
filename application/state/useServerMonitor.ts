import { useState,useEffect,useMemo,useCallback,useRef } from 'react';
import { buildHostConnectionTestPlan } from '../../domain/hostConnectionTest';
import { mergeMonitorSnapshotHistory,monitorStateSince,type MonitorHostState,type MonitorPanelDemand,type MonitorSnapshot } from '../../domain/monitorRuntime';
import { fleetTotals,monitoredRoute,monitorPreference,monitorSshOptions,isEligibleServerMonitorHost,type FleetInterval,type FleetView,type MonitorPreference } from '../../domain/serverMonitor';
import { serverMonitorSshHost } from '../../domain/serverMonitorConnection';
import { resolveEffectiveTerminalHost } from '../../domain/terminalHostResolution';
import { localStorageAdapter as store } from '../../infrastructure/persistence/localStorageAdapter';
import { STORAGE_KEY_SERVER_MONITOR_DEVICE } from '../../infrastructure/config/storageKeys';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import { useAppLockChrome,useAppSettingsRuntime,useAppVaultRuntime } from './appRuntimeBridge';
export type ServerMonitorController={
 eligibleIds:string[];selectedIds:string[];setSelectedIds:(ids:string[])=>void; retryHost:(id:string)=>void;
 paused:boolean;setPaused:(v:boolean)=>void;background:boolean;setBackground:(v:boolean)=>void;
 interval:FleetInterval;setIntervalSeconds:(v:FleetInterval)=>void;view:FleetView;setView:(v:FleetView)=>void;
 detailHostId:string|null;setDetailHostId:(id:string|null)=>void;states:Record<string,MonitorHostState>;
 totals:ReturnType<typeof fleetTotals>;now:number;unavailable:boolean;localOffline:boolean;
};
const EMPTY=monitorPreference(),ROOM='fleet';
function read(key:string|null):MonitorPreference{
  if(!key)return EMPTY;
  try{const sel=store.read<Partial<MonitorPreference>>(key+':selected');
    return monitorPreference({selectedIds:sel?.selectedIds,routes:sel?.routes,interval:store.readNumber(key+':interval'),view:store.readString(key+':view')});}
  catch{return EMPTY;}
}
export function useServerMonitor({visible,workspaceId,blocked}:{visible:boolean;workspaceId:string|null;blocked:boolean}):ServerMonitorController{
 const {hosts,keys,identities,groupConfigs,proxyProfiles,knownHosts,isInitialized}=useAppVaultRuntime();
 const {terminalSettings}=useAppSettingsRuntime();const {locked,initialized}=useAppLockChrome();
 const scope=!blocked&&!locked&&initialized&&isInitialized&&workspaceId?workspaceId:null;
 const key=scope?STORAGE_KEY_SERVER_MONITOR_DEVICE+encodeURIComponent(scope):null;
 const [saved,setSaved]=useState(()=>({key,value:read(key)}));
 const prefs=saved.key===key?saved.value:EMPTY;
 useEffect(()=>{const update=()=>setSaved({key,value:read(key)});update();
   const listener=(e:StorageEvent)=>{if(!e.key || key && [key+':selected',key+':interval',key+':view'].includes(e.key))update();};
   window.addEventListener('storage',listener);return ()=>window.removeEventListener('storage',listener);},[key]);
 const change=(part:Partial<MonitorPreference>)=>{if(!key)return;let value=monitorPreference({...prefs,...part});
   try{if(part.selectedIds)store.write(key+':selected',{selectedIds:value.selectedIds,routes:value.routes??{}});
     if(part.interval)store.writeNumber(key+':interval',part.interval);if(part.view)store.writeString(key+':view',part.view);
     value=read(key);}catch{/* Volatile fallback. */}
   setSaved(old=>{const p=old.value,same=old.key===key&&p.selectedIds.length===value.selectedIds.length&&p.selectedIds.every((id,i)=>value.selectedIds[i]===id&&p.routes?.[id]===value.routes?.[id]);
     return {key,value:same?{...value,selectedIds:p.selectedIds,routes:p.routes}:value};});};
 const effective=useMemo(()=>new Map((scope?hosts:[]).map(host=>[host.id,resolveEffectiveTerminalHost({host,groupConfigs,proxyProfiles})])),[scope,hosts,groupConfigs,proxyProfiles]);
 const eligible=useMemo(()=>new Map([...effective.values()].filter(isEligibleServerMonitorHost).map(h=>[h.id,serverMonitorSshHost(h)])),[effective]);
 const eligibleIds=useMemo(()=>[...eligible.keys()],[eligible]);
 const bindings=useMemo(()=>new Map([...eligible.values()].map(h=>[h.id,monitoredRoute(h,(h.hostChain?.hostIds??[]).map(id=>effective.get(id)))])),[eligible,effective]);
 const selectedIds=useMemo(()=>prefs.selectedIds.filter(id=>bindings.has(id)&&bindings.get(id)===prefs.routes?.[id]),[prefs.selectedIds,prefs.routes,bindings]);
 useEffect(()=>{if(!key||saved.key!==key||selectedIds.length===prefs.selectedIds.length)return;
   const latest=read(key),valid=latest.selectedIds.filter(id=>bindings.has(id)&&bindings.get(id)===latest.routes?.[id]);
   const routes=Object.fromEntries(valid.map(id=>[id,bindings.get(id)!]));
   if(valid.length!==latest.selectedIds.length){try{store.write(key+':selected',{selectedIds:valid,routes});}catch{/* Don't dial. */}}
   setSaved({key,value:{...latest,selectedIds:valid,routes}});},[key,saved.key,selectedIds,prefs.selectedIds,bindings]);
 const [session,setSession]=useState(()=>({scope,paused:false,background:false,detail:null as string|null}));
 const own=!!scope && session.scope===scope;
 const paused=own&&session.paused,background=own&&session.background;
 const detailHostId=own&&visible&&session.detail&&selectedIds.includes(session.detail)?session.detail:null;
 useEffect(()=>{setSession({scope,paused:false,background:false,detail:null});},[scope]);
 useEffect(()=>{if(!visible)setSession(s=>s.detail?{...s,detail:null}:s);},[visible]);
 const [localOffline,setOffline]=useState(()=>navigator.onLine===false),[docVisible,setDocVisible]=useState(()=>typeof document==='undefined'||!document.hidden);
 useEffect(()=>{const update=()=>setOffline(navigator.onLine===false);const doc=()=>setDocVisible(!document.hidden);
   window.addEventListener('online',update);window.addEventListener('offline',update);document.addEventListener('visibilitychange',doc);
   return ()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);document.removeEventListener('visibilitychange',doc);};},[]);
 const active=own&&!paused&&!localOffline&&((visible&&docVisible)||background)&&selectedIds.length>0;
 const run=useMemo(()=>scope&&active?crypto.randomUUID():'',[scope,active]);
 const demand=useMemo<MonitorPanelDemand[]>(()=>{if(!active)return [];
   const specs=selectedIds.map(id=>{const host=eligible.get(id)!;
     const plan=buildHostConnectionTestPlan({host,hosts,keys,identities,groupConfigs,proxyProfiles,knownHosts:knownHosts??[],protocolOverride:'ssh',terminalSettings,sessionId:'fleet-'+id,bootEpoch:0});
     if(!plan.ok||plan.kind!=='ssh')return {id,status:'error' as const};if(plan.needsCredentialReentry)return {id,status:'login' as const};
     return {id,kind:'ssh' as const,options:monitorSshOptions(plan.options)};});
   const panels:MonitorPanelDemand[]=[{id:ROOM,runId:run,interval:prefs.interval,hosts:specs}];
   if(detailHostId)panels.push({id:'fleet-detail',runId:run,interval:5,hosts:specs.filter(h=>h.id===detailHostId)});
   return panels;},[active,selectedIds,eligible,hosts,keys,identities,groupConfigs,proxyProfiles,knownHosts,terminalSettings,prefs.interval,detailHostId,run]);
 const current=useRef<MonitorSnapshot|null>(null),owns=useRef(false);
 const [result,setResult]=useState<{run:string;snapshot:MonitorSnapshot|null;unavailable:boolean}>({run:'',snapshot:null,unavailable:false});
 const [retrySequence,retry]=useState(0),[now,setNow]=useState(Date.now);
 useEffect(()=>{if(!active)return;const t=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(t);},[active]);
 const clear=useCallback(()=>{if(!owns.current)return;owns.current=false;void netcattyBridge.get()?.monitorUpdate?.([]).catch(()=>{});},[]);
 useEffect(()=>()=>{current.current=null;clear();},[scope,clear]);
 useEffect(()=>{let disposed=false;let timer:ReturnType<typeof setTimeout>|undefined;const b=netcattyBridge.get();
   const failure=()=>{if(disposed)return;current.current=null;setResult({run,snapshot:null,unavailable:true});clear();};
   if(!active||!b?.monitorUpdate||!b.monitorSnapshot){current.current=null;if(active)failure();else {clear();setResult({run,snapshot:null,unavailable:false});}return;}
   const accept=(next:MonitorSnapshot)=>{if(disposed)return false;const prior=current.current;
     if(prior&&(next.runtimeId!==prior.runtimeId||next.epoch!==prior.epoch)){current.current=null;clear();setSession(s=>({...s,paused:true,background:false,detail:null}));return false;}
     const snapshot=prior?mergeMonitorSnapshotHistory(prior,next):next;current.current=snapshot;setResult({run,snapshot,unavailable:false});return true;};
   const poll=async()=>{try{const s=current.current;
     const cursor=s?{runtimeId:s.runtimeId,epoch:s.epoch,after:Object.fromEntries(Object.entries(s.hosts).map(([id,h])=>[id,{at:h.points.at(-1)?.at??0,statsAt:h.statsAt??h.at,historyId:h.historyId}]))}:undefined;
     if(accept(await b.monitorSnapshot!(cursor)))timer=setTimeout(poll,1000);}catch{failure();}};
   owns.current=true;void b.monitorUpdate(demand).then(s=>{if(accept(s))timer=setTimeout(poll,1000);}).catch(failure);
   return ()=>{disposed=true;clearTimeout(timer);};},[active,run,demand,clear,retrySequence]);
 const states=useMemo(()=>{const s=result.run===run&&active?result.snapshot:null;const state:Record<string,MonitorHostState>=Object.create(null);
   if(s)for(const id of selectedIds){const h=monitorStateSince(s.hosts[id],s.startedAt[ROOM]);if(h)state[id]=h;}return state;},[run,active,result,selectedIds]);
 return {eligibleIds,selectedIds,setSelectedIds:ids=>{const checked=ids.filter(id=>bindings.has(id));change({selectedIds:checked,routes:Object.fromEntries(checked.map(id=>[id,bindings.get(id)!]))});},
   retryHost:id=>{if(active&&selectedIds.includes(id))void netcattyBridge.get()?.monitorRetry?.(id).then(()=>retry(n=>n+1)).catch(()=>{});},
   interval:prefs.interval,setIntervalSeconds:interval=>change({interval}),view:prefs.view,setView:view=>change({view}),paused,setPaused:v=>setSession(s=>({...s,paused:v})),
   background,setBackground:v=>setSession(s=>({...s,background:v})),detailHostId,setDetailHostId:id=>setSession(s=>({...s,detail:id})),
   states,totals:fleetTotals(selectedIds,states,now,prefs.interval,detailHostId),now,unavailable:active&&result.run===run&&result.unavailable,localOffline};
}
