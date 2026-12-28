// @ts-nocheck
// Approved v4 pixel source. Provenance: logo动起来_第四版.html / 源文件.
/* 好麦像素宠物 · 引擎和画法（第三版）
   全部是像素网格：先画形状，再自动描边、自动明暗，最后合并成每种颜色一条 SVG 路径。
   动画是“精灵条”：一个状态的几帧并排画在一张图上，外面一个窗口，用 transform: translateX + steps() 一帧一帧挪。 */
const W=64,H=44;
const G=(w,h)=>({w,h,a:new Array(w*h).fill(0)});
const gs=(g,x,y,c)=>{x=Math.round(x);y=Math.round(y);if(x<0||y<0||x>=g.w||y>=g.h)return;g.a[y*g.w+x]=c;};
const gg=(g,x,y)=>(x<0||y<0||x>=g.w||y>=g.h)?0:g.a[y*g.w+x];
const rect=(g,x,y,w,h,c)=>{for(let j=0;j<h;j++)for(let i=0;i<w;i++)gs(g,x+i,y+j,c);};
const ell=(g,cx,cy,rx,ry,c)=>{for(let y=Math.floor(cy-ry-1);y<=Math.ceil(cy+ry+1);y++)for(let x=Math.floor(cx-rx-1);x<=Math.ceil(cx+rx+1);x++){const dx=(x+.5-cx)/rx,dy=(y+.5-cy)/ry;if(dx*dx+dy*dy<=1)gs(g,x,y,c);}};
const pts=(g,l,c,ox=0,oy=0)=>{for(const [x,y] of l)gs(g,ox+x,oy+y,c);};
const art=(g,ox,oy,rows)=>rows.forEach((r,y)=>[...r].forEach((ch,x)=>{if(ch!=='.'&&ch!==' ')gs(g,ox+x,oy+y,ch);}));
const blit=(d,s,ox,oy)=>{for(let y=0;y<s.h;y++)for(let x=0;x<s.w;x++){const c=s.a[y*s.w+x];if(c)gs(d,ox+x,oy+y,c);}};
const flipX=s=>{const d=G(s.w,s.h);for(let y=0;y<s.h;y++)for(let x=0;x<s.w;x++)d.a[y*s.w+(s.w-1-x)]=s.a[y*s.w+x];return d;};
const recolor=(g,map)=>{for(let i=0;i<g.a.length;i++)if(map[g.a[i]])g.a[i]=map[g.a[i]];};
function outline(g,c){const add=[];for(let y=0;y<g.h;y++)for(let x=0;x<g.w;x++){if(gg(g,x,y))continue;if(gg(g,x-1,y)||gg(g,x+1,y)||gg(g,x,y-1)||gg(g,x,y+1))add.push([x,y]);}for(const [x,y] of add)gs(g,x,y,c);}
/* light from the top-left: top/left rim lighter, bottom/right rim darker, one gloss spot */
function shade(g,key,hi,sh,lo){const R=new Set([key,hi,sh,lo]);const out=[];
  for(let y=0;y<g.h;y++)for(let x=0;x<g.w;x++){if(gg(g,x,y)!==key)continue;const up=!R.has(gg(g,x,y-1)),dn=!R.has(gg(g,x,y+1)),lf=!R.has(gg(g,x-1,y)),rt=!R.has(gg(g,x+1,y));
    if(dn)out.push([x,y,lo||sh]);else if(rt||(!R.has(gg(g,x,y+2))&&!dn))out.push([x,y,sh]);else if(up||lf)out.push([x,y,hi]);}
  for(const [x,y,c] of out)gs(g,x,y,c);}
/* one path per colour, run-length per row */
function paths(g,pal,ox=0){const by={};for(let y=0;y<g.h;y++){let x=0;while(x<g.w){const c=g.a[y*g.w+x];if(!c){x++;continue;}let e=x;while(e+1<g.w&&g.a[y*g.w+e+1]===c)e++;(by[c]=by[c]||[]).push(`M${ox+x} ${y}h${e-x+1}v1h-${e-x+1}z`);x=e+1;}}
  return Object.entries(by).map(([c,d])=>`<path fill="${pal[c]||'#f0f'}" d="${d.join('')}"/>`).join('');}
function stripSVG(frames,pal,scale){const w=frames[0].w,h=frames[0].h,F=frames.length;
  return `<svg width="${w*F*scale}" height="${h*scale}" viewBox="0 0 ${w*F} ${h}" shape-rendering="crispEdges" aria-hidden="true">${frames.map((f,i)=>paths(f,pal,i*w)).join('')}</svg>`;}
function sprite(frames,pal,scale,dur,cls=''){const w=frames[0].w,h=frames[0].h,F=frames.length;
  return `<div class="spr ${cls}" style="width:${w*scale}px;height:${h*scale}px"><div class="strip" style="width:${w*F*scale}px;animation-duration:${dur}s;animation-timing-function:steps(${F})">${stripSVG(frames,pal,scale)}</div></div>`;}

