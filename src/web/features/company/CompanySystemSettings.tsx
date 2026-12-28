import {useEffect,type ReactNode} from 'react';
import {CompanyPageHead} from '../../components/CompanyPageHead';
import {MakeAdminCard} from '../admin/MakeAdmin';
import {PageSettingResult} from '../motion/PageMotion';
import {perfReady} from '../../utils/perf';
import '../../styles/company/company-gemini-4.css';

function Panel({title,children,className=''}:{title:string;children:ReactNode;className?:string}){
  return <section className={'panel '+className} aria-label={title}><div className="panel-head"><h2>{title}</h2></div>
    <div className="panel-body">{children}</div>
  </section>;
}
function Row({label,note,children}:{label:string;note?:string;children:ReactNode}){
  return <div className="setting-row"><div><b>{label}</b>{note&&<small>{note}</small>}</div>
    <div className="g4-setting-controls">{children}</div>
  </div>;
}

type SettingValues=Record<string,any>;
function Secret({v,kind}:{v:SettingValues;kind:'key'|'tok'}){
  const isKey=kind==='key',label=isKey?'钥匙':'口令';
  return <Row label={label} note={isKey?'保存后只显示尾号':undefined}>
    {v[kind+'Show']&&<><span>{v[kind+'Text']}</span><button type="button" className="g4-button" onClick={v[kind+'Edit']}>{v[kind+'Btn']}</button></>}
    {v[kind+'Editing']&&<>
      <input type="password" aria-label={label} value={v[kind+'Input']} onChange={v[isKey?'setKeyInput':'setTokInput']}
        placeholder={isKey?'把中转站的钥匙贴在这里':'把云解析的口令贴在这里'}/>
      <button type="button" className={'g4-button g4-primary '+v[kind+'SaveCls']} data-perf="save" onClick={v[kind+'Save']}>存好</button>
      <button type="button" className="g4-button" onClick={v[kind+'Cancel']}>{isKey?'不换了':'不贴了'}</button>
    </>}
  </Row>;
}

