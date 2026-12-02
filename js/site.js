(() => {
  'use strict';
  if (window.ofertaVipInitialized) return;
  window.ofertaVipInitialized = true;
  const site = JSON.parse(document.body.dataset.site);
  let choice = navigator.globalPrivacyControl === true ? 'deny' : site.choice;
  let started = false;
  let offerSeen = false;
  let entrySent = false;
  const initialized = new Set();
  const depths = new Set();
  const cells = new Set();
  const eventNames = { entry: 'PageView', offer_view: 'ViewContent', whatsapp_click: 'Contact', checkout_click: 'InitiateCheckout', lead_click: 'Lead' };
  const privacy = document.querySelector('[data-privacy]');
  const isMeasured = () => navigator.globalPrivacyControl !== true && ['all', 'analytics', 'notice'].includes(choice);
  const canCapiMarketing = () => choice === 'all' || choice === 'notice';
  const canBrowserMarketing = () => choice === 'all' || (choice === 'notice' && site.pixelNotice === true);
  const hasMeasurements = site.analytics || site.pixels.length > 0 || site.gestor && site.serverEvents;

  function id() {
    if (!window.crypto || !crypto.getRandomValues) return null;
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function attribution() {
    const result = {};
    if (site.page !== 'landing') return result;
    const params = new URLSearchParams(location.search);
    const allowed = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'campaign_id', 'adset_id', 'ad_id'];
    if (canCapiMarketing()) allowed.push('fbclid');
    for (const field of allowed) {
      const value = params.get(field);
      // The Meta click identifier is case-sensitive; never truncate or normalize it.
      if (field === 'fbclid') {
        if (value && /^[A-Za-z0-9_-]{4,256}$/.test(value)) result[field] = value;
      } else if (value) result[field] = value.slice(0, 256);
    }
    if (document.referrer) {
      try { result.referrer = new URL(document.referrer).origin; } catch { /* Malformed referrer. */ }
    }
    return result;
  }

  function metaEvent(name, eventId, params = {}) {
    if (navigator.globalPrivacyControl === true || !canBrowserMarketing() || !name) return;
    const targets = site.pixels.filter(pixel => pixel.events.includes(name));
    if (!targets.length) return;
    if (!window.fbq) {
      const queue = function () {
        if (queue.callMethod) queue.callMethod.apply(queue, arguments);
        else queue.queue.push(arguments);
      };
      queue.push = queue;
      queue.loaded = true;
      queue.version = '2.0';
      queue.queue = [];
      window.fbq = queue;
      if (!window._fbq) window._fbq = queue;
      const script = document.createElement('script');
      script.async = true;
      script.src = 'https://connect.facebook.net/pt_BR/fbevents.js';
      document.head.append(script);
    }
    for (const pixel of targets) {
      if (!initialized.has(pixel.id)) {
        window.fbq('set', 'autoConfig', false, pixel.id);
        window.fbq('init', pixel.id);
        initialized.add(pixel.id);
      }
      window.fbq('trackSingle', pixel.id, name, params, { eventID: eventId });
    }
  }

  function record(event, value) {
    if (!isMeasured()) return;
    const purchase = event === 'payment_view' && !!site.pagePurchaseId;
    const name = purchase ? 'Purchase' : eventNames[event];
    const canPixel = canBrowserMarketing() && name && site.pixels.some(pixel => pixel.events.includes(name));
    const canSend = site.gestor && (site.analytics || canCapiMarketing() && (eventNames[event] || event === 'payment_view') && site.serverEvents);
    if (!canPixel && !canSend) return;
    const eventId = purchase ? site.pagePurchaseId : id();
    if (!eventId) return;
    if (canPixel) {
      try {
        // Pixel sends once per visit for the public trial confirmation; CAPI may retry the same ID.
        let already = false;
        const marker = 'ov-trial-sent';
        if (purchase) { try { already = localStorage.getItem(marker) === eventId; } catch {} }
        if (!already) {
          metaEvent(name, eventId, purchase ? { value: 4.90, currency: 'BRL' } : {});
          if (purchase) { try { localStorage.setItem(marker, eventId); } catch {} }
        }
      } catch { /* WhatsApp navigation stays available. */ }
    }
    if (canSend) {
      const payload = JSON.stringify({
        event, value, event_id: eventId, page: site.page, attribution: attribution(),
        variant: site.variant, variant_proof: site.variant_proof,
      });
      try {
        fetch(site.base + 'api/events.php', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: payload, credentials: 'same-origin', keepalive: true,
        }).catch(() => {});
      } catch { /* Metrics are best-effort. */ }
    }
  }

  function visibleOffer() {
    if (isMeasured() && !offerSeen && document.visibilityState === 'visible') {
      offerSeen = true;
      record('offer_view');
    }
  }

  function measurePerformance() {
    if (!site.analytics || !window.PerformanceObserver) return;
    const metrics = {};
    const navigation = performance.getEntriesByType('navigation')[0];
    if (navigation) metrics.ttfb = Math.max(0, Math.round(navigation.responseStart - navigation.startTime));
    let shift = 0;
    let shiftWindowStart = 0;
    let lastShift = 0;
    let maxShift = 0;
    const interactionDurations = new Map();
    const observers = [];
    function observe(type, callback, more = {}) {
      if (!(PerformanceObserver.supportedEntryTypes || []).includes(type)) return;
      const observer = new PerformanceObserver(list => list.getEntries().forEach(callback));
      observer.observe({ type, buffered: true, ...more });
      observers.push([observer, callback]);
    }
    observe('largest-contentful-paint', entry => { metrics.lcp = Math.round(entry.startTime); });
    observe('layout-shift', entry => {
      if (entry.hadRecentInput) return;
      if (entry.startTime - lastShift > 1000 || entry.startTime - shiftWindowStart > 5000) {
        shiftWindowStart = entry.startTime;
        shift = 0;
      }
      lastShift = entry.startTime;
      shift += entry.value;
      maxShift = Math.max(shift, maxShift);
      metrics.cls = Math.round(maxShift * 1000);
    });
    observe('event', entry => {
      if (!entry.interactionId) return;
      const duration = Math.max(interactionDurations.get(entry.interactionId) || 0, entry.duration);
      if (interactionDurations.size < 150 || interactionDurations.has(entry.interactionId)) {
        interactionDurations.set(entry.interactionId, duration);
      }
    }, { durationThreshold: 40 });
    let sent = false;
    function flush() {
      if (sent) return;
      sent = true;
      for (const [observer, callback] of observers) {
        observer.takeRecords().forEach(callback);
        observer.disconnect();
      }
      const sorted = Array.from(interactionDurations.values()).sort((left, right) => right - left);
      if (sorted.length) metrics.inp = Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length / 50))]);
      if (Object.keys(metrics).length) record('performance', metrics);
    }
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
    window.addEventListener('pagehide', flush, { once: true });
  }

  function start() {
    if (!isMeasured() || !hasMeasurements || document.visibilityState !== 'visible') return;
    if (!entrySent) {
      entrySent = true;
      if (site.page === 'landing') record('entry');
      if (site.page === 'payment') record('payment_view');
    }
    if (started) return;
    started = true;
    const offer = document.querySelector('[data-offer]');
    if (offer && 'IntersectionObserver' in window) {
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) visibleOffer();
      }, { threshold: .45 });
      observer.observe(offer);
    } else if (offer) {
      visibleOffer();
    }
    if (!site.analytics) return;
    let scheduled = false;
    window.addEventListener('scroll', () => {
      if (scheduled || !isMeasured()) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        const available = document.documentElement.scrollHeight - innerHeight;
        if (available <= 0) return;
        const percent = Math.min(100, Math.round(scrollY * 100 / available));
        for (const level of [25, 50, 75, 100]) {
          if (percent >= level && !depths.has(level)) {
            depths.add(level);
            record('scroll', level);
          }
        }
      });
    }, { passive: true });
    let errorSent = false;
    window.addEventListener('error', event => {
      if (!errorSent && event.target instanceof HTMLImageElement && isMeasured()) {
        errorSent = true;
        record('resource_error');
      }
    }, { capture: true });
    measurePerformance();
  }

  if (privacy) {
    let trigger = null;
    const error = privacy.querySelector('[data-privacy-error]');
    privacy.hidden = !privacy.hasAttribute('data-inline');
    for (const button of document.querySelectorAll('[data-open-privacy]')) {
      button.addEventListener('click', () => {
        trigger = button;
        privacy.hidden = false;
        privacy.querySelector('button').focus();
      });
    }
    for (const button of privacy.querySelectorAll('[data-consent]')) {
      button.addEventListener('click', async () => {
        const next = button.dataset.consent;
        const previous = choice;
        if (next !== 'all') {
          choice = next;
          if (window.fbq) window.fbq('consent', 'revoke');
        }
        try {
          const response = await fetch(site.base + 'api/consent.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ choice: next }),
          });
          if (!response.ok) throw new Error('Consent');
          choice = next;
          if (choice === 'all' && window.fbq) window.fbq('consent', 'grant');
          if (choice !== 'all') {
            for (const key of ['_fbp', '_fbc']) {
              for (const path of ['/', site.base]) document.cookie = key + '=; Max-Age=0; Path=' + path + '; SameSite=Lax';
            }
          }
          privacy.hidden = !privacy.hasAttribute('data-inline');
          error.textContent = 'Preferência salva.';
          if (trigger) trigger.focus();
          if (!privacy.hasAttribute('data-inline') && previous !== next && hasMeasurements && (previous || site.experiments && next !== 'deny')) location.reload();
          else start();
        } catch {
          error.textContent = 'Não foi possível salvar a preferência. Tente novamente.';
        }
      });
    }
  }

  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const contact = event.target.closest('[data-whatsapp]');
    if (contact) {
      record('whatsapp_click', contact.dataset.whatsapp);
      // Only commercial CTAs on the landing, not FAQ, tabs or carousel controls.
      if (site.page === 'landing') {
        record('checkout_click', contact.dataset.whatsapp);
        record('lead_click', contact.dataset.whatsapp);
      }
    }
    if (!site.heatmap || !isMeasured() || event.detail === 0 || event.target.closest('a, button, input, summary')) return;
    const section = event.target.closest('[data-heatmap]');
    if (!section || cells.size >= 24) return;
    const box = section.getBoundingClientRect();
    const axis = (point, start, size) => Math.min(7, Math.max(0, Math.floor(8 * (point - start) / size)));
    const cell = [section.dataset.heatmap, axis(event.clientX, box.left, box.width), axis(event.clientY, box.top, box.height)].join(':');
    if (!cells.has(cell)) {
      cells.add(cell);
      record('heatmap', cell);
    }
  });
  for (const faq of document.querySelectorAll('[data-faq]')) {
    faq.addEventListener('toggle', () => { if (faq.open) record('faq_open', Number(faq.dataset.faq)); });
  }
  start();
  document.addEventListener('visibilitychange', start);

  const tabs = [...document.querySelectorAll('[data-plan-tab]')];
  const groups = [...document.querySelectorAll('[data-plan-group]')];
  function choosePlan(value) {
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.planTab === value));
    for (const group of groups) group.hidden = group.dataset.planGroup !== value;
  }
  if (tabs.length) {
    tabs[0].parentElement.hidden = false;
    const firstAvailable = groups.find(group => group.dataset.planGroup === 'monthly' && group.querySelector('.plan')) || groups.find(group => group.querySelector('.plan'));
    choosePlan(firstAvailable ? firstAvailable.dataset.planGroup : 'trial');
    for (const tab of tabs) {
      tab.addEventListener('click', () => {
        if (tab.getAttribute('aria-pressed') === 'true') return;
        choosePlan(tab.dataset.planTab);
        record('plans_switch', tab.dataset.planTab);
      });
    }
  }

  // Disable accidental native image dragging, not scrolling or normal links.
  document.addEventListener('dragstart', event => {
    if (event.target instanceof HTMLImageElement && event.target.closest('main')) event.preventDefault();
  });
  for (const img of document.querySelectorAll('main img')) img.draggable = false;

  // A real deadline is optional. Never invent or restart a countdown.
  for (const clock of document.querySelectorAll('[data-countdown]')) {
    const deadline = Date.parse(clock.getAttribute('datetime'));
    if (!Number.isFinite(deadline)) continue;
    let timer;
    function countdown() {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      if (!seconds) { clearInterval(timer); location.reload(); return; }
      const pad = n => String(n).padStart(2, '0');
      clock.textContent = pad(Math.floor(seconds / 3600)) + ':' + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60);
    }
    if (deadline > Date.now()) { timer = setInterval(countdown, 1000); countdown(); }
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  for (const carousel of document.querySelectorAll('[data-carousel]')) {
    const windowEl = carousel.querySelector('.poster-window, .logo-row');
    const controls = carousel.querySelector('.carousel-controls');
    if (!windowEl || !controls || windowEl.children.length < 2) continue;
    const originals = Array.from(windowEl.children);
    const play = controls.querySelector('[data-carousel-play]');
    const direction = windowEl.getAttribute('aria-labelledby') === 'tv-titulo' ? -1 : 1;
    const speed = windowEl.classList.contains('logo-row') ? 24 : 19;
    let active = !('IntersectionObserver' in window), hover = false, paused = false;
    let busyUntil = 0, position = 0, last = 0, frame = 0, cycle = 0, clones = [];
    let touching = false, mouseDrag = null;
    controls.hidden = false;
    function updateMotion() {
      play.hidden = reduced.matches;
      play.textContent = paused ? '▶' : 'Ⅱ';
      play.setAttribute('aria-label', paused ? 'Retomar movimento' : 'Pausar movimento');
      play.setAttribute('aria-pressed', String(paused));
    }
    function cloneSet() {
      for (const original of originals) {
        const clone = original.cloneNode(true);
        clone.setAttribute('aria-hidden', 'true');
        clone.removeAttribute('id');
        for (const img of [clone, ...clone.querySelectorAll('img')]) {
          if (img instanceof HTMLImageElement) { img.draggable = false; img.alt = ''; }
        }
        clones.push(clone); windowEl.appendChild(clone);
      }
    }
    function measure() {
      const before = cycle;
      if (reduced.matches) {
        clones.forEach(el => el.remove()); clones = []; cycle = 0;
        windowEl.scrollLeft = 0; position = 0; return;
      }
      if (!clones.length) { cloneSet(); cloneSet(); }
      cycle = clones[0].offsetLeft - originals[0].offsetLeft;
      if (cycle <= windowEl.clientWidth) {
        clones.forEach(el => el.remove()); clones = []; cycle = 0; position = 0; return;
      }
      if (!before || before !== cycle) { position = cycle; windowEl.scrollLeft = position; }
    }
    function pauseBriefly() { busyUntil = performance.now() + 4000; }
    function schedule() { if (!frame && active && !document.hidden) frame = requestAnimationFrame(tick); }
    function tick(now) {
      frame = 0;
      if (!active || document.hidden) { last = 0; return; }
      if (paused || reduced.matches || hover || touching || mouseDrag || now < busyUntil || carousel.querySelector(":focus-visible") || !cycle) {
        position = windowEl.scrollLeft;
      } else if (last) {
        position += Math.min(50, now - last) * speed / 1000 * direction;
        // Always normalize to the middle identical set, with no visible jump.
        while (position >= cycle * 2) position -= cycle;
        while (position < cycle) position += cycle;
        windowEl.scrollLeft = position;
      } else position = windowEl.scrollLeft;
      last = now; schedule();
    }
    for (const button of controls.querySelectorAll('[data-carousel-step]')) {
      button.addEventListener('click', () => {
        pauseBriefly();
        windowEl.scrollBy({left: .8 * windowEl.clientWidth * Number(button.dataset.carouselStep), behavior: reduced.matches ? 'auto' : 'smooth'});
      });
    }
    play.addEventListener('click', () => { paused = !paused; updateMotion(); });
    const changeMotion = () => { measure(); updateMotion(); };
    if (reduced.addEventListener) reduced.addEventListener('change', changeMotion);
    else if (reduced.addListener) reduced.addListener(changeMotion);
    updateMotion(); measure();
    if ('ResizeObserver' in window) new ResizeObserver(measure).observe(windowEl);
    else window.addEventListener('resize', measure, {passive:true});
    // Touch stays native: no preventDefault, no pointer capture, no axis lock.
    // Suspend autoplay until the finger lifts and native momentum settles.
    carousel.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') hover = true; });
    carousel.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') hover = false; });
    windowEl.addEventListener('touchstart', () => { touching = true; pauseBriefly(); }, {passive:true});
    windowEl.addEventListener('touchmove', pauseBriefly, {passive:true});
    const finishTouch = event => { touching = event.touches.length > 0; pauseBriefly(); };
    windowEl.addEventListener('touchend', finishTouch, {passive:true});
    windowEl.addEventListener('touchcancel', finishTouch, {passive:true});
    windowEl.addEventListener('wheel', pauseBriefly, {passive:true});
    windowEl.addEventListener('scroll', () => {
      if (touching || mouseDrag || performance.now() < busyUntil) {
        busyUntil = Math.max(busyUntil, performance.now() + 700);
      }
    }, {passive:true});
    // Desktop mouse drag; never intercept touch or pen gestures.
    windowEl.addEventListener('pointerdown', event => {
      pauseBriefly();
      if (event.pointerType !== 'mouse' || event.button !== 0) return;
      mouseDrag = {id: event.pointerId, x: event.clientX, left: windowEl.scrollLeft};
      windowEl.classList.add('is-dragging');
      windowEl.setPointerCapture(event.pointerId);
    });
    windowEl.addEventListener('pointermove', event => {
      if (!mouseDrag || mouseDrag.id !== event.pointerId) return;
      windowEl.scrollLeft = mouseDrag.left - (event.clientX - mouseDrag.x);
      pauseBriefly();
    });
    const finishMouse = event => {
      if (!mouseDrag || mouseDrag.id !== event.pointerId) return;
      mouseDrag = null; windowEl.classList.remove('is-dragging'); pauseBriefly();
    };
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) windowEl.addEventListener(name, finishMouse);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(entries => { active = entries.some(entry => entry.isIntersecting); if (active) schedule(); else last = 0; }).observe(carousel);
    }
    document.addEventListener('visibilitychange', () => { last = 0; schedule(); });
    schedule();
  }

  for (const button of document.querySelectorAll('[data-copy-order]')) {
    button.hidden = false;
    button.addEventListener('click', async () => {
      const target = document.getElementById(button.dataset.copyOrder);
      const status = document.querySelector('[data-copy-status]');
      try {
        await navigator.clipboard.writeText(target.textContent);
        status.textContent = 'Código copiado.';
      } catch {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(target);
        selection.removeAllRanges();
        selection.addRange(range);
        let copied = false;
        try { copied = document.execCommand('copy'); } catch { /* Keep the code selected. */ }
        if (copied) selection.removeAllRanges();
        status.textContent = copied ? 'Código copiado.' : 'Código selecionado para copiar.';
      }
    });
  }
})();