/* ---------- palettes ---------- */
const BASE_PROPS={z:'#1d1c1a',k:'#1d1c1a',W:'#b98a5a',X:'#8a6239',V:'#d9ad78',M:'#3b3a37',A:'#23231f',a:'#ece6d2',Y:'#f5a623',y:'#c47c10',U:'#ffd98a',R:'#e2691b',Q:'#fbfaf5',q:'#d8d3c6',N:'#bdb8ab',n:'#8a867b',L:'#67a36c',l:'#93c896',P:'#b8643c',O:'#8c4527',J:'#262523',S:'#e3c48a',I:'#79a6dc',T:'#9cc3e6',K:'#5f8f63'};
const PAL={
 light:{...BASE_PROPS,F:'#d9d4c7',G:'#c6c0b0',o:'#121110',b:'#33312d',h:'#57534c',s:'#211f1d',H:'#8a857b',e:'#0c0c0b',E:'#fbfaf5',p:'#121110',w:'#fbfaf5',m:'#fbfaf5',t:'#e07f68',c:'#c97c66',
  B:'#8c8880',C:'#a8a49b',D:'#6f6b64',Z:'#e8e4d8'},
 dark:{...BASE_PROPS,z:'#ecebe5',k:'#0f0f0e',F:'#3a3935',G:'#2e2d2a',Q:'#f1f0eb',o:'#1d1c1a',b:'#e4e2da',h:'#fbfaf6',s:'#bdb9ae',H:'#ffffff',e:'#b3aea2',E:'#1d1c1a',p:'#1d1c1a',w:'#ffffff',m:'#1d1c1a',t:'#e98a72',c:'#f0a08a',
  B:'#7a766e',C:'#928e86',D:'#5e5b55',Z:'#45443f'},
};
/* 丙: three-tone LCD; dark theme gets an amber backlight */
const LCDK={z:2,H:0,o:2,k:2,p:2,m:2,s:2,e:2,J:2,A:2,X:2,O:2,y:2,n:2,R:2,D:2,b:2,M:2,K:2,h:2,W:1,F:1,G:1,Y:1,L:1,P:1,N:1,S:1,I:1,t:1,c:1,B:1,C:1,q:1,T:1,E:0,w:0,Q:0,a:0,U:0,V:0,l:0,Z:0};
const LCDT={light:['#cfc9b2','#8f8a77','#2d2c26'],dark:['#e2c27c','#a88641','#3a2b0f']};
const lcdPal=th=>Object.fromEntries(Object.entries(LCDK).map(([k,v])=>[k,LCDT[th][v]]));

/* ---------- 甲 · 豆豆 (22×26): two round buns + big head + M legs + the logo arc as its smile ---------- */
function chibi(o={}){
  const g=G(22,32),sq=o.sq||0,dy=(o.dy||0)+5;const hy=dy+(sq>0?1:sq<0?-1:0);
  // body + legs (M: two legs with an arch between)
  const bw=sq>0?1:sq<0?-1:0;
  rect(g,6-bw,17+dy,10+2*bw,5,'b');gs(g,6-bw,17+dy,0);gs(g,15+bw,17+dy,0);
  const legTop=21+dy,legLen=sq>0?2:sq<0?4:3;
  for(let j=0;j<legLen;j++){rect(g,6-bw,legTop+j,4,1,'b');rect(g,12+bw,legTop+j,4,1,'b');}
  if(o.tap){for(let x=6;x<10;x++)gs(g,x-bw,legTop+legLen-1,0);}
  // arms
  const arm=o.arms||'down';
  const A={down:[[4,18],[5,18],[4,19],[5,19],[4,20],[16,18],[17,18],[16,19],[17,19],[17,20]],
   up:[[3,13],[4,13],[3,14],[4,14],[4,15],[5,16],[17,13],[18,13],[17,14],[18,14],[17,15],[16,16]],
   wave:[[4,18],[5,18],[4,19],[5,19],[4,20],[17,13],[18,13],[17,14],[18,14],[17,15],[16,16]],
   type1:[[16,18],[17,18],[18,18],[19,18],[16,19],[17,19],[18,19],[4,18],[5,18],[4,19],[5,19]],
   type2:[[16,19],[17,19],[18,19],[19,19],[16,20],[17,20],[18,20],[4,18],[5,18],[4,19],[5,19]],
   throw:[[4,18],[5,18],[4,19],[5,19],[4,20],[17,15],[18,15],[19,15],[17,16],[18,16],[16,17]],
   hug:[[5,18],[6,18],[5,19],[16,18],[15,18],[16,19]]}[arm];
  pts(g,A,'b',0,dy);
  shade(g,'b','h','s');
  // head + buns on top (the two round heads of the old logo)
  const hd=G(22,32);ell(hd,11,11+hy,9.7,7.6,'b');ell(hd,4.2,3.6+hy,2.9,2.9,'b');ell(hd,17.8,3.6+hy,2.9,2.9,'b');
  shade(hd,'b','h','s');
  pts(hd,[[4,6],[5,6],[4,7],[3,8]],'h',0,hy);pts(hd,[[5,6],[3,2]],'H',0,hy); // gloss
  for(let y=0;y<hd.h;y++)for(let x=0;x<hd.w;x++){const c=hd.a[y*hd.w+x];if(c){if(g.a[y*g.w+x]&&c!=='h')gs(g,x,y,'s');gs(g,x,y,c);}}
  // chin shadow on the body
  for(let x=6;x<16;x++){if(!gg(hd,x,19+hy)&&gg(hd,x,18+hy)&&gg(g,x,19+hy))gs(g,x,19+hy,'s');}
  outline(g,'o');
  face(g,o.eyes||'open',o.mouth||'smile',hy,o.look||0,o.blush!==false);
  if(o.extra)o.extra(g,hy);
  return g;}
