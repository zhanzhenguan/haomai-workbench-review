// @ts-nocheck
// Approved prototype presentation and demo only; native actions live in DigitalController.
class UiState{props={};state={};onChange=()=>{};setState(p){Object.assign(this.state,typeof p==='function'?p(this.state):p);this.onChange();}}

export class DigitalHumanUiController extends UiState {
  // screen：first 第一次 / work 平常；sheet：import 拖文档 / talents 达人和账号 / preview 预览
  // card：calm 不用管 / limit 飞影号交满了 / verify A2E 要验证
  state = {
    screen: 'work', sheet: null, imp: 'pick', card: 'calm', tab: 'all', auto: true, pvId: null, toast: null,
    yiVoice: null, impVoiceOpen: false, longDone: false, setup: { a2e: false, hifly: false, talent: false }, howOpen: false,
    voiceOpen: null, speed: { 安然: '1.0', 青禾: '1.0', 夜话频道: '1.1' }, mode: { 安然: '随机', 青禾: '随机', 夜话频道: '固定' },
    voiceOf: { 安然: '安然1.0A2E', 青禾: '莎士比亚 [A2E]', 夜话频道: '夜话频道2.0A2E' },
    hiflyNow: '爆发 2 号', extra: [],
    avGroup: {}, avGroupOpen: false, avaTalent: null, avaFrom: null, avOff: { 安然: ['j6'] }, avFixed: { 夜话频道: 'b1' }, matchPick: {}, matchOpen: null, editN: null,
    items: [
      { id: 1, talent: '安然', product: '牛友约牛肉丸', lead: '潮汕牛肉丸，口感劲道粒粒爆汁', st: 'done', img: '/demo/封面/t14.jpg', video: '/demo/视频/t14.mp4', dur: '1:08', at: '13:52', handed: true, text: '潮汕牛肉丸，口感劲道，一口下去粒粒爆汁。\n我家冰箱里常备一袋牛友约，早上煮面放几颗，晚上涮火锅也离不了。\n肉量足、吃得出是真肉，小孩老人都爱吃。' },
      { id: 2, talent: '安然', product: '牛友约牛肉丸', lead: '家里来客人了，冰箱里随手拿一袋', st: 'done', img: '/demo/封面/t1.jpg', video: '/demo/视频/t1.mp4', dur: '0:52', at: '14:30', handed: true, text: '家里来客人了，冰箱里随手拿一袋牛友约牛肉丸。\n水开下锅，煮个三五分钟，咬一口直接爆汁。\n潮汕手打的做法，肉量足，嚼劲好，小孩老人都爱吃。' },
      { id: 3, talent: '安然', product: '修正骨胶原', lead: '四十岁以后，膝盖一蹲一起就咔咔响', st: 'hifly', img: '/demo/封面/t10.jpg', at: '12:09' },
      { id: 4, talent: '安然', product: '诺特兰德叶黄素', lead: '天天盯手机的人，眼睛又干又涩', st: 'hifly', img: '/demo/封面/a2.jpg', at: '12:10' },
      { id: 5, talent: '安然', product: '诺特兰德益生菌', lead: '肚子胀气，吃点东西就不消化', st: 'hifly', img: '/demo/封面/t13.jpg', at: '12:11', limited: true },
      { id: 6, talent: '青禾', product: '诺特兰德骨胶原', lead: '三十七岁这年我才知道', st: 'done', img: '/demo/封面/t8.jpg', video: '/demo/视频/t8.mp4', dur: '1:02', at: '15:05', handed: true, late: true, text: '三十七岁这年我才知道，皮肤垮不垮，跟骨胶原关系太大了。\n以前总觉得贵的护肤品才管用，后来发现，里面补比外面抹更实在。\n诺特兰德骨胶原，一天两粒，我已经吃了快三个月。' },
      { id: 7, talent: '青禾', product: '修正水飞蓟葛根片', lead: '经常应酬喝酒的男人，一定要看完', st: 'hifly', img: '/demo/封面/t2.jpg', at: '12:14', limited: true },
      { id: 8, talent: '青禾', product: '诺特兰德血橙片', lead: '我闺蜜最近皮肤怎么这么亮', st: 'fail', kind: 'a2e', img: '/demo/封面/t2.jpg' },
      { id: 9, talent: '青禾', product: '牛友约牛肉丸', lead: '小孩不爱吃饭，当妈的都着急', st: 'voice', img: '/demo/封面/t8.jpg' },
      { id: 10, talent: '青禾', product: '修正Omega-3鱼油', lead: '爸妈年纪大了，记性一天不如一天', st: 'queue', img: '/demo/封面/t2.jpg' },
      { id: 11, talent: '夜话频道', product: '诺特兰德益生菌', lead: '早上起来嘴巴发苦，是怎么回事', st: 'hifly', img: '/demo/封面/t6.jpg', at: '12:16', limited: true },
      { id: 12, talent: '夜话频道', product: '诺特兰德叶黄素', lead: '孩子上一天网课，眼睛红红的', st: 'fail', kind: 'dl', img: '/demo/封面/t4.jpg' },
      { id: 13, talent: '夜话频道', product: '修正骨胶原', lead: '爬两层楼就喘，腿也发软', st: 'queue', img: '/demo/封面/t6.jpg' },
      { id: 14, talent: '夜话频道', product: '诺特兰德骨胶原', lead: '我妈今年六十五，走路比我还快', st: 'done', img: '/demo/封面/t4.jpg', video: '/demo/视频/t4.mp4', dur: '1:15', at: '15:10', handed: true, late: true, text: '我妈今年六十五，走路比我还快。\n前两年她上下楼梯都得扶着扶手，后来我给她买了诺特兰德骨胶原。\n每天早饭以后两粒，坚持吃，现在去公园一走就是一个多小时。' }
    ]
  };

  componentWillUnmount() { clearTimeout(this._toastT); }

  talentNames(){return this.names || ['安然','青禾','夜话频道'];}
  ava(name) {
    return { 安然: '/demo/头像/t14.jpg', 青禾: '/demo/封面/t2.jpg', 夜话频道: '/demo/封面/t6.jpg' }[name] || '';
  }

  groupsOf() { return ['安然', '安然AI', '青禾', '夜话频道', '小禾'].map((g) => ({ name: g, n: this.avatarsOf(g).length })); }

