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
#go:disabled{opacity:.5;cursor:default}`;

/**
 * join: trade the link's secret (in the fragment, wiped first) for a session. unlock: give the password again. What
 * Companion last showed here, and the page the installed app keeps (sw.js), don't stay behind a locked door. ask: this
 * browser isn't let in (any more), so nothing of Beluga's stays in it.
 */
const SCRIPT = `(function(){var d=document,mode=d.body.dataset.mode;try{if(mode==='ask'){localStorage.clear();sessionStorage.clear()}else localStorage.removeItem('beluga-companion:views');if(window.caches)caches.keys().then(function(ks){ks.forEach(function(k){if(k==='beluga-keep'||(mode==='ask'&&k.indexOf('beluga-')===0))caches.delete(k)})})}catch(e){}if(mode==='ask')return;var $=function(i){return d.getElementById(i)},join=mode==='join',s='';
if(join){s=location.hash.slice(1);history.replaceState(null,'','/join')}
var title=$('title'),text=$('text'),form=$('form'),pw=$('pw'),say=$('say'),go=$('go'),eye=$('eye'),tick,busy=false;
function post(body){return fetch(join?'/join':'/unlock',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(function(r){return r.json().then(function(b){b.ok=r.ok;return b})})}
function enter(){if(join)location.replace('/');else location.reload()}
function fail(m){clearInterval(tick);form.hidden=true;title.textContent='This link doesn\\u2019t work';text.textContent=m}
function ask(){title.textContent='Enter your password';text.textContent='The one set for browsers on the computer Beluga runs on.';form.hidden=false;pw.focus()}
function wait(sec){clearInterval(tick);var end=Date.now()+sec*1000;go.disabled=true;(function show(){var left=Math.ceil((end-Date.now())/1000);if(left<=0){clearInterval(tick);tick=0;go.disabled=false;say.textContent='';return}
say.textContent='Too many wrong passwords. Try again in '+(left>90?Math.ceil(left/60)+' minutes':left+' seconds')+'.';if(!tick)tick=setInterval(show,1000)})()}
eye.addEventListener('click',function(){var on=pw.type==='password';pw.type=on?'text':'password';eye.setAttribute('aria-pressed',String(on));pw.focus()});
form.addEventListener('submit',function(e){e.preventDefault();if(busy||go.disabled||!pw.value)return;busy=true;go.disabled=true;go.textContent='Checking\\u2026';say.textContent='';
post(join?{secret:s,password:pw.value}:{password:pw.value}).then(function(b){if(b.ok||b.signedOut)return enter();busy=false;go.disabled=false;go.textContent='Open Beluga';
if(join&&!b.password)return fail(b.error||'Ask for a new link.');pw.value='';if(b.wait){tick=0;wait(b.wait)}else{say.textContent=b.error||'That didn\\u2019t work.';pw.focus()}})
.catch(function(){busy=false;go.disabled=false;go.textContent='Open Beluga';say.textContent='Beluga didn\\u2019t answer. Check your connection and try again.'})});
if(join){post({secret:s}).then(function(b){if(b.ok)return enter();if(b.password)return ask();fail(s?b.error||'Ask for a new link.':'It has no secret in it. Open the whole link again, or ask for a new one.')})
.catch(function(){fail('Beluga didn\\u2019t answer. Check that it is running, then open the link again.')})}
else{pw.focus();var w=Number(d.body.dataset.wait);if(w>0)wait(w)}})();`;

const SCRIPT_HASH = createHash('sha256').update(SCRIPT).digest('base64');
/** Only that script, only to this origin, framed by nobody. */
export const PAGE_CSP = `default-src 'none'; script-src 'sha256-${SCRIPT_HASH}'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const EYE = `<button id="eye" type="button" aria-pressed="false" aria-label="Show the password"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="off" d="M4 4l16 16"/></svg></button>`;
/** The name field is for password managers: they keep a password under a name. */
const form = (hidden: boolean): string => `<form id="form"${hidden ? ' hidden' : ''}><input type="text" name="username" autocomplete="username" value="Beluga" hidden><label for="pw">Password</label><div class="field"><input id="pw" name="password" type="password" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" maxlength="200" required aria-describedby="say">${EYE}</div><div id="say" role="alert"></div><button id="go" type="submit">Open Beluga</button></form>`;

function page(opts: { title: string; text: string; body?: string; mode?: 'join' | 'unlock' | 'ask'; waitSeconds?: number }): string {
  const data = opts.mode ? ` data-mode="${opts.mode}"${opts.waitSeconds ? ` data-wait="${Math.ceil(opts.waitSeconds)}"` : ''}` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="#f4f5f9" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#1e1e21" media="(prefers-color-scheme: dark)"><meta name="robots" content="noindex"><title>Beluga</title><link rel="icon" href="/icons/favicon-32.png"><link rel="manifest" href="/manifest.webmanifest"><style>${STYLE}</style></head>
<body${data}><main><img src="/icons/icon-192.png" alt="" width="56" height="56"><h1 id="title">${opts.title}</h1><p id="text">${opts.text}</p>${opts.body ?? ''}</main>${opts.mode ? `<script>${SCRIPT}</script>` : ''}</body></html>`;
}

/** Shown to a browser that has nothing: how to get a link. It never says whether a password is set. */
export const ASK_PAGE = page({
  title: 'Ask for a link to open Beluga',
  text: 'This browser isn’t let in yet. On the computer Beluga runs on, open <b>Settings › Advanced › Web access</b> (or run <code>beluga web</code>) and open the link it gives you here. A link works once, for 10 minutes.',
  mode: 'ask',
});

export const JOIN_PAGE = page({ title: 'Checking the link…', text: '', body: form(true), mode: 'join' });

export const unlockPage = (waitMs: number): string => page({ title: 'Enter your password', text: 'Beluga locked itself in this browser. It asks again after a while away, and once a week.', body: form(false), mode: 'unlock', waitSeconds: waitMs / 1000 });

/** The public address while no password is set: closed for everyone. */
export const CLOSED_PAGE = page({
  title: 'This link needs a password first',
  text: 'On the computer Beluga runs on, open <b>Settings › Advanced › Web access</b> and set a password (or run <code>beluga web password</code>). Then load this page again.',
});
