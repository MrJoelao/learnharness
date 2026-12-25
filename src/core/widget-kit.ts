/**
 * The widget kit: the small runtime the host puts in front of every generated
 * widget. It holds no widget and no drawing, only what a builder would
 * otherwise retype for each one (theme, control styling and wiring, the step
 * player, keyed SVG updates, axes, pointer maths, tooltips). The builder
 * writes the drawing itself against these globals, so a document costs far
 * fewer output tokens and the rules about theme, height and controls hold by
 * construction instead of by prompt.
 *
 * The composed document is self-contained and stored whole: a later kit never
 * changes a widget already built.
 */
import { MAX_WIDGET_ANSWER_SUMMARY } from "./widget-answer.ts";
import type { WidgetSpec } from "./widgets.ts";

const KIT_CSS = String.raw`
:where(:root){--bg:#16161a;--surface:#1f1f24;--text:#e6e6e6;--text-muted:#9a9aa5;--accent:#7aa2f7;--border:#33333b;--success:#4ec9a0;--error:#f07178;--warning:#e5c07b;--font-sans:system-ui,sans-serif;--font-mono:ui-monospace,monospace}
*{box-sizing:border-box}
html,body{margin:0;background:transparent;overflow:hidden}
body{color:var(--text);font:14px/1.4 var(--font-sans);padding:2px}
svg{display:block;width:100%;height:auto;overflow:visible;fill:var(--text);font-family:var(--font-sans);font-size:14px}
svg *,.cell{transition:fill .3s,stroke .3s,opacity .3s,transform .3s,cx .3s,cy .3s,r .3s,x .3s,y .3s,width .3s,height .3s,d .3s,background-color .3s}
.live *{transition:none!important}
html.locked body{pointer-events:none;opacity:.6}
.row,nav[data-steps]{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin:8px 0}
nav[data-steps]{gap:6px}
.muted,svg .muted{color:var(--text-muted);fill:var(--text-muted)}
.mono,svg .mono,output{font-family:var(--font-mono);font-variant-numeric:tabular-nums}
#kit-values{gap:4px 16px;font-size:13px}#kit-values>span{display:inline-flex;align-items:center;gap:6px;color:var(--text-muted)}#kit-values b{color:var(--text);font-weight:600;font-variant-numeric:tabular-nums}#kit-values i{width:10px;height:10px;border-radius:3px}#kit-values i[hidden]{display:none}
label{display:inline-flex;align-items:center;gap:8px;color:var(--text-muted);font-size:13px}
label output,label b{color:var(--text);font-weight:500;min-width:3.5em}
button{font:500 13px var(--font-sans);color:var(--text);background:transparent;border:1px solid var(--border);border-radius:8px;min-height:30px;padding:0 12px;cursor:pointer}
button:hover{border-color:var(--text-muted)}button:disabled{opacity:.4;cursor:default}
button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
input[type=range]{accent-color:var(--accent);width:150px}input[type=checkbox]{accent-color:var(--accent)}
select,input[type=number],input[type=text]{font:13px var(--font-sans);color:var(--text);background:transparent;border:1px solid var(--border);border-radius:8px;padding:4px 8px}option{background:var(--surface)}
.kit-table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums;margin:8px 0}
.kit-table caption{text-align:left;color:var(--text-muted);font-size:12px;margin-bottom:4px}
.kit-table th,.kit-table td{padding:6px 10px;border:1px solid var(--border);text-align:left}
.kit-table th{color:var(--text-muted);font-weight:600;background:var(--surface)}
.kit-table th.num,.kit-table td.num{text-align:right}
#kit-tip{position:absolute;pointer-events:none;background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:3px 8px;font-size:12px;white-space:pre;z-index:9}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

const KIT_JS = String.raw`
(function(){
var W=window,D=document,NS="http://www.w3.org/2000/svg",S={locked:false},init={},draws=[],cur=null,queued=false,loops=[],handlers={},pools=new WeakMap(),steps=spec.steps||[],timer=0,bound={},mirrored=[];
var $=function(s){return typeof s==="string"?D.querySelector(s):s};
var own=function(o,k){return Object.prototype.hasOwnProperty.call(o,k)};
function fmt(n,d){return typeof n==="number"?(isFinite(n)?String(+n.toFixed(d==null?2:d)):"–"):String(n)}
function read(i){return i.type==="checkbox"?i.checked:i.type==="range"||i.type==="number"?Number(i.value):i.value}
function adopt(){
 D.querySelectorAll("input[name],select[name]").forEach(function(i){
  if(i.type==="radio"&&!i.checked)return;
  if(!own(S,i.name)){S[i.name]=init[i.name]=read(i)}
  if(i.type==="range"&&!i._o){i._o=i.parentNode.querySelector("output")||D.createElement("output");if(!i._o.parentNode)i.after(i._o)}
  if(i.type==="checkbox")i.checked=!!S[i.name];else if(i.type==="radio")i.checked=i.value===String(S[i.name]);else if(read(i)!==S[i.name])i.value=S[i.name];
  if(i._o)i._o.textContent=fmt(S[i.name])+(i.dataset.unit?" "+i.dataset.unit:"")});
 D.querySelectorAll("nav[data-steps]").forEach(function(n){if(!n._k&&steps.length){n._k=1;
  n.innerHTML='<button name="prev" aria-label="Previous step">←</button>'+(/play/.test(JSON.stringify(spec.controls||[]))?'<button name="play">Play</button>':'')+'<button name="next" aria-label="Next step">→</button><button name="reset">Reset</button><span class="mono muted"></span><span></span>'}
  if(!n._k)return;var q=function(x){return n.querySelector("[name="+x+"]")};
  q("prev").disabled=S.stepIndex<=0;q("next").disabled=S.stepIndex>=steps.length-1;if(q("play"))q("play").textContent=timer?"Pause":"Play";
  n.children[n.children.length-2].textContent=(S.stepIndex+1)+"/"+steps.length;n.lastChild.textContent=steps[S.stepIndex]&&steps[S.stepIndex].title||""})}
function labels(){Object.keys(bound).forEach(function(n){D.querySelectorAll('button[name="'+n+'"]').forEach(function(b){var v=bound[n]();if(b._t==null)b._t=b.textContent;b.setAttribute("aria-pressed",v);b.textContent=v?"Pause":b._t})})}
function drawOne(d){var last=d.used;d.used=new Set();cur=d;d.at=new Map();
 try{d.fn(S)}finally{cur=null}
 last.forEach(function(e){if(!d.used.has(e)){e._pool.delete(e._key);e.remove()}})}
function boxOf(e){var b=e.getBBox();return{x:b.x,y:b.y,w:b.width,h:b.height}}
function tidy(){if(D.documentElement.classList.contains("live")&&tidy.done)return;tidy.done=true;
 D.querySelectorAll("svg[viewBox]").forEach(function(v){
  if(v.parentNode.closest("svg"))return;var T=[].slice.call(v.querySelectorAll("text")).filter(function(t){return t._key!=null&&t.textContent&&!t.closest("[transform]")&&!/^ax/.test(t._key)}),placed=[];
  T.forEach(function(t){t.removeAttribute("dy");var b=boxOf(t),i,hit;for(i=0;i<3;i++){hit=placed.find(function(q){return Math.min(b.x+b.w,q.x+q.w)-Math.max(b.x,q.x)>2&&Math.min(b.y+b.h,q.y+q.h)-Math.max(b.y,q.y)>3});if(!hit)break;b.y=b.y+b.h/2<hit.y+hit.h/2?hit.y-b.h:hit.y+hit.h}
   if(!hit&&i){t.setAttribute("dy",b.y-boxOf(t).y)}placed.push(b)});
  var o=v._vb||(v._vb=[v.viewBox.baseVal.x,v.viewBox.baseVal.y,v.viewBox.baseVal.width,v.viewBox.baseVal.height]),c=boxOf(v);if(!c.w)return;
  var f=v._fit||o,l=Math.min(f[0],c.x-4),t=Math.min(f[1],c.y-4),r=Math.max(f[0]+f[2],c.x+c.w+4),m=Math.max(f[1]+f[3],c.y+c.h+4);
  if(r-l<=o[2]*1.6&&m-t<=o[3]*2){v._fit=[l,t,r-l,m-t];v.setAttribute("viewBox",v._fit.map(function(n){return +n.toFixed(1)}).join(" "))}})}
function tree(root,kids,o){var b=o&&o.box||[40,30,560,220],P={},n=0,deep=0;
 (function walk(k,d){if(k==null){n+=.5;return}if(typeof k==="object")throw new Error("tree: root and children must be keys (strings or numbers), not objects");deep=Math.max(deep,d);var c=(kids(k)||[]).slice(),m=c.length;
  if(!c.some(function(q){return q!=null})){P[k]=[n++,d];return}
  c.slice(0,Math.ceil(m/2)).forEach(function(q){walk(q,d+1)});if(m===2)P[k]=[n++,d];c.slice(Math.ceil(m/2)).forEach(function(q){walk(q,d+1)});
  if(m!==2){var xs=c.filter(function(q){return q!=null}).map(function(q){return P[q][0]});P[k]=[(xs[0]+xs[xs.length-1])/2,d]}})(root,0);
 var ks=Object.keys(P),xs=ks.map(function(k){return P[k][0]}),lo=Math.min.apply(0,xs),hi=Math.max.apply(0,xs);
 ks.forEach(function(k){P[k]=[hi>lo?b[0]+(P[k][0]-lo)/(hi-lo)*b[2]:b[0]+b[2]/2,b[1]+P[k][1]*Math.min(70,b[3]/Math.max(1,deep))]});return P}
function layout(nodes,edges,o){o=o||{};var b=o.box||[50,50,540,220],n=nodes.length,P={},k=Math.sqrt(b[2]*b[3]/n),i,q;
 nodes.forEach(function(a,i){if(typeof a==="object")throw new Error("layout: nodes must be keys (strings or numbers), not objects");P[a]=[b[0]+b[2]*(n>1?i/(n-1):.5),b[1]+b[3]*(i%3===0?.5:i%3===1?.12:.88)]});
 for(q=0;q<300;q++){var F={},c=.08*k*(1-q/300);nodes.forEach(function(a){F[a]=[0,0]});
  nodes.forEach(function(a){nodes.forEach(function(z){if(a===z)return;var dx=P[a][0]-P[z][0],dy=P[a][1]-P[z][1],d=Math.max(1,Math.hypot(dx,dy));F[a][0]+=dx/d*k*k/d;F[a][1]+=dy/d*k*k/d})});
  edges.forEach(function(e){var a=e[0],z=e[1],dx=P[a][0]-P[z][0],dy=P[a][1]-P[z][1],d=Math.max(1,Math.hypot(dx,dy)),f=d/k;F[a][0]-=dx*f;F[a][1]-=dy*f;F[z][0]+=dx*f;F[z][1]+=dy*f});
  nodes.forEach(function(a){var d=Math.max(1,Math.hypot(F[a][0],F[a][1]));P[a]=[Math.max(b[0],Math.min(b[0]+b[2],P[a][0]+F[a][0]/d*Math.min(d,c))),Math.max(b[1],Math.min(b[1]+b[3],P[a][1]+F[a][1]/d*Math.min(d,c)))]})}
 var xs=nodes.map(function(a){return P[a][0]}),ys=nodes.map(function(a){return P[a][1]}),x0=Math.min.apply(0,xs),x1=Math.max.apply(0,xs),y0=Math.min.apply(0,ys),y1=Math.max.apply(0,ys);
 nodes.forEach(function(a){P[a]=[x1>x0?b[0]+(P[a][0]-x0)/(x1-x0)*b[2]:b[0]+b[2]/2,y1-y0>20?b[1]+(P[a][1]-y0)/(y1-y0)*b[3]:b[1]+b[3]/2]});return P}
function enter(){S.step=steps[S.stepIndex]&&steps[S.stepIndex].state;mirrored.forEach(function(k){delete S[k]});mirrored=[];var t=S.step;if(t&&typeof t==="object"&&!Array.isArray(t))Object.keys(t).forEach(function(k){if(!own(S,k)){S[k]=t[k];mirrored.push(k)}})}
function run(){queued=false;enter();adopt();labels();draws.forEach(drawOne);tidy()}
function set(p){if(p)Object.assign(S,p);if(!queued){queued=true;queueMicrotask(run)}}
function state(o){for(var k in o)if(!own(S,k)){S[k]=o[k];init[k]=o[k]}return S}
function render(fn){adopt();enter();var d={fn:fn,used:new Set()};draws.push(d);drawOne(d);tidy()}
function put(parent,key,tag,attrs,text){
 var p=$(parent);if(!p)throw new Error("put: no element "+parent);
 var pool=pools.get(p);if(!pool)pools.set(p,pool=new Map());
 var e=pool.get(key);
 if(!e||e.localName!==tag){if(e)e.remove();e=p.namespaceURI===NS&&p.localName!=="foreignObject"?D.createElementNS(NS,tag):D.createElement(tag);
  e._key=key;e._pool=pool;pool.set(key,e);var at=cur&&cur.at.get(p);if(at&&at.parentNode===p)at.after(e);else p.append(e)}
 attrs=attrs||{};(e._attrs||[]).forEach(function(n){if(!(n in attrs))e.removeAttribute(n)});e._attrs=Object.keys(attrs);
 for(var k in attrs){var v=attrs[k];if(v==null||v===false){e.removeAttribute(k);continue}if(typeof v==="number"&&!isFinite(v))throw new Error("put: "+key+"."+k+" is "+v);v=String(v);if(/^(d|points|transform)$/.test(k)&&/NaN|undefined|Infinity/.test(v))throw new Error("put: "+key+"."+k+" has "+/NaN|undefined|Infinity/.exec(v)[0]);if(e.getAttribute(k)!==v)e.setAttribute(k,v)}
 if(text!=null&&e.textContent!==String(text))e.textContent=text;
 if(cur){cur.used.add(e);cur.at.set(p,e)}return e}
function arrow(parent,key,a,b,color,label){var dx=b[0]-a[0],dy=b[1]-a[1],l=Math.hypot(dx,dy),ux=l?dx/l:0,uy=l?dy/l:0,h=Math.min(9,l*.6),bx=b[0]-ux*h,by=b[1]-uy*h;color=color||"var(--text)";
 put(parent,key,"path",{d:"M"+a[0]+" "+a[1]+"L"+bx+" "+by,stroke:color,"stroke-width":2.5,fill:"none"});
 put(parent,key+"h","path",{d:"M"+b[0]+" "+b[1]+"L"+(bx-uy*h*.5)+" "+(by+ux*h*.5)+"L"+(bx+uy*h*.5)+" "+(by-ux*h*.5)+"Z",fill:color,stroke:"none","class":key});
 if(label)put(parent,key+"t","text",{x:b[0]+ux*12,y:b[1]+uy*12+4,"text-anchor":ux>.4?"start":ux<-.4?"end":"middle",fill:color,style:"font-size:12px"},label)}
function values(list){var row=$("#kit-values");if(!row){row=D.createElement("div");row.id="kit-values";row.className="row";var v=D.querySelector("svg,canvas");if(v)v.after(row);else D.body.append(row)}
 list.forEach(function(q){if(!q)return;var e=put(row,q[0],"span",{});if(!e._n){e._n=[D.createElement("i"),D.createElement("span"),D.createElement("b")];e.append.apply(e,e._n)}
  var t=q[1]==null?"":String(q[1]);e._n[0].hidden=!q[2];e._n[0].style.background=q[2]||"";if(e._n[1].textContent!==q[0])e._n[1].textContent=q[0];if(e._n[2].textContent!==t)e._n[2].textContent=t})}
function table(parent,headers,rows,o){o=o||{};var t=put(parent,o.key||"kit-table","table",{"class":"kit-table"+(o.className?" "+o.className:"")});
 while(t.firstChild)t.firstChild.remove();
 if(o.caption!=null){var cap=D.createElement("caption");cap.textContent=String(o.caption);t.appendChild(cap)}
 var mk=function(cells,hdr){var tr=D.createElement("tr");(cells||[]).forEach(function(c,i){var el=D.createElement(hdr||o.rowHeaders&&i===0?"th":"td");if(hdr)el.scope="col";else if(o.rowHeaders&&i===0)el.scope="row";if(typeof c==="number")el.className="num";if(o.align&&o.align[i])el.style.textAlign=o.align[i];el.textContent=c==null?"":typeof c==="number"?fmt(c,o.decimals):String(c);tr.appendChild(el)});return tr};
 if(headers&&headers.length){var th=D.createElement("thead");th.appendChild(mk(headers,true));t.appendChild(th)}
 var tb=D.createElement("tbody");(rows||[]).forEach(function(r){tb.appendChild(mk(r,false))});t.appendChild(tb);return t}
function nice(a,b,n){var r=(b-a)/n,p=Math.pow(10,Math.floor(Math.log10(r))),m=r/p;return (m<1.5?1:m<3.5?2:m<7.5?5:10)*p}
function axes(parent,o){var g=$(parent),v=(g.ownerSVGElement||g).viewBox.baseVal,b=o.box||[v.x+44,v.y+14,v.width-60,v.height-50],x=o.x.slice(),y=o.y.slice();
 if(o.equal){var ux=(x[1]-x[0])/b[2],uy=(y[1]-y[0])/b[3];if(ux<uy){var bw=(x[1]-x[0])/uy;b=[b[0]+(b[2]-bw)/2,b[1],bw,b[3]]}else b=[b[0],b[1],b[2],(y[1]-y[0])/ux]}
 var X=function(t){return b[0]+(t-x[0])/(x[1]-x[0])*b[2]},Y=function(t){return b[1]+b[3]-(t-y[0])/(y[1]-y[0])*b[3]};
 var sx=o.xStep||nice(x[0],x[1],6),sy=o.yStep||nice(y[0],y[1],5),id="ax"+b[0]+","+b[1],t;
 for(t=Math.ceil(x[0]/sx)*sx;t<=x[1]+sx/1e6;t+=sx){put(g,id+"x"+fmt(t,6),"line",{x1:X(t),x2:X(t),y1:b[1],y2:b[1]+b[3],stroke:"var(--border)","stroke-width":.6});put(g,id+"X"+fmt(t,6),"text",{x:X(t),y:b[1]+b[3]+16,"text-anchor":"middle","class":"muted",style:"font-size:11px"},o.xFmt?o.xFmt(t):fmt(t))}
 for(t=Math.ceil(y[0]/sy)*sy;t<=y[1]+sy/1e6;t+=sy){put(g,id+"y"+fmt(t,6),"line",{x1:b[0],x2:b[0]+b[2],y1:Y(t),y2:Y(t),stroke:"var(--border)","stroke-width":.6});put(g,id+"Y"+fmt(t,6),"text",{x:b[0]-7,y:Y(t)+4,"text-anchor":"end","class":"muted",style:"font-size:11px"},o.yFmt?o.yFmt(t):fmt(t))}
 if(x[2])put(g,id+"xl","text",{x:b[0]+b[2],y:b[1]+b[3]-6,"text-anchor":"end","class":"muted",style:"font-size:12px"},x[2]);
 if(y[2])put(g,id+"yl","text",{x:b[0],y:b[1]-5,style:"font-size:12px"},y[2]);
 var pts=function(f,a,z){if(typeof f!=="function")return f;a=a==null?x[0]:a;z=z==null?x[1]:z;var r=[],i;for(i=0;i<=160;i++){t=a+(z-a)*i/160;r.push([t,f(t)])}return r};
 var at=function(p){return X(p[0]).toFixed(1)+" "+Y(p[1]).toFixed(1)};
 var line=function(f,a,z){if(z==null)a=z=null;var r=pts(f,a,z),out="",pen=null,i;for(i=1;i<r.length;i++){var p=r[i-1],q=r[i],t0=0,t1=1,dx=q[0]-p[0],dy=q[1]-p[1];
   if(![p[0],p[1],q[0],q[1]].every(isFinite)){pen=null;continue}
   [[-dx,p[0]-x[0]],[dx,x[1]-p[0]],[-dy,p[1]-y[0]],[dy,y[1]-p[1]]].forEach(function(c){if(c[0]===0){if(c[1]<0)t1=-1}else{var u=c[1]/c[0];if(c[0]<0)t0=Math.max(t0,u);else t1=Math.min(t1,u)}});
   if(t0>t1){pen=null;continue}var s=at([p[0]+dx*t0,p[1]+dy*t0]),e=at([p[0]+dx*t1,p[1]+dy*t1]);if(pen!==s)out+="M"+s;out+="L"+e;pen=e}return out};
 var area=function(p){p=p.filter(function(q){return isFinite(q[0])&&isFinite(q[1])});[[0,x[0],1],[0,x[1],-1],[1,y[0],1],[1,y[1],-1]].forEach(function(c){var r=[];p.forEach(function(q,i){var o=p[(i||p.length)-1],a=(o[c[0]]-c[1])*c[2],b=(q[c[0]]-c[1])*c[2];if(a>=0!==b>=0){var t=a/(a-b);r.push([o[0]+(q[0]-o[0])*t,o[1]+(q[1]-o[1])*t])}if(b>=0)r.push(q)});p=r});return p.length?"M"+p.map(at).join("L")+"Z":""};
 return{X:X,Y:Y,invX:function(q){return x[0]+(q-b[0])/b[2]*(x[1]-x[0])},invY:function(q){return y[0]+(b[1]+b[3]-q)/b[3]*(y[1]-y[0])},line:line,area:area,between:function(f,g,a,z){var F=typeof f==="function"?f:function(){return f},G=typeof g==="function"?g:function(){return g};return z<=a?"":area(pts(F,a,z).concat(pts(G,a,z).reverse()))}}}
function live(on){D.documentElement.classList.toggle("live",on);if(!on)tidy()}
function bind(name,fn){var l=null;handlers[name]=function(){if(l&&l.on)l.stop();else l=loop(fn)};bound[name]=function(){return!!(l&&l.on)}}
function loop(fn,f2){if(typeof fn==="string")return bind(fn,f2);var id,last,l={on:true,stop:function(){l.on=false;cancelAnimationFrame(id);var i=loops.indexOf(l);if(i>=0)loops.splice(i,1);if(!loops.length)live(false)}};loops.push(l);live(true);
 (function next(){id=requestAnimationFrame(function(t){var dt=last==null?0:Math.min((t-last)/1000,.05);last=t;if(fn(dt)===false){l.stop();set();return}set();next()})})();return l}
function every(sec,fn){var t=sec,i=0;return loop(function(dt){t+=dt;if(t<sec)return;t=0;return fn(i++)})}
function go(i){S.stepIndex=Math.max(0,Math.min(steps.length-1,i))}
function pause(){clearInterval(timer);timer=0}
function on(n,f){handlers[n]=f}
var builtin={prev:function(){pause();go(S.stepIndex-1)},next:function(){pause();go(S.stepIndex+1)},play:function(){if(timer)return pause();if(S.stepIndex>=steps.length-1)go(0);timer=setInterval(function(){go(S.stepIndex+1);if(S.stepIndex>=steps.length-1)pause();set()},1100)},reset:function(){pause();loops.slice().forEach(function(l){l.stop()});Object.assign(S,init)}};
D.addEventListener("click",function(e){var b=e.target.closest("button[name]");if(!b)return;var n=b.name,k=n==="play_pause"?"play":n,mine=b.closest("nav[data-steps]")||(steps.length&&!handlers[n]);if(builtin[k]&&(n==="reset"||mine))builtin[k]();if(handlers[n]&&!b.closest("nav[data-steps]"))handlers[n](S);else if(n==="reset"&&handlers[n])handlers[n](S);set()});
D.addEventListener("input",function(e){var i=e.target;if(!i.name)return;live(true);clearTimeout(i._t);i._t=setTimeout(function(){if(!loops.length)live(false)},200);S[i.name]=read(i);if(handlers[i.name])handlers[i.name](S);set()});
function css(t){D.head.appendChild(D.createElement("style")).textContent=t}
function click(sel,fn){css(sel+"{cursor:pointer}");D.addEventListener("click",function(e){var t=e.target.closest(sel);if(t){fn(t,S);set()}});D.addEventListener("keydown",function(e){var t=(e.key==="Enter"||e.key===" ")&&e.target.closest(sel);if(t&&t.localName!=="button"){e.preventDefault();fn(t,S);set()}})}
function drag(sel,fn){css(sel+"{cursor:grab;touch-action:none;pointer-events:all}");var held=null;
 var move=function(e){if(!held)return;var v=held.ownerSVGElement,p=v?new DOMPoint(e.clientX,e.clientY).matrixTransform(v.getScreenCTM().inverse()):{x:e.clientX,y:e.clientY};var q=[p.x,p.y];q.x=p.x;q.y=p.y;fn(q,held,S);set()};
 D.addEventListener("pointerdown",function(e){held=e.target.closest(sel);if(!held&&!e.target.closest("button,input,select,label")){var best=26;D.querySelectorAll(sel).forEach(function(q){var r=q.getBoundingClientRect(),d=Math.hypot(Math.max(r.left-e.clientX,0,e.clientX-r.right),Math.max(r.top-e.clientY,0,e.clientY-r.bottom));if(d<best){best=d;held=q}})}if(held){e.preventDefault();live(true);move(e)}});
 D.addEventListener("pointermove",move);["pointerup","pointercancel"].forEach(function(n){D.addEventListener(n,function(){if(held){held=null;if(!loops.length)live(false)}})})}
var tip;D.addEventListener("pointermove",function(e){var t=e.target.closest&&e.target.closest("[data-tip]");if(!t){if(tip)tip.hidden=true;return}
 if(!tip){tip=D.body.appendChild(D.createElement("div"));tip.id="kit-tip"}tip.hidden=false;tip.textContent=t.dataset.tip;
 tip.style.left=Math.max(0,Math.min(e.pageX+12,D.documentElement.clientWidth-tip.offsetWidth-4))+"px";tip.style.top=Math.max(0,e.pageY-tip.offsetHeight-8)+"px"});
if(steps.length){S.stepIndex=init.stepIndex=0;D.addEventListener("DOMContentLoaded",function(){if(!D.querySelector("nav[data-steps]")&&!D.querySelector("button[name=next]")){var h=D.body.appendChild(D.createElement("nav"));h.dataset.steps="";h._host=true}})}
D.addEventListener("DOMContentLoaded",adopt);
function plain(v){try{return JSON.parse(JSON.stringify(v))}catch(e){return null}}
W.addEventListener("message",function(e){if(e.source!==parent||!e.data)return;var m=e.data;
 if(m.type==="widget-append"&&typeof m.html==="string"){var r=D.createRange();r.selectNodeContents(D.body);var f=r.createContextualFragment(m.html);D.body.appendChild(f);var N=D.querySelectorAll("nav[data-steps]");if(N.length>1)N.forEach(function(q){if(q._host)q.remove()});adopt();set()}
 else if(m.type==="widget-lock"){if(m.value!==undefined){restored={v:m.value};restore()}lock()}
 else if(m.type==="widget-restore-answer"){if(m.value!==undefined&&!S.locked){restored={v:m.value};restore()}}
 else if(m.type==="widget-answer-request"&&lastAnswer&&!S.locked)parent.postMessage(lastAnswer,"*");
 else if(m.type==="widget-save"){if(busy()){parent.postMessage({type:"widget-busy"},"*");waitIdle()}else save()}
 else if(m.type==="widget-restore"&&m.state){Object.keys(m.state).forEach(function(k){if(own(S,k)&&typeof S[k]===typeof m.state[k])S[k]=m.state[k]});if(steps.length)go(S.stepIndex);set()}});
var touched=0,held=false,idle=0,acted=false;
D.addEventListener("pointerdown",function(e){held=true;touched=Date.now();if(e.isTrusted)acted=true},true);["pointerup","pointercancel"].forEach(function(n){D.addEventListener(n,function(){held=false;touched=Date.now()},true)});
["input","click","keydown"].forEach(function(n){D.addEventListener(n,function(e){touched=Date.now();if(e.isTrusted&&e.key!=="Tab")acted=true},true)});
function busy(){return held||loops.length>0||!!timer||Date.now()-touched<1200}
function waitIdle(){clearInterval(idle);var until=Date.now()+10000;idle=setInterval(function(){if(busy()&&Date.now()<until)return;clearInterval(idle);save()},100)}
var lastAnswer,restorer,restored;
function restore(){if(restorer&&restored){var v=restored.v;restored=null;acted=true;try{restorer(v)}catch(e){}}}
function onRestoreAnswer(fn){if(typeof fn==="function"){restorer=fn;restore()}}
function isJson(v,d){if(v===null||typeof v==="string"||typeof v==="boolean")return true;if(typeof v==="number")return isFinite(v);if(d>20||typeof v!=="object")return false;if(Array.isArray(v)){for(var i=0;i<v.length;i++)if(!(i in v)||!isJson(v[i],d+1))return false;return true}var p=Object.getPrototypeOf(v);return(p===Object.prototype||p===null)&&Object.keys(v).every(function(k){return isJson(v[k],d+1)})}
function clip(t){return t.length>${MAX_WIDGET_ANSWER_SUMMARY}?t.slice(0,${MAX_WIDGET_ANSWER_SUMMARY - 1})+"\u2026":t}
function answer(v,s){if(S.locked||!acted)return;if(!isJson(v,0)){console.warn("answer() needs plain JSON (no undefined, functions, sparse arrays or non-finite numbers); reporting not ready");v=null}lastAnswer={type:"widget-answer",value:v,summary:v===null||s==null?"":clip(String(s))};parent.postMessage(lastAnswer,"*")}
function lock(){S.locked=true;D.documentElement.classList.add("locked");D.body.inert=true;set()}
function save(){var o={};Object.keys(S).forEach(function(k){if(k!=="step"&&k!=="locked"&&mirrored.indexOf(k)<0&&typeof S[k]!=="function"&&typeof S[k]!=="object")o[k]=S[k]});parent.postMessage({type:"widget-state",state:plain(o)},"*")}
Object.assign(W,{S:S,$:$,fmt:fmt,set:set,state:state,render:render,put:put,arrow:arrow,values:values,table:table,layout:layout,tree:tree,every:every,axes:axes,loop:loop,on:on,click:click,drag:drag,answer:answer,onRestoreAnswer:onRestoreAnswer});
})();
`;

const escapeJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/** Everything before the builder's fragment. Ends inside an open body, so any
 *  prefix of the fragment appended to it is a valid partial document. */
export function widgetKitHead(spec: WidgetSpec): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${KIT_CSS}</style><script>var spec=${escapeJson(spec)};${KIT_JS}</script></head><body>`;
}

