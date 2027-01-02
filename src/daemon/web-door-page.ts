import { createHash } from 'node:crypto';

/**
 * What a browser sees before it is let in (web-join.ts): the page a join link opens, the password
 * page of a browser that locked, and the ones that only say what to do. Each is one small document
 * with one script of its own (named by its hash in the policy), and nothing of yours in it.
 */

const STYLE = `:root{color-scheme:light dark;--bg:#f4f5f9;--card:#fff;--line:rgba(0,0,0,.14);--text:#1d1d1f;--dim:#5d5d63;--field:#fff;--accent:#0a66d8;--on:#fff;--bad:#c4352e}
@media (prefers-color-scheme:dark){:root{--bg:#1e1e21;--card:#2a2a2e;--line:rgba(255,255,255,.16);--text:#ececee;--dim:#a8a8ae;--field:#1e1e21;--accent:#2f74e0;--on:#fff;--bad:#ef7a72}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:max(20px,env(safe-area-inset-top)) 20px max(20px,env(safe-area-inset-bottom));background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,"Segoe UI",Roboto,sans-serif;-webkit-tap-highlight-color:transparent}
main{width:100%;max-width:23rem}
img{display:block;width:56px;height:56px;margin:0 0 14px -6px}
h1{margin:0 0 6px;font-size:22px;line-height:1.25;font-weight:650;letter-spacing:-.01em}
p{margin:0 0 10px;color:var(--dim);font-size:15px}
b{color:var(--text);font-weight:600}
code{padding:1px 6px;border-radius:5px;background:var(--card);border:1px solid var(--line);font:14px ui-monospace,Menlo,Consolas,monospace;color:var(--text)}
form{margin-top:18px}
[hidden]{display:none!important}
label{display:block;margin-bottom:6px;font-size:14px;font-weight:600}
.field{display:flex;align-items:stretch;border:1px solid var(--line);border-radius:10px;background:var(--field)}
.field:focus-within{border-color:var(--accent);outline:2px solid color-mix(in srgb,var(--accent) 35%,transparent)}
input{flex:1;min-width:0;height:48px;padding:0 0 0 14px;border:0;outline:0;background:none;color:inherit;font:inherit;font-size:16px}
button{font:inherit;cursor:pointer;touch-action:manipulation}
#eye{width:48px;padding:0;border:0;background:none;color:var(--dim);display:grid;place-items:center;border-radius:10px}
#eye:focus-visible,#go:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
#eye[aria-pressed=false] .off{display:none}
#say{min-height:22px;margin:8px 0 10px;font-size:14px;line-height:22px;color:var(--bad)}
#go{width:100%;height:48px;border:0;border-radius:10px;background:var(--accent);color:var(--on);font-weight:600}
#go:active{opacity:.85}
#go:disabled{opacity:.5;cursor:default}
#line{display:flex;align-items:center;gap:8px;margin:0 0 30px;padding:0;list-style:none;font-size:13px;font-weight:600;color:var(--dim)}
#line li{display:flex;align-items:center;gap:7px;white-space:nowrap}
#line li+li::before{content:"";width:14px;height:1.5px;border-radius:1px;background:var(--line)}
#line i{display:grid;place-items:center;width:20px;height:20px;border-radius:50%;border:1.5px solid var(--line);font-style:normal;font-size:11.5px;line-height:1}
#line svg{display:none}
#line [aria-current]{color:var(--text)}
#line [aria-current] i{border-color:var(--accent);color:var(--accent)}
#line .was{color:var(--dim)}
#line .was i{border-color:transparent;background:var(--accent);color:var(--on)}
#line .was span{display:none}
#line .was svg{display:block}
@media (max-width:359px){#line{gap:6px;font-size:12px}}
.more{display:block;width:100%;height:48px;margin-top:8px;border:0;border-radius:10px;background:none;color:var(--accent);font-weight:600}
#copy{width:100%;height:48px;margin-top:10px;border:0;border-radius:10px;background:var(--accent);color:var(--on);font-weight:600}
#dots{display:flex;gap:7px;margin-top:6px}
#dots b{width:8px;height:8px;border-radius:50%;background:var(--accent);opacity:.25;animation:lit 1.2s ease-in-out infinite}
#dots b:nth-child(2){animation-delay:.16s}#dots b:nth-child(3){animation-delay:.32s}
@keyframes lit{40%{opacity:1}}
@media (prefers-reduced-motion:reduce){#dots b{animation:none;opacity:.6}}`;