  avatarsOf(name) {
    const lib = {
      安然AI: [['ja1', '安然AI-直播间', 'e5168d218c6ca4a6eced866662b22c98'], ['ja2', '安然AI-白底', '2cce9b2360dea6b9675bbb13a6f085bb']],
      小禾: [['x1', '小禾-客厅', 'ab44deb48eac478bc6e5f8869f8c5568'], ['x2', '小禾-厨房', 'a39656b1a46a2440c85b19080129e067'], ['x3', '小禾-卧室', 'ab44deb48eac478bc6e5f8869f8c5568'], ['x4', '小禾-阳台', 'a39656b1a46a2440c85b19080129e067'], ['x5', '小禾-书房', 'ab44deb48eac478bc6e5f8869f8c5568']],
      安然: [['j1', '安然-书房', 'be19e77928e5ee13ef60c84b19132640'], ['j2', '安然-客厅', '2e535c61f6371876597f03aa5b0feeb3'], ['j3', '安然-西装', '6a9dcc9e82380fe4ab9c014b42edd1fc'], ['j4', '安然-茶桌', '45f78dc7fb4a6bbbd9ccad1ed8b3b1fc'], ['j5', '安然-白衬衫', '3f013f0c8db0c514b5979603845ce26c'], ['j6', '安然-黑T', '9de47b3c380d6ec5f4966cef44aaf7e6'], ['j7', '安然-白西装', 'ad3c3e54cb40c918eb2be1955d1f285d'], ['j8', '安然-窗边', 'f4009831ad965e1f4612a298746801d1', true]],
      青禾: [['y1', '青禾-客厅', 'ab44deb48eac478bc6e5f8869f8c5568'], ['y2', '青禾-卧室', 'a39656b1a46a2440c85b19080129e067'], ['y3', '青禾-阳台', 'ab44deb48eac478bc6e5f8869f8c5568'], ['y4', '青禾-书桌', 'a39656b1a46a2440c85b19080129e067']],
      夜话频道: [['b1', '夜话-办公室', '21d5f4994afb2826e5e4a36c8439885c'], ['b2', '夜话-仓库', '47d025506d7b83f3d8636035a99e933f'], ['b3', '夜话-门店', '21d5f4994afb2826e5e4a36c8439885c']]
    };
    return (lib[name] || []).map(([id, n, b, na]) => ({ id, name: n, img: ({"e5168d218c6ca4a6eced866662b22c98":"/demo/缩略图/t1.jpg","2cce9b2360dea6b9675bbb13a6f085bb":"/demo/缩略图/t2.jpg","777f308ecb1296d81aca0c1e6aa3349c":"/demo/缩略图/t3.jpg","85acb1bf1c73ca2117cb9a27dbce0574":"/demo/缩略图/t4.jpg","fffa7fc8a30528b45f9207cf4e0e42c2":"/demo/缩略图/t5.jpg","e037a89319d671ee677c8fbf4f8a7464":"/demo/缩略图/t6.jpg","f4fac26f915e35f11b1a5a48184345ce":"/demo/缩略图/t7.jpg","d9cf3e7a2657305c692a11c9e3c8b252":"/demo/缩略图/t8.jpg","7b5f3338168d2f09dacb65b14f45c75f":"/demo/缩略图/t9.jpg","ae8d206c277a6ed1eb81ddb73d343ba4":"/demo/缩略图/t10.jpg","8bcba0a9b582850896aaffaa4412dfca":"/demo/缩略图/t11.jpg","9ab6b7abffcba700dd2807048eedf656":"/demo/缩略图/t12.jpg","55c496b77dba7b16fd7c84f33a99e873":"/demo/缩略图/t13.jpg","e4896c2db0c319787c0e9dd4d11c61f8":"/demo/缩略图/t14.jpg","f36f121b59dc33576c852ee6b9415bfa":"/demo/缩略图/t15.jpg","b8b87da24e0e3a176e71519ae83c4264":"/demo/缩略图/a1.jpg","5b93899fb4c36fa2af7737927f112702":"/demo/缩略图/a2.jpg","b77adaba459cd56d710b76e8ee2d1a73":"/demo/缩略图/a3.jpg","6921fc58c162b16e50aa5b0fa1976e41":"/demo/头像/t14.jpg","79c6409e3b87822cbf8d318c1e5d94b2":"/demo/头像/t9.jpg","0bbc1e844f22466a627f7afd3063f1d3":"/demo/头像/t1.jpg","a465047b7e64e83ffa23afc81ab202f9":"/demo/头像/t15.jpg","e85de5e427629d14690950cdfb6ec1b2":"/demo/头像/t13.jpg","f4009831ad965e1f4612a298746801d1":"/demo/封面/t14.jpg","d2f866b6f29d416ba31da915faf7dd93":"/demo/封面/t9.jpg","45f78dc7fb4a6bbbd9ccad1ed8b3b1fc":"/demo/封面/t1.jpg","401cf37c2795fe315e7a2334687dd249":"/demo/封面/t15.jpg","ad3c3e54cb40c918eb2be1955d1f285d":"/demo/封面/t13.jpg","3f013f0c8db0c514b5979603845ce26c":"/demo/封面/t10.jpg","be19e77928e5ee13ef60c84b19132640":"/demo/封面/a1.jpg","2e535c61f6371876597f03aa5b0feeb3":"/demo/封面/a2.jpg","6a9dcc9e82380fe4ab9c014b42edd1fc":"/demo/封面/a3.jpg","47d025506d7b83f3d8636035a99e933f":"/demo/封面/t4.jpg","a39656b1a46a2440c85b19080129e067":"/demo/封面/t8.jpg","385dbc835120bff79f35df97ea0f57f0":"/demo/封面/t3.jpg","ba263e6ea5dad751f0d0e17de3cedc1b":"/demo/封面/t5.jpg","9de47b3c380d6ec5f4966cef44aaf7e6":"/demo/封面/t11.jpg","ab44deb48eac478bc6e5f8869f8c5568":"/demo/封面/t2.jpg","21d5f4994afb2826e5e4a36c8439885c":"/demo/封面/t6.jpg","613a03d89b3ff9d59d66522d3d3bcb38":"/demo/封面/t12.jpg","cd50e59f3b3ca85676131be6a07672be":"/demo/视频/t14.mp4","19c384a0548a337c1c33ecda9eff9d2a":"/demo/视频/t9.mp4","eca8326501d545313b5e1e03ae821ff4":"/demo/视频/t1.mp4","9d263ce66c58d90e8354e540d8515743":"/demo/视频/t15.mp4","44dd255afe8cf485b0e87497c5dd8961":"/demo/视频/t13.mp4","856196732e8112c100f77795ae96cfca":"/demo/视频/t10.mp4","d2d59c3df0f7939ed76329d37adef932":"/demo/视频/a1.mp4","e53b2b69cd8745ccd0daaf123500a666":"/demo/视频/a2.mp4","70f853946bd7ce032e43441915305d52":"/demo/视频/a3.mp4","248941c2d83f9277d9d1edf3f2b10762":"/demo/视频/t4.mp4","c6fef49cc258edacb55e7509fbfa43e0":"/demo/视频/t8.mp4","f004138d4c3690cdf896a0a4dd376dfb":"/demo/视频/t3.mp4","05f64f9b3470cdffb8f61bfb2fcfb491":"/demo/视频/t5.mp4","37c949ac3112b0c8164787b898d1866f":"/demo/视频/t11.mp4"})[b] || '', na: !!na }));
  }