const DOCUMENT_TAIL = "\n</body></html>";
const BODY_OPEN = "</script></head><body>\n";

export function composeWidgetDocument(fragment: string, spec: WidgetSpec): string {
	return `${widgetKitHead(spec)}\n${fragment.trim()}${DOCUMENT_TAIL}`;
}

/** The builder's part of a composed document, or null for a document written
 *  without the kit (widgets stored by earlier versions). */
export function composedFragment(html: string): string | null {
	const start = html.indexOf(BODY_OPEN);
	return start < 0 || !html.endsWith(DOCUMENT_TAIL) ? null : html.slice(start + BODY_OPEN.length, -DOCUMENT_TAIL.length);
}

/** What `next` adds after `previous`, when a running document can simply
 *  grow into it; null when it has to be loaded afresh. */
export function widgetGrowth(previous: string, next: string): string | null {
	if (composedFragment(previous) === null || composedFragment(next) === null) return null;
	const base = previous.slice(0, -DOCUMENT_TAIL.length);
	return next.startsWith(base) ? next.slice(base.length, -DOCUMENT_TAIL.length) : null;
}

const FIRST_TAG = /<(?:style|svg|div|nav|section|main|figure|p|label|canvas|script)[\s>]/i;

/** Some models write the whole widget a second time in the same reply. The
 *  copy reuses the ids of the first, so it would stay blank below it: cut after
 *  the last script that closed before the fragment's first id comes back. */