export function CompanySystemSettings({v,theme}:{v:SettingValues;theme:string}){
  useEffect(()=>{if(v.pmLoaded)perfReady('admin-settings');},[v.pmLoaded]);
  return <main className={'company-nav-width hb g4 g4-settings'+(theme==='dark'?' theme-dark':'')}>
    <CompanyPageHead title="基本设置" section="资产与系统" description="仿写、听写、视频号解析、起量和做片的设置"/>
    {!v.pmLoaded?<p role="status">正在读设置…</p>:<div className="settings-grid">
      <Panel title="仿写和听写">
        <Row label="中转站">api.apimart.ai</Row>
        <Secret v={v} kind="key"/>
        <Row label="仿写模型" note="仿写、改稿、读截图、认产品都用它，要能看图">
          <select value={v.model} onChange={v.setModel} aria-label="仿写模型">{v.models.map((o:{v:string})=><option key={o.v} value={o.v}>{o.v}</option>)}</select>
          <PageSettingResult id="config-save" state={v.pmConfigSaveState} text={v.pmConfigSaveText}/>
        </Row>
        <Row label="听写模型" note="视频提取台识别口播、爆款页取文案时用">
          <select value={v.asr} onChange={v.setAsr} aria-label="听写模型">{v.asrModels.map((o:{v:string})=><option key={o.v} value={o.v}>{o.v}</option>)}</select>
          <PageSettingResult id="config-save" state={v.pmConfigSaveState} text={v.pmConfigSaveText}/>
        </Row>
        <Row label="每人每天" note="出稿、改稿、读截图、听写都算一次">
          <span>最多 <input className="g4-number" type="number" min={10} max={2000} value={v.limitStr} onChange={v.setLimit} aria-label="每人每天最多几次"/> 次</span>
          <PageSettingResult id="limit-save" state={v.pmLimitSaveState} text={v.pmLimitSaveText}/>
        </Row>
        <Row label="用了多少" note={v.usageTop}>今天 {v.usedToday} 次 · 本月 {v.usedMonth} 次</Row>
        <Row label="连接状态"><button className="g4-button" type="button" onClick={v.testModel}>试一下</button>
          <span className={'stag '+v.mTagCls}>{v.mTag}</span><small>{v.nativeHint}</small>
          <PageSettingResult id="model" state={v.pmModelState} text={v.mRes}/>
        </Row>
        <p className="g4-setting-note">钥匙贴好并试通后，同事的仿写会从示例稿换成真模型。</p>
      </Panel>
      <Panel title="视频号解析">
        <Row label="地址"><span>{v.sphUrl}</span><button className="g4-button" type="button" onClick={v.editUrl}>换</button></Row>
        <Secret v={v} kind="tok"/>
        <Row label="今天转问" note="抖音的链接由同事电脑自己取">{v.sphToday} 次</Row>
        <Row label="连接状态">
          <button className={'g4-button '+v.sphTestCls} type="button" onClick={v.testSph}>试一下</button>
          <span className={'stag '+v.sTagCls}>{v.sTag}</span><small>{v.nativeHint}</small>
          <PageSettingResult id="sph" state={v.pmSphState} text={v.sRes}/>
        </Row>
        <p className="g4-setting-note">口令填好后就能提取视频号链接，抖音链接照常提取。</p>
      </Panel>
      <Panel title="爆款与起量">
        <div className="hot-settings" role="group" aria-label="爆款">
          <Row label="怎么算爆款" note="没到的不上榜，也不会把视频传到服务器">
            <span>近 7 天转发超过 <input className="g4-number" type="number" min={0} max={100000} step={1} aria-label="爆款转发门槛" value={v.hotThresholdStr} onChange={v.setHotThreshold}/> 次</span>
            <PageSettingResult id="hot-save" state={v.pmSaveState} text={v.hotSaveState}/>
          </Row>
        </div>
        <div className="rise-settings" role="group" aria-label="起量标准">
          <Row label="起量标准" note="满足一条就算起量">
            <label>昨天涨了 <input className="g4-number" type="number" min={50} max={100000} step={1} aria-label="起量播放门槛" value={v.risePlaysStr} onChange={v.setRisePlays}/> 次播放以上</label>
            <label>或者比这个号平时高 <input className="g4-number" type="number" min={1.5} max={20} step={.5} aria-label="起量倍数" value={v.riseTimesStr} onChange={v.setRiseTimes}/> 倍（至少 100 播放）</label>
            <span className="res" role="status">{v.riseSaveState}</span>
          </Row>
        </div>
      </Panel>
      <Panel title="共享素材库" className="library-settings">
        {v.libraryGroups.map((g:{id:string;name:string;showing:boolean;pathCls:string;pathText:string;edit:()=>void;editing:boolean;
          input:string;setInput:React.ChangeEventHandler<HTMLInputElement>;label:string;save:()=>void;cancel:()=>void;hasErr:boolean;err:string})=>
          <Row key={g.id} label={g.name}>
            {g.showing&&<><span className={'lib-path '+g.pathCls}>{g.pathText}</span><button className="g4-button" type="button" onClick={g.edit}>改</button></>}
            {g.editing&&<><input value={g.input} onChange={g.setInput} aria-label={g.label} placeholder="填写共享盘网络路径"/>
              <button className="g4-button g4-primary" data-perf="save" type="button" onClick={g.save}>保存</button>
              <button className="g4-button" type="button" onClick={g.cancel}>不改了</button>
              <small>填网络路径。组里每台好麦交给剪辑时，都放进这个文件夹里的「剪辑协作」。</small>
            </>}
            {g.hasErr&&<small className="lib-err" role="alert">{g.err}</small>}
          </Row>)}
        <p className="res" role="status">{v.libraryNote}</p>
      </Panel>
      <Panel title="做片设置" className="make-settings-card"><MakeAdminCard/></Panel>
    </div>}
  </main>;
}