/**
 * join: trade the link's secret (in the fragment, wiped first) for a session. unlock: give the password again. What
 * Companion last showed here, and the page the installed app keeps (sw.js), don't stay behind a locked door. ask: this
 * browser isn't let in (any more), so nothing of Beluga's stays in it. hand: an app's first start from an iPhone's Home
 * Screen (web-handover.ts).
 */
const SCRIPT = `(function(){var d=document,mode=d.body.dataset.mode;try{if(mode==='ask'){localStorage.clear();sessionStorage.clear()}else localStorage.removeItem('beluga-companion:views');if(window.caches)caches.keys().then(function(ks){ks.forEach(function(k){if(k==='beluga-keep'||(mode==='ask'&&k.indexOf('beluga-')===0))caches.delete(k)})})}catch(e){}if(mode==='ask')return;
var $=function(i){return d.getElementById(i)},join=mode==='join',s='';
if(join){s=location.hash.slice(1);history.replaceState(null,'','/join')}
if(mode==='hand'){var t=new URLSearchParams(location.search).get('hand');history.replaceState(null,'','/');if(!(navigator.standalone===true||matchMedia('(display-mode: standalone)').matches))return location.replace('/');
return void fetch('/home',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({token:t})}).then(function(r){location.replace('/')}).catch(function(){d.getElementById('title').textContent='Beluga didn\\u2019t answer';d.getElementById('text').textContent='Check this phone\\u2019s connection, then open Beluga again.';d.getElementById('dots').hidden=true})}
var ua=navigator.userAgent,phone=/iPhone|iPad|Android/.test(ua),inside=(/iPhone|iPad/.test(ua)&&!/Safari\\//.test(ua))||/; wv\\)|FBA[NV]|Instagram|Line\\/|Snapchat|TikTok|musical_ly/.test(ua);
function at(n){if(!phone||!join)return;var l=$('line');l.hidden=false;[].forEach.call(l.children,function(li,i){li.className=i<n?'was':'';if(i===n)li.setAttribute('aria-current','step');else li.removeAttribute('aria-current')})}
var title=$('title'),text=$('text'),form=$('form'),pw=$('pw'),say=$('say'),go=$('go'),eye=$('eye'),tick,busy=false,tries=0;
function post(body){return fetch(join?'/join':'/unlock',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(function(r){return r.json().then(function(b){b.ok=r.ok;return b})})}
function enter(){if(join){try{if(phone)sessionStorage.setItem('beluga.connect','1')}catch(e){}at(2);location.replace('/')}else location.reload()}
function fail(m){clearInterval(tick);form.hidden=true;if(join)$('line').hidden=true;$('dots').hidden=true;title.textContent='This link doesn\\u2019t work';text.textContent=m}
function ask(){at(1);$('dots').hidden=true;title.textContent='Type your password';text.textContent='The one you chose for Beluga on your computer.';form.hidden=false;pw.focus()}
function wait(sec){clearInterval(tick);var end=Date.now()+sec*1000;go.disabled=true;(function show(){var left=Math.ceil((end-Date.now())/1000);if(left<=0){clearInterval(tick);tick=0;go.disabled=false;say.textContent='';return}
say.textContent='Too many wrong passwords. Try again in '+(left>90?Math.ceil(left/60)+' minutes':left+' seconds')+'.';if(!tick)tick=setInterval(show,1000)})()}
eye.addEventListener('click',function(){var on=pw.type==='password';pw.type=on?'text':'password';eye.setAttribute('aria-pressed',String(on));pw.focus()});
form.addEventListener('submit',function(e){e.preventDefault();if(busy||go.disabled||!pw.value)return;busy=true;go.disabled=true;go.textContent='Checking\\u2026';say.textContent='';
post(join?{secret:s,password:pw.value}:{password:pw.value}).then(function(b){if(b.ok||b.signedOut)return enter();busy=false;go.disabled=false;go.textContent='Open Beluga';
if(join&&!b.password)return fail(b.error||'Ask for a new link.');pw.value='';if(b.wait){tick=0;wait(b.wait)}else{say.textContent=b.error||'That didn\\u2019t work.';pw.focus()}})
.catch(function(){busy=false;go.disabled=false;go.textContent='Open Beluga';say.textContent='Beluga didn\\u2019t answer. Check your connection and try again.'})});
function open(){at(0);title.textContent='Opening Beluga\\u2026';if(!tries)text.textContent='';$('elsewhere').hidden=true;$('dots').hidden=false;post({secret:s}).then(function(b){if(b.ok)return enter();if(b.password)return ask();fail(s?b.error||'Ask for a new link.':'It has no secret in it. Open the whole link again, or ask for a new one.')})
.catch(function(){if(++tries<6){text.textContent='Your computer didn\\u2019t answer yet. Trying again\\u2026';return void setTimeout(open,1500)}fail('Your computer didn\\u2019t answer. Check that it is on and awake, then open the link again.')})}
if(join){if(inside&&s){var box=$('elsewhere'),copy=$('copy'),where=/Android/.test(ua)?'Chrome':'Safari';$('dots').hidden=true;title.textContent='Open this in '+where;text.textContent='This page is inside another app, and Beluga can\\u2019t go to your Home Screen from here. Copy the link and paste it in '+where+'. It works for a few more minutes.';box.hidden=false;
copy.addEventListener('click',function(){var link=location.origin+'/join#'+s;(navigator.clipboard?navigator.clipboard.writeText(link):Promise.reject()).then(function(){copy.textContent='Copied'},function(){text.textContent=link})});$('here').addEventListener('click',open)}else open()}
else{pw.focus();var w=Number(d.body.dataset.wait);if(w>0)wait(w)}})();`;

