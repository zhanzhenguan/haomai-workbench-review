import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import ts from 'typescript';
import {openDatabase} from '../../src/server/db';
import {getUser} from '../../src/server/auth/auth';
import {getVideoData} from '../../src/server/modules/video/video-service';
import {videoDataTransport} from '../../src/server/modules/video/video-data-transport';
import {selectionProblems,selectionForFilm} from '../../src/web/features/publish/comment-selection-state';
import {videoFixture,videoFixtureNow as now} from '../helpers/video-data-fixture.js';

test('删掉的字段没有被VideoData前端消费者读取，保留全部有用的extra数字',()=>{
 const walk=(dir:string):string[]=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):/\.[jt]sx?$/.test(e.name)?[join(dir,e.name)]:[]);
 const consumers=walk('src/web').filter(file=>/import[^\n]*\bVideoData\b/.test(readFileSync(file,'utf8')));
 assert.ok(consumers.length>=4);
 for(const file of consumers){
  const source=ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const visit=(node:ts.Node)=>{
   if(ts.isPropertyAccessExpression(node))assert.ok(!['copy','usual','sharesYesterday','previousPlays','delta'].includes(node.name.text)||!['f','film'].includes(node.expression.getText(source)),file+': '+node.getText(source));
   ts.forEachChild(node,visit);
  };visit(source);
 }
 // Summary sharesYesterday and account/person previousPlays remain intact.
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),full=getVideoData(db,getUser(db,f.ids.member)!,now,{scope:'me'}),wire=videoDataTransport(full);
  for(const film of wire.films){assert.ok(!('copy' in film));assert.ok(!('usual' in film));assert.ok(!('sharesYesterday' in film));assert.ok(!('isOriginal' in film.extra));assert.ok(!('id' in (film.extra.product||{})));}
  assert.equal(wire.summary.sharesYesterday,full.summary.sharesYesterday);
  assert.equal(wire.films[0].extra.favorites,full.films[0].extra.favorites);
  assert.equal(wire.films[0].extra.product.title,full.films[0].extra.product.title);
 }finally{db.close();}
});
test('公司/组/小组总览只带展示片，五类身份的所有汇总、排序和下钻保持原值',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now);
  for(const [actor,scope] of [['member','me'],['lead','team'],['leader','group'],['admin','all'],['other','me']] as const){
   const full=getVideoData(db,getUser(db,f.ids[actor])!,now,{scope}),wire=videoDataTransport(full);
   const {films:_,...summary}=full,{films,selectionFilms,filmMaxYesterdayPlays,...actual}=wire;
   assert.equal(JSON.stringify(actual),JSON.stringify(summary),actor+' summary bytes');
   assert.deepEqual(films.filter(f=>f.label==='up').map(f=>f.id),full.films.filter(f=>f.label==='up').map(f=>f.id));
   assert.equal(filmMaxYesterdayPlays,Math.max(1,...full.films.map(f=>f.yesterdayPlays||0)));
   if(scope==='me')assert.deepEqual(films.map(f=>f.id),full.films.map(f=>f.id));
   else {assert.ok(films.length<full.films.length);assert.equal(selectionFilms!.length,full.films.length);}
   const index=selectionFilms??films;
   for(const film of full.films)assert.deepEqual(selectionForFilm(index.find(f=>f.id===film.id)!,[]),selectionForFilm(film,[]));
   assert.deepEqual(selectionProblems([],index),selectionProblems([],full.films));
  }
  for(const actor of ['lead','leader','admin']){
   const full=getVideoData(db,getUser(db,f.ids[actor])!,now,{scope:actor==='admin'?'all':actor==='leader'?'group':'team',userId:f.ids.member});
   assert.deepEqual(videoDataTransport(full).films.map(f=>f.id),full.films.map(f=>f.id),'person drill-down keeps complete filters/scroll');
  }
 }finally{db.close();}
});
test('投流片即使没有起量也留原始看片数据；待办引用的中档片不丢',()=>{
 const db=openDatabase(':memory:');try{
  const f=videoFixture(db,'',now),full=getVideoData(db,getUser(db,f.ids.leader)!,now,{scope:'group'}),film=full.films.find(f=>f.label!=='up')!;
  const data={...full,films:full.films.map(f=>f.id===film.id?{...f,ad:{cost:1,amount:2,orders:1,roi:2}}:f)};
  assert.ok(videoDataTransport(data as any).films.some(f=>f.id===film.id));
  const todo={...full,todos:[{kind:'rise',title:'待办',sub:'',action:'copy' as const,filmId:film.id}]};
  assert.ok(videoDataTransport(todo).films.some(f=>f.id===film.id));
 }finally{db.close();}
});
