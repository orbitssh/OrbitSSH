import { useState,useEffect,useMemo,useCallback,useRef,useLayoutEffect } from 'react';
import { buildHostConnectionTestPlan } from '../../domain/hostConnectionTest';
import { mergeMonitorSnapshotHistory,monitorStateSince,type MonitorHostState,type MonitorPanelDemand,type MonitorSnapshot } from '../../domain/monitorRuntime';
import { fleetTotals,monitoredRoute,monitorPreference,monitorSshOptions,isEligibleServerMonitorHost,type FleetInterval,type FleetView,type MonitorPreference } from '../../domain/serverMonitor';
import { serverMonitorSshHost } from '../../domain/serverMonitorConnection';
import { resolveEffectiveTerminalHost } from '../../domain/terminalHostResolution';
import { localStorageAdapter as store } from '../../infrastructure/persistence/localStorageAdapter';
import { compareAndSetMonitorSelection,type MonitorSelectionSnapshot,type MonitorSelectionSave } from '../../infrastructure/persistence/monitorSelectionStorage';
export type { MonitorSelectionSnapshot, MonitorSelectionSave } from '../../infrastructure/persistence/monitorSelectionStorage';
import { STORAGE_KEY_SERVER_MONITOR_DEVICE } from '../../infrastructure/config/storageKeys';
import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import { useAppLockChrome,useAppSettingsRuntime,useAppVaultRuntime } from './appRuntimeBridge';
export type ServerMonitorController={
 eligibleIds:string[];selectedIds:string[];selectionNeedsReview:boolean;selectionSnapshot:MonitorSelectionSnapshot;setSelectedIds:(ids:string[],expected?:MonitorSelectionSnapshot)=>Promise<MonitorSelectionSave>; retryHost:(id:string)=>void;
 paused:boolean;setPaused:(v:boolean)=>void;background:boolean;setBackground:(v:boolean)=>void;
 interval:FleetInterval;setIntervalSeconds:(v:FleetInterval)=>void;view:FleetView;setView:(v:FleetView)=>void;
 detailHostId:string|null;setDetailHostId:(id:string|null)=>void;states:Record<string,MonitorHostState>;
 totals:ReturnType<typeof fleetTotals>;now:number;unavailable:boolean;localOffline:boolean;
};
const EMPTY=monitorPreference(),ROOM='fleet';
function read(key:string|null):{key:string|null;token:string|null;value:MonitorPreference;reviewNeeded:boolean}{
  if(!key)return {key,token:null,value:EMPTY,reviewNeeded:false};
  let token:string|null=null;
  try {
    token=store.readString(key+':selected');
    const sel=token ? JSON.parse(token) : null;
    return {key,token,reviewNeeded:sel?.reviewNeeded===true,value:monitorPreference({selectedIds:sel?.selectedIds,routes:sel?.routes,interval:store.readNumber(key+':interval'),view:store.readString(key+':view')})};
  } catch {
    // Preserve even a corrupt token for a future explicit compare-and-set;
    // never interpret corrupt storage as an authorization to connect.
    return {key,token,value:EMPTY,reviewNeeded:true};
  }
}
export function useServerMonitor({visible,workspaceId,blocked}:{visible:boolean;workspaceId:string|null;blocked:boolean}):ServerMonitorController{
 const {hosts,keys,identities,groupConfigs,proxyProfiles,knownHosts,isInitialized}=useAppVaultRuntime();
 const {terminalSettings}=useAppSettingsRuntime();const {locked,initialized}=useAppLockChrome();
 const scope=!blocked&&!locked&&initialized&&isInitialized&&workspaceId?workspaceId:null;
 const key=scope?STORAGE_KEY_SERVER_MONITOR_DEVICE+encodeURIComponent(scope):null;
 const [saved,setSaved]=useState(()=>read(key));
 const prefs=saved.key===key?saved.value:EMPTY;
 useEffect(()=>{const update=()=>setSaved(read(key));update();
   const listener=(e:StorageEvent)=>{if(!e.key || key && [key+':selected',key+':interval',key+':view'].includes(e.key))update();};
   window.addEventListener('storage',listener);return ()=>window.removeEventListener('storage',listener);},[key]);
 const refresh=()=>{const latest=read(key);
   setSaved(old=>{const p=old.value,value=latest.value,same=old.key===key&&p.selectedIds.length===value.selectedIds.length&&p.selectedIds.every((id,i)=>value.selectedIds[i]===id&&p.routes?.[id]===value.routes?.[id]);
     return {...latest,value:same?{...value,selectedIds:p.selectedIds,routes:p.routes}:value};});};
 const change=(part:Pick<Partial<MonitorPreference>,'interval'|'view'>)=>{if(!key)return;
   try{if(part.interval)store.writeNumber(key+':interval',part.interval);if(part.view)store.writeString(key+':view',part.view);}catch{/* Volatile fallback. */}
   refresh();
 };
 const effective=useMemo(()=>new Map((scope?hosts:[]).map(host=>[host.id,resolveEffectiveTerminalHost({host,groupConfigs,proxyProfiles})])),[scope,hosts,groupConfigs,proxyProfiles]);
 const eligible=useMemo(()=>new Map([...effective.values()].filter(isEligibleServerMonitorHost).map(h=>[h.id,serverMonitorSshHost(h)])),[effective]);
 const eligibleIds=useMemo(()=>[...eligible.keys()],[eligible]);
 const bindings=useMemo(()=>new Map([...eligible.values()].map(h=>[h.id,monitoredRoute(h,(h.hostChain?.hostIds??[]).map(id=>effective.get(id)),identities)])),[eligible,effective,identities]);
 // A route that has lost its opt-in is locally revoked even if quota or I/O
 // prevents durable cleanup. A later route rollback must not re-enable it.
 const [revoked,setRevoked]=useState<{key:string|null;token:string|null;ids:string[]}>({key:null,token:null,ids:[]});
 const invalidIds=useMemo(()=>prefs.selectedIds.filter(id=>!bindings.has(id)||bindings.get(id)!==prefs.routes?.[id]),[prefs.selectedIds,prefs.routes,bindings]);
 const invalid=useMemo(()=>new Set([...invalidIds,...(revoked.key===key&&revoked.token===saved.token?revoked.ids:[])]),[invalidIds,revoked,key,saved.token]);
 const selectedIds=useMemo(()=>prefs.selectedIds.filter(id=>!invalid.has(id)),[prefs.selectedIds,invalid]);
 const selectionSnapshot:MonitorSelectionSnapshot=useMemo(()=>({key,token:saved.key===key?saved.token:null,routes:bindings}),[key,saved.key,saved.token,bindings]);
 const currentSelection=useRef({...selectionSnapshot,invalid});
 useLayoutEffect(()=>{
   currentSelection.current={...selectionSnapshot,invalid};
   return ()=>{currentSelection.current={key:null,token:null,routes:new Map(),invalid:new Set()};};
 },[selectionSnapshot,invalid]);
 useLayoutEffect(()=>{
   if(!key||saved.key!==key||!invalidIds.length)return;
   setRevoked(old=>{
     const ids=old.key===key&&old.token===saved.token?old.ids:[];
     if(invalidIds.every(id=>ids.includes(id)))return old;
     return {key,token:saved.token,ids:[...new Set([...ids,...invalidIds])]};
   });
 },[key,saved.key,saved.token,invalidIds]);
 const saveSelection=async(ids:string[],expected:MonitorSelectionSnapshot=selectionSnapshot):Promise<MonitorSelectionSave>=>{
   if(!key||expected.key!==key)return 'conflict';
   const checked=[...new Set(ids)];
   if(checked.some(id=>!expected.routes.has(id)))return 'conflict';
   const result=await compareAndSetMonitorSelection(key,expected.token,()=>{
     const current=currentSelection.current;
     if(current.key!==key||checked.some(id=>current.routes.get(id)!==expected.routes.get(id)))return null;
     return {selectedIds:checked,routes:Object.fromEntries(checked.map(id=>[id,expected.routes.get(id)!]))};
   });
   if(currentSelection.current.key===key)refresh();
   return result;
 };
 useEffect(()=>{
   if(!key||saved.key!==key||selectedIds.length===prefs.selectedIds.length)return;
   const token=saved.token;
   void compareAndSetMonitorSelection(key,token,()=>{
     const current=currentSelection.current;
     if(current.key!==key)return null;
     const latest=read(key).value;
     const valid=latest.selectedIds.filter(id=>!current.invalid.has(id)&&current.routes.has(id)&&current.routes.get(id)===latest.routes?.[id]);
     return {selectedIds:valid,routes:Object.fromEntries(valid.map(id=>[id,current.routes.get(id)!])),reviewNeeded:true};
   }).then(result=>{
     if(currentSelection.current.key!==key||result==='storage-error')return;
     // Do not write again for an unchanged rejected snapshot.
     setSaved(read(key));
   });
 },[key,saved.key,saved.token,selectedIds,prefs.selectedIds]);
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
 return {eligibleIds,selectedIds,selectionNeedsReview:saved.key===key&&(saved.reviewNeeded||invalidIds.length>0||invalid.size>0),selectionSnapshot,setSelectedIds:saveSelection,
   retryHost:id=>{if(active&&selectedIds.includes(id))void netcattyBridge.get()?.monitorRetry?.(id).then(()=>retry(n=>n+1)).catch(()=>{});},
   interval:prefs.interval,setIntervalSeconds:interval=>change({interval}),view:prefs.view,setView:view=>change({view}),paused,setPaused:v=>setSession(s=>({...s,paused:v})),
   background,setBackground:v=>setSession(s=>({...s,background:v})),detailHostId,setDetailHostId:id=>setSession(s=>({...s,detail:id})),
   states,totals:fleetTotals(selectedIds,states,now,prefs.interval,detailHostId),now,unavailable:active&&result.run===run&&result.unavailable,localOffline};
}