  say(text) {
    this.setState({ toast: text });
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => this.setState({ toast: null }), 3200);
  }

  patch(id, p) { this.setState({ items: this.state.items.map((it) => (it.id === id ? Object.assign({}, it, p) : it)) }); }

  avatarVals(s) {
    const t = s.avaTalent;
    if (!t) return { title: '', sub: '', talent: '', group: '', groupText: '', groupCls: '', groupOpen: false, toggleGroup: () => {}, groups: [], hasGroup: false, noGroup: false, modes: [], hint: '', items: [], count: '' };
    const groups = this.groupsOf();
    const group = Object.prototype.hasOwnProperty.call(s.avGroup, t) ? s.avGroup[t] : (groups.some((g) => g.name === t) ? t : null);
    const list = group ? this.avatarsOf(group) : [], mode = s.mode[t], off = s.avOff[t] || [], fixed = s.avFixed[t];
    const extra = {
      sub: group ? (group === t ? '飞影素材库里“' + group + '”这一组，名字对上了。换号以后也按名字对，不用重选' : '飞影素材库里“' + group + '”这一组，你选过一次，这台电脑记住了') : '名字对不上，要你选一次是哪一组',
      talent: t, groupText: group ? group + ' · ' + list.length + ' 个' : '选一个分组', groupCls: group ? '' : 'need',
      groupOpen: !!s.avGroupOpen, hasGroup: !!group, noGroup: !group && !s.avGroupOpen,
      toggleGroup: (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); this.setState({ avGroupOpen: !s.avGroupOpen }); },
      groups: groups.map((g) => ({ name: g.name, note: g.n + ' 个形象' + (g.name === t ? ' · 名字对上了' : ''), cls: g.name === group ? 'on' : '', go: (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); this.setState({ avGroup: Object.assign({}, s.avGroup, { [t]: g.name }), avGroupOpen: false, avOff: Object.assign({}, s.avOff, { [t]: [] }), avFixed: Object.assign({}, s.avFixed, { [t]: this.avatarsOf(g.name)[0].id }) }); this.say(t + '以后用飞影里的“' + g.name + '”这一组'); } }))
    };
    if (!group) return Object.assign({ title: t + '的形象', group: '', modes: [], hint: '', items: [], count: '还没选分组' }, extra);
    const usable = list.filter((a) => !a.na);
    return Object.assign(extra, {
      title: t + '的形象', group,
      modes: ['随机', '固定'].map((m) => ({ l: m === '随机' ? '随机挑' : '固定一个', cls: mode === m ? 'on' : '', go: () => this.setState({ mode: Object.assign({}, s.mode, { [t]: m }), avFixed: m === '固定' && !fixed ? Object.assign({}, s.avFixed, { [t]: usable[0].id }) : s.avFixed }) })),
      hint: mode === '随机' ? '勾着的会被随机挑到，点一下勾掉就不用' : '只用选中的这一个，点别的就换',
      items: list.map((a) => {
        const on = !a.na && (mode === '随机' ? !off.includes(a.id) : fixed === a.id);
        return {
          name: a.name, img: a.img, na: a.na, on: on ? 'true' : 'false',
          cls: a.na ? 'na off' : mode === '随机' ? (on ? 'on' : 'off') : (on ? 'on pick' : ''),
          go: () => {
            if (a.na) return;
            if (mode === '随机') {
              const next = off.includes(a.id) ? off.filter((x) => x !== a.id) : off.concat(a.id);
              if (!usable.some((x) => !next.includes(x.id))) { this.say('至少要留一个能用的形象'); return; }
              this.setState({ avOff: Object.assign({}, s.avOff, { [t]: next }) });
            } else this.setState({ avFixed: Object.assign({}, s.avFixed, { [t]: a.id }) });
          }
        };
      }),
      count: mode === '随机' ? list.length + ' 个里用 ' + usable.filter((a) => !off.includes(a.id)).length + ' 个' : '固定用：' + ((list.find((a) => a.id === fixed) || {}).name || '还没选')
    });
  }

  matchVals(s) {
    const files = [{ id: 'f2', file: '录音 (3).m4a', dur: '0:58' }, { id: 'f3', file: '新录音 2.mp3', dur: '1:10' }];
    const opts = [[8, '青禾', '诺特兰德血橙片', '我闺蜜最近皮肤怎么这么亮'], [10, '青禾', '修正Omega-3鱼油', '爸妈年纪大了，记性一天不如一天'], [13, '夜话频道', '修正骨胶原', '爬两层楼就喘，腿也发软']];
    const left = files.filter((f) => !s.matchPick[f.id]).length;
    const stopEv = (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); };
    return {
      okN: '1', n: String(files.length + 1), hasHint: left > 0, hint: left ? '还有 ' + left + ' 个没选' : '', cls: left ? 'off' : '',
      rows: files.map((f) => {
        const pick = opts.find((o) => o[0] === s.matchPick[f.id]);
        return {
          file: f.file, dur: f.dur + ' · 文件名里看不出是哪一篇',
          pick: pick ? '第 ' + pick[0] + ' 篇 · ' + pick[2] : '选是哪一篇', cls: pick ? '' : 'need', isOpen: s.matchOpen === f.id,
          open: (ev) => { stopEv(ev); this.setState({ matchOpen: s.matchOpen === f.id ? null : f.id }); },
          opts: opts.map((o) => ({ name: '第 ' + o[0] + ' 篇 · ' + o[1] + ' · ' + o[2], note: '', go: (ev) => { stopEv(ev); this.setState({ matchPick: Object.assign({}, s.matchPick, { [f.id]: o[0] }), matchOpen: null }); } }))
        };
      }),
      go: () => {
        if (left) return;
        this.setState({ sheet: null, items: s.items.map((it) => (it.id === 8 ? Object.assign({}, it, { st: 'hifly', at: '15:12' }) : it)) });
        this.say('导入了 3 个音频：时长都核对过，接着交飞影');
      }
    };
  }

  editVals(s) {
    if (!s.editN || !s.editDoc) return { n: '', tip: '', talent: '', product: '', text: '', chars: '', canSplit: false, save: () => {} };
    const d = s.editDoc, long = !!d[3];
    const text = long ? d[1] + '。\n……\n' + d[4] + '\n我妈那代人吃苦惯了，有点不舒服都忍着……' : d[1] + '。\n……';
    return {
      n: String(s.editN), talent: s.editTalent, product: d[0], text, chars: d[2], canSplit: long,
      tip: long ? '这篇可能并了两篇。把光标放到第二篇开头（“' + d[4] + '”那一行），再点“从光标这里拆开”' : '达人、产品、正文都能改，改好点保存',
      save: () => { this.setState({ sheet: 'import', editN: null }); this.say('第 ' + s.editN + ' 篇改好了'); }
    };
  }

  renderVals() {
    const s = this.state;
    const isFirst = s.screen === 'first';
    const all = s.items.concat(s.extra);
    const handedOf = (it) => it.st === 'done' && (it.handed && !(it.late && !s.auto));
    const count = (st) => all.filter((it) => it.st === st).length;
    const nQueue = count('queue'), nVoice = count('voice'), nHifly = count('hifly'), nDone = count('done'), nFail = count('fail');
    const making = nQueue + nVoice + nHifly;
    const nHanded = all.filter(handedOf).length;
    const limited = s.card === 'limit';
    const loggedOut = s.card === 'logout';

    // —— 每一行 ——
    const stepNames = ['配音', '飞影', '下载', '剪辑'];
    const track = (it) => {
      let st = ['', '', '', ''];
      if (it.st === 'voice') st = ['now', '', '', ''];
      if (it.st === 'hifly') st = ['done', 'now', '', ''];
      if (it.st === 'done') st = ['done', 'done', 'done', handedOf(it) ? 'done' : ''];
      if (it.st === 'fail') st = it.kind === 'a2e' ? ['bad', '', '', ''] : ['done', 'done', 'bad', ''];
      return stepNames.map((l, k) => ({ l, cls: st[k] }));
    };
    const queueIdx = (it) => all.filter((x) => x.st === 'queue' && x.id < it.id).length + nVoice;
    const rowOf = (it) => {
      const r = { id: it.id, product: it.product, lead: it.lead, img: it.img, eq: false, hasDur: false, dur: it.dur || '', spin: false, tick: false, pillCls: '', subCls: '', rowCls: '', thCls: 'dim', thLabel: it.product, open: () => {}, acts: [], track: track(it), trackLabel: '' };
      r.trackLabel = '进度：' + r.track.map((k) => k.l + (k.cls === 'done' ? '好了' : k.cls === 'now' ? '在做' : k.cls === 'bad' ? '没成' : '没到')).join('，');
      if (it.st === 'queue') {
        r.label = '排队'; r.sub = '前面还有 ' + queueIdx(it) + ' 篇';
        r.acts = [{ label: '去掉', cls: 'ghost', go: () => { this.setState({ items: s.items.filter((x) => x.id !== it.id), extra: s.extra.filter((x) => x.id !== it.id) }); this.say('去掉了，这篇不做'); } }];
      } else if (it.st === 'voice') {
        r.label = '正在配音'; r.pillCls = 'run'; r.spin = true; r.eq = true; r.sub = 'A2E · 一篇大约半分钟';
      } else if (it.st === 'hifly') {
        r.eq = true; r.pillCls = 'run'; r.spin = true;
        if (loggedOut && it.limited) { r.label = '等你登录飞影'; r.spin = false; r.pillCls = ''; r.sub = '爆发 2 号掉登录了 · 飞影照样在做，登录后自动下载'; r.subCls = 'warn'; }
        else if (limited && it.limited) { r.label = '等着交飞影'; r.spin = false; r.pillCls = ''; r.sub = '飞影满了 · 有空位自动交'; r.subCls = ''; r.track[1].cls = ''; }
        else { r.label = '飞影在做'; r.sub = (it.at || '15:12') + ' 交的 · 一般要几个小时'; }
      } else if (it.st === 'done') {
        r.thCls = 'can'; r.hasDur = true; r.tick = true; r.pillCls = 'ok';
        r.open = () => this.setState({ sheet: 'preview', pvId: it.id });
        r.thLabel = '预览 ' + it.product;
        if (handedOf(it)) { r.label = '已交给剪辑'; r.sub = it.at + ' 做好'; r.acts = [{ label: '看看', cls: 'bs sm', go: r.open }]; }
        else { r.label = '在文件夹里'; r.sub = it.at + ' 做好 · 还没交剪辑'; r.acts = [{ label: '看看', cls: 'ghost', go: r.open }, { label: '交给剪辑', cls: 'bp sm', go: () => { this.patch(it.id, { late: false, handed: true }); this.say('交给剪辑了，剪好会出现在工作台“正在做”'); } }]; }
      } else if (it.st === 'fail') {
        r.rowCls = 'fail'; r.pillCls = 'bad'; r.label = '没做成'; r.subCls = 'warn';
        if (it.kind === 'a2e') {
          r.sub = 'A2E 配了两次都没成功';
          r.acts = [{ label: '再试一次', cls: 'bs sm', go: () => { this.patch(it.id, { st: 'voice' }); this.say('重新交给 A2E 配音了'); } },
            { label: '自己配好拖进来', cls: 'link sm', go: () => this.setState({ sheet: 'match', matchPick: {}, matchOpen: null }) }];
        } else {
          r.sub = '飞影做好了，但下了 3 次都没下下来';
          r.acts = [{ label: '再试一次', cls: 'bs sm', go: () => { this.patch(it.id, { st: 'done', at: '15:13', handed: true, video: '/demo/视频/t4.mp4', dur: '0:58', text: '孩子上一天网课，眼睛红红的。\n当妈的看着心疼，可网课又不能不上。\n我给他备了诺特兰德叶黄素，一天一片，嚼着吃，他自己都记得吃。' }); this.say('下下来了，已交给剪辑'); } },
            { label: '去飞影下载后拖进来', cls: 'link sm', go: () => this.say('演示：好麦弹出飞影窗口；你下载好视频拖到这一行，好麦接着交给剪辑') }];
        }
      }
      return r;
    };
    const tabOk = (it) => s.tab === 'all' || (s.tab === 'make' && ['queue', 'voice', 'hifly'].includes(it.st)) || (s.tab === 'done' && it.st === 'done') || (s.tab === 'fail' && it.st === 'fail');
    const groupsOf = (list) => this.talentNames().map((name) => {
      const mine = list.filter((it) => it.talent === name);
      const rows = mine.filter(tabOk).map(rowOf);
      return { name, ava: this.ava(name), rows, has: rows.length > 0, sub: mine.length + ' 篇 · ' + s.voiceOf[name] + ' · 形象' + (s.mode[name] === '随机' ? '随机挑' : '固定一个') };
    }).filter((g) => g.has);
    const batches = [];
    if (s.extra.length) {
      const g = groupsOf(s.extra);
      batches.push({ title: '刚才 15:12 · 10.27文案.docx', sub: s.extra.length + ' 篇 · 正在配音', groups: g, empty: !g.length });
    }
    const g0 = groupsOf(s.items);
    batches.push({ title: '今天 12:03 · 10.26文案.docx', sub: s.items.length + ' 篇 · 做好 ' + s.items.filter((it) => it.st === 'done').length + ' 篇', groups: g0, empty: !g0.length });

    // —— 黑卡 ——
    let card = {};
    if (s.card === 'limit') {
      const waiting = all.filter((it) => it.st === 'hifly' && it.limited).length;
      const sent = all.filter((it) => it.st === 'hifly' && !it.limited).length;
      card = {
        cls: '', headCls: '', head: '好麦在做', tag: '电脑别关', title: '飞影满了，好麦在等空位',
        sub: '飞影做完一条就腾一个位。好麦每 5 分钟看一次，有空位马上接着交，交完为止。',
        rows: [
          { name: '已经交上', sub: '飞影在做', right: sent + ' 条', noBtn: true },
          { name: '排着等空位', sub: '按文档顺序，一条一条交', right: waiting + ' 篇', noBtn: true },
          { name: '上次看', sub: '15:25 · 还满着', right: '5 分钟后再看', noBtn: true }
        ],
        acts: [{ label: '拖文档进来', cls: 'solid', go: () => this.setState({ sheet: 'import', imp: 'pick' }) }, { label: '达人和账号', cls: '', go: () => this.setState({ sheet: 'talents' }) }]
      };
    } else if (s.card === 'logout') {
      const waiting = all.filter((it) => it.st === 'hifly' && it.limited).length;
      card = {
        cls: 'alert', headCls: 'warn', head: '需要你', tag: '飞影', title: '爆发 2 号掉登录了',
        sub: '交在这个号上的 ' + waiting + ' 条飞影照样在做，你登录后自动下载、交剪辑。还没交的先排着，登好接着交。',
        rows: [{ name: '等它登录 ' + waiting + ' 条', sub: '02:13 掉的 · 已做好 1 条还没下', subCls: 'warn', right: '爆发 2 号', noBtn: true }, { name: '还没交的', sub: '先排着，登好接着交', right: '不换号', noBtn: true }],
        acts: [{ label: '去登录（复制二维码）', cls: 'solid', go: () => { this.setState({ card: 'calm' }); this.say('演示：弹出爆发 2 号的飞影窗口，二维码已复制，粘到微信发给组长，一分钟内要扫；过期了好麦会换新码再复制。登好以后等着的 ' + waiting + ' 条自动接上'); } }, { label: '知道了', cls: '', go: () => this.say('好，登录前这几条先等着，别的照常做') }]
      };
    } else if (s.card === 'expiring') {
      card = {
        cls: 'alert', headCls: 'warn', head: '提前说一声', tag: '飞影', title: '爆发 2 号明天 10:21 要重新登录',
        sub: '飞影的登录 7 天到期。趁组长在，现在扫一下，今晚半夜出的片子才能自动下载。',
        rows: [{ name: '爆发 2 号', sub: '明天 10:21 到期 · 交新的都用它', right: '正在用', noBtn: true }],
        acts: [{ label: '复制二维码发组长', cls: 'solid', go: () => { this.setState({ card: 'calm' }); this.say('演示：弹出爆发 2 号的飞影窗口，二维码已复制，粘到微信发给组长，一分钟内要扫；过期了好麦会换新码再复制。登好以后又能用 7 天'); } }, { label: '等会儿', cls: '', go: () => { this.setState({ card: 'calm' }); this.say('好，到期前 3 小时再提醒一次'); } }]
      };
    } else if (s.card === 'verify') {
      card = {
        cls: 'alert', headCls: 'warn', head: '需要你', tag: 'A2E', title: 'A2E 要你验证一下',
        sub: '在 Chrome 的 A2E 页面拖一下滑块。验证好了，好麦自动接着配，不用回来点。',
        rows: [{ name: '配音先停在第 9 篇', sub: '青禾 · 牛友约牛肉丸', subCls: '', right: '等你验证', noBtn: true }],
        acts: [{ label: '打开 A2E 页面', cls: 'solid', go: () => { this.setState({ card: 'calm' }); this.say('演示：Chrome 里的 A2E 页面跳到前面；验证好以后自动接着配'); } }]
      };
    } else if (nFail > 0) {
      card = {
        cls: '', headCls: '', head: '好麦在做', tag: '电脑别关', title: nFail + ' 篇没做成',
        sub: '别的都在自动做。没做成的在下面标黄，点“再试一次”，或者自己配好、下好拖到那一行。',
        rows: [{ name: '飞影在做 ' + nHifly + ' 篇', sub: '最早 12:09 交的', right: s.hiflyNow, noBtn: true }, { name: '配音 ' + (nQueue + nVoice) + ' 篇', sub: '一篇大约半分钟', right: 'A2E', noBtn: true }],
        acts: [{ label: '只看没做成的', cls: 'solid', go: () => this.setState({ tab: 'fail' }) }, { label: '拖文档进来', cls: '', go: () => this.setState({ sheet: 'import', imp: 'pick' }) }]
      };
    } else {
      card = {
        cls: '', headCls: '', head: '好麦在做', tag: '电脑别关', title: '不用管，做好会自己交',
        sub: '好麦开着、电脑别睡，半夜出的片子也会下载好交给剪辑。',
        rows: [{ name: '飞影在做 ' + nHifly + ' 篇', sub: '最早 12:09 交的', right: s.hiflyNow, noBtn: true }, { name: '配音 ' + (nQueue + nVoice) + ' 篇', sub: '一篇大约半分钟', right: 'A2E', noBtn: true }],
        acts: [{ label: '拖文档进来', cls: 'solid', go: () => this.setState({ sheet: 'import', imp: 'pick' }) }, { label: '达人和账号', cls: '', go: () => this.setState({ sheet: 'talents' }) }]
      };
    }
    card.rows.forEach((q) => { q.hasBtn = !!q.hasBtn; q.noBtn = !q.hasBtn; q.right = q.right || ''; q.subCls = q.subCls || ''; });

    // —— 拖文档 ——
    const voices = ['莎士比亚 [A2E]', '安然1.0A2E', '夜话频道2.0A2E', '小禾甜妹A2E'];
    const impDocs = {
      安然: [['诺特兰德叶黄素', '晚上刷手机刷到眼睛发酸', '412 字'], ['牛友约牛肉丸', '周末不想做饭，十分钟搞定一顿', '388 字'], ['修正骨胶原', '上楼梯膝盖疼的，听我说两句', '420 字'], ['诺特兰德益生菌', '每天早上一杯，肠胃舒服多了', '397 字']],
      青禾: [['诺特兰德骨胶原', '姐妹们，三十五岁以后一定要补', '405 字'], ['诺特兰德血橙片', '我现在每天的第一杯水', s.longDone ? '402 字' : '1,840 字', !s.longDone, '脚本七 修正鱼油'], ['修正Omega-3鱼油', '我爸今年七十，记性比我还好', '391 字'], ['修正水飞蓟葛根片', '老公天天应酬，我给他备了这个', '377 字']],
      夜话频道: [['诺特兰德益生菌', '你以为是胃不好，其实是肠道', '433 字'], ['修正骨胶原', '六十岁以后，骨头最怕这件事', '416 字'], ['诺特兰德叶黄素', '老花眼不只是年纪的事', '399 字']]
    };
    if (s.longDone === 'split') impDocs.青禾.splice(2, 0, ['修正鱼油', '我妈那代人吃苦惯了', '1,436 字']);
    let n = 0;
    const impGroups = this.talentNames().map((name) => {
      const rows = (impDocs[name]||[]).map((d) => { n += 1; const no = n; return { n: String(n), product: d[0], lead: d[1], chars: d[2], isLong: !!d[3], cls: d[3] ? 'long' : '', joint: d[4] || '', edit: (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); this.setState({ sheet: 'edit', editN: no, editTalent: name, editDoc: d }); } }; });
      const isYi = name === '青禾';
      const voice = isYi ? (s.yiVoice || '选一个声音') : s.voiceOf[name];
      return {
        name, ava: this.ava(name), count: rows.length + ' 篇', rows,
        voice, voiceCls: isYi && !s.yiVoice ? 'need' : '', voiceOpen: isYi && s.impVoiceOpen,
        openVoice: (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); if (isYi) this.setState({ impVoiceOpen: !s.impVoiceOpen }); else this.say('演示：可以换成 A2E 里别的声音'); },
        avatar: name + ' · ' + { 安然: 8, 青禾: 4, 夜话频道: 3 }[name] + ' 个' + (s.mode[name] === '随机' ? '随机挑' : '固定一个'),
        openAvatar: () => this.setState({ sheet: 'avatar', avaTalent: name, avaFrom: 'import', impVoiceOpen: false })
      };
    });
    const impCount = n;
    const needVoice = !s.yiVoice;
    const needLong = !s.longDone;
    const impHint = needVoice ? '青禾还没选声音' : needLong ? '有一篇要你看一眼' : '';

    // —— 达人和账号 ——
    const hiflyRows = [
      { name: s.switched ? '爆发 5 号' : '爆发 2 号', sub: loggedOut ? '掉登录了 · 3 条等它' : (limited && !s.switched) ? '满了 · 有空位自动接着交' : s.card === 'expiring' ? '能交 · 明天 10:21 要重新登录' : '能交 · 正在用 · 登录还能用 ' + (s.switched ? '7' : '2') + ' 天', subCls: (loggedOut || s.card === 'expiring') ? 'warn' : '' }
    ].concat(s.switched ? [{ name: '爆发 2 号', sub: '以前用的 · 上面还有 2 条在做，做好自动下载', subCls: '' }] : []).map((h) => Object.assign(h, { open: () => this.say('演示：弹出“' + h.name + '”的飞影窗口') }));
    const talentRows = this.talentNames().map((name) => ({
      name, ava: this.ava(name), voice: s.voiceOf[name], voiceOpen: s.voiceOpen === name,
      sub: name === '青禾' ? '名字对不上，10-26 你选过一次' : '名字对上了，自动配好的',
      openVoice: (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); this.setState({ voiceOpen: s.voiceOpen === name ? null : name }); },
      voices: voices.map((v) => ({ name: v, note: v === s.voiceOf[name] ? '正在用' : '', pick: () => { this.setState({ voiceOf: Object.assign({}, s.voiceOf, { [name]: v }), voiceOpen: null }); this.say(name + '以后用“' + v + '”'); } })),
      speeds: ['0.9', '1.0', '1.1'].map((v) => ({ l: v + ' 倍', cls: s.speed[name] === v ? 'on' : '', go: () => this.setState({ speed: Object.assign({}, s.speed, { [name]: v }) }) })),
      modes: ['随机', '固定'].map((v) => ({ l: v === '随机' ? '形象随机挑' : '固定一个', cls: s.mode[name] === v ? 'on' : '', go: () => this.setState({ mode: Object.assign({}, s.mode, { [name]: v }) }) })),
      avatarText: (Object.prototype.hasOwnProperty.call(s.avGroup, name) && !s.avGroup[name]) ? '选一个分组' : (s.avGroup[name] || name) + ' · ' + this.avatarsOf(s.avGroup[name] || name).length + ' 个' + (s.mode[name] === '随机' ? '随机挑' : '固定一个'),
      openAvatar: () => this.setState({ sheet: 'avatar', avaTalent: name, avaFrom: 'talents', voiceOpen: null })
    }));

    // —— 第一次 ——
    const left = ['a2e', 'hifly', 'talent'].filter((k) => !s.setup[k]).length;
    const done = (k) => () => this.setState({ setup: Object.assign({}, s.setup, { [k]: true }), howOpen: k === 'a2e' ? false : s.howOpen });
    const steps = [
      { k: 'a2e', title: 'A2E：装插件、登录', tag: s.setup.a2e ? '连上了 · 0 金币' : (s.howOpen ? '等你装好' : '还没装'), why: s.setup.a2e ? '以后好麦有活会自己连上，不用点“连接”' : (s.howOpen ? '扩展页和插件文件夹已经打开了，照下面三步做。装好以后这里自己打勾' : '装一次“好麦工作台 A2E 助手”插件，以后自己连、自己更新'),
        showHow: !s.setup.a2e && s.howOpen, ops: s.setup.a2e ? [] : (s.howOpen ? [{ label: '演示：装好了', cls: 'solid', go: done('a2e') }, { label: '再打开一次', cls: '', go: () => this.say('演示：重新打开 Chrome 扩展页和插件文件夹，路径已复制') }] : [{ label: '装插件', cls: 'solid', go: () => { this.setState({ howOpen: true }); this.say('演示：好麦打开了 Chrome 扩展页和插件文件夹，路径已复制'); } }]) },
      { k: 'hifly', title: '飞影：登录要用的号', tag: s.setup.hifly ? '登了 爆发 2 号' : '还没登录', why: s.setup.hifly ? '交新的都用这个号。交满了好麦自己等空位，不用换号' : '好麦弹出飞影窗口，你在里面扫码或填验证码登录',
        showHow: false, ops: s.setup.hifly ? [] : [{ label: '登录飞影', cls: 'solid', go: done('hifly') }] },
      { k: 'talent', title: '达人：对上声音和形象', tag: s.setup.talent ? '3 个都对上了' : '1 个要你选', why: s.setup.talent ? '以后在“达人和账号”里能改' : '“青禾”在 A2E 里叫“莎士比亚 [A2E]”，名字对不上，要你点一下',
        showHow: false, ops: s.setup.talent ? [] : [{ label: '去选', cls: 'solid', go: done('talent') }] }
    ].map((st, k) => Object.assign(st, { mark: s.setup[st.k] ? '✓' : String(k + 1), emCls: s.setup[st.k] ? 'done' : '', tagCls: s.setup[st.k] ? '' : 'warn', showOps: st.ops.length > 0 }));

    const go = (patch) => () => { this.setState(Object.assign({ sheet: null, toast: null, voiceOpen: null, impVoiceOpen: false }, patch)); };
    const demos = [
      { label: '第一次', key: 'first', go: go({ screen: 'first', setup: { a2e: false, hifly: false, talent: false }, howOpen: false }) },
      { label: '平常', key: 'calm', go: go({ screen: 'work', card: 'calm', tab: 'all' }) },
      { label: '拖文档进来', key: 'import', go: go({ screen: 'work', sheet: 'import', imp: 'pick', yiVoice: null, longDone: false }) },
      { label: '飞影号交满了', key: 'limit', go: go({ screen: 'work', card: 'limit', hiflyNow: '爆发 2 号' }) },
      { label: '飞影掉登录', key: 'logout', go: go({ screen: 'work', card: 'logout', hiflyNow: '爆发 2 号' }) },
      { label: '登录快到期', key: 'expiring', go: go({ screen: 'work', card: 'expiring', hiflyNow: '爆发 2 号' }) },
      { label: 'A2E 要验证', key: 'verify', go: go({ screen: 'work', card: 'verify' }) },
      { label: '达人和账号', key: 'talents', go: go({ screen: 'work', sheet: 'talents' }) }
    ];
    const cur = isFirst ? 'first' : s.sheet === 'import' ? 'import' : s.sheet === 'talents' ? 'talents' : s.sheet ? '' : s.card;
    demos.forEach((d) => { d.cls = d.key === cur ? 'on' : ''; });

    const pvIt = all.find((it) => it.id === s.pvId);
    const pv = pvIt ? {
      product: pvIt.product, talent: pvIt.talent, ava: this.ava(pvIt.talent), video: pvIt.video, img: pvIt.img, dur: pvIt.dur, made: pvIt.at + ' 做好', text: pvIt.text || '',
      canHand: !handedOf(pvIt), state: handedOf(pvIt) ? '已交给剪辑，剪好会出现在工作台“正在做”' : '在数字人文件夹里，还没交给剪辑',
      hand: () => { this.patch(pvIt.id, { late: false, handed: true }); this.say('交给剪辑了'); }
    } : { product: '', talent: '', ava: '', video: '', img: '', dur: '', made: '', text: '', canHand: false, state: '', hand: () => {} };

    const tabs = [
      { key: 'all', label: '全部', n: all.length },
      { key: 'make', label: '正在做', n: making },
      { key: 'done', label: '做好了', n: nDone },
      { key: 'fail', label: '没做成', n: nFail }
    ].map((t) => ({ label: t.label, n: String(t.n), cls: s.tab === t.key ? 'on' : '', sel: s.tab === t.key ? 'true' : 'false', emCls: t.key === 'fail' && t.n ? 'warn' : '', pick: () => this.setState({ tab: t.key }) }));

    return {
      themeClass: 'hb' + (this.props.theme === 'dark' ? ' theme-dark' : ''),
      stop: (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); },
      otherNav: () => this.say('演示：去组员页的其他标签'),
      hasNavN: !isFirst && making > 0, navN: String(making), isBusy: !isFirst && making > 0,
      isFirst, isWork: !isFirst,
      leftN: String(left), firstHead: left ? '件事设好，' : '都设好了，', firstSoft: left ? '就能开始做数字人' : '进去吧',
      firstSta: [{ n: '1', l: '拖文档', s: '你做' }, { n: '2', l: 'A2E 配音', s: '自动' }, { n: '3', l: '飞影出视频', s: '自动' }, { n: '4', l: '交给剪辑', s: '自动' }].map((x) => Object.assign(x, { cls: '' })),
      steps, enterCls: left ? 'off' : '', enterText: left ? '还差 ' + left + ' 件' : '好了，开始做数字人',
      enter: () => { if (left) return; this.setState({ screen: 'work' }); this.say('设好了，以后打开直接是这一页'); },

      bigN: String(making),
      headSoft: nHanded + ' 条已交剪辑',
      metas: [
        { label: '配音', n: String(nQueue + nVoice), cls: '', go: () => this.setState({ tab: 'make' }) },
        { label: '飞影在做', n: String(nHifly), cls: '', go: () => this.setState({ tab: 'make' }) },
        { label: '没做成', n: String(nFail), cls: nFail ? 'warn' : '', go: () => this.setState({ tab: 'fail' }) }
      ],
      stations: [
        { n: String(all.length), l: '文档', s: '今天 ' + (s.extra.length ? 2 : 1) + ' 份' },
        { n: String(nQueue + nVoice), l: 'A2E 配音', s: s.card === 'verify' ? '等你验证' : '一篇半分钟' },
        { n: String(nHifly), l: '飞影出视频', s: loggedOut ? '2 号等你登录' : limited ? '满了，等空位' : '几个小时' },
        { n: String(nHanded), l: '交给剪辑', s: s.auto ? '自动交' : '等你点' }
      ].map((x, k) => Object.assign(x, { cls: (k === 1 && nVoice) || (k === 2 && nHifly) ? 'live' : '' })),
      flowTail: s.auto ? '交给剪辑' : '放进文件夹',
      cardCls: card.cls, cardHeadCls: card.headCls, cardHead: card.head, cardTag: card.tag, cardTitle: card.title, cardSub: card.sub,
      hasCardRows: card.rows.length > 0, cardRows: card.rows, cardActs: card.acts,

      tabs, auto: s.auto ? 'true' : 'false', autoCls: s.auto ? '' : 'off',
      toggleAuto: () => { const on = !s.auto; this.setState({ auto: on }); this.say(on ? '开了：做好一条就交给剪辑' : '关了：做好的只放进文件夹，要交就点那一条的“交给剪辑”'); },
      openTalents: () => this.setState({ sheet: 'talents', voiceOpen: null }),
      openImport: () => this.setState({ sheet: 'import', imp: 'pick', yiVoice: null, longDone: false, impVoiceOpen: false }),
      openFolder: () => this.say('演示：打开 D:\\好麦数字人\\10-26'),
      batches, emptyText: s.tab === 'fail' ? '没有没做成的' : '这一类还没有',
      closeSheet: () => this.setState({ sheet: null, voiceOpen: null, impVoiceOpen: false }),

      isImport: s.sheet === 'import', impPick: s.imp === 'pick', impList: s.imp === 'list',
      impTitle: s.imp === 'pick' ? '拖文档进来' : '10.27文案.docx',
      impSub: s.imp === 'pick' ? '认出来以后先给你看一眼，再开始' : '认出 ' + impCount + ' 篇 · 3 个达人。看一眼对不对，就可以开始',
      pickDoc: () => this.setState({ imp: 'list' }),
      impGroups, voices: voices.map((v) => ({ name: v, note: '', pick: (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); this.setState({ yiVoice: v, impVoiceOpen: false }); this.say('青禾用“' + v + '”，这台电脑记住了'); } })),
      splitIt: () => { this.setState({ longDone: 'split', sheet: 'import', editN: null }); this.say('拆好了：多出一篇“修正鱼油”'); },
      keepIt: () => { this.setState({ longDone: 'keep' }); this.say('好，按一篇念'); },
      impHasHint: !!impHint, impHint,
      startCls: impHint ? 'off' : '', startText: '开始做 ' + impCount + ' 条',
      startAll: () => {
        if (impHint) return;
        const list = [];
        let id = 100;
        ['安然', '青禾', '夜话频道'].forEach((name) => impDocs[name].forEach((d) => {
          id += 1;
          list.push({ id, talent: name, product: d[0], lead: d[1], st: list.length === 0 ? 'voice' : 'queue', img: this.ava(name) });
        }));
        this.setState({ extra: list, sheet: null, tab: 'all' });
        this.say('开始了：先配音，配好一篇就交一篇给飞影');
      },

      isTalents: s.sheet === 'talents',
      a2eName: 'A2E · 爆发A2E-2', a2eSub: s.card === 'verify' ? '要你在 Chrome 里验证一下' : '插件连上了 · 现在 0 金币', a2eSubCls: s.card === 'verify' ? 'warn' : '',
      openA2e: () => this.say('演示：Chrome 里的 A2E 页面跳到前面'),
      hiflyRows, rescan: () => this.say('扫完了：9 组、36 个形象'), addHifly: () => { this.setState({ switched: true }); this.say('演示：好麦弹出飞影窗口，你登了爆发 5 号。交新的改用它，爆发 2 号上没做完的照样自动下载'); },
      talentRows,
      dhFolder: s.folder || 'D:\\好麦数字人', storageText: s.cleaned ? '0 MB' : '1.2 GB',
      changeFolder: () => { this.setState({ folder: 'E:\\数字人' }); this.say('演示：选好新文件夹，以后做好的视频放这里'); },
      cleanup: () => { this.setState({ cleaned: true }); this.say('清理好了：删了已交剪辑的音频，视频都在'); },

      isPreview: s.sheet === 'preview' && !!pvIt, pv,
      copyText: () => this.say('文案复制好了'),

      isAvatar: s.sheet === 'avatar' && !!s.avaTalent, av: this.avatarVals(s),
      closeAvatar: () => this.setState({ sheet: s.avaFrom || null, avaTalent: null, avGroupOpen: false }),
      isMatch: s.sheet === 'match', mt: this.matchVals(s),
      isEdit: s.sheet === 'edit' && !!s.editN, ed: this.editVals(s),
      closeEdit: () => this.setState({ sheet: 'import', editN: null }),
      demos, hasToast: !!s.toast, toast: s.toast
    };
  }
}
