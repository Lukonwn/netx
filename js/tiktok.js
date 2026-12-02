(() => {
  'use strict';
  const s = window.ovTikTok;
  if (!s || navigator.globalPrivacyControl === true || window.ovTikTokEventsInitialized) return;
  window.ovTikTokEventsInitialized = true;
  let allowed = true;
  document.addEventListener('click', e => {
    if (!(e.target instanceof Element)) return;
    const pref = e.target.closest('[data-consent]');
    if (pref && pref.dataset.consent !== 'all') {
      allowed = false;
      try { window.ttq?.revokeConsent(); window.ttq?.disableCookie(); } catch {}
      try {for (const key of Object.keys(localStorage)) if (key.startsWith('ov-tt-confirm:')) localStorage.removeItem(key);} catch {}
    }
  }, true);
  // Builder owns browser events exclusively; don't send copies with unrelated IDs.
  if (s.mode !== 'dual' || !['test','live'].includes(s.apiMode)) return;
  const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
  const props = name => ['Purchase','ViewContent','AddToCart'].includes(name) ? {currency:'BRL',value:4.90,content_type:'product',contents:[{content_id:'teste_3_dias',quantity:1,price:4.90}]} : {};
  function send(name, id = randomId(), once = false) {
    if (!allowed || navigator.globalPrivacyControl === true) return;
    const key = 'ov-tt-confirm:' + s.pixel + ':' + s.apiMode + ':' + id;
    let sent = false;
    if (once) {try {sent=localStorage.getItem(key)==='1';}catch{}}
    if (s.apiMode === 'live' && window.ttq && !sent) {
      try {window.ttq.track(name,props(name),{event_id:id});if(once)localStorage.setItem(key,'1');}catch{}
    }
    try {fetch(s.base+'api/tiktok.php',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event:name,id,page:s.page}),credentials:'same-origin',keepalive:true}).catch(()=>{});}catch{}
  }
  // Use the real first-party _ttp issued by the SDK, if available at request time.
  let viewed=false;
  const enter=()=>{
    if(viewed||document.visibilityState!=='visible')return;viewed=true;
    if(s.page==='landing')send('ViewContent');
    if(s.page==='payment'&&s.confirmation)send(s.proxy?'Purchase':'TrialConfirmationView',s.confirmation,true);
  };
  if(s.apiMode==='live'&&window.ttq){
    let ran=false;const start=()=>{if(ran)return;ran=true;enter();};
    try{window.ttq.ready(start);}catch{}setTimeout(start,1800);
    document.addEventListener('visibilitychange',()=>{if(ran)enter();});
  }else{enter();document.addEventListener('visibilitychange',enter);}
  document.addEventListener('click', e=>{
    if(!allowed||s.page!=='landing'||!(e.target instanceof Element)||!e.target.closest('[data-whatsapp]'))return;
    for(const n of ['Contact','Lead','AddToCart','InitiateCheckout'])send(n);
  },true);
})();
