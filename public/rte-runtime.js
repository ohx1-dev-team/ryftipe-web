import {readSiteStorage,applySiteStorageMessage} from '/rte-storage.js';
import {normalizeRTEEvent} from '/rte-bridge.js';
import {loadModuleGraph} from '/rte-modules.js';
import {allowedPageRequest,orderScriptEntries,MAX_SCRIPT_CHARS,MAX_PAGE_SCRIPT_CHARS} from '/rte-platform.js';
// RTE isolated script runner. Remote JavaScript never executes in Ryftipe's privileged page.
export function createScriptRuntime({onSnapshot,onError}){
 let iframe=null,token='',listener=null,readyResolver=null,executionResolver=null,stopped=false,currentPage='';
 const pendingEvents=new Map();let nextEvent=0;
 const MAX_SCRIPTS=80;
 let telemetry={executed:0,failed:0,skipped:0,networkRequests:0,networkFailures:0,moduleGraphs:0,moduleDependencies:0,bytesLoaded:0,limited:0,lastError:''};
 function release(){
  stopped=true;if(listener)window.removeEventListener('message',listener);
  for(const cb of pendingEvents.values())cb(false);pendingEvents.clear();
  iframe?.remove();iframe=null;listener=null;
  readyResolver?.(false);executionResolver?.(false);
  readyResolver=null;executionResolver=null;
 }
 function send(action,other={}){
  if(iframe?.contentWindow)iframe.contentWindow.postMessage({...other,type:'rte-command',token,action},'*');
 }
 async function load(page){
  telemetry={executed:0,failed:0,skipped:0,networkRequests:0,networkFailures:0,moduleGraphs:0,moduleDependencies:0,bytesLoaded:0,limited:0,lastError:''};
  release();stopped=false;token=crypto.randomUUID();currentPage=page.url;
  iframe=document.createElement('iframe');
  iframe.setAttribute('sandbox','allow-scripts');
  iframe.setAttribute('title','Isolated RTE JavaScript runtime');
  iframe.setAttribute('aria-hidden','true');
  // Keep the isolated document invisible, but give it a real viewport. A 0x0
  // iframe makes getComputedStyle(), offsetWidth, media queries and layout APIs
  // report unusable values to otherwise valid site JavaScript.
  iframe.style.cssText='position:fixed;inset:0;width:100vw;height:100vh;border:0;opacity:0;pointer-events:none;z-index:-2147483647';
  const thisFrame=iframe;
  listener=event=>{
   if(event.source!==thisFrame.contentWindow||event.origin!=='null')return;
   const m=event.data;if(!m||typeof m!=='object')return;
   if(m.type==='rte-loaded'){send('load',{tree:page.dom,title:page.title,url:page.url,css:page.css||'',storage:readSiteStorage(localStorage,page.url)});return;}
   if(m.token!==token||stopped)return;
   if(m.type==='rte-ready'){readyResolver?.(true);readyResolver=null;}
   if(m.type==='rte-executed'){if(m.ok)telemetry.executed++;else telemetry.failed++;executionResolver?.(Boolean(m.ok));executionResolver=null;if(!m.ok){telemetry.lastError=String(m.error||'unknown').slice(0,140);onError?.('Website script failed: '+telemetry.lastError);}}
   if(m.type==='rte-fetch'){void proxyFetch(m);return;}
   if(m.type==='rte-storage'){applySiteStorageMessage(localStorage,currentPage,m);return;}
   if(m.type==='rte-event-result'){const callback=pendingEvents.get(m.requestId);if(callback){pendingEvents.delete(m.requestId);callback(Boolean(m.prevented));}return;}
   if(m.type==='rte-snapshot'){
    if(!m.body||m.body.tag!=='body'||typeof m.title!=='string')return;
    try{if(JSON.stringify(m.body).length>1400000)return;}catch{return;}
    onSnapshot?.(m.body,m.title.slice(0,120));
   }
  };
  async function proxyFetch(message){
   const id=Number(message.id);
   if(!Number.isSafeInteger(id)||id<0||id>100000||message.token!==token)return;
   telemetry.networkRequests++;
   const target=allowedPageRequest(currentPage,String(message.url||''),String(message.method||'GET'));
   if(!target){telemetry.networkFailures++;send('fetch-result',{id,error:'RTE only supports same-origin GET requests'});return;}
   try{
    const reply=await fetch('/api/rte/data?url='+encodeURIComponent(target),{cache:'no-store'});
    const body=await reply.json();
    if(stopped||token!==message.token)return;
    if(!reply.ok){telemetry.networkFailures++;send('fetch-result',{id,error:body.error||'Request failed'});return;}
    // The server validates every redirect target against public-IP rules.
    send('fetch-result',{id,body:body.body,contentType:body.type,status:200});
   }catch(error){telemetry.networkFailures++;send('fetch-result',{id,error:String(error.message||error).slice(0,130)});}
  }
  window.addEventListener('message',listener);
  const whenReady=new Promise(resolve=>{readyResolver=resolve;});
  document.body.append(iframe);iframe.src='/sandbox.html';
  const timer=new Promise(resolve=>setTimeout(()=>resolve(false),4500));
  if(!(await Promise.race([whenReady,timer]))||stopped){release();throw Error('RTE script sandbox did not start');}
  async function fetchScript(target){
   const url=new URL(target,page.url);
   if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Unsupported script URL');
   const r=await fetch('/api/rte/script?url='+encodeURIComponent(url.href),{cache:'no-store'});
   if(!r.ok)throw Error('Script request failed');
   return r.text();
  }
  async function executeEntry(entry){
   if(stopped)return;
   try{
    const code=entry.src?await fetchScript(entry.src):String(entry.inline||'');
    if(!code){telemetry.skipped++;return;}
    if(code.length>MAX_SCRIPT_CHARS||telemetry.bytesLoaded+code.length>MAX_PAGE_SCRIPT_CHARS){
     telemetry.skipped++;telemetry.limited++;telemetry.lastError='Script size/total byte budget exceeded';return;
    }
    telemetry.bytesLoaded+=code.length;
    let instruction={scriptType:'classic',code};
    if(entry.kind==='module'){
     const entryURL=entry.src?new URL(entry.src,page.url).href:page.url;
     const graph=await loadModuleGraph(entryURL,url=>url===entryURL?code:fetchScript(url));
     instruction={scriptType:'module-graph',entryURL,modules:graph.modules};
     telemetry.moduleGraphs++;telemetry.moduleDependencies+=graph.modules.length-1;
    }
    const ack=new Promise(resolve=>{executionResolver=resolve;});
    send('run',instruction);
    const ok=await Promise.race([ack,new Promise(resolve=>setTimeout(()=>resolve(false),10000))]);
    if(!ok)telemetry.skipped++;
   }catch(err){telemetry.skipped++;telemetry.lastError=String(err.message||err).slice(0,140);onError?.('Script skipped: '+telemetry.lastError);}
  }
  const phases=orderScriptEntries((page.scripts||[]).slice(0,MAX_SCRIPTS));
  for(const entry of phases.parser)await executeEntry(entry);
  if(!stopped)send('interactive');
  for(const entry of phases.deferred)await executeEntry(entry);
  // Async scripts are deliberately isolated in their own phase and never
  // block the parser-order classic scripts.
  for(const entry of phases.async)await executeEntry(entry);
  if(!stopped)send('lifecycle');
  return !stopped;
 }
 function event(payload){
  const data=normalizeRTEEvent(typeof payload==='number'?{id:payload,event:'click'}:payload);
  if(!data||stopped||!iframe)return Promise.resolve(false);
  const requestId=++nextEvent;
  return new Promise(resolve=>{
   pendingEvents.set(requestId,resolve);
   send('event',{...data,requestId});
   setTimeout(()=>{const callback=pendingEvents.get(requestId);if(callback){pendingEvents.delete(requestId);callback(false);}},1000);
  });
 }
 return {load,event,dispose:release,get metrics(){return {...telemetry};},get active(){return !!iframe&&!stopped;}};
}
