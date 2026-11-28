import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {classifyScript,limitScriptEntries,orderScriptEntries} from '../public/rte-platform.js';
import {scriptsFrom} from '../rte/engine.js';

test('script attributes preserve async, defer, and nomodule semantics',()=>{
 const scripts=scriptsFrom([
  '<script src="/blocking.js"></script>',
  '<script defer src="/deferred.js"></script>',
  '<script async src="/async.js"></script>',
  '<script type="module" src="/module.js"></script>',
  '<script nomodule src="/legacy.js"></script>'
 ].join(''));
 assert.deepEqual(scripts.map(x=>[x.src,x.kind,Boolean(x.async),Boolean(x.defer),Boolean(x.noModule)]),[
  ['/blocking.js','classic',false,false,false],
  ['/deferred.js','classic',false,true,false],
  ['/async.js','classic',true,false,false],
  ['/module.js','module',false,false,false],
  ['/legacy.js','classic',false,false,true]
 ]);
});

test('script scheduler separates parser-blocking, async, and deferred phases',()=>{
 const ordered=orderScriptEntries([
  {kind:'classic',inline:'blocking'},
  {kind:'classic',src:'/deferred.js',defer:true},
  {kind:'classic',src:'/async.js',async:true},
  {kind:'module',inline:'module'},
  {kind:'classic',src:'/legacy.js',noModule:true}
 ]);
 assert.deepEqual(ordered.parser.map(x=>x.inline),['blocking']);
 assert.deepEqual(ordered.async.map(x=>x.src),['/async.js']);
 assert.deepEqual(ordered.deferred.map(x=>x.src||x.inline),['/deferred.js','module']);
});

test('script limits retain scheduling flags while bounding entries',()=>{
 const result=limitScriptEntries([{kind:'classic',inline:'x',async:true,defer:true,noModule:true}],1);
 assert.deepEqual(result,[{kind:'classic',inline:'x',async:true,defer:true,noModule:true}]);
 assert.equal(classifyScript({type:'module'}),'module');
 assert.equal(classifyScript({type:'application/ld+json'}),null);
});

test('sandbox CSP permits collected inline page CSS without enabling direct networking',()=>{
 const server=readFileSync(new URL('../server.js',import.meta.url),'utf8');
 assert.ok(server.includes("sandbox?\"default-src 'none'; script-src 'unsafe-inline' blob:; connect-src 'none'; img-src 'none'; style-src 'unsafe-inline' blob:;"));
});
