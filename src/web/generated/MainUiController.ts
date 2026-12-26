// @ts-nocheck
// GENERATED from Main v37; presentation state only. WorkspaceController supplies real data/actions.
import {editingItemTab,editingItemLabel} from '../../shared/editing/editing-queue';
class UiState { props={}; state={}; onChange=()=>{}; setState(p){Object.assign(this.state,typeof p==='function'?p(this.state):p);this.onChange();} }

export class MainUiController extends UiState {
  state = {
    tab: 'pub', hover: null, scrub: 0, p: 0, sec: 0, sheet: null, pvId: null, issId: null, reason: null, impIds: [], jyClosed: false, picked: false, dataOpen: false, toast: null,
    pubMode: 'sched', startDate: '2026-10-25', startTime: '09:00', sched: {}, orig: {}, commentSelections: {}, cart: {}, newLink: {}, nl: null, saved: {}, desc: {}, more: null, cartOpen: null, run: null, nextId: 20,
    fold: null, renameAfter: true, prodAlias: {}, chats: {}, chatId: null, subDoc: null,
    items: []
  };

  componentDidMount(localCounters=false) {
    let day=this.today();
    this._clock = setInterval(() => {
      const nextDay=this.today(),dayChanged=nextDay!==day;day=nextDay;
      // The header clock owns its ticks while the workbench is idle as well.
      // Keep the midnight refresh so the date and schedule hints stay current.
      if(!this.state.run&&!this.state.fold&&!dayChanged)return;
      this.setState({sec:this.state.sec+1});
    },1000);
    // Real workspace number slots animate locally. The prototype's progress
    // only supplies its demo bigNum (overridden) and unused card pctNow.
    if(localCounters||matchMedia('(prefers-reduced-motion: reduce)').matches){this.setState({p:1});return;}
    const t0=performance.now();
    const tick=()=>{const p=Math.min(1,(performance.now()-t0)/1400);this.setState({p});if(p<1)this._raf=requestAnimationFrame(tick);};
    this._raf=requestAnimationFrame(tick);
  }

  componentWillUnmount() { cancelAnimationFrame(this._raf); clearInterval(this._clock); clearTimeout(this._toastT); clearTimeout(this._runT); clearTimeout(this._removeT); }

  ava(name) {
    return {
      '安然生活号': '/demo/头像/t14.jpg', '安然解读': '/demo/头像/t9.jpg', '安然日常号': '/demo/头像/t1.jpg',
      '安然好物分享': '/demo/头像/t15.jpg', '安然好物号': '/demo/头像/t13.jpg'
    }[name] || '';
  }