function face(g,eyes,mouth,hy,look,blush){
  const L=6,R=14,Y=9+hy;
  const eye=(x)=>{rect(g,x,Y,2,3,'E');const px=look>0?x+1:look<0?x:(x===L?x+1:x);gs(g,px,Y+1,'p');gs(g,px,Y+2,'p');gs(g,x,Y,'w');};
  switch(eyes){
   case'open':eye(L);eye(R);break;
   case'wide':rect(g,L,Y-1,2,4,'E');rect(g,R,Y-1,2,4,'E');gs(g,L+1,Y+1,'p');gs(g,R,Y+1,'p');gs(g,L,Y-1,'w');gs(g,R,Y-1,'w');break;
   case'blink':rect(g,L,Y+2,2,1,'E');rect(g,R,Y+2,2,1,'E');break;
   case'happy':pts(g,[[L-1,Y+1],[L,Y],[L+1,Y],[L+2,Y+1]],'E');pts(g,[[R-1,Y+1],[R,Y],[R+1,Y],[R+2,Y+1]],'E');break;
   case'closed':pts(g,[[L-1,Y+1],[L,Y+2],[L+1,Y+2],[L+2,Y+1]],'E');pts(g,[[R-1,Y+1],[R,Y+2],[R+1,Y+2],[R+2,Y+1]],'E');break;
   case'x':pts(g,[[L-1,Y],[L+1,Y],[L,Y+1],[L-1,Y+2],[L+1,Y+2]],'E');pts(g,[[R,Y],[R+2,Y],[R+1,Y+1],[R,Y+2],[R+2,Y+2]],'E');break;
   case'flat':rect(g,L,Y+1,2,1,'E');rect(g,R,Y+1,2,1,'E');break;
  }
  if(blush){pts(g,[[4,12+hy],[5,12+hy],[16,12+hy],[17,12+hy]],'c');}
  const M={smile:[[9,13],[10,14],[11,14],[12,13]],flat:[[9,14],[10,14],[11,14],[12,14]],
   open:[[9,13],[10,13],[11,13],[12,13],[9,14],[12,14],[10,15],[11,15]],o:[[10,13],[11,13],[9,14],[12,14],[10,15],[11,15]],
   zig:[[8,14],[9,13],[10,14],[11,13],[12,14],[13,13]],small:[[10,14],[11,14]]}[mouth]||[];
  pts(g,M,'m',0,hy);
  if(mouth==='open'||mouth==='o')pts(g,[[10,14],[11,14]],'t',0,hy);
}

/* ---------- 乙 · 手拉手 (14×21 each, two of them; the joined arms sag like the logo arc) ---------- */
function kid(o={},side='L'){
  const g=G(15,26),dy=(o.dy||0)+4,sq=o.sq||0,hy=dy+(sq>0?1:sq<0?-1:0);
  rect(g,4,12+dy,6,4,'b');gs(g,4,12+dy,0);gs(g,9,12+dy,0);
  const legLen=sq>0?1:sq<0?3:2;for(let j=0;j<legLen;j++){rect(g,4,16+dy+j,2,1,'b');rect(g,8,16+dy+j,2,1,'b');}
  // hands: inner arm reaches the partner (dips like the logo arc), outer arm per pose
  const inner=o.let?[[10,13],[11,13]]:[[10,13],[11,14],[12,14],[13,14],[14,14]];pts(g,inner,'b',0,dy);
  const outer={down:[[2,13],[3,13],[2,14]],up:[[2,9],[3,9],[2,10],[3,11]],wave:[[1,8],[2,8],[1,9],[2,10],[3,11]],type:[[2,13],[3,13],[1,13]]}[o.arm||'down'];pts(g,outer,'b',0,dy);
  shade(g,'b','h','s');
  const hd=G(15,26);ell(hd,6.8,6+hy,5.6,5.4,'b');shade(hd,'b','h','s');pts(hd,[[3,3],[4,3],[3,4]],'h',0,hy);
  for(let y=0;y<hd.h;y++)for(let x=0;x<hd.w;x++){const c=hd.a[y*hd.w+x];if(c)gs(g,x,y,c);}
  outline(g,'o');
  const Y=6+hy,ex=o.look>0?1:o.look<0?-1:0;
  const e=o.eyes||'open';
  if(e==='open'){pts(g,[[4+ex,Y],[4+ex,Y+1],[9+ex,Y],[9+ex,Y+1]],'E');}
  else if(e==='happy'){pts(g,[[3,Y+1],[4,Y],[5,Y+1],[8,Y+1],[9,Y],[10,Y+1]],'E');}
  else if(e==='closed'){pts(g,[[3,Y+1],[4,Y+2],[5,Y+1],[8,Y+1],[9,Y+2],[10,Y+1]],'E');}
  else if(e==='x'){pts(g,[[3,Y],[5,Y],[4,Y+1],[3,Y+2],[5,Y+2],[8,Y],[10,Y],[9,Y+1],[8,Y+2],[10,Y+2]],'E');}
  else if(e==='flat'){pts(g,[[4,Y+1],[5,Y+1],[9,Y+1],[10,Y+1]],'E');}
  else if(e==='wide'){pts(g,[[4,Y-1],[4,Y],[4,Y+1],[9,Y-1],[9,Y],[9,Y+1]],'E');}
  pts(g,[[2,Y+2],[11,Y+2]],'c');
  const m=o.mouth||'smile';pts(g,{smile:[[5,Y+3],[6,Y+4],[7,Y+4],[8,Y+3]],flat:[[6,Y+4],[7,Y+4]],open:[[5,Y+3],[6,Y+3],[7,Y+3],[8,Y+3],[6,Y+4],[7,Y+4]],zig:[[5,Y+4],[6,Y+3],[7,Y+4],[8,Y+3]],small:[[6,Y+4]]}[m]||[],'m');
  return side==='L'?g:flipX(g);}
