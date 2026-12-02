'use strict';
// Servidor da landing NETX: site estático + painel admin para enviar o APK.
// Sem dependências. Variáveis de ambiente:
//   PORT            porta (padrão 3000)
//   ADMIN_PASSWORD  senha do painel /admin (sem ela o painel fica desativado)
//   STORAGE_DIR     onde guardar o APK (padrão: /data se existir, senão ./uploads)
//   MAX_APK_MB      tamanho máximo do upload (padrão 500)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const PASSWORD = process.env.ADMIN_PASSWORD || '';
const MAX_BYTES = (Number(process.env.MAX_APK_MB) || 500) * 1024 * 1024;
const STORAGE = process.env.STORAGE_DIR || (fs.existsSync('/data') ? '/data' : path.join(ROOT, 'uploads'));
const APK = path.join(STORAGE, 'app.apk');
const SETTINGS_FILE = path.join(STORAGE, 'settings.json');
const PUSHCUT_URL = process.env.PUSHCUT_URL || ''; // notificação enviada quando alguém clica em BAIXAR APLICATIVO
fs.mkdirSync(STORAGE, { recursive: true });

// Chave da sessão derivada da senha: trocar a senha encerra todas as sessões.
const SECRET = crypto.createHash('sha256').update('netx-session:' + PASSWORD).digest();
const SESSION_MS = 12 * 60 * 60 * 1000;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
};
const PUBLIC_DIRS = ['css', 'js', 'images'];


// ---- Pixels (Facebook Ads / TikTok Ads) configurados no painel ----
const DEFAULTS = { fbPixelId: '', fbCode: '', fbEvent: 'Lead', ttPixelId: '', ttCode: '', ttEvent: 'Download' };
let settings = Object.assign({}, DEFAULTS);
try { settings = Object.assign({}, DEFAULTS, JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))); } catch { /* sem configuração ainda */ }
const RE_FB_ID = /^\d{5,20}$/, RE_TT_ID = /^[A-Za-z0-9]{8,30}$/, RE_EVENT = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const FB_BASE = id => `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${id}');fbq('track','PageView');</script>`;
const TT_BASE = id => `<script>!function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie","holdConsent","revokeConsent","grantConsent"],ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.instance=function(t){for(var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)ttq.setAndDefer(e,ttq.methods[n]);return e},ttq.load=function(e,n){var r="https://analytics.tiktok.com/i18n/pixel/events.js",o=n&&n.partner;ttq._i=ttq._i||{},ttq._i[e]=[],ttq._i[e]._u=r,ttq._t=ttq._t||{},ttq._t[e]=+new Date,ttq._o=ttq._o||{},ttq._o[e]=n||{};var a=document.createElement("script");a.type="text/javascript",a.async=!0,a.src=r+"?sdkid="+e+"&lib="+t;var s=document.getElementsByTagName("script")[0];s.parentNode.insertBefore(a,s)};ttq.load('${id}');ttq.page();}(window,document,'ttq');</script>`;
function pixelHtml() {
  const c = settings, out = [];
  if (c.fbCode.trim()) out.push(c.fbCode); else if (RE_FB_ID.test(c.fbPixelId)) out.push(FB_BASE(c.fbPixelId));
  if (c.ttCode.trim()) out.push(c.ttCode); else if (RE_TT_ID.test(c.ttPixelId)) out.push(TT_BASE(c.ttPixelId));
  const fbEv = RE_EVENT.test(c.fbEvent) ? c.fbEvent : DEFAULTS.fbEvent;
  const ttEv = RE_EVENT.test(c.ttEvent) ? c.ttEvent : DEFAULTS.ttEvent;
  // Dispara o evento quando alguém clica em BAIXAR APLICATIVO.
  out.push(`<script>document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('[data-download]');if(!a)return;try{navigator.sendBeacon('/api/download-click')}catch(_){}try{if(window.fbq)fbq('track','${fbEv}')}catch(_){}try{if(window.ttq)ttq.track('${ttEv}')}catch(_){}},true);</script>`);
  return out.join('\n');
}
function serveHtml(req, res, file) {
  fs.readFile(file, 'utf8', (err, html) => {
    if (err) return send(res, 404, 'Não encontrado');
    const body = html.replace('<!--NETX_PIXELS-->', () => pixelHtml());
    const buf = Buffer.from(body);
    res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Content-Length': buf.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}
async function handleSettings(req, res) {
  const plain = { 'Content-Type': 'text/plain; charset=utf-8' };
  if (!validSession(req)) return send(res, 401, 'Sessão expirada. Entre de novo.', plain);
  if (req.headers['x-requested-with'] !== 'netx-admin') return send(res, 400, 'Requisição inválida.', plain);
  let d;
  try { d = JSON.parse(await readBody(req, 60000)); } catch { return send(res, 400, 'Dados inválidos ou grandes demais.', plain); }
  const t = k => (typeof d[k] === 'string' ? d[k].trim() : '');
  const next = { fbPixelId: t('fbPixelId'), fbCode: t('fbCode'), fbEvent: t('fbEvent') || DEFAULTS.fbEvent, ttPixelId: t('ttPixelId'), ttCode: t('ttCode'), ttEvent: t('ttEvent') || DEFAULTS.ttEvent };
  if (next.fbPixelId && !RE_FB_ID.test(next.fbPixelId)) return send(res, 400, 'ID do pixel do Facebook inválido: use só números.', plain);
  if (next.ttPixelId && !RE_TT_ID.test(next.ttPixelId)) return send(res, 400, 'ID do pixel do TikTok inválido: use letras e números, sem espaços.', plain);
  if (!RE_EVENT.test(next.fbEvent) || !RE_EVENT.test(next.ttEvent)) return send(res, 400, 'Nome de evento inválido: use letras, números e _.', plain);
  if (next.fbCode.length > 20000 || next.ttCode.length > 20000) return send(res, 400, 'Código grande demais.', plain);
  const tmp = SETTINGS_FILE + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(next, null, 2)); fs.renameSync(tmp, SETTINGS_FILE); } catch { return send(res, 500, 'Não consegui salvar no servidor.', plain); }
  settings = next;
  send(res, 200, 'ok', plain);
}

// ---- Aviso no celular (Pushcut) a cada clique em BAIXAR APLICATIVO ----
// O disparo sai do servidor para a chave do Pushcut não ficar exposta no site.
const clickLog = new Map(); // ip -> último disparo
let globalWindow = [];
function handleDownloadClick(req, res) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return send(res, 403, '');
  res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end();
  if (!PUSHCUT_URL) return;
  const ip = clientIp(req), now = Date.now();
  if (now - (clickLog.get(ip) || 0) < 10000) return; // 1 aviso por visitante a cada 10 s
  globalWindow = globalWindow.filter(t => now - t < 60000);
  if (globalWindow.length >= 30) return; // teto de 30 avisos por minuto
  clickLog.set(ip, now); globalWindow.push(now);
  if (clickLog.size > 5000) for (const [k, t] of clickLog) if (now - t > 60000) clickLog.delete(k);
  fetch(PUSHCUT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(8000) })
    .then(r => { if (!r.ok) console.error('Pushcut respondeu', r.status); })
    .catch(e => console.error('Pushcut falhou:', e.message));
}