function firstCopy(fragment: string): string {
	let firstId: string | undefined;
	let scriptEnd = -1;
	for (const match of fragment.matchAll(/<script\b[\s\S]*?(?:<\/script\s*>|$)|<[a-z][^<>]*?\sid\s*=\s*["']?([^"'\s>]+)/gi)) {
		const id = match[1];
		if (id === undefined) scriptEnd = match.index + match[0].length;
		else if (firstId === undefined) firstId = id;
		else if (id === firstId && scriptEnd >= 0) return fragment.slice(0, scriptEnd);
	}
	return fragment;
}

/** The fragment inside a streamed reply: drops the plan comment, a code fence
 *  or a lead-in before the first tag, and anything after the closing fence.
 *  Empty while the plan is still being written: it may mention tags. */
export function widgetFragment(reply: string): string {
	const comment = reply.indexOf("<!--");
	const tag = reply.search(FIRST_TAG);
	let body = reply;
	if (comment >= 0 && (tag < 0 || comment < tag)) {
		const end = reply.indexOf("-->", comment);
		if (end < 0) return "";
		body = reply.slice(end + "-->".length);
	}
	const start = body.search(FIRST_TAG);
	if (start < 0) return "";
	body = body.slice(start);
	const fence = body.search(/\n```\s*(?:\n|$)/);
	return firstCopy(fence < 0 ? body : body.slice(0, fence)).trimEnd();
}

/** The longest prefix of a partial fragment that ends at a closed script, or
 *  null before the first one closes. Each such prefix is a working widget. */
export function runnablePrefix(fragment: string): string | null {
	const end = fragment.toLowerCase().lastIndexOf("</script>");
	return end < 0 ? null : fragment.slice(0, end + "</script>".length);
}

/** Apply FIND/replace blocks. Null when a block does not match exactly once,
 *  so a bad edit is never half applied. */
export function applyWidgetEdits(fragment: string, reply: string): string | null {
	let next = fragment;
	let count = 0;
	for (const [, find = "", replacement = ""] of reply.matchAll(/<{7} FIND\r?\n([\s\S]*?)\r?\n={7}\r?\n([\s\S]*?)\r?\n?>{7} END/g)) {
		const at = next.indexOf(find);
		if (!find.trim() || at < 0 || next.indexOf(find, at + 1) >= 0) return null;
		next = next.slice(0, at) + replacement + next.slice(at + find.length);
		count++;
	}
	return count > 0 ? next : null;
}