function pair(oL,oR){const g=G(30,26);blit(g,kid(oL,'L'),0,0);blit(g,kid(oR||oL,'R'),15,0);return g;}

/* ---------- 丙 · 蛋 / 小不点 (the first two evolutions) ---------- */
function egg(f=0){const g=G(14,16);ell(g,7,8.5,5.4,6.8,'b');shade(g,'b','h','s');pts(g,[[4,4],[4,5],[5,3]],'h');pts(g,[[5,9],[6,10],[7,9],[8,10],[9,9]],'s');outline(g,'o');if(f%2)pts(g,[[6,6],[7,5]],'E');return g;}

/* ---------- props ---------- */
function digits(g,n,x,y,c){const D={0:['###','#.#','#.#','#.#','###'],1:['.#.','##.','.#.','.#.','###'],2:['###','..#','###','#..','###'],3:['###','..#','###','..#','###'],4:['#.#','#.#','###','..#','..#'],5:['###','#..','###','..#','###'],6:['###','#..','###','#.#','###'],7:['###','..#','..#','.#.','.#.'],8:['###','#.#','###','#.#','###'],9:['###','#.#','###','..#','###']};
  const s=String(Math.min(999,n));let cx=x;for(const ch of s){D[ch].forEach((r,j)=>[...r].forEach((v,i)=>{if(v==='#')gs(g,cx+i,y+j,c);}));cx+=4;}return s.length*4-1;}
