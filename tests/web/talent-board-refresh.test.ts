import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

// Run the real component and its effects without a browser. DOM-only effects
// see null refs; API responses and hook scheduling remain under test control.
function boardHarness(component='TalentBoard',extra:Record<string,unknown>={}){
 const slots:any[]=[],effects:(()=>void)[]=[],requests:string[]=[],pending:{path:string;resolve:(value:any)=>void;reject:(error:Error)=>void}[]=[];
 const contexts:any[]=[];
 let cursor=0,Component:any;
 const depsChanged=(a:any[],b:any[])=>!a||a.length!==b.length||a.some((v,i)=>!Object.is(v,b[i]));
 const react={
  createContext(initial:any){const context={current:initial};contexts.push(context);return context;},
  useContext(context:any){return context.current;},memo(fn:any){return fn;},
  useState(initial:any){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return [slots[i],(v:any)=>{slots[i]=typeof v==='function'?v(slots[i]):v;}];},
  useRef(initial:any){const i=cursor++;return slots[i]??(slots[i]={current:initial});},
  useMemo(fn:()=>any,deps:any[]){const i=cursor++;if(!slots[i]||depsChanged(slots[i].deps,deps))slots[i]={deps,value:fn()};return slots[i].value;},
  useEffect(fn:()=>any,deps:any[]){const i=cursor++;if(!slots[i]||depsChanged(slots[i].deps,deps)){effects.push(()=>{slots[i]?.cleanup?.();slots[i]={deps,cleanup:fn()};});}},
  useLayoutEffect(fn:()=>any,deps:any[]){react.useEffect(fn,deps);},
 };
 const jsx=(type:any,props:any)=>({type,props});
 const actualRequire=createRequire(import.meta.url),module={exports:{} as any};
 const source=ts.transpileModule(readFileSync('src/web/features/talent/'+(component==='AdWatchNumbers'?'AdLedger':'TalentBoard')+'.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
 const require=(name:string):any=>{
  if(name==='react')return react;
  if(name==='react/jsx-runtime')return {jsx,jsxs:jsx,Fragment:'fragment'};
  if(name==='../../utils/api')return {api:(path:string)=>{requests.push(path);return new Promise((resolve,reject)=>pending.push({path,resolve,reject}));}};
  if(name==='../../utils/talent-board-markup')return actualRequire('../../src/web/utils/talent-board-markup.ts');
  if(name==='../data/DataWatch')return {DataWatch:()=>null};
  if(name==='../../components/CoverImage')return {privateMedia:async(s:string)=>s};
  if(name==='../../utils/talent-board-effects')return {mountTalentEffects:()=>undefined};
  if(name==='../../hooks/motion-preference')return {useMotionPreference:()=>'full'};
  if(name==='./AccountTalent')return {useAccountTalents:()=>({allowed:false,accounts:[],talents:[]}),UnassignedTalents:()=>null};
  if(name==='../../hooks/video-read')return {goPage:()=>undefined};
  if(name==='../../../shared/video-data-ranking')return actualRequire('../../src/shared/video-data-ranking.ts');
  if(name==='../../../shared/ad')return actualRequire('../../src/shared/ad.ts');
  if(name==='../../utils/ad-freshness')return actualRequire('../../src/web/utils/ad-freshness.ts');
  if(name==='../data/DataMotion')return {DataCover:()=>null};
  if(name.endsWith('.css'))return {};
  throw Error('Unexpected component dependency: '+name);
 };
 vm.runInNewContext(source,{require,module,exports:module.exports,Intl,Date,URLSearchParams,Set,Map,console,setTimeout,clearTimeout});
 Component=module.exports[component];
 const render=(input:any)=>{cursor=0;const tree=Component(component==='AdWatchNumbers'?{film:input}:{theme:'light',refreshKey:input,canUseRewrite:true,user:{role:'member',groupId:'g1'},onNumbers:()=>{},...extra});effects.splice(0).forEach(fn=>fn());return tree;};
 const answer=async(path:string,value:any)=>{const i=pending.findIndex(p=>p.path===path);assert.ok(i>=0,'pending '+path);pending.splice(i,1)[0].resolve(value);await new Promise(resolve=>setImmediate(resolve));};
 const fail=async(path:string)=>{const i=pending.findIndex(p=>p.path===path);assert.ok(i>=0,'pending '+path);pending.splice(i,1)[0].reject(Error('这个达人没找到'));await new Promise(resolve=>setImmediate(resolve));};
 const section=(tree:any)=>tree.props.children[0];
 const click=(tree:any,id:string,account=false)=>section(tree).props.onClick({target:{closest:(selector:string)=>selector===(account?'.ac':'.tcw,.rk')?{dataset:{t:id,a:id},querySelector:()=>null}:null}});
 const markup=(tree:any)=>JSON.stringify(component==='AdWatchNumbers'?tree:section(tree).props.children);
 return {render,answer,fail,click,markup,requests,setContext:(value:any)=>{contexts[0].current=value;}};
}

const id='talent-fixture',path='/video-data?talent='+id;
const coverage={read:1,expected:1,hasValues:true};
const numbers={yesterdayPlays:10,previousPlays:1,coverage,comparable:true,week:{plays:10,coverage},month:{plays:10,coverage}};
const talent={id,name:'原达人',avatarUrl:null,accountCount:1,...numbers,riseCount:0,best:null};
const detail=(name:string)=>({talent:{...talent,name},accounts:[{id:'account',name:'测试号',person:'同事',...numbers}],films:[{id:'film',accountId:'account',title:name,product:name,publishedAt:1,yesterdayPlays:10,plays:10,likes:0,shares:0,comments:0,label:'mid',extra:{},canRewrite:true}]});

test('榜单成功、空榜和失败均释放首屏等待，普通重绘不重复通知或请求',async()=>{
 for(const outcome of ['success','empty','failure']){
  let ready=0;const h=boardHarness('TalentBoard',{onReady:()=>ready++});
  h.render(1);assert.equal(ready,0);
  if(outcome==='failure')await h.fail('/video-data/talents');
  else await h.answer('/video-data/talents',{now:1,talents:outcome==='empty'?[]:[talent]});
  h.render(1);assert.equal(ready,1);h.render(1);assert.equal(ready,1);assert.equal(h.requests.length,1);
 }
});

test('已展开达人随刷新重拿详情，保留账号层级；删除后清掉旧片子和入口',async()=>{
 const h=boardHarness();
 h.render(1);await h.answer('/video-data/talents',{now:1,talents:[talent]});
 let tree=h.render(1);h.click(tree,id);await h.answer(path,detail('旧片子'));tree=h.render(1);h.click(tree,'account',true);tree=h.render(1);
 assert.match(h.markup(tree),/原达人/);
 assert.match(h.markup(tree),/旧片子/);
 // Same mounted component: a successful parent refresh must update open data.
 h.render(2);await h.answer('/video-data/talents',{now:2,talents:[{...talent,name:'新达人'}]});
 assert.equal(h.requests.filter(p=>p===path).length,2,'刷新榜单也必须刷新已经展开的达人详情');
 await h.answer(path,detail('新片子'));tree=h.render(2);
 assert.match(h.markup(tree),/新片子/);
 assert.doesNotMatch(h.markup(tree),/旧片子/);
 h.render(3);await h.answer('/video-data/talents',{now:3,talents:[]});
 tree=h.render(3);assert.doesNotMatch(h.markup(tree),/旧片子|新片子|原达人/);
});

test('达人详情刷新失败时清掉旧片子，展示错误',async()=>{
 const h=boardHarness();h.render(1);await h.answer('/video-data/talents',{now:1,talents:[talent]});
 let tree=h.render(1);h.click(tree,id);await h.answer(path,detail('旧片子'));tree=h.render(1);h.click(tree,'account',true);h.render(1);
 h.render(2);await h.answer('/video-data/talents',{now:2,talents:[talent]});await h.fail(path);
 tree=h.render(2);assert.doesNotMatch(h.markup(tree),/旧片子/);assert.match(h.markup(tree),/这个达人没找到/);
});

test('刷新请求较慢时，不能覆盖用户刚打开的另一个达人',async()=>{
 const h=boardHarness(),second={...talent,id:'second',name:'另一个达人'},r={now:1,talents:[talent,second]};
 h.render(1);await h.answer('/video-data/talents',r);let tree=h.render(1);h.click(tree,id);await h.answer(path,detail('旧片子'));h.render(1);
 h.render(2);await h.answer('/video-data/talents',r);tree=h.render(2);h.click(tree,second.id);await h.answer('/video-data?talent=second',{...detail('第二位片子'),talent:second});
 tree=h.render(2);h.click(tree,'account',true);h.render(2);await h.answer(path,detail('迟来的旧达人片子'));tree=h.render(2);
 assert.match(h.markup(tree),/第二位片子/);assert.doesNotMatch(h.markup(tree),/迟来的旧达人片子/);
});

test('同一作品的投流明细随新读数和小票刷新，不能一直停在打开弹窗时的数',async()=>{
 const h=boardHarness('AdWatchNumbers'),key='c'.repeat(26),path='/ad/film?key='+key;
 const film={externalId:'export/'+key+'c'.repeat(24),capturedAt:1,adToday:{readAt:1,cost:10,amount:20,orders:1,roi:2},plays:10,likes:2,shares:3,yesterdayPlays:1};
 const day=new Date(Date.now()-86400000).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
 const detail=(amount:number)=>({daily:[{day,read:true,cost:100,amount,orders:2,roi:amount/100}],hourly:[],breakEvenRoi:1});
 h.render(film);await h.answer(path,detail(200));assert.match(h.markup(h.render(film)),/200/);
 const fresh={...film,capturedAt:2,adToday:{...film.adToday,readAt:2}};h.render(fresh);
 assert.equal(h.requests.length,2,'同作品读数更新也必须重拿小时明细');
 await h.answer(path,detail(900));assert.match(h.markup(h.render(fresh)),/900/);
 h.setContext({period:'day',data:{totals:{today:{readAt:3}},breakEvenRoi:1}});h.render(fresh);
 assert.equal(h.requests.length,3,'父级投流小票刷新，同一弹窗也必须刷新');
 await h.answer(path,detail(1800));assert.match(h.markup(h.render(fresh)),/1,800/);
 assert.equal(h.requests.length,3,'普通重绘不应重复请求');
 h.setContext({period:'day',data:{totals:{today:{readAt:3}},breakEvenRoi:1}});h.render(fresh);
 assert.equal(h.requests.length,4,'昨天更正也必须刷新，不能只比较今天的读数时间');
 await h.answer(path,detail(1900));assert.match(h.markup(h.render(fresh)),/1,900/);
});