  say(text, warning = false) {
    this.setState({ toast: text, toastWarning: warning });
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => this.setState({ toast: null }), 2600);
  }

  patch(ids, change) {
    this.setState({ items: this.state.items.map((it) => (ids.indexOf(it.id) >= 0 ? Object.assign({}, it, change) : it)) });
  }

  // 常用挂车：按产品记，记的是上次发布成功时用的链接；贴过新链接并发成功的，换成新的
  carts() { return (this.commonCarts || []).concat([{name:'不挂车',note:'这条只发视频'}]); }

  shortLink(url) {
    const t = String(url || '').trim().replace(/^https?:\/\//, '');
    return t.length > 20 ? t.slice(0, 20) + '…' : t;
  }

  // ===== 发布：从文件夹添加 =====
  myAccounts() { return this.accountNames || []; }

  // 演示用的文件夹，照同事真实命名：“日期产品 号的特征词”“日期-产品-达人-序号”
  folderDemo() { return this.folderSelection || {name:'',path:'',files:[],skipped:[]}; }

  // 从名字里认产品：全名或简称。简称从挂车、发布记录里攒起来；认不出的点选一次就记住
  recognizeProduct(name) { return this.recognizedProducts?.[name] || ''; }

  // 从名字里认号：他名下某个号的全名，或者“生活号”“解读号”这类能分出是哪个号的词
  recognizeAccount(name) {
    const accs = this.myAccounts();
    const full = accs.find((a) => name.indexOf(a) >= 0);
    if (full) return full;
    const tokens = name.match(/[\u4e00-\u9fa5]{2}号/g) || [];
    for (const tk of tokens) {
      const a = accs.filter((x) => x.indexOf(tk) >= 0);
      if (a.length === 1) return a[0];
      const b = accs.filter((x) => x.indexOf(tk.slice(0, 2)) >= 0);
      if (b.length === 1) return b[0];
    }
    return '';
  }

  // 名字里的产品叫法。“达人-产品-文案”（统一命名）取中间那段，不取达人名；
  // 老名字“10月24日泡脚液 生活号”取开头的“泡脚液”。没有“-”也没有空格的整段文件名（如“汽车除味剂1.mp4”）不当叫法。
  productWord(name) {
    const base = String(name || '').replace(/\.[A-Za-z0-9]{2,4}$/, '').replace(/^\d+月\d+日|^\d+\.\d+[-\s]?/, '').trim();
    const dashed = base.split('-');
    const word = dashed.length >= 3 ? dashed[1] : /[\s-]/.test(base) ? base.split(/[\s-]/)[0] : '';
    const clean = word.replace(/[（(]\d+[)）]|\d*ai$/i, '').trim();
    return clean.length >= 2 ? clean : '';
  }

  // ===== 爆款与仿写（对话式）=====
  hotList() { return this.hotItems || []; }

  // 演示用的出稿：仿写都换成截图里认出的诺特兰德益生菌；改写按爆款本身的产品






  newChat() {
    return { mode: null, product: '', shots: [], detected: '', talent: '安然', busy: false, busyText: '', cards: [], focus: 0, pick: null, input: '', fresh: null,
      msgs: [{ role: 'ai', text: '爆款文案已经放在左边了。\n换产品：把产品截图拖进左边，点“仿写 3 篇”。\n不换产品：直接点“改写 3 篇”。' }] };
  }

  chatPatch(id, patch) {
    const c = this.state.chats[id];
    if (!c) return;
    this.setState({ chats: Object.assign({}, this.state.chats, { [id]: Object.assign({}, c, patch) }) });
  }

  // 开始写 3 篇：返回“正在写”的对话，过一会儿出 3 张卡片


  // 接着说就能改：说了“第 N 篇”就改那篇，否则改刚才点的那篇；选中了句子就只改那一句


  sorted(list) {
    const order = [];
    list.forEach((i) => { if (i.account && order.indexOf(i.account) < 0) order.push(i.account); });
    if (list.some((i) => !i.account)) order.push('');
    const out = [];
    order.forEach((a) => list.filter((i) => i.account === a).forEach((i) => out.push(i)));
    return { list: out, accounts: order };
  }

  publishTiming(id, s=this.state) {
    // Older manual schedules can have a date and time but no per-row mode.
    const mode=s.rowModes?.[id]||(s.manualTimes?.[id]?s.pubMode:'batch');
    const isScheduled=mode==='sched'||mode==='batch'&&s.pubMode!=='now';
    if(mode==='batch'){
      // A pasted clock without a date inherits the batch day and its immediate/scheduled switch.
      const pastedTime=!s.manualTimes?.[id]&&s.pastedTimes?.[id];
      if(pastedTime)return {mode:isScheduled?'sched':'now',isScheduled,date:s.startDate,time:pastedTime};
      return {mode,isScheduled,date:s.startDate,time:s.startTime};
    }
    const sc=s.sched[id]||{date:s.startDate,time:s.startTime};
    return {mode,isScheduled,date:sc.date,time:sc.time};
  }

  rowTiming(item) {
    if(!item.sel)return {rank:2,time:'',text:'—'};
    const sc=this.publishTiming(item.id);
    if(!sc.isScheduled)return {rank:0,time:'',text:'马上发'};
    return {rank:1,time:sc.date+'T'+sc.time,text:Number(sc.date.slice(5,7))+'/'+Number(sc.date.slice(8,10))+' '+sc.time};
  }

  publishSheetItems(list) {
    const grouped=this.sorted(list).list;
    const ordered=grouped.slice().sort((a,b)=>{const x=this.rowTiming(a),y=this.rowTiming(b);return x.rank-y.rank||x.time.localeCompare(y.time)||grouped.indexOf(a)-grouped.indexOf(b);});
    if(this.state.more){
      const frozen=this._sheetOrder||grouped.map(i=>i.id);
      const ids=frozen.concat(ordered.map(i=>i.id).filter(id=>!frozen.includes(id)));
      this._sheetOrder=ids;
      return ids.map(id=>list.find(i=>i.id===id)).filter(Boolean);
    }
    this._sheetOrder=ordered.map(i=>i.id);return ordered;
  }

  removePublishRow(id) {
    if(this.state.run)return;
    const s=this.state,item=s.items.find(i=>i.id===id);if(!item)return;
    const maps={};
    for(const key of ['sched','manualTimes','pastedDates','pastedTimes','rowModes','cart','newLink','desc','shortTitles','aiLabels'])maps[key]={present:Object.hasOwn(s[key]||{},id),value:(s[key]||{})[id]};
    const ids=s.batchIds||s.items.filter(i=>i.st==='pub').map(i=>i.id);
    const removed={id,item:{...item},maps,index:ids.indexOf(id),original:(s.orig||{})[item.accountId||item.account],expires:Date.now()+5000};
    const change={items:s.items.map(i=>i.id===id?{...i,sel:false}:i),batchIds:ids.filter(x=>x!==id),more:s.more===id?null:s.more,removed};
    if(this.reschedule)this.reschedule(change);else this.setState(change);
    this.setState({toast:null});clearTimeout(this._toastT);clearTimeout(this._removeT);
    this._removeT=setTimeout(()=>this.setState({removed:null,toast:null}),5000);
  }

  undoPublishRow() {
    const s=this.state,r=s.removed;if(!r||Date.now()>r.expires||s.run)return;
    const ids=(s.batchIds||[]).filter(id=>id!==r.id);ids.splice(Math.max(0,r.index),0,r.id);
    const change={batchIds:ids,items:s.items.map(i=>i.id===r.id?{...i,...r.item}:i),removed:null,toast:null};
    for(const key of Object.keys(r.maps)){change[key]={...(s[key]||{})};if(r.maps[key].present)change[key][r.id]=r.maps[key].value;else delete change[key][r.id];}
    change.orig={...s.orig,[r.item.accountId||r.item.account]:r.original};
    clearTimeout(this._removeT);if(this.reschedule)this.reschedule(change);else this.setState(change);
  }

  addDays(iso, n) {
    const d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() + n);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  computeSched(list, startDate, startTime) {
    return Object.fromEntries(list.map(i=>[i.id,{date:startDate,time:startTime||'09:00'}]));
  }



  itemTab(i) { return editingItemTab(i); }
  itemLabel(i) { return editingItemLabel(i); }
  renderVals(workspaceCards) {
    const s = this.state;
    const e = 1 - Math.pow(1 - s.p, 4);
    const stop = (ev) => { if (ev && ev.preventDefault) ev.preventDefault(); };
    const items = s.items;
    const itemTab = (i) => this.itemTab(i);
    const count = (st) => items.filter((i) => itemTab(i) === st).length;
    const nQueued = count('queued');
    const nReturned = count('returned');
    const nAwaiting = items.filter((i) => i.st === 'make' && i.editingQueueState === 'awaiting_import').length;
    const workText = [nReturned ? '退回 ' + nReturned + ' 条' : '', nQueued ? '排队 ' + nQueued + ' 条' : '', count('make') ? '正在做 ' + count('make') + ' 条' : '', nAwaiting ? '待导入 ' + nAwaiting + ' 条' : ''].filter(Boolean).join(' · ');
    const hasEditing = nReturned > 0 || nQueued > 0 || count('make') > 0 || nAwaiting > 0;
    const nPub = count('pub');
    const nMake = count('make');
    const pubItems = items.filter((i) => i.st === 'pub');
    const sel = this.sorted(pubItems.filter((i) => i.sel));
    const allSel = pubItems.length > 0 && pubItems.every((i) => i.sel);
    const lastOrig = this.originals || {};
    const origOf = (a) => (s.orig[a] === undefined ? lastOrig[a] !== false : s.orig[a]);
    const today = this.today();
    const md = (iso) => Number(iso.slice(5, 7)) + '/' + Number(iso.slice(8, 10));
    const dayWord = (iso) => (iso === today ? '今天' : iso === this.addDays(today, 1) ? '明天' : iso === this.addDays(today, 2) ? '后天' : '');
    const fmtDur = (d) => (d ? d.replace(/^0(\d:)/, '$1') : '');
    const pad = (n) => String(n).padStart(2, '0');
    const total = 14 * 3600 + 30 * 60 + 12 + s.sec;
    const clock = pad(Math.floor(total / 3600) % 24) + ':' + pad(Math.floor(total / 60) % 60) + ':' + pad(total % 60);
    const r = s.run;
    const running = !!(r && r.phase !== 'done');

    const defs = [['pub', '可以发'], ['jy', '剪映里'], ['queued', '排队'], ['make', '正在做'], ['returned', '退回'], ['done', '已发']];
    const tabs = defs.map(([k, label]) => ({ label, n: count(k), sel: s.tab === k, cls: s.tab === k ? 'on' : '', pick: () => this.setState({ tab: k, hover: null }) }));
    const hints = { returned: '被剪辑退回了，下面写着原因，请按要求重交', pub: '点封面看大的，鼠标在封面上左右移动能快速看一遍', jy: '在剪映里导出后会自动回到“可以发”', queued: '等剪辑开始后会出现在“正在做”', make: '做好了会自动出现在“可以发”', done: '数字是发布时顺手读回来的' };

    const openPublish = (ids) => {
      const list = pubItems.filter((it) => (ids ? ids.indexOf(it.id) >= 0 : it.sel));
      // Empty sheets remain open so videos can be added from any folder.
      const newItems = ids ? items.map((it) => (it.st === 'pub' ? Object.assign({}, it, { sel: ids.indexOf(it.id) >= 0 }) : it)) : items;
      const so = this.sorted(list);
      this.setState({ batchIds:list.map(i=>i.id), items: newItems, sheet: 'publish', sched: this.computeSched(so.list, s.startDate, s.startTime), cartOpen: null, more: null, run: null });
    };
    const openImport = (ids) => {
      if (!ids.length) { this.say('先选要导入的片子'); return; }
      this.setState({ sheet: 'import', impIds: ids, jyClosed: false });
    };

    // 黑卡“下一批发布”：选了就显示选的，没选就显示全部可以发的
    const queue = sel.list.length ? sel.list : this.sorted(pubItems).list;
    const pre = this.computeSched(queue, s.startDate, s.startTime);
    const first = queue[0];
    const rest = queue.slice(1);
    const startWord = (dayWord(s.startDate) ? dayWord(s.startDate) + ' ' : '') + md(s.startDate);

    const cards = (workspaceCards ?? items.filter((i) => itemTab(i) === s.tab)).map((c, k) => ({
      noCover:!c.img,img: c.img, video: c.video, alt: (c.account || '还没选号') + ' ' + (c.product || '没认出产品') + ' 封面', product: c.product || '没认出产品', account: c.account || '还没选号', ava: this.ava(c.account), hasAva: !!this.ava(c.account),
      tag: c.st === 'make' ? this.itemLabel(c) : c.source, tagCls: c.hot ? 'gold' : '', note: c.editingQueueState === 'returned' ? c.editingQueueReason || '剪辑退回了，请按要求重交' : c.note || '', when: c.when || '', dur: fmtDur(c.dur), hasDur: !!c.dur && c.st !== 'make',
      makeText: this.itemLabel(c), pctNow: Math.round((c.pct || 0) * e),
      scrubPct: s.hover === c.id ? Math.round(s.scrub * 100) : 0,
      scrubMove: (ev) => {
        const el = ev && ev.currentTarget;
        if (!el || !el.getBoundingClientRect) return;
        const rect = el.getBoundingClientRect();
        const x = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
        const vid = el.querySelector && el.querySelector('video');
        if (vid && vid.duration) { try { vid.currentTime = x * vid.duration; } catch (err) {} }
        this.setState({ scrub: x });
      },
      plays: c.plays, likes: c.likes, delay: 380 + k * 80, hasScript: !!c.script,
      still: !!c.img && s.hover !== c.id, playing: !!c.img && !!c.video && s.hover === c.id, making: itemTab(c) === 'make', queueWaiting: c.st === 'make' && itemTab(c) !== 'make',
      selectable: c.st === 'pub', sel: !!c.sel, chkCls: c.sel ? 'on' : '', selCls: c.st === 'pub' && c.sel ? 'sel' : '',
      isPub: c.st === 'pub', isJy: c.st === 'jy', isMake: c.st === 'make', isDone: c.st === 'done',
      enter: () => this.setState({ hover: c.id, scrub: 0 }), leave: () => this.setState({ hover: null, scrub: 0 }),
      open: () => { if (c.img) this.setState({ sheet: 'preview', pvId: c.id, hover: null }); },
      toggle: () => this.patch([c.id], { sel: !c.sel }),
      sendOne: () => openPublish([c.id]),
      toJy: () => openImport([c.id]),
      exported: () => { this.patch([c.id], { st: 'pub', sel: false, source: '剪映导出' }); this.say('认出了剪映导出的视频，放回“可以发”了'); }
    }));

    const pvItem = items.find((i) => i.id === s.pvId) || {};
    const pv = {
      product: pvItem.product, account: pvItem.account, ava: this.ava(pvItem.account), source: pvItem.source, dur: fmtDur(pvItem.dur), img: pvItem.img, video: pvItem.video,
      script: pvItem.script || '', isPub: pvItem.st === 'pub', notPub: pvItem.st !== 'pub',
      send: () => openPublish([pvItem.id]), toJy: () => openImport([pvItem.id]),
      download: () => this.say('已下载到 桌面\\' + pvItem.account + '-' + pvItem.product + '.mp4'),
      issue: () => this.setState({ sheet: 'issue', issId: pvItem.id, reason: null })
    };
    const issItem = items.find((i) => i.id === s.issId) || {};
    const reasonList = ['字幕有错字', '读错字', '画面不对', '产品不对', '其他'];

    const impItems = items.filter((i) => s.impIds.indexOf(i.id) >= 0);
    const spark = (vals) => {
      const max = Math.max.apply(null, vals), min = Math.min.apply(null, vals);
      return 'M' + vals.map((v, k) => (k * (140 / (vals.length - 1))).toFixed(1) + ' ' + (23 - ((v - min) / (max - min || 1)) * 20).toFixed(1)).join(' L');
    };

    const carts = this.carts();
    // 视频描述按产品记：用这个产品上次发成功时用的那段
    const lastDesc = this.lastDescriptions || {};
    const descOf = (i) => (s.desc[i.id] !== undefined ? s.desc[i.id] : i.desc);
    const myAccs = this.myAccounts();
    const noneN = sel.list.filter((x) => !x.account).length;
    const sheetItems = this.publishSheetItems(pubItems.filter(i => !s.batchIds || s.batchIds.indexOf(i.id) >= 0));
    const rows = sheetItems.map((i, k) => {
      const sc = this.publishTiming(i.id);
      const {mode:rowMode,isScheduled} = sc;
      const nlk = s.newLink[i.id];
      const isNew = s.cart[i.id] === '__new' && !!nlk;
      const cartName = s.cart[i.id] || i.product;
      const c = isNew ? { name: nlk.name } : (carts.find((x) => x.name === cartName) || carts[carts.length - 1]);
      const sameIds = sel.list.filter((x) => x.product === i.product).map((x) => x.id);
      const orig = origOf(i.account);
      return {
        noCover:!i.img,collapsed:s.more!==i.id,id:i.id, selected:!!i.sel, checkClass:i.sel?'on':'', offClass:i.sel?'':'not-selected', notSelected:!i.sel, hasProduct:!!i.product, hasAccount:!!i.account, file:i.file||'', editText:s.more===i.id?'收起 ⌃':'改 ›',
        toggleSelected:()=>this.patch([i.id],{sel:!i.sel}), remove:()=>this.removePublishRow(i.id), whenText:this.rowTiming(i).text, originalText:orig?'原创':'不原创',
        rowMode, setRowMode:ev=>this.setState({rowModes:Object.assign({},this.state.rowModes,{[i.id]:ev.target.value})}),
        head:false, account:i.account, ava:this.ava(i.account),
        headAcc:false,
        headNone:false, noneN,
        productShow: i.product || '没认出产品：' + this.productWord(i.file), needProd: !i.product, needAcc: !i.account, needDesc: !descOf(i),
        hasGuess: false, guesses: [], pickOther: () => this.setState({ more: i.id }),
        setProd: (ev) => {
          const v = ev && ev.target ? ev.target.value : '';
          if (!v) return;
          const word = this.productWord(i.file);
          this.setState({
            items: this.state.items.map((it) => (it.id === i.id ? Object.assign({}, it, { product: v, desc: it.desc || lastDesc[v] || '' }) : it)),
            prodAlias: Object.assign({}, this.state.prodAlias, word ? { [word]: v } : {})
          });
          if (word) this.say('记住了：“' + word + '”就是' + v + '，下次直接认');
        },
        setAcc: (ev) => { const v = ev && ev.target ? ev.target.value : ''; if (v) this.patch([i.id], { account: v }); },
        orig, origCls: orig ? '' : 'off', origText: (orig ? '原创' : '不原创') + ' · 跟上次一样',
        toggleOrig: () => this.setState({ orig: Object.assign({}, s.orig, { [i.account]: !orig }) }),
        commentSelection: !!s.commentSelections[i.id], commentSelectionCls:s.commentSelections[i.id]?'':'off', lastCommentSelection:'关',
        toggleCommentSelection:()=>this.setState({commentSelections:{...this.state.commentSelections,[i.id]:!s.commentSelections[i.id]}}),
        img: i.img, product: i.product, source: i.source, dur: fmtDur(i.dur),
        date: sc.date, time: sc.time, isScheduled, editableSchedule:true,
        setDate: (ev) => this.setState({ rowModes:{...s.rowModes,[i.id]:'sched'}, sched: Object.assign({}, this.state.sched, { [i.id]: { date: ev.target.value, time: sc.time } }) }),
        setTime: (ev) => this.setState({ rowModes:{...s.rowModes,[i.id]:'sched'}, sched: Object.assign({}, this.state.sched, { [i.id]: { date: sc.date, time: ev.target.value } }) }),
        cartName: c.name, cartCls: !isNew && c.name === '不挂车' ? 'none' : '', cartNote: isNew ? '新链接' : c.name === '不挂车' ? '' : (s.cart[i.id] ? '' : '上次用的'),
        cartOpen: s.cartOpen === i.id, openCart: () => this.setState({ cartOpen: s.cartOpen === i.id ? null : i.id, nl: null }),
        carts: carts.map((x) => ({ name: x.name, note: x.note, cls: !isNew && x.name === c.name ? 'on' : '', pick: () => this.setState({ cart: Object.assign({}, s.cart, { [i.id]: x.name }), cartOpen: null, nl: null }) })),
        hasNew: !!nlk, newName: nlk ? nlk.name : '', newShort: nlk ? this.shortLink(nlk.url) : '', newCls: isNew ? 'on' : '',
        pickNew: () => this.setState({ cart: Object.assign({}, s.cart, { [i.id]: '__new' }), cartOpen: null, nl: null }),
        formOpen: !!s.nl && s.nl.id === i.id, formClosed: !(s.nl && s.nl.id === i.id),
        openForm: () => this.setState({ nl: { id: i.id, url: nlk ? nlk.url : '', name: nlk ? nlk.name : i.product, all: true } }),
        product: i.product, sameN: sameIds.length - 1, hasSame: sameIds.length > 1,
        useNew: () => {
          const f = this.state.nl;
          if (!f || !String(f.url).trim()) { this.say('先把新的商品链接贴进来'); return; }
          const ids = f.all ? sameIds : [i.id];
          const link = { url: String(f.url).trim(), name: String(f.name).trim() || i.product };
          const newLink = Object.assign({}, this.state.newLink);
          const cart = Object.assign({}, this.state.cart);
          ids.forEach((id) => { newLink[id] = link; cart[id] = '__new'; });
          this.setState({ newLink, cart, nl: null, cartOpen: null });
          this.say(ids.length > 1 ? ids.length + ' 条' + i.product + '都换成新链接了' : '换成新链接了');
        },
        moreOpen: s.more === i.id, toggleMore: () => this.setState({ more: s.more === i.id ? null : i.id }),
        traffic: false, trafficClass: 'off', commerce: true,
        origLabel: '原创（这个号上次也是' + (orig ? '原创' : '不原创') + '）',
        descLabel: '视频描述（从文案带出来，可以改）',
        desc: s.desc[i.id] !== undefined ? s.desc[i.id] : i.desc,
        setDesc: (ev) => this.setState({ desc: Object.assign({}, this.state.desc, { [i.id]: ev.target.value }) })
      };
    });
    const quick = [[0, '今天'], [1, '明天'], [2, '后天']].map(([n, word]) => {
      const iso = this.addDays(today, n);
      return { label: word + ' ' + md(iso), cls: s.startDate === iso ? 'on' : '', pick: () => this.setState({ startDate: iso }) };
    });

    const labels = { wait: '等着', sending: '发布中', scan: '请扫码', ok: '已发布' };
    const whenOf = (id) => {
      const sc = this.publishTiming(id);
      if (!sc.isScheduled) return '马上发';
      const word = dayWord(sc.date);
      return (word ? word + ' ' : '') + md(sc.date) + ' ' + sc.time;
    };
    const runRows = r ? r.order.map((id) => {
      const it = items.find((x) => x.id === id);
      const stt = r.st[id] || 'wait';
      return { img: it.img, product: it.product, account: it.account, when: whenOf(id), label: labels[stt], cls: stt, spin: stt === 'sending' };
    }) : [];
    const okN = r ? r.order.filter((id) => r.st[id] === 'ok').length : 0;
    const makeItem = items.find((i) => itemTab(i) === 'make');

    const hs = [70, 120, 176, 128, 226, 158, 96, 200, 140, 80, 168, 108];

    // 发布单：从文件夹添加
    const fdData = this.folderDemo();
    const fold = s.fold;
    const listing = !!fold && fold.stage === 'list';
    const frows = listing ? fdData.files.map((f, k) => {
      const product = f.product ?? this.recognizeProduct(f.file);
      const account = f.account ?? this.recognizeAccount(f.file);
      const tok = (f.file.match(/[一-龥]{2}号/) || [])[0];
      const on = !fold.off[k];
      return {
        k, file: f.file, img: f.img, dur: fmtDur(f.dur), product, account, sel: on, chk: on ? 'on' : '',
        pText: product || '没认出产品', pCls: product ? '' : 'need',
        aText: account || (tok ? '名字里是“' + tok + '”，你名下没有' : '名字里没写号'), aCls: account ? '' : 'need',
        toggle: () => this.setState({ fold: Object.assign({}, fold, { off: Object.assign({}, fold.off, { [k]: on }) }) })
      };
    }) : [];
    const fOn = frows.filter((f) => f.sel);
    const fd = {
      picking: !!fold && fold.stage === 'pick', listing,
      sub: listing ? fdData.path : '任何文件夹都可以，往下看两层',
      name: fdData.name, rows: frows,
      hasSummary: !!frows.length,
      summary: [frows.length ? '找到 ' + frows.length + ' 条视频' : '', frows.some(f=>f.product&&f.account) ? frows.filter(f=>f.product&&f.account).length+' 条产品和号都认出来了' : '',frows.some(f=>!f.product||!f.account) ? frows.filter(f=>!f.product||!f.account).length+' 条要你选（加进去以后在发布单里选）' : ''].filter(Boolean).join(' · '),
      skipN: fdData.skipped.length, skipText: fdData.skipped.map((x) => '“' + x + '”').join('、'),
      note: listing ? '没认出的先加进来，在发布单里点一下选' : '',
      backText: sel.list.length ? '返回发布单' : '取消',
      addText: listing ? '加进发布单（' + fOn.length + ' 条）' : '加进发布单', addCls: listing && fOn.length ? '' : 'off',
      pick: () => this.setState({ fold: { stage: 'list', off: {} } }),
      repick: () => this.setState({ fold: { stage: 'pick', off: {} } }),
      add: () => {
        if (!listing || !fOn.length) { this.say(listing ? '先勾要加的视频' : '先选一个文件夹'); return; }
        const base = s.nextId;
        const add = fOn.map((f, j) => ({ id: base + j, st: 'pub', sel: true, img: f.img, video: '', account: f.account, product: f.product, source: '文件夹 ' + fdData.name, dur: fdData.files[f.k].dur, desc: lastDesc[f.product] || '', fromFolder: true, file: f.file }));
        // 新加的使用顶上的日期和时间，已经填好的不动
        const all = this.computeSched(this.sorted(sel.list.concat(add)).list, s.startDate, s.startTime);
        const newSched = {};
        add.forEach((a) => { newSched[a.id] = all[a.id]; });
        this.setState({ items: items.concat(add), nextId: base + add.length, fold: null, tab: 'pub', sched: Object.assign({}, s.sched, newSched) });
        const na = add.filter((x) => !x.account).length, np = add.filter((x) => !x.product).length;
        this.say('加了 ' + add.length + ' 条' + (na ? '，' + na + ' 条要选号' : '') + (np ? '，' + np + ' 条要选产品' : ''));
      }
    };
    const missDesc = sel.list.filter((x) => !descOf(x)).length;
    const blockText = noneN ? '还有 ' + noneN + ' 条没选号' : missDesc ? '还有 ' + missDesc + ' 条视频描述没填' : '';
    const folderRows = sel.list.filter((x) => x.fromFolder).length;

    // 爆款与仿写（对话式）
    const hotsData = this.hotList();
    const chat = s.chatId ? s.chats[s.chatId] : null;
    const cid = s.chatId;
    const chHot = hotsData.find((h) => h.id === cid) || {};
    const charCount = (t) => String(t || '').replace(/\s+/g, '').length;
    const ch = chat ? {
      title: (chat.mode === 'rewrite' ? '改写 · ' : chat.mode === 'imitate' ? '仿写 · ' : '仿写 / 改写 · ') + (chat.product || chHot.product),
      sub: '爆款：' + chHot.product + ' · ' + chHot.account + ' · ' + chHot.person + ' · 转发 ' + chHot.shares,
      img: chHot.img, ref: chHot.text, refN: charCount(chHot.text),
      hasShots: chat.shots.length > 0, detected: chat.detected,
      shots: chat.shots.map((name, k) => ({ name, remove: () => this.chatPatch(cid, { shots: chat.shots.filter((_, j) => j !== k), detected: chat.shots.length > 1 ? chat.detected : '' }) })),
      addShots: () => this.chatPatch(cid, { shots: ['益生菌参数.png', '益生菌详情页.png'], detected: '诺特兰德益生菌' }),
      talents: ['安然', '青禾', '懂车小陆'].map((t) => ({ label: t, cls: chat.talent === t ? 'on' : '', pick: () => this.chatPatch(cid, { talent: t }) })),
      imCls: chat.shots.length ? '' : 'off',
      imText: chat.cards.length && chat.mode === 'imitate' ? '重新仿写' : '仿写 3 篇', reText: chat.cards.length && chat.mode === 'rewrite' ? '重新改写' : '改写 3 篇',
      goImitate: () => { const c2 = this.genPatch(cid, this.state.chats[cid], 'imitate'); if (c2) this.setState({ chats: Object.assign({}, this.state.chats, { [cid]: c2 }) }); },
      goRewrite: () => { const c2 = this.genPatch(cid, this.state.chats[cid], 'rewrite'); if (c2) this.setState({ chats: Object.assign({}, this.state.chats, { [cid]: c2 }) }); },
      msgs: chat.msgs.map((m) => ({ cls: m.role, text: m.text, hasCards: !!m.cards })),
      hasCards: chat.cards.length > 0,
      cards: chat.cards.map((c, k) => {
        const text = c.versions[c.v];
        return {
          n: c.n, label: c.label, chars: charCount(text), head: chat.talent + ' · 脚本一：' + chat.product,
          cls: (chat.focus === k ? 'focus' : '') + (chat.fresh === k ? ' fresh' : ''),
          sents: text.split('\n').map((line, j) => {
            const on = !!chat.pick && chat.pick.card === k && chat.pick.sent === j;
            return { text: line, cls: on ? 'on' : '', pick: () => this.chatPatch(cid, { pick: on ? null : { card: k, sent: j }, focus: k }) };
          }),
          hasOld: c.v > 0, ver: c.v + 1,
          undo: () => this.chatPatch(cid, { cards: chat.cards.map((x, j) => (j === k ? Object.assign({}, x, { v: Math.max(0, x.v - 1) }) : x)), focus: k }),
          copy: () => this.say('第 ' + c.n + ' 篇复制好了'),
          toSubmit: () => this.setState({ sheet: 'submit', picked: false, subDoc: { n: c.n, product: chat.product, talent: chat.talent, text } })
        };
      }),
      busy: chat.busy, busyText: chat.busyText,
      hasPick: !!chat.pick, pickText: chat.pick ? chat.cards[chat.pick.card].versions[chat.cards[chat.pick.card].v].split('\n')[chat.pick.sent] : '',
      clearPick: () => this.chatPatch(cid, { pick: null }),
      qLabel: chat.pick ? '这一句：' : '改第 ' + (chat.focus + 1) + ' 篇：',
      chips: (chat.pick ? [['更口语一点', 'sent'], ['换个说法', 'sent']] : [['开头再狠一点', 'hook'], ['更口语一点', 'oral'], ['短一点', 'short']])
        .map(([label, kind]) => ({ label, go: () => this.reviseSay(cid, label, kind) })),
      input: chat.input, setInput: (ev) => this.chatPatch(cid, { input: ev && ev.target ? ev.target.value : '' }),
      send: () => this.reviseSay(cid, (this.state.chats[cid] || {}).input),
      ph: chat.pick ? '这一句要怎么改？' : chat.cards.length ? '说说哪里要改，比如“第 2 篇开头再狠一点”' : '先点左边的“仿写 3 篇”或“改写 3 篇”'
    } : {};
    const openChat = (id, mode) => {
      const base = this.state.chats[id] || this.newChat();
      const c2 = mode === 'rewrite' && !base.cards.length ? this.genPatch(id, base, 'rewrite') : null;
      this.setState({ sheet: 'chat', chatId: id, chats: Object.assign({}, this.state.chats, { [id]: c2 || base }) });
    };
    const sd = s.subDoc ? {
      n: s.subDoc.n, head: s.subDoc.talent + ' · 脚本一：' + s.subDoc.product, first: s.subDoc.text.split('\n')[0],
      back: () => this.setState({ sheet: 'chat', subDoc: null })
    } : {};

    return {
      themeClass: 'hb' + (this.props.theme === 'dark' ? ' theme-dark' : ''),
      noop: stop, stopProp: (ev) => ev.stopPropagation(),
      clock,
      isBusy: hasEditing || running,
      logoCls: hasEditing || running ? 'busy' : '',
      busyText: running ? '正在发布' : workText,
      bigNum: String(Math.round(nPub * e)).padStart(2, '0'),
      headB: nPub > 0 ? '可以发了' : hasEditing ? '还在等新片' : '都发完了',
      metas: [['make', '正在做'], ['jy', '剪映里'], ['done', '今天已发'], ['queued', '排队']].map(([k, label]) => ({ label, n: count(k), go: () => this.setState({ tab: k, hover: null }) })),
      bars: hs.map((h, k) => ({ h, half: h / 2, x: -165 + k * 30, z: k % 2 === 0 ? 18 : -18, d: k * 140, cls: k === 4 ? 'g' : '' })),
      rotCls: hasEditing || running ? '' : 'calm',
      figText: workText || '今天发了 ' + count('done') + ' 条',
      rdHead: !nPub ? '' : sel.list.length ? '已选 ' + sel.list.length + ' 条 · ' + sel.accounts.filter(Boolean).length + ' 个号' : '没选 · 就是全部 ' + nPub + ' 条',
      rdNext: first ? first.product : '可以发的都发完了', rdNextCls: first ? '' : 'small',
      rdSub: first ? first.account + ' · ' + startWord + ' ' + pre[first.id].time : '新片子做好会出现在这里',
      hasRd: rest.length > 0,
      rdRows: rest.slice(0, 3).map((i) => ({ product: i.product, account: i.account, time: pre[i.id].time })),
      hasRdMore: rest.length > 3, rdMore: '还有 ' + (rest.length - 3) + ' 条',
      goText: sel.list.length && !allSel ? '发布这 ' + sel.list.length + ' 条' : '全部发出去',
      goMain: () => { if (!nPub) return; if (sel.list.length && !allSel) openPublish(null); else openPublish(pubItems.map((i) => i.id)); },
      grains: Array.from({ length: 18 }, (_, k) => ({ x: (k * 37 + 11) % 96 + 2, d: (k * 131) % 900, t: 2000 + ((k * 277) % 1400) })),
      allCls: nPub === 0 ? 'off' : '',
      publishAll: () => { if (nPub) openPublish(pubItems.map((i) => i.id)); },
      openPublishSel: () => openPublish(null),
      openPublishNav: () => openPublish(sel.list.length?sel.list.map(i=>i.id):pubItems.map(i=>i.id)),
      openFold: () => this.setState({ fold: { stage: 'pick', off: {} }, cartOpen: null, nl: null, more: null }),
      closeFold: () => this.setState({fold:null}),
      fd, pubFolder: s.sheet === 'publish' && !r && !!s.fold,
      hasPubSub: !!rows.length,
      commentSelectionEnabled:true,hasCommentSelectionFailures:false,commentSelectionFailures:[],commentSelectionFailureCount:0,showCommentSelectionFailures:false,toggleCommentSelectionFailures:()=>{},
      pubSub: '发到 ' + sel.accounts.filter(Boolean).length + ' 个号' + (noneN ? ' · ' + noneN + ' 条还没选号' : ' · 上次的原创、挂车、描述已经带出来了'),
      myAccs, myAccN: myAccs.length, prodNames: carts.filter((c) => c.name !== '不挂车').map((c) => c.name).concat(['诺特兰德叶黄素']),
      spreadAcc: () => {
        // 轮流分：先给这批里片子少的号
        const cnt = {};
        myAccs.forEach((a) => { cnt[a] = sel.list.filter((x) => x.account === a).length; });
        const assign = {};
        sel.list.filter((x) => !x.account).forEach((x) => {
          const a = myAccs.slice().sort((p, q) => cnt[p] - cnt[q] || myAccs.indexOf(p) - myAccs.indexOf(q))[0];
          assign[x.id] = a; cnt[a] += 1;
        });
        this.setState({ items: this.state.items.map((it) => (assign[it.id] ? Object.assign({}, it, { account: assign[it.id] }) : it)) });
        this.say(Object.keys(assign).length + ' 条分好了，先给这批里片子少的号');
      },
      hasFolderRows: folderRows > 0, noFolderRows: folderRows === 0,
      renameAfter: s.renameAfter, renCls: s.renameAfter ? '' : 'off', toggleRen: () => this.setState({ renameAfter: !s.renameAfter }),
      hasBlock: !!blockText, blockText, runCls: blockText ? 'off' : '',
      isHot: s.sheet === 'hot',
      hots: hotsData.map((h) => ({
        img: h.img, product: h.product, account: h.account, person: h.person, shares: h.shares,
        hasChat: !!s.chats[h.id] && s.chats[h.id].cards.length > 0,
        imitate: () => openChat(h.id, 'imitate'), rewrite: () => openChat(h.id, 'rewrite')
      })),
      openHot: () => this.setState({ sheet: 'hot', fold: null }),
      backHot: () => this.setState({ sheet: 'hot' }),
      pasteHot: () => this.say('演示：贴文字、截图或把视频拖进来，就在这里打开仿写'),
      isChat: s.sheet === 'chat' && !!chat, ch,
      hasSubDoc: !!s.subDoc, noSubDoc: !s.subDoc, sd,
      importSel: () => openImport(sel.list.map((i) => i.id)),
      tabs, tabHint: hints[s.tab], isPubTab: s.tab === 'pub' && nPub > 0,
      selAllText: allSel ? '全不选' : '全选',
      selectAll: () => this.patch(pubItems.map((i) => i.id), { sel: !allSel }),
      cards, noCards: cards.length === 0,
      emptyText: { pub: '没有能发的片子了', jy: '剪映里没有等着导出的片子', queued: '没有排队的片子', make: '没有正在做的片子', done: '今天还没发' }[s.tab] || '',
      showBatch: s.tab === 'pub' && sel.list.length > 0 && !s.sheet, selN: sel.list.length, selAcc: sel.accounts.filter(Boolean).length,
      clearSel: () => this.patch(pubItems.map((i) => i.id), { sel: false }),
      dataOpen: s.dataOpen, dataBtn: s.dataOpen ? '收起' : '展开看', toggleData: () => this.setState({ dataOpen: !s.dataOpen }),
      stats: [
        { label: '近 7 天播放', value: '48,130', delta: '比上周 +12%', spark: spark([5200, 6100, 4800, 7900, 8300, 6900, 8930]) },
        { label: '点赞', value: '3,274', delta: '比上周 +8%', spark: spark([380, 420, 310, 560, 610, 480, 514]) },
        { label: '转发', value: '993', delta: '比上周 +21%', spark: spark([110, 130, 90, 170, 190, 140, 163]) },
        { label: '今天已发', value: String(count('done')), delta: '比昨天 +1', spark: spark([1, 3, 2, 4, 2, 3, 2]) }
      ],
      closeSheet: () => this.setState({ sheet: null, cartOpen: null, more: null, nl: null, fold: null }),
      isReturnedReason: s.sheet === 'returned', returnedReason: pvItem.editingQueueReason || '剪辑退回了，请按要求重交',
      isPreview: s.sheet === 'preview', pv, copyScript: () => this.say('文案复制好了'),
      isIssue: s.sheet === 'issue', iss: { product: issItem.product, account: issItem.account },
      reasons: reasonList.map((label) => ({ label, sel: s.reason === label, cls: s.reason === label ? 'on' : '', pick: () => this.setState({ reason: label }) })),
      issCls: s.reason ? '' : 'off',
      sendIssue: () => {
        if (!s.reason) { this.say('先选哪里不对'); return; }
        this.setState({ items: items.map((it) => (it.id === s.issId ? Object.assign({}, it, { st: 'make', sel: false, pct: 8, source: '正在做', note: '交回去重做：' + s.reason }) : it)), sheet: null, tab: 'make' });
        this.say('交回去了，重做好会回到“可以发”');
      },
      isSubmit: s.sheet === 'submit', picked: s.picked, notPicked: !s.picked, subCls: s.picked ? '' : 'off',
      openSubmit: () => this.setState({ sheet: 'submit', picked: false, subDoc: null }),
      pickFolder: () => this.setState({ picked: true }), repick: () => this.setState({ picked: false }),
      rawVids: [
        { img: '/demo/缩略图/t13.jpg', name: '益生菌原片.mp4', dur: '1:02' },
        { img: '/demo/缩略图/t10.jpg', name: '骨胶原原片.mp4', dur: '1:08' },
        { img: '/demo/缩略图/a3.jpg', name: '鱼油原片.mp4', dur: '1:14' }
      ].slice(0, s.subDoc ? 1 : 3),
      docSecs: [
        { n: 1, acc: '安然好物号', product: '诺特兰德益生菌', first: '最近呢，很多人问我肠胃不舒服怎么办……' },
        { n: 2, acc: '安然好物号', product: '诺特兰德骨胶原', first: '人过了四十，爬楼梯都得扶着栏杆……' },
        { n: 3, acc: '安然生活号', product: '修正Omega-3鱼油', first: '敢不敢在夏天也每天吃一颗……' }
      ],
      doSubmit: () => {
        if (!s.picked) { this.say('先选一个文件夹'); return; }
        const base = s.nextId;
        if (s.subDoc) {
          const one = { id: base, st: 'make', pct: 5, img: '', video: '', account: '安然好物号', product: s.subDoc.product, source: '正在做', note: '刚提交，用的是仿写的第 ' + s.subDoc.n + ' 篇' };
          this.setState({ items: items.concat([one]), nextId: base + 1, sheet: null, tab: 'make', picked: false, subDoc: null });
          this.say('提交好了，1 条正在做');
          return;
        }
        const add = [['安然好物号', '诺特兰德益生菌'], ['安然好物号', '诺特兰德骨胶原'], ['安然生活号', '修正Omega-3鱼油']].map(([a, p], k) => ({ id: base + k, st: 'make', pct: 5 + k * 3, img: '', video: '', account: a, product: p, source: '正在做', note: '刚提交，大约 40 分钟' }));
        this.setState({ items: items.concat(add), nextId: base + 3, sheet: null, tab: 'make', picked: false });
        this.say('提交好了，3 条正在做');
      },
      isImport: s.sheet === 'import', impN: impItems.length, impNames: impItems.map((i) => i.product).join('、'),
      impImgs: impItems.slice(0, 4).map((i) => ({ img: i.img })),
      jyClosed: s.jyClosed, closedCls: s.jyClosed ? '' : 'off', impCls: s.jyClosed ? '' : 'off',
      toggleClosed: () => this.setState({ jyClosed: !s.jyClosed }),
      doImport: () => {
        if (!s.jyClosed) { this.say('先关掉剪映，再打开上面的开关'); return; }
        this.setState({ items: items.map((it) => (s.impIds.indexOf(it.id) >= 0 ? Object.assign({}, it, { st: 'jy', sel: false, source: '剪映里' }) : it)), sheet: null });
        this.say(s.impIds.length + ' 条已经放进剪映草稿箱');
      },
      isPublish: s.sheet === 'publish', pubEditing: s.sheet === 'publish' && !r && !s.fold, pubRunning: running, pubDone: !!r && r.phase === 'done',
      isSched: s.pubMode === 'sched', isNowAll: s.pubMode === 'now', schedCls: s.pubMode === 'sched' ? 'on' : '', nowCls: s.pubMode === 'now' ? 'on' : '',
      setSched: () => this.setState({ pubMode: 'sched' }), setNow: () => this.setState({ pubMode: 'now' }),
      dayBtns: quick, startDate: s.startDate, setStartDate: (ev) => this.setState({ startDate: ev.target.value }),
      startTime: s.startTime, setStartTime: (ev) => this.setState({ startTime: ev.target.value }),
      fillTimes: () => { if(this.reschedule)this.reschedule({});else this.setState({sched:this.computeSched(sel.list,s.startDate,s.startTime)}); this.say('时间填好了'); },
      rows, publishHeading:sel.list.length?'发布 '+sel.list.length+' 条':'发布', pubEmpty:!rows.length&&!s.folderReading, hasPublishRows:!!rows.length, publishButton:'开始发布（'+sel.list.length+' 条）', publishDisabled:!!blockText||!sel.list.length, missingRequirements:[], startDays:quick.map(d=>({value:today,label:d.label})), batchAiLabel:'无需标注', hasMissingAccounts:!!noneN,
      nl: s.nl || { url: '', name: '', all: true }, nlAllCls: s.nl && !s.nl.all ? 'off' : '', nlCls: s.nl && String(s.nl.url).trim() ? '' : 'off',
      setNlUrl: (ev) => this.setState({ nl: Object.assign({}, this.state.nl, { url: ev.target.value }) }),
      setNlName: (ev) => this.setState({ nl: Object.assign({}, this.state.nl, { name: ev.target.value }) }),
      toggleNlAll: () => this.setState({ nl: Object.assign({}, this.state.nl, { all: !this.state.nl.all }) }),
      closeNl: () => this.setState({ nl: null }),
      startRun: () => {
        if (blockText) { this.say(blockText); return; }
        const order = sel.list.map((i) => i.id);
        const st = {};
        order.forEach((id) => { st[id] = 'wait'; });
        st[order[0]] = 'sending';
        this.setState({ run: { order, k: 0, phase: 'sending', st, expired: ['安然日常号'], scanned: [], scanAcc: '' }, cartOpen: null, more: null });
        this.step();
      },
      runTitle: r ? '正在发 · ' + okN + ' / ' + r.order.length : '', runRows, isScan: !!r && r.phase === 'scan', scanAcc: r ? r.scanAcc : '',
      reopenWin: () => this.say('已经重新弹出扫码窗口，看看屏幕最前面'),
      scanDone: () => {
        const q = this.state.run;
        const st = Object.assign({}, q.st, { [q.order[q.k]]: 'sending' });
        this.setState({ run: Object.assign({}, q, { st, phase: 'sending', scanned: q.scanned.concat([q.scanAcc]) }) });
        this.step();
      },
      doneTitle: sel.list.length + ' 条都发好了',
      doneSub: '其中 ' + (s.pubMode === 'now' ? 0 : sel.list.length) + ' 条定好了时间，到点视频号自己发',
      finish: () => {
        const ids = this.state.run.order;
        // 发成功了：贴过的新链接记下来，下次这个产品默认就用它
        const saved = Object.assign({}, this.state.saved);
        ids.forEach((id) => { const lk = this.state.newLink[id]; if (this.state.cart[id] === '__new' && lk) saved[lk.name] = '10/24 发成功 · ' + this.shortLink(lk.url); });
        this.setState({ saved });
        this.setState({ items:this.state.items.map((it) => (ids.indexOf(it.id) >= 0 ? Object.assign({}, it, { st: 'done', sel: false, source: s.pubMode === 'now' ? '已发' : '定时', when: whenOf(it.id), plays: '—', likes: '—' }) : it)), run: null, sheet: null, tab: 'done' });
        const fromFolder = ids.filter((id) => (this.state.items.find((it) => it.id === id) || {}).fromFolder).length;
        this.say(ids.length + ' 条发好了' + (fromFolder && s.renameAfter ? '，' + fromFolder + ' 个文件夹名加上了“（已发10.24）”' : ''));
      },
      canUndoDelete:!!s.removed&&Date.now()<=s.removed.expires,undoDelete:()=>this.undoPublishRow(),
      deleteUndoText:s.removed?.item.publishLock?'已从发布单拿掉，视频和待核对的发布记录都还在':'已从发布单删掉，片子还在‘可以发’里',
      productUndoMessage:'',undoProducts:()=>{},
      hasToast: !!s.toast, toast: s.toast, toastKind:s.toastWarning?'warning':'',toastIconPath:s.toastWarning?'M12 7v6m0 4h.01':'m9 12 2 2 4-4'
    };
  }
}
