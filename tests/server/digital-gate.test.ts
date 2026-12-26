import {hostVersionFromAgent,oldHostMessage} from '../../src/shared/core/old-host';
import {test} from "node:test";import assert from "node:assert/strict";import {randomUUID} from "node:crypto";
import {readConfig,digitalHumanEnabled} from "../../src/server/infra/config";import {openDatabase} from "../../src/server/db";import {buildApp} from "../../src/server/app";import {createSession} from "../../src/server/auth/auth";import {seedDemo} from "../../scripts/demo-data";
test("数字人名单默认关闭、逗号去空白、精确手机号、星号全开；workspace只返回当前人的布尔值",async()=>{
  const now=Date.parse("2026-10-26T10:00:00Z"),db=openDatabase(":memory:");await seedDemo(db,{now,testPassword:"fixture-only"});
  const other=db.prepare("SELECT id FROM users WHERE role='member' AND phone<>'13800138003' LIMIT 1").get() as {id:string};
  db.prepare("UPDATE users SET phone='13800138004',must_change_password=0 WHERE id=?").run(other.id);
  try{for(const [value,phone,enabled] of [[undefined,"13800138003",false],["","13800138003",false],["13800138004","13800138003",false],[" 13800138004, 13800138003, ","13800138003",true],["13800138003","13800138004",false],["*","13800138003",true],["*","13800138004",true]] as const){
    const config=readConfig({SESSION_SECRET:"synthetic-test-session-secret-32-characters",COOKIE_SECURE:"false",DIGITAL_HUMAN_USERS:value}),app=await buildApp({db,config,now:()=>now});
    try{assert.equal(digitalHumanEnabled(config,phone),enabled);const user=db.prepare("SELECT id FROM users WHERE phone=?").get(phone) as {id:string},deviceId=randomUUID(),session=createSession(db,config,user.id,"token",now,deviceId),response=await app.inject({url:"/api/workspace",headers:{authorization:"Bearer "+session.token,"x-device-id":deviceId}});assert.equal(response.statusCode,200);const flags=response.json().config;assert.equal(flags.enableDigitalHuman,enabled);assert.equal(flags.digitalHumanUsers,undefined);}finally{await app.close();}
  }}finally{db.close();}
});

const electron=(app:string)=>'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '+app+' Chrome/130.0.6723.191 Electron/33.4.11 Safari/537.36';
test('好麦正式版低于 1.2.56 时提示从更新卡片安装',()=>{
  const message='你的好麦版本太旧，请点好麦「新版下好了」卡片上的「重启装上」';
  for(const app of ['haomai-workbench/1.2.16','好麦工作台/1.2.48','haomai-workbench/1.2.49','haomai-workbench/1.2.50','haomai-workbench/1.2.55'])
    assert.equal(oldHostMessage(hostVersionFromAgent(electron(app))),message,app);
  for(const app of ['haomai-workbench/1.2.56','haomai-workbench/1.3.0','haomai-workbench/2.0.0'])
    assert.equal(oldHostMessage(hostVersionFromAgent(electron(app))),null,app);
});
test('预发布版、浏览器及读不出版本的 Electron 都不提示',()=>{
  for(const agent of [electron('haomai-workbench/1.2.24-rc.2'),electron('haomai-workbench/1.2.55-beta.1'),
    electron('haomai-workbench/1.2.49').replace(' Electron/33.4.11',''),electron('')]){
    assert.equal(hostVersionFromAgent(agent),null,agent);
    assert.equal(oldHostMessage(hostVersionFromAgent(agent)),null,agent);
  }
});