const SCRIPT_HASH = createHash('sha256').update(SCRIPT).digest('base64');
/** Only that script, only to this origin, framed by nobody. */
export const PAGE_CSP = `default-src 'none'; script-src 'sha256-${SCRIPT_HASH}'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const EYE = `<button id="eye" type="button" aria-pressed="false" aria-label="Show the password"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="off" d="M4 4l16 16"/></svg></button>`;
/** The name field is for password managers: they keep a password under a name. */
const form = (hidden: boolean): string => `<form id="form"${hidden ? ' hidden' : ''}><input type="text" name="username" autocomplete="username" value="Beluga" hidden><label for="pw">Password</label><div class="field"><input id="pw" name="password" type="password" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" maxlength="200" required aria-describedby="say">${EYE}</div><div id="say" role="alert"></div><button id="go" type="submit">Open Beluga</button></form>`;

function page(opts: { title: string; text: string; before?: string; body?: string; mode?: 'join' | 'unlock' | 'ask' | 'hand'; waitSeconds?: number }): string {
  const data = opts.mode ? ` data-mode="${opts.mode}"${opts.waitSeconds ? ` data-wait="${Math.ceil(opts.waitSeconds)}"` : ''}` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="#f4f5f9" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#1e1e21" media="(prefers-color-scheme: dark)"><meta name="robots" content="noindex"><title>Beluga</title><link rel="icon" href="/icons/favicon-32.png"><link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials"><style>${STYLE}</style></head>
<body${data}><main>${opts.before ?? ''}<img src="/icons/icon-192.png" alt="" width="56" height="56"><h1 id="title">${opts.title}</h1><p id="text">${opts.text}</p>${opts.body ?? ''}</main>${opts.mode ? `<script>${SCRIPT}</script>` : ''}</body></html>`;
}

/** Shown to a browser that has nothing: how to get a link. It never says whether a password is set. */
export const ASK_PAGE = page({
  title: 'Ask for a link to open Beluga',
  text: 'This browser isn’t let in yet. On the computer Beluga runs on, open <b>Settings › Advanced › Web access</b> (or run <code>beluga web</code>) and open the link it gives you here. A link works once, for 10 minutes.',
  mode: 'ask',
});

const TICK = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const DOTS = '<div id="dots" aria-hidden="true"><b></b><b></b><b></b></div>';
/** On a phone: the three steps there are, and where you are. */
const LINE = `<ol id="line" hidden aria-label="Connecting this phone">${['Open', 'Password', 'Home Screen'].map((w, i) => `<li><i><span>${i + 1}</span>${TICK}</i>${w}</li>`).join('')}</ol>`;
const ELSEWHERE = '<div id="elsewhere" hidden><button id="copy" type="button">Copy Link</button><button id="here" class="more" type="button">Continue Here Anyway</button></div>';

export const JOIN_PAGE = page({ title: 'Opening Beluga…', text: '', before: LINE, body: `${DOTS}${ELSEWHERE}${form(true)}`, mode: 'join' });

/** An app's first start from an iPhone's Home Screen: signed in over from the browser it was added in. */
export const HAND_PAGE = page({ title: 'Opening Beluga…', text: '', body: DOTS, mode: 'hand' });

export const unlockPage = (waitMs: number): string => page({ title: 'Enter your password', text: 'Beluga locked itself in this browser. It asks again after a while away, and once a week.', body: form(false), mode: 'unlock', waitSeconds: waitMs / 1000 });

/** The public address while no password is set: closed for everyone. */
export const CLOSED_PAGE = page({
  title: 'This link needs a password first',
  text: 'On the computer Beluga runs on, open <b>Settings › Advanced › Web access</b> and set a password (or run <code>beluga web password</code>). Then load this page again.',
});