function board(g,n,x=3,y=2){rect(g,x,y,15,9,'k');rect(g,x+1,y+1,13,7,'J');const w=Math.min(3,String(Math.min(999,n)).length)*4-1;digits(g,n,x+1+Math.floor((13-w)/2),y+2,'Y');}
function desk(g){rect(g,43,30,19,2,'W');rect(g,43,30,19,1,'V');rect(g,43,32,19,1,'X');rect(g,44,33,2,5,'X');rect(g,59,33,2,5,'X');rect(g,42,29,21,1,'k');gs(g,42,30,'k');gs(g,42,31,'k');gs(g,62,30,'k');gs(g,62,31,'k');}
function monitor(g,screen,f){rect(g,45,18,13,10,'k');rect(g,46,19,11,8,'M');rect(g,47,20,9,6,'A');rect(g,50,28,3,1,'k');rect(g,48,29,7,1,'k');screen(g,47,20,f);}
const SCREENS={
 idle:(g,x,y,f)=>{const p=[[1,1],[3,2],[5,3],[7,4],[6,2],[4,1],[2,3],[1,4]][f%8];gs(g,x+p[0],y+p[1],'a');},
 work:(g,x,y,f)=>{for(let i=0;i<=f%4;i++){rect(g,x+1,y+1+i,(i*3%5)+3,1,i%2?'L':'a');}},
 queue:(g,x,y,f)=>{art(g,x+3,y+1,['aaa','.a.','a.a','aaa'].map(r=>r));},
 need:(g,x,y,f)=>{art(g,x+2,y,['aa.aa','a..aa','.a.a.','aa..a','aa.aa','.a.a.']);},
 ready:(g,x,y,f)=>{pts(g,[[2,3],[3,4],[4,3],[5,2],[6,1]],'L',x,y);},
 pub:(g,x,y,f)=>{art(g,x+2,y+1,['....Y','..YYY','YYYY.','..Y..']);},
 fail:(g,x,y,f)=>{pts(g,[[2,1],[6,1],[3,2],[5,2],[4,3],[3,4],[5,4],[2,5],[6,5]],'R',x,y);},
 off:(g,x,y,f)=>{if(f%2)pts(g,[[4,4]],'n',x,y);},
 party:(g,x,y,f)=>{const s=f%2?['.Y.','YUY','.Y.']:['Y.Y','.U.','Y.Y'];art(g,x+3,y+1,s);art(g,x+3,y+4,['.a.']);},
 sleep:(g,x,y,f)=>{},
};
function plant(g){art(g,1,27,['..l.l..','.lLlLl.','lLLlLLl','.lLLLl.','..LKL..','.kkkkk.','.kPPPk.','.kPPOk.','..kOk..','..kkk..'].map(r=>r));}
function picture(g){art(g,47,2,['kkkkkkkkkkkkkk','kVVVVVVVVVVVVk','kVTTTTTTTTTTVk','kVTTTTUTTTTTVk','kVTTLTTTTlTTVk','kVTLLLTTlLLTVk','kVLLLLLlLLLLVk','kVVVVVVVVVVVVk','kkkkkkkkkkkkkk']);}
function shelf(g){rect(g,2,20,17,1,'k');rect(g,2,19,17,1,'X');rect(g,2,18,17,1,'W');for(const x of [4,9,14]){art(g,x,13,['kkkkk','kYUYk','kYYyk','.kYk.','.kyk.','kkkkk']);}}
function lights(g,f){for(let x=0;x<64;x++){const y=1+Math.round(Math.sin(x/64*Math.PI)*2);gs(g,x,y,'k');}for(let i=0;i<10;i++){const x=3+i*6.3|0,y=2+Math.round(Math.sin(x/64*Math.PI)*2);const c=['Y','L','I','R'][(i+f)%4];rect(g,x,y,2,2,c);}}
function hourglass(g,f){art(g,9,28,['kkkkkkk','.kSSSk.','..kSk..','...k...','..k.k..','.k...k.','kkkkkkk']);const t=f%8;if(t>=2)rect(g,11,31+0,1,1,'S');if(t>=4){rect(g,11,32,1,1,'S');}if(t>=6){rect(g,10,33,3,1,'S');}if(t>=3)gs(g,12,30,'Z');}
function box(g){art(g,47,31,['..k.k..','.kUkUk.','kkkkkkk','kYYUYYk','kYYUYyk','kYYUYyk','kkkkkkk']);}
function bubble(g,kind,on){if(!on)return;art(g,37,2,['.kkkkkkkk.','kQQQQQQQQk','kQQQQQQQQk','kQQQQQQQQk','kQQQQQQQQk','kQQQQQQQQk','.kkkkkkkk.','..kQk.....','...k......']);
  if(kind==='!')art(g,41,3,['RR','RR','RR','..','RR']);if(kind==='?')art(g,40,3,['.nn.','n..n','..n.','....','..n.']);if(kind==='qr')art(g,39,3,['kk.kk','k.kkk','.k.k.','kk..k','kk.kk']);}
function zz(g,f){const P=[[34,8],[37,5],[40,2]];for(let i=0;i<3;i++){const t=(f+i*3)%9;if(t>6)continue;const x=P[i][0]+t%2,y=P[i][1]-Math.floor(t/2);art(g,x,y,i===2?['zzz','..z','.z.','zzz']:i===1?['zz','.z','zz']:['zz','zz']);}}
function moon(g){art(g,24,2,['.UU.','U..','U..','.UU.']);}
function confetti(g,f){const C=[[4,0,'Y'],[12,3,'L'],[20,-2,'I'],[28,1,'R'],[36,-1,'Y'],[44,2,'L'],[52,0,'I'],[58,-3,'R'],[8,-5,'R'],[24,-6,'Y'],[48,-4,'I']];for(const [x,y0,c] of C){const y=(y0+f*4+40)%40;rect(g,x+(f%2),y,2,1,c);}}
function plane(g,f){if(f<2)return;const t=f-2,x=37+t*4,y=17-t*3;art(g,x,y,['.......kk','.....kkQk','...kkQQk.','.kkQQQk..','kQQQQk...','.kkQk....','...kk....']);}
function smoke(g,f){for(let i=0;i<3;i++){const t=(f+i*2)%6;rect(g,49+i*2,15-t*2,2,2,t<4?'N':'n');}}
function sweat(g,f,hx){const y=16+(f%3);gs(g,hx,y,'T');gs(g,hx,y+1,'T');}
function puff(f){const g=G(28,18);const r=2+f*2;for(const [cx,cy] of [[8,11],[14,9],[20,11],[11,13],[17,13]])ell(g,cx,cy,r*0.8,r*0.6,f<3?'Q':'q');if(f>=3)for(let i=0;i<g.a.length;i++)if(g.a[i]&&(i*7+f)%3===0)g.a[i]=0;outline(g,'k');return g;}

