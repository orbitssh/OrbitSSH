import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import React, { act, useState } from "react";
import type { Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import type { Host } from "../../domain/models";
import type { MonitorHostState, MonitorStats } from "../../domain/monitorRuntime";
import type { ServerMonitorController } from "../../application/state/useServerMonitor";
import { fleetTotals } from "../../domain/serverMonitor";
import en from "../../application/i18n/locales/en";
import { I18nProvider } from "../../application/i18n/I18nProvider";

const now=Date.UTC(2026,0,10,12,34,56);
const makeHost=(id:string,label:string,group:string,protocol:Host["protocol"]="ssh"):Host=>({
  id,label,hostname:id+".example.invalid",username:"test",protocol,group,tags:[],os:"linux",
});
const hosts=[makeHost("one","Tokyo","Prod"),makeHost("two","Paris","Test"),makeHost("three","Dublin","Test"),makeHost("four","Oslo","Dev"),makeHost("rdp","Windows","Dev","rdp")];
const live=(at:number,rate:number,cpu:number):MonitorHostState=>({
  status:"live",at,statsAt:at,historyId:"sample-"+cpu,
  stats:{cpu,memTotal:4000,memUsed:1000,diskPercent:12,networkReady:true,netRxSpeed:rate,netTxSpeed:rate/2,
    uptimeSeconds:7200,diskUsed:12,diskTotal:100} as MonitorStats,
  points:[at-15000,at].map(time=>({at:time,cpu,memory:25,disk:12,rx:rate,tx:rate/2})),
});
const states={one:live(now,1200000,20),two:live(now-70000,9000000,99),
  three:{status:"login",historyId:"login",at:0,points:[]} as MonitorHostState, four:live(now,7000000,80)};
const dom=new JSDOM("<div id='root'></div>",{url:"http://localhost",pretendToBeVisual:true});
const originals=new Map<string,PropertyDescriptor|undefined>();
let Page:typeof import("./ServerMonitorPage")["ServerMonitorPage"], makeRoot:typeof import("react-dom/client")["createRoot"];
before(async()=>{
  const w=dom.window;
  for(const [k,v] of Object.entries({window:w,document:w.document,navigator:w.navigator,HTMLElement:w.HTMLElement,
    HTMLInputElement:w.HTMLInputElement,HTMLSelectElement:w.HTMLSelectElement,Node:w.Node,NodeFilter:w.NodeFilter,
    MutationObserver:w.MutationObserver,CustomEvent:w.CustomEvent,Event:w.Event,KeyboardEvent:w.KeyboardEvent,
    getComputedStyle:w.getComputedStyle.bind(w),IS_REACT_ACT_ENVIRONMENT:true})) {
    originals.set(k,Object.getOwnPropertyDescriptor(globalThis,k));Object.defineProperty(globalThis,k,{configurable:true,writable:true,value:v});
  }
  ({createRoot:makeRoot}=await import("react-dom/client"));({ServerMonitorPage:Page}=await import("./ServerMonitorPage"));
});
after(()=>{for(const [k,v] of originals)if(v)Object.defineProperty(globalThis,k,v);else Reflect.deleteProperty(globalThis,k);dom.window.close();});
function Harness({initial=["one","two","three"],onConnect,onRetry,saveError}:{initial?:string[];onConnect?:(h:Host)=>void;onRetry?:(id:string)=>void;saveError?:'conflict'|'storage-error'}) {
  const [selectedIds,setSelectedIds]=useState(initial),[detailHostId,setDetailHostId]=useState<string|null>(null);
  const [view,setView]=useState<"list"|"cards">("list"),[paused,setPaused]=useState(false),[background,setBackground]=useState(false),[interval,setIntervalSeconds]=useState<15|30|60>(15);
  const monitor:ServerMonitorController={eligibleIds:hosts.filter(h=>h.protocol==="ssh").map(h=>h.id),selectedIds,selectionNeedsReview:false,selectionSnapshot:{key:'fixture',token:null,routes:new Map(hosts.map(h=>[h.id,'fixture']))},
    setSelectedIds:async ids=>{if(saveError)return saveError;setSelectedIds(ids);return 'saved';},paused,setPaused,background,setBackground,
    interval,setIntervalSeconds,view,setView,detailHostId,setDetailHostId,states,totals:fleetTotals(selectedIds,states,now,interval,detailHostId),now,
    unavailable:false,localOffline:false,retryHost:id=>onRetry?.(id)};
  return <I18nProvider locale="en"><Page hosts={hosts} monitor={monitor} onConnect={onConnect}/></I18nProvider>;
}
async function render(props:React.ComponentProps<typeof Harness>={}) {
  const root:Root=makeRoot(document.getElementById("root")!);await act(async()=>root.render(<Harness {...props}/>));return async()=>act(async()=>root.unmount());
}
const hostIds=()=>Array.from(document.querySelectorAll("[data-monitor-host]"),n=>n.getAttribute("data-monitor-host"));
const byText=(key:string,element:ParentNode=document)=>{const b=[...element.querySelectorAll("button")].find(n=>n.textContent===(en[key]??key));assert.ok(b,"button "+key);return b;};
const click=async(el:HTMLElement)=>{await act(async()=>el.click());};
const setInput=async(el:HTMLInputElement,value:string)=>{await act(async()=>{
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,"value")!.set!.call(el,value);el.dispatchEvent(new Event("input",{bubbles:true}));
});};
test("list and cards preserve every selected host, sort/filter; totals stay fleet-wide and stale readings never become zero",async()=>{
  const close=await render();
  try{
    assert.deepEqual(hostIds(),["one","three","two"]);
    assert.equal(document.querySelector("[data-total=rx]")?.textContent,"1.2 MB/s");
    assert.equal(document.querySelector("[data-total=tx]")?.textContent,"600.0 KB/s");
    for(const id of ["two","three"])assert.equal(document.querySelector("[data-monitor-host="+id+"] [data-metric=cpu]")?.textContent,"--");
    assert.equal(document.querySelector("[role=switch]")?.getAttribute("aria-checked"),"false");
    const sort=document.querySelector('select[aria-label="'+en["monitor.sort"]+'"]') as HTMLSelectElement;
    await act(async()=>{sort.value="name";sort.dispatchEvent(new Event("change",{bubbles:true}));});
    assert.deepEqual(hostIds(),["three","two","one"]);
    await click(byText("serverMonitor.cards"));assert.deepEqual(hostIds(),["three","two","one"]);
    assert.ok(document.querySelector("article[data-monitor-host=two]"));
    await setInput(document.querySelector("input[placeholder]")!, "Paris");assert.deepEqual(hostIds(),["two"]);
    assert.equal(document.querySelector("[data-total=rx]")?.textContent,"1.2 MB/s");
    await click(byText("monitor.list"));assert.deepEqual(hostIds(),["two"]);
    await click(byText("serverMonitor.pause"));assert.equal(document.querySelector("[data-total=rx]")?.textContent,"--");
    await click(byText("serverMonitor.resume"));assert.equal(document.querySelector("[data-total=rx]")?.textContent,"1.2 MB/s");
  } finally{await close();}
});
test("SSH selection is explicit, group bulk selection/cancel are staged; clearing removes all without deleting hosts",async()=>{
  const close=await render({initial:[]});
  try{
    assert.deepEqual(hostIds(),[]);assert.equal(document.querySelector("[data-total=rx]")?.textContent,"--");
    await click(byText("serverMonitor.choose"));let dialog=document.querySelector('[role="dialog"]')!;
    assert.equal(dialog.querySelectorAll('input[type=checkbox]').length,4);assert.ok(!dialog.textContent?.includes("Windows"));
    const group=dialog.querySelector("select")!;await act(async()=>{group.value="g:Test";group.dispatchEvent(new Event("change",{bubbles:true}));});
    await click(byText("serverMonitor.selectFiltered",dialog));await click(byText("common.cancel",dialog));assert.deepEqual(hostIds(),[]);
    await click(byText("serverMonitor.choose"));dialog=document.querySelector('[role="dialog"]')!;
    assert.equal(dialog.querySelectorAll("input:checked").length,0);
    await setInput(dialog.querySelector("input[placeholder]")!,"example.invalid");
    await click(byText("serverMonitor.selectFiltered",dialog));await click(byText("serverMonitor.save",dialog));
    assert.deepEqual(new Set(hostIds()),new Set(["one","two","three","four"]));
    await click(byText("serverMonitor.choose"));dialog=document.querySelector('[role="dialog"]')!;
    await click(byText("serverMonitor.clear",dialog));await click(byText("serverMonitor.save",dialog));assert.deepEqual(hostIds(),[]);
  }finally{await close();}
});
test("detail opens the chosen SSH host, graphs only actual series, and returns focus to the same host",async()=>{
  let connected="",retried="";const close=await render({onConnect:h=>{connected=h.id;},onRetry:id=>{retried=id;}});
  try{
    await click(document.querySelector("[data-monitor-host=one] button")!);
    assert.equal(document.querySelector("h1")?.textContent,"Tokyo");assert.ok(document.querySelector("svg[data-history=cpu]"));
    await click(byText("serverMonitor.open"));assert.equal(connected,"one");
    await click(byText("serverMonitor.title"));assert.ok(document.querySelector("[data-monitor-host=one]")?.contains(document.activeElement));
    await click(document.querySelector("[data-monitor-host=three] button")!);assert.equal(document.querySelectorAll("svg[data-history]").length,0);
    assert.equal(document.querySelector("h1")?.textContent,"Dublin");assert.equal(connected,"one");
    assert.equal(retried,"");await click(byText("monitor.retry"));assert.equal(retried,"three");
  }finally{await close();}
});
test("warming-up, invalid and truly idle counters remain distinguishable",async()=>{
  const {formatServerRate,serverMonitorRow}=await import("./serverMonitorPresentation");
  const s=live(now,0,0);
  const model={states:{one:s},paused:false,localOffline:false,unavailable:false,detailHostId:null,now,interval:15 as const};
  assert.equal(formatServerRate(serverMonitorRow(hosts[0],model).rx),"0 B/s");
  s.stats!.networkReady=false;
  assert.equal(formatServerRate(serverMonitorRow(hosts[0],model).rx),"--");
  s.stats!.cpu=101;assert.equal(serverMonitorRow(hosts[0],model).cpu,null);
  assert.equal(formatServerRate(18),"18 B/s");assert.equal(formatServerRate(0.004),"<0.1 B/s");
  assert.equal(formatServerRate(Infinity),"--");
});


test("selection conflict keeps dialog open and requires reloading before another save",async()=>{
  const close=await render({initial:["one"],saveError:"conflict"});
  try{
    await click(byText("serverMonitor.choose"));
    const dialog=document.querySelector('[role="dialog"]')!;
    await click(byText("serverMonitor.selectFiltered",dialog));
    await click(byText("serverMonitor.save",dialog));
    assert.ok(dialog.querySelector('[role="alert"]'));
    assert.equal(dialog.querySelectorAll('input:checked').length,4);
    assert.deepEqual(hostIds(),["one"]);
    await click(byText("serverMonitor.selectionReload",dialog));
    assert.equal(dialog.querySelector('[role="alert"]'),null);
    assert.equal(dialog.querySelectorAll('input:checked').length,1);
    await click(byText("common.cancel",dialog));
  }finally{await close();}
});