const safeEqual = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
const sign = value => crypto.createHmac('sha256', SECRET).update(value).digest('base64url');
function makeSession() {
  const exp = String(Date.now() + SESSION_MS);
  return exp + '.' + sign(exp);
}
function validSession(req) {
  if (!PASSWORD) return false;
  const match = /(?:^|;\s*)netx_admin=([^;]+)/.exec(req.headers.cookie || '');
  if (!match) return false;
  const [exp, sig] = match[1].split('.');
  if (!exp || !sig || !safeEqual(sig, sign(exp))) return false;
  return Number(exp) > Date.now();
}
const isHttps = req => (req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https';
const cookie = (req, value, maxAge) =>
  `netx_admin=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;

// Limite simples de tentativas de login por IP.
const attempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter(t => now - t < 15 * 60 * 1000);
  attempts.set(ip, list);
  return list.length >= 8;
}
const clientIp = req => (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }, headers));
  res.end(body);
};
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtSize = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

function apkInfo() {
  try { const st = fs.statSync(APK); return st.isFile() ? st : null; } catch { return null; }
}

const page = (title, body) => `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${esc(title)}</title><link rel="icon" href="/images/netx-icon.svg" type="image/svg+xml"><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1rem;background:#090909;color:#F5F5F5;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:100%;max-width:36rem;background:#18181b;border:1px solid #C9A45C;border-radius:16px;padding:1.5rem}
img.logo{height:44px;margin-bottom:1rem}h1{font-size:1.3rem;margin:0 0 1rem}p{color:#aaaab1;margin:.4rem 0}
label{display:block;margin:1rem 0 .4rem;font-weight:600}input[type=password],input[type=file],input[type=text],textarea{width:100%;padding:.7rem;background:#090909;color:#F5F5F5;border:1px solid #2a2a2e;border-radius:10px}
button,.btn{display:inline-flex;align-items:center;justify-content:center;margin-top:1rem;padding:.8rem 1.2rem;background:#C9A45C;color:#090909;border:0;border-radius:999px;font-weight:800;font-size:1rem;cursor:pointer;text-decoration:none}
button[disabled]{opacity:.6;cursor:wait}.btn.ghost{background:transparent;color:#C9A45C;border:1px solid #C9A45C}
.box{background:#090909;border:1px solid #2a2a2e;border-radius:12px;padding:1rem;margin:1rem 0}.box b{color:#E7C879}
.err{color:#ff7379}.ok{color:#E7C879}progress{width:100%;height:12px;margin-top:1rem;accent-color:#C9A45C}
textarea{font:13px/1.4 ui-monospace,Menlo,Consolas,monospace;min-height:7rem;resize:vertical}h2{font-size:1.1rem;margin:1.6rem 0 .2rem;color:#E7C879}hr{border:0;border-top:1px solid #2a2a2e;margin:1.4rem 0}small{color:#aaaab1;display:block;margin-top:.3rem}
.row{display:flex;gap:.6rem;flex-wrap:wrap}form.inline{display:inline}
</style></head><body><main><img class="logo" src="/images/netx-logo.svg" alt="NETX">${body}</main></body></html>`;

function loginPage(msg) {
  return page('NETX · Admin', `<h1>Painel admin</h1>${PASSWORD ? '' : '<p class="err">Painel desativado: defina a variável ADMIN_PASSWORD no servidor.</p>'}
<form method="post" action="/admin/login"><label for="p">Senha</label><input id="p" name="password" type="password" autocomplete="current-password" required autofocus>
${msg ? `<p class="err">${esc(msg)}</p>` : ''}<button type="submit"${PASSWORD ? '' : ' disabled'}>Entrar</button></form>`);
}

function adminPage(msg) {
  const PIXELFORM = `<hr><h2>Pixels de anúncios</h2><p>Disparados quando alguém clica em <b>BAIXAR APLICATIVO</b>. O pixel também registra a visita em todas as páginas.</p>
<form id="px">
<label for="fbPixelId">Facebook Ads · ID do pixel</label><input id="fbPixelId" type="text" inputmode="numeric" autocomplete="off" value="${esc(settings.fbPixelId)}" placeholder="Ex.: 123456789012345">
<label for="fbEvent">Facebook · evento no botão</label><input id="fbEvent" type="text" autocomplete="off" value="${esc(settings.fbEvent)}"><small>Padrão: Lead. Outros: Contact, CompleteRegistration, Purchase…</small>
<label for="fbCode">Facebook · código manual (opcional)</label><textarea id="fbCode" spellcheck="false" placeholder="Cole aqui o código completo do pixel, com as tags script">${esc(settings.fbCode)}</textarea><small>Se preencher, o código manual substitui o ID.</small>
<label for="ttPixelId">TikTok Ads · ID do pixel</label><input id="ttPixelId" type="text" autocomplete="off" value="${esc(settings.ttPixelId)}" placeholder="Ex.: D1ABCDEFGHIJKLMNOP">
<label for="ttEvent">TikTok · evento no botão</label><input id="ttEvent" type="text" autocomplete="off" value="${esc(settings.ttEvent)}"><small>Padrão: Download. Outros: ClickButton, CompleteRegistration…</small>
<label for="ttCode">TikTok · código manual (opcional)</label><textarea id="ttCode" spellcheck="false" placeholder="Cole aqui o código completo do pixel, com as tags script">${esc(settings.ttCode)}</textarea><small>Se preencher, o código manual substitui o ID.</small>
<p id="pxStatus" role="status"></p><div class="row"><button id="pxSave" type="submit">Salvar pixels</button></div></form>`;
  const st = apkInfo();
  const current = st
    ? `<div class="box">Aplicativo atual: <b>${fmtSize(st.size)}</b><p>Enviado em ${esc(st.mtime.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }))}</p><p><a href="/app.apk" download>Testar download</a></p></div>`
    : '<div class="box">Nenhum aplicativo enviado ainda. O botão do site mostra “indisponível” até você enviar um APK.</div>';
  return page('NETX · Admin', `<h1>Aplicativo (APK)</h1>${msg ? `<p class="ok">${esc(msg)}</p>` : ''}${current}
<form id="f"><label for="file">Enviar novo APK</label><input id="file" type="file" accept=".apk,application/vnd.android.package-archive" required>
<p>Substitui o arquivo atual. Máximo ${Math.round(MAX_BYTES / 1048576)} MB.</p><progress id="bar" value="0" max="100" hidden></progress>
<p id="status" role="status"></p><div class="row"><button id="send" type="submit">Enviar APK</button></div></form>
${PIXELFORM}<hr><form class="inline" method="post" action="/admin/logout"><button class="btn ghost" type="submit">Sair</button></form>
<script>
const f=document.getElementById('f'),bar=document.getElementById('bar'),st=document.getElementById('status'),btn=document.getElementById('send');
f.addEventListener('submit',e=>{e.preventDefault();const file=document.getElementById('file').files[0];if(!file)return;
if(!/\\.apk$/i.test(file.name)){st.className='err';st.textContent='Escolha um arquivo .apk';return}
const x=new XMLHttpRequest();x.open('POST','/admin/upload');x.setRequestHeader('X-Requested-With','netx-admin');x.setRequestHeader('X-File-Name',encodeURIComponent(file.name));
btn.disabled=true;bar.hidden=false;st.className='';st.textContent='Enviando…';
x.upload.onprogress=ev=>{if(ev.lengthComputable){bar.value=ev.loaded*100/ev.total;st.textContent='Enviando… '+Math.round(bar.value)+'%'}};
x.onload=()=>{if(x.status===200){location.href='/admin?ok=1'}else{btn.disabled=false;st.className='err';st.textContent=x.responseText||('Erro '+x.status)}};
x.onerror=()=>{btn.disabled=false;st.className='err';st.textContent='Falha de conexão. Tente de novo.'};x.send(file)});
const px=document.getElementById('px'),pxs=document.getElementById('pxStatus'),pxb=document.getElementById('pxSave');
px.addEventListener('submit',e=>{e.preventDefault();const g=id=>document.getElementById(id).value;
const body=JSON.stringify({fbPixelId:g('fbPixelId'),fbEvent:g('fbEvent'),fbCode:g('fbCode'),ttPixelId:g('ttPixelId'),ttEvent:g('ttEvent'),ttCode:g('ttCode')});
pxb.disabled=true;pxs.className='';pxs.textContent='Salvando…';
fetch('/admin/settings',{method:'POST',headers:{'X-Requested-With':'netx-admin','Content-Type':'application/json'},body}).then(r=>r.text().then(t=>{pxb.disabled=false;
if(r.ok){pxs.className='ok';pxs.textContent='Pixels salvos. Já valem no site.'}else{pxs.className='err';pxs.textContent=t||('Erro '+r.status)}})).catch(()=>{pxb.disabled=false;pxs.className='err';pxs.textContent='Falha de conexão.'})});

</script>`);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

function handleUpload(req, res) {
  if (!validSession(req)) return send(res, 401, 'Sessão expirada. Entre de novo.', { 'Content-Type': 'text/plain; charset=utf-8' });
  const plain = { 'Content-Type': 'text/plain; charset=utf-8' };
  if (req.headers['x-requested-with'] !== 'netx-admin') return send(res, 400, 'Requisição inválida.', plain);
  let name = '';
  try { name = decodeURIComponent(req.headers['x-file-name'] || ''); } catch { /* ignora */ }
  if (!/\.apk$/i.test(name)) return send(res, 400, 'O arquivo precisa ser um .apk.', plain);
  const declared = Number(req.headers['content-length'] || 0);
  if (!declared) return send(res, 411, 'Arquivo vazio.', plain);
  if (declared > MAX_BYTES) return send(res, 413, 'Arquivo maior que o limite de ' + Math.round(MAX_BYTES / 1048576) + ' MB.', plain);
  const tmp = APK + '.' + crypto.randomBytes(6).toString('hex') + '.part';
  const out = fs.createWriteStream(tmp);
  let size = 0, head = Buffer.alloc(0), failed = false;
  const fail = (code, msg) => {
    if (failed) return; failed = true;
    out.destroy(); fs.unlink(tmp, () => {});
    if (!res.headersSent) send(res, code, msg, Object.assign({ Connection: 'close' }, plain));
  };
  req.on('data', chunk => {
    if (head.length < 4) head = Buffer.concat([head, chunk]).subarray(0, 4);
    size += chunk.length;
    if (size > MAX_BYTES) { fail(413, 'Arquivo maior que o limite.'); req.destroy(); }
  });
  req.on('aborted', () => fail(400, 'Envio cancelado.'));
  req.on('error', () => fail(400, 'Erro no envio.'));
  out.on('error', () => fail(500, 'Não consegui gravar o arquivo no servidor.'));
  out.on('finish', () => {
    if (failed) return;
    // Um APK é um ZIP: começa com "PK\x03\x04".
    if (size < 1024 || head.toString('latin1') !== 'PK\x03\x04') return fail(400, 'Esse arquivo não parece um APK válido.');
    fs.rename(tmp, APK, err => err ? fail(500, 'Erro ao salvar.') : send(res, 200, 'ok', plain));
  });
  req.pipe(out);
}

function serveFile(req, res, file, headers = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, page('NETX', '<h1>Não encontrado</h1><a class="btn" href="/">Voltar ao início</a>'));
    let start = 0, end = st.size - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
      else { start = Math.max(0, st.size - Number(range[2])); }
      if (start > end || start >= st.size) return send(res, 416, '', { 'Content-Range': `bytes */${st.size}` });
      status = 206;
    }
    const h = Object.assign({ 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' }, headers);
    if (status === 206) h['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    res.writeHead(status, h);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname.replace(/\+/g, '%2B'));
  try {
    if (p === '/admin' || p === '/admin/') {
      if (req.method !== 'GET') return send(res, 405, 'Método não permitido');
      return send(res, 200, validSession(req) ? adminPage(url.searchParams.get('ok') ? 'APK enviado com sucesso. O botão do site já baixa a nova versão.' : '') : loginPage(''));
    }
    if (p === '/admin/login' && req.method === 'POST') {
      const ip = clientIp(req);
      if (tooManyAttempts(ip)) return send(res, 429, loginPage('Muitas tentativas. Aguarde 15 minutos.'));
      const form = new URLSearchParams(await readBody(req, 4096));
      if (PASSWORD && safeEqual(form.get('password') || '', PASSWORD)) {
        attempts.delete(ip);
        return send(res, 303, '', { Location: '/admin', 'Set-Cookie': cookie(req, makeSession(), SESSION_MS / 1000) });
      }
      attempts.get(ip).push(Date.now());
      return send(res, 401, loginPage('Senha incorreta.'));
    }
    if (p === '/admin/logout' && req.method === 'POST') {
      return send(res, 303, '', { Location: '/admin', 'Set-Cookie': cookie(req, '', 0) });
    }
    if (p === '/api/download-click' && req.method === 'POST') return handleDownloadClick(req, res);
    if (p === '/admin/upload' && req.method === 'POST') return handleUpload(req, res);
    if (p === '/admin/settings' && req.method === 'POST') return handleSettings(req, res);
    if (!['GET', 'HEAD'].includes(req.method)) {
      if (p.startsWith('/landing/api/')) return send(res, 204, '');
      return send(res, 405, 'Método não permitido');
    }
    if (p === '/app.apk') {
      if (!apkInfo()) return send(res, 404, page('NETX', '<h1>Aplicativo indisponível</h1><p>O aplicativo ainda não foi publicado. Volte em breve.</p><a class="btn" href="/">Voltar ao início</a>'));
      return serveFile(req, res, APK, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="NETX.apk"', 'Cache-Control': 'no-cache',
      });
    }
    if (p === '/' || p === '/index.html' || p === '/landing' || p === '/landing/') {
      return serveHtml(req, res, path.join(ROOT, 'index.html'));
    }
    if (p === '/pressel' || p === '/pressel/') {
      return serveHtml(req, res, path.join(ROOT, 'pressel.html'));
    }
    if (p === '/theme.php') return serveFile(req, res, path.join(ROOT, 'theme.php'), { 'Content-Type': TYPES['.css'], 'Cache-Control': 'no-cache' });
    const top = p.split('/')[1];
    if (PUBLIC_DIRS.includes(top)) {
      const file = path.normalize(path.join(ROOT, p));
      if (!file.startsWith(path.join(ROOT, top) + path.sep)) return send(res, 403, 'Proibido');
      const ext = path.extname(file).toLowerCase();
      if (!TYPES[ext]) return send(res, 404, 'Não encontrado');
      return serveFile(req, res, file, { 'Content-Type': TYPES[ext], 'Cache-Control': top === 'images' ? 'public, max-age=86400' : 'no-cache' });
    }
    return send(res, 404, page('NETX', '<h1>Página não encontrada</h1><a class="btn" href="/">Voltar ao início</a>'));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, 'Erro interno');
  }
});
server.requestTimeout = 0; // uploads grandes
server.listen(PORT, '0.0.0.0', () => console.log(`NETX no ar na porta ${PORT} · APK em ${APK} · admin ${PASSWORD ? 'ativo' : 'DESATIVADO (sem ADMIN_PASSWORD)'}`));