/* ---------- a scene: one frame of one state ---------- */
const STEPS=n=>n<=0?0:n<5?1:n<15?2:n<30?3:4;
function scene(dir,state,n,f,opts={}){
  const g=G(W,H);const st=opts.lcd?0:STEPS(n);
  // floor
  rect(g,0,38,64,1,'F');rect(g,0,39,64,2,'G');
  // the room gets livelier with today's number
  if(st>=1)plant(g);
  if(st>=2)picture(g);
  if(st>=3)shelf(g);
  if(st>=4)lights(g,f);
  if(!opts.lcd)board(g,n);
  desk(g);monitor(g,SCREENS[state]||SCREENS.idle,f);
  if(state==='queue')hourglass(g,f);
  if(state==='ready')box(g);
  if(state==='sleep')moon(g);
  // the character(s)
  const evo=opts.lcd?Math.min(4,STEPS(n)):null;
  const C=charFrame(dir,state,f,evo);
  const cx=dir==='two'&&evo===null?14:evo===0?24:evo===1?24:19,cy=dir==='two'&&evo===null?12:evo===0?22:evo===1?12:6;
  blit(g,C,cx,cy);
  // overlays
  if(state==='need')bubble(g,'!',f%4<3);
  if(state==='off')bubble(g,'?',f%2===0);
  if(state==='sleep')zz(g,f);
  if(state==='party')confetti(g,f);
  if(state==='pub')plane(g,f);
  if(state==='fail'){smoke(g,f);}
  return g;}
/* per-state frames for the character */
const ANIM={idle:[8,1.6],work:[4,.56],queue:[8,2.4],need:[4,.8],ready:[6,1.2],pub:[8,1.6],fail:[6,1.5],off:[4,2],party:[8,1.2],sleep:[8,3.2]};
function charFrame(dir,state,f,evo){
  const j={idle:{dy:[0,0,0,1,1,0,0,0][f],eyes:f===6?'blink':'open',look:f>=4&&f<6?1:0},
   work:{arms:f%2?'type2':'type1',eyes:'open',look:1,mouth:'flat',dy:f%2},
   queue:{eyes:f===5?'blink':'open',look:-1,mouth:'small',tap:f%4>=2},
   need:{dy:[0,-1,-2,-1][f],sq:f===0?1:0,arms:f%2?'wave':'up',eyes:'wide',mouth:'open'},
   ready:{dy:[0,0,-2,-3,-1,0][f],sq:[1,0,-1,0,0,1][f],arms:'up',eyes:'happy',mouth:'open'},
   pub:{arms:f<2?'wave':f===2?'throw':'down',eyes:f>=2&&f<5?'happy':'open',mouth:f>=2&&f<5?'open':'smile'},
   fail:{eyes:'x',mouth:'zig',dy:[0,0,1,1,0,0][f],extra:(g,hy)=>{const y=6+(f%3)+hy;gs(g,19,y,'T');gs(g,19,y+1,'T');}},
   off:{eyes:'flat',mouth:'flat',gray:true},
   party:{dy:[0,-1,-3,-5,-5,-3,-1,0][f],sq:[1,0,-1,-1,-1,0,0,1][f],arms:'up',eyes:'happy',mouth:'open'},
   sleep:{eyes:'closed',mouth:'small',dy:[1,1,1,2,2,2,1,1][f],blush:true}}[state];
  let g;
  if(evo===0){g=egg(f);}
  else if(evo===1){g=kid({...j,arm:j.arms==='up'||j.arms==='wave'?'up':'down',let:true},'L');}
  else if(dir==='two'&&evo===null){
    const L={...j,arm:j.arms==='up'?'up':j.arms==='wave'?'wave':j.arms&&j.arms.startsWith('type')?'type':'down'};
    const R={...L,dy:state==='work'?(1-(f%2)):state==='idle'?[0,0,1,1,0,0,0,0][(f+2)%8]:L.dy,eyes:state==='idle'&&f===2?'blink':L.eyes};
    if(state==='off'){L.let=true;R.let=true;}
    if(state==='need'){L.dy=0;L.sq=0;L.arm='down';L.eyes='open';L.mouth='smile';}
    g=pair(L,R);
    if(state==='off'){const s=G(32,26);blit(s,kid(L,'L'),0,0);blit(s,kid(R,'R'),17,0);g=s;}
  } else {g=chibi(j);
    const hy=5+(j.dy||0)+(j.sq>0?1:j.sq<0?-1:0);
    if(evo===3)art(g,9,23+(j.dy||0),['.Q.','QQQ','.Q.']);
    if(evo>=4)art(g,7,hy-1,['.k.k.k.','kYkUkYk','kYYYYYk','kkkkkkk']);
  }
  if(j.gray)recolor(g,{b:'B',h:'C',s:'D'});
  return g;}
if(typeof module!=='undefined')module.exports={scene,ANIM,sprite,stripSVG,PAL,lcdPal,puff,G,W,H};

/* 第四版：主角就是旧好麦 logo 本身（两个圆头 + 两个身子 + 中间那道弧），照原图 32 格采样、左右对称修过。
   只加一双小眼睛（可以关掉），状态和动作沿用第三版。 */
