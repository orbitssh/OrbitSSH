import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { Host, Identity } from './models';
import { getHostEnabledProtocols } from './remoteDesktop';
import { classifyDistroId, hostRestrictsExtraSshChannels, resolveHostOs } from './host';
import type { MonitorHostState } from './monitorRuntime';
export type FleetInterval = 15 | 30 | 60;
export type FleetView = 'list' | 'cards';
export type MonitorPreference = { selectedIds:string[]; interval:FleetInterval; view:FleetView; routes?:Record<string,string> };
export function monitorPreference(value?:unknown): MonitorPreference {
  const raw=(value && typeof value==='object'?value:{}) as Partial<MonitorPreference>;
  const selectedIds=[...new Set((Array.isArray(raw.selectedIds)?raw.selectedIds:[]).filter((id):id is string=>typeof id==='string' && id.length>0 && id.length<=256))];
  const routes=Object.fromEntries(selectedIds.filter(id=>raw.routes && Object.hasOwn(raw.routes,id) && typeof raw.routes[id]==='string' && /^[a-f0-9]{64}$/.test(raw.routes[id])).map(id=>[id,raw.routes![id]]));
  return {selectedIds,...(Object.keys(routes).length?{routes}:{}),interval:raw.interval===30 || raw.interval===60?raw.interval:15,view:raw.view==='cards'?'cards':'list'};
}
/** Never store credential material or raw addresses with the local selection. */
export function monitoredRoute(host:Host,hops:(Host|undefined)[],identities:readonly Identity[] = []) {
  const users = new Map(identities.map(identity => [identity.id, identity.username.trim()]));
  const endpoint = (h:Host|undefined) => h ? [
    h.id,h.hostname.trim().toLowerCase(),h.port||22,
    h.identityId||'',(h.identityId && users.get(h.identityId)) || h.username?.trim() || 'root',
    h.proxyProfileId||'',
    h.proxyConfig ? [
      h.proxyConfig.type,h.proxyConfig.host.trim().toLowerCase(),h.proxyConfig.port,
      h.proxyConfig.command?.trim() || '',h.proxyConfig.identityId || '',
      h.proxyConfig.identityId ? users.get(h.proxyConfig.identityId) || '' : h.proxyConfig.username?.trim() || '',
    ] : null,
  ] : null;
  // Changing the historical v1 binding forces fresh opt-in. Its digest could
  // not distinguish identity-account changes or different proxy commands.
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(['route-v2',endpoint(host),host.hostChain?.hostIds??[],hops.map(endpoint)]))));
}
export function isEligibleServerMonitorHost(host:Host) {
  const os=resolveHostOs(host);
  return !host.ephemeral && Boolean(host.hostname?.trim()) && getHostEnabledProtocols(host).includes('ssh') && os!=='windows' && os!=='freebsd'
    && classifyDistroId(host.distro)!=='network-device' && !hostRestrictsExtraSshChannels(host);
}
export function isFreshMonitorHost(s:MonitorHostState|undefined,now:number,interval=15) {
  return !!s && s.status==='live' && s.at>0 && s.at<=now && now-s.at<=Math.max(5,interval)*2000+2000;
}
export function fleetTotals(ids:readonly string[],states:Record<string,MonitorHostState>,now:number,interval=15,detail:string|null=null) {
  const selected=new Set(ids), seen=new Set<string>();
  let reporting=0,rx=0,tx=0;
  for(const id of selected){
    const state=Object.hasOwn(states,id)?states[id]:undefined, s=state?.stats;
    if(!isFreshMonitorHost(state,now,id===detail?5:interval) || !s || s.networkReady!==true || !Number.isFinite(s.netRxSpeed)|| !Number.isFinite(s.netTxSpeed) || s.netRxSpeed<0 || s.netTxSpeed<0)continue;
    const stream=state!.historyId || id;
    if(seen.has(stream))continue;
    seen.add(stream);reporting++;rx+=s.netRxSpeed;tx+=s.netTxSpeed;
  }
  return {rx:reporting?rx:null,tx:reporting?tx:null,reporting,selected:selected.size};
}
export function monitorSshOptions(options:NetcattySSHOptions):NetcattySSHOptions {
  const {totp,...rest}=options;
  return {...rest,agentForwarding:false,verifyHostKeys:true,requiresMfa:Boolean(options.requiresMfa || totp),
    jumpHosts:options.jumpHosts?.map(h=>{const {totp:otp,...safe}=h;return {...safe,...(otp?{requiresMfa:true}:{}),...(h.verifyHostKeys===false?{verifyHostKeys:true}:{})};})};
}
