// URL and request policy shared by RTE's sandbox data bridge.
// Read-only public HTTP(S), bounded resources; never forwards credentials.
export const MAX_SCRIPT_CHARS=900000;
export const MAX_PAGE_SCRIPT_CHARS=6000000;
export function allowedPageRequest(pageURL, raw, method='GET'){
 if(String(method).toUpperCase()!=='GET')return null;
 let page,target;
 try{page=new URL(pageURL);target=new URL(raw,page);}catch{return null;}
 if(!['https:','http:'].includes(page.protocol)||!['https:','http:'].includes(target.protocol))return null;
 if(target.username||target.password)return null;
 // Cross-origin GETs are fetched by Ryftipe's public-host-validated bridge.
 // No cookies, authorization headers, or write methods are ever forwarded.
 if(target.href.length>2000)return null;
 return target.href;
}
export function classifyScript(attrs={}){
 const type=String(attrs.type||'').trim().toLowerCase();
 if(!type||type==='text/javascript'||type==='application/javascript'||type==='text/ecmascript')return 'classic';
 if(type==='module')return 'module';
 return null;
}
export function containsModuleImports(source){
 const text=String(source||'');
 // Conservative: reject module syntax requiring module resolution, including dynamic import.
 return /(^|[\n;]\s*)import\s*(?:[\w*{]|['"])|(^|[\n;]\s*)export\s+.*\s+from\s*['"]|\bimport\s*\(/m.test(text);
}
export function limitScriptEntries(list,max=80){
 if(!Array.isArray(list))return [];
 return list.filter(x=>x&&['classic','module'].includes(x.kind)&&(typeof x.src==='string'||typeof x.inline==='string'))
 .filter(x=>!x.inline||x.inline.length<=MAX_SCRIPT_CHARS)
 .slice(0,max).map(x=>({
  kind:x.kind,
  ...(x.src?{src:String(x.src).slice(0,2048)}:{inline:String(x.inline)}),
  ...(x.async?{async:true}:{}),
  ...(x.defer?{defer:true}:{}),
  ...(x.noModule?{noModule:true}:{})
 }));
}

export function orderScriptEntries(list){
 const entries=limitScriptEntries(list);
 const external=x=>Boolean(x.src);
 return {
  // async/defer do not change parser execution for inline classic scripts.
  parser:entries.filter(x=>x.kind==='classic'&&!(external(x)&&(x.async||x.defer))&&!x.noModule),
  async:entries.filter(x=>x.async&&!x.noModule),
  deferred:entries.filter(x=>!x.async&&(x.kind==='module'||(external(x)&&x.defer))&&!x.noModule)
 };
}