const LOGO=[
'.#####............#####.',
'#######..........#######',
'#######..........#######',
'#######..........#######',
'#######..........#######',
'.#####............#####.',
'..###..............###..',
'........................',
'.####..............####.',
'######............######',
'#######..........#######',
'#######..........#######',
'########........########',
'##########....##########',
'###.################.###',
'###.################.###',
'####.##############.####',
'#####.############.#####',
'######..########..######',
'#######..........#######',
'#######..........#######',
'#######..........#######',
'######............######',
'.#####............#####.',
'..##................##..'];
const LW=24,LH=25,HEAD_ROWS=7; // rows 0-6 heads, row 7 gap, body from row 8
/* part: 'hl' head left, 'hr' head right, 'bl' body left half, 'br' body right half */
function logoPart(part){const out=[];LOGO.forEach((r,y)=>[...r].forEach((c,x)=>{if(c!=='#')return;const head=y<HEAD_ROWS,left=x<LW/2;
  if((part==='hl'&&head&&left)||(part==='hr'&&head&&!left)||(part==='bl'&&!head&&left)||(part==='br'&&!head&&!left))out.push([x,y]);}));return out;}
const PARTS={hl:logoPart('hl'),hr:logoPart('hr'),bl:logoPart('bl'),br:logoPart('br')};
/* eyes, relative to each head's top-left (head is 7 wide × 7 tall) */
const EYES={
 open:[[2,2],[2,3],[4,2],[4,3]],look:[[3,2],[3,3],[5,2],[5,3]],lookL:[[1,2],[1,3],[3,2],[3,3]],up:[[2,1],[2,2],[4,1],[4,2]],
 wide:[[1,2],[2,2],[1,3],[2,3],[4,2],[5,2],[4,3],[5,3]],blink:[[1,3],[2,3],[4,3],[5,3]],closed:[[1,3],[2,4],[4,4],[5,3]],
 happy:[[1,3],[2,2],[4,2],[5,3]],x:[[1,2],[2,3],[1,4],[4,2],[5,3],[4,4],[3,3]],flat:[[1,3],[2,3],[4,3],[5,3]],down:[[2,4],[4,4]]};
const HEADX={hl:0,hr:17};
/* o: {dy, hl, hr (head y offsets), sep (halves apart), lean (heads toward each other), eyes, eyesR, face, gray} */
function logoChar(o={}){
  const g=G(28,34),ox=2,oy=6+(o.dy||0),sep=o.sep||0,lean=o.lean||0;
  const put=(pts,dx,dy)=>{for(const [x,y] of pts)gs(g,ox+x+dx,oy+y+dy,'b');};
  put(PARTS.bl,-sep,0);put(PARTS.br,sep,0);
  shade(g,'b','h','s');
  const hd=G(28,34);const hlY=o.hl||0,hrY=o.hr!==undefined?o.hr:hlY;
  for(const [x,y] of PARTS.hl)gs(hd,ox+x-sep+lean,oy+y+hlY,'b');for(const [x,y] of PARTS.hr)gs(hd,ox+x+sep-lean,oy+y+hrY,'b');
  shade(hd,'b','h','s');
  pts(hd,[[ox+1-sep+lean,oy+1+hlY],[ox+18+sep-lean,oy+1+hrY]],'H');
  for(let i=0;i<hd.a.length;i++)if(hd.a[i])g.a[i]=hd.a[i];
  outline(g,'o');
  if(o.face!==false){
    const ek=o.eyes||'open',ekR=o.eyesR||ek;
    for(const [x,y] of EYES[ek])gs(g,ox+HEADX.hl+x-sep+lean,oy+y+hlY,'E');
    for(const [x,y] of EYES[ekR])gs(g,ox+HEADX.hr+x+sep-lean,oy+y+hrY,'E');
  }
  if(o.gray)recolor(g,{b:'B',h:'C',s:'D',H:'C'});
  return g;}
/* the same ten states, acted by the logo */
const LOGO_ANIM={idle:[8,1.8],work:[4,.5],queue:[8,2.4],need:[4,.7],ready:[6,1.1],pub:[8,1.6],fail:[6,1.5],off:[4,2],party:[8,1.2],sleep:[8,3.2]};
function logoPose(state,f){return {
  idle:{hl:[0,0,1,1,0,0,0,0][f],hr:[0,0,0,0,0,1,1,0][f],eyes:f===6?'blink':'open',eyesR:f===6?'blink':f>=3&&f<5?'lookL':'open'},
  work:{hl:f%2,hr:1-(f%2),eyes:'look'},
  queue:{hl:0,hr:f%4>=2?1:0,eyes:f===5?'blink':'lookL'},
  need:{hl:0,hr:[0,-2,-3,-1][f],eyes:'open',eyesR:'wide'},
  ready:{dy:[0,0,-2,-3,-1,0][f],hl:[1,0,-1,-1,0,1][f],eyes:'happy'},
  pub:{hl:f>=2&&f<5?-1:0,hr:f>=2&&f<5?-1:0,eyes:f>=2&&f<5?'happy':'up'},
  fail:{hl:[1,1,2,2,1,1][f],hr:[1,2,2,1,1,1][f],eyes:'x'},
  off:{sep:1,eyes:'flat',gray:true},
  party:{dy:[0,-1,-3,-5,-5,-3,-1,0][f],hl:[1,0,-1,-1,-1,0,0,1][f],eyes:'happy'},
  sleep:{dy:1,hl:[1,1,1,2,2,2,1,1][f],lean:1,eyes:'closed'}}[state];}
/* palettes for the logo body: 黑金 (recommended) / 原蓝 / 橙 — props stay the same */
const BODY={
 black:{light:{b:'#2a2825',h:'#48453f',s:'#191816',H:'#7b766c',E:'#fbfaf5',o:'#0f0e0d'},dark:{b:'#e6e3da',h:'#fbfaf6',s:'#bdb9ae',H:'#ffffff',E:'#1d1c1a',o:'#0b0b0a'}},
 blue:{light:{b:'#2b65d3',h:'#4f86ea',s:'#1d4aa6',H:'#9cc0ff',E:'#ffffff',o:'#0f2457'},dark:{b:'#4b82ea',h:'#78a5f5',s:'#2f63c8',H:'#c9dcff',E:'#ffffff',o:'#0b1a3d'}},
 orange:{light:{b:'#ee7a2a',h:'#f89a52',s:'#c85e16',H:'#ffd1a6',E:'#ffffff',o:'#4a1f05'},dark:{b:'#f2873c',h:'#fba765',s:'#cf6a22',H:'#ffe0c2',E:'#ffffff',o:'#2c1203'}},
};
function logoPal(body,th){return {...PAL[th],...BODY[body][th],B:th==='dark'?'#7a766e':'#8c8880',C:th==='dark'?'#928e86':'#a8a49b',D:th==='dark'?'#5e5b55':'#6f6b64'};}
/* scene with the logo as the character (props from the engine) */
function logoScene(state,n,f,face,goal=30){
  const g=G(W,H);const st=n>=goal?4:STEPS(n);
  rect(g,0,38,64,1,'F');rect(g,0,39,64,2,'G');
  if(st>=1)plant(g);if(st>=2)picture(g);if(st>=3)shelf(g);if(st>=4)lights(g,f);
  board(g,n,1,1);desk(g);monitor(g,SCREENS[state]||SCREENS.idle,f);
  if(state==='queue')hourglass(g,f);if(state==='ready')box(g);if(state==='sleep')moon(g);
  const C=logoChar({...logoPose(state,f),face});blit(g,C,14,6);
  if(state==='need')bubble(g,'!',f%4<3);if(state==='off')bubble(g,'?',f%2===0);if(state==='sleep')zz(g,f);
  if(state==='party')confetti(g,f);if(state==='pub')plane(g,f);if(state==='fail')smoke(g,f);
  return g;}


// Copied verbatim from the selected v4; only the goal threshold and integration below differ.
const spriteCache=new Map();
export const CHEER=[{dy:0,hl:1,hr:1,eyes:'happy'},{dy:-1,hl:-1,hr:0,eyes:'happy'},{dy:-2,hl:-3,hr:-1,eyes:'happy'},{dy:-2,hl:-2,hr:-2,eyes:'happy'},
 {dy:-2,hl:-1,hr:-3,eyes:'happy'},{dy:-1,hl:0,hr:-2,eyes:'happy'},{dy:0,hl:-1,hr:0,eyes:'happy'},{dy:0,hl:1,hr:1,eyes:'happy'}];
export function logoFolderSprite(state='cheer'){
  const key='folder:'+state;if(spriteCache.has(key))return spriteCache.get(key);
  const poses=state==='cheer'?CHEER:Array.from({length:6},(_,f)=>logoPose('ready',f));
  const frames=poses.map(p=>logoChar({...p,face:true})),count=frames.length;
  const images=['light','dark'].map(theme=>'<img class="pub-pet-'+theme+'" alt="" draggable="false" src="data:image/svg+xml,'+encodeURIComponent(stripSVG(frames,logoPal('black',theme),3).replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" '))+'">').join('');
  const html='<span class="pub-pet-sprite"><span class="pub-pet-strip" style="width:'+28*3*count+'px;--logo-last-frame:'+(-28*3*(count-1))+'px;animation-duration:'+(state==='cheer'?.9:1.1)+'s;animation-timing-function:steps('+count+')">'+images+'</span></span>';
  spriteCache.set(key,html);return html;
}
export function logoSprite(state,n,goal=30){
  const key=[state,n,goal].join('|');
  if(spriteCache.has(key))return spriteCache.get(key);
  const [count,duration]=LOGO_ANIM[state];
  const frames=Array.from({length:count},(_,f)=>logoScene(state,n,f,true,goal));
  // The exact approved strips are image resources: only two DOM nodes instead
  // of hundreds of styled SVG paths. Both palettes are cached for instant theme changes.
  const images=['light','dark'].map(theme=>'<img class="logo-pet-'+theme+'" width="'+W*count*6+'" height="'+H*6+'" alt="" draggable="false" src="data:image/svg+xml,'+encodeURIComponent(stripSVG(frames,logoPal('black',theme),6).replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" '))+'">').join('');
  const html='<div class="spr"><div class="strip" style="width:'+W*count*6+'px;--logo-last-frame:'+(-W*6*(count-1))+'px;animation-duration:'+duration+'s;animation-timing-function:steps('+count+')">'+images+'</div></div>';
  spriteCache.set(key,html);
  if(spriteCache.size>80)spriteCache.delete(spriteCache.keys().next().value);
  return html;
}
