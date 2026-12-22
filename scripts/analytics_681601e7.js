/**
 * Sampoorna — PostHog + Google Analytics 4 + funnel events (marketing site)
 *
 * Config comes from /analytics-config.js (Worker: POSTHOG_KEY secret, GA4_MEASUREMENT_ID var).
 * Both tools load only after the visitor chooses "That's fine" on the banner (DPDP-friendly).
 * GA4 runs with Google Consent Mode: analytics storage granted, all ad storage/personalisation denied.
 * Every tracked event goes to both tools; the GA4 client_id is stored on the PostHog person and the
 * PostHog distinct_id is a GA4 user property, so a visitor can be matched across the two.
 * LLM referrer still beacons to D1; also mirrored into analytics when available.
 */
(function () {
  'use strict';

  var cfg, POSTHOG_KEY, POSTHOG_HOST, POSTHOG_UI_HOST, GA4_ID;
  function readConfig() {
    cfg = window.SAMPOORNA_ANALYTICS_CONFIG || {};
    POSTHOG_KEY = window.POSTHOG_KEY || cfg.key || '';
    POSTHOG_HOST = window.POSTHOG_HOST || cfg.host || 'https://us.i.posthog.com';
    POSTHOG_UI_HOST = cfg.ui_host || 'https://us.posthog.com';
    GA4_ID = window.GA4_MEASUREMENT_ID || cfg.ga4_id || '';
  }
  readConfig();

  // Most pages include only this script (the Worker adds it to every page). Fetch the config
  // ourselves when the page did not include /analytics-config.js first.
  var configReady = !!window.SAMPOORNA_ANALYTICS_CONFIG;
  function ensureConfig(done) {
    if (window.SAMPOORNA_ANALYTICS_CONFIG) { readConfig(); configReady = true; done(); return; }
    var c = document.createElement('script');
    c.src = '/analytics-config.js';
    c.onload = function () { readConfig(); configReady = true; done(); };
    c.onerror = function () { configReady = true; done(); };
    (document.head || document.documentElement).appendChild(c);
  }
  var CONSENT_KEY = 'sampoorna_analytics_consent_v1';
  var SESSION_ID_KEY = 'sampoorna_session_id_v1';
  var BANNER_ID = 'sampoorna-analytics-consent';

  function getSessionId() {
    try {
      var id = sessionStorage.getItem(SESSION_ID_KEY);
      if (!id) {
        id = 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
        sessionStorage.setItem(SESSION_ID_KEY, id);
      }
      return id;
    } catch (e) {
      return 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
    }
  }

  function hasConsent() {
    try {
      return localStorage.getItem(CONSENT_KEY) === 'granted';
    } catch (e) {
      return false;
    }
  }

  function hasDeclined() {
    try {
      return localStorage.getItem(CONSENT_KEY) === 'declined';
    } catch (e) {
      return false;
    }
  }

  function grantConsent() {
    try { localStorage.setItem(CONSENT_KEY, 'granted'); } catch (e) { /* ignore */ }
  }

  function declineConsent() {
    try { localStorage.setItem(CONSENT_KEY, 'declined'); } catch (e) { /* ignore */ }
  }

  var eventQueue = [];
  var posthogReady = false;
  var loading = false;

  function assetsHost(apiHost) {
    // Official PostHog CDN for array.js
    if (apiHost.indexOf('eu.i.posthog.com') !== -1) {
      return 'https://eu-assets.i.posthog.com';
    }
    return 'https://us-assets.i.posthog.com';
  }

  function flushQueue() {
    if (!window.posthog || !posthogReady) return;
    while (eventQueue.length) {
      var evt = eventQueue.shift();
      window.posthog.capture(evt.event, evt.properties);
    }
  }

  function loadPosthog() {
    if (!POSTHOG_KEY || !hasConsent() || posthogReady || loading) return;
    loading = true;

    var s = document.createElement('script');
    s.async = true;
    s.src = assetsHost(POSTHOG_HOST) + '/static/array.js';
    s.onload = function () {
      if (!window.posthog) {
        loading = false;
        return;
      }
      window.posthog.init(POSTHOG_KEY, {
        api_host: POSTHOG_HOST,
        ui_host: POSTHOG_UI_HOST,
        // Person profiles for every consented visitor (anonymous + later identified)
        person_profiles: 'always',
        autocapture: true,
        capture_pageview: true,
        capture_pageleave: true,
        capture_performance: true,
        enable_heatmaps: true,
        persistence: 'localStorage+cookie',
        loaded: function (ph) {
          posthogReady = true;
          loading = false;
          try { ph.opt_in_capturing(); } catch (e) { /* ignore */ }
          try {
            ph.register({ site: 'marketing', product: 'sampoorna_marketing' });
            var touch = getAiTouch();
            if (touch) {
              ph.register({ ai_referral_platform: touch.platform });
              ph.setPersonProperties({}, { first_ai_referral_platform: touch.platform, first_ai_landing_page: touch.landing });
            }
            if (window.SAMPOORNA_UTM && typeof window.SAMPOORNA_UTM.syncPosthog === 'function') {
              window.SAMPOORNA_UTM.syncPosthog();
            } else {
              var params = new URLSearchParams(window.location.search);
              var once = {};
              ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id'].forEach(function (k) {
                var v = params.get(k);
                if (v) once['initial_' + k] = v;
              });
              if (document.referrer) once.initial_referrer = document.referrer;
              once.initial_landing_path = window.location.pathname;
              if (Object.keys(once).length) {
                ph.setPersonProperties({}, once);
              }
            }
            if (window.SAMPOORNA_UTM && typeof window.SAMPOORNA_UTM.decorateAppLinks === 'function') {
              window.SAMPOORNA_UTM.decorateAppLinks();
            }
          } catch (e) { /* ignore */ }
          flushQueue();
          linkAnalyticsIds();
        },
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: '.sampoorna-no-record, input[type="password"]',
        },
      });
      // Fallback if loaded callback is delayed
      setTimeout(function () {
        if (!posthogReady && window.posthog) {
          posthogReady = true;
          loading = false;
          try { window.posthog.opt_in_capturing(); } catch (e) { /* ignore */ }
          flushQueue();
          linkAnalyticsIds();
        }
      }, 1500);
    };
    s.onerror = function () {
      loading = false;
      console.warn('[Sampoorna Analytics] Failed to load PostHog');
    };
    document.head.appendChild(s);
  }

  // ---------------------------------------------------------------- Google Analytics 4
  var gaStarted = false;
  var gaClientId = null;
  var gaQueue = [];

  function gtag() {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push(arguments);
  }

  function loadGa4() {
    if (!GA4_ID || !hasConsent() || gaStarted) return;
    gaStarted = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || gtag;
    // Consent Mode v2: this site only measures; it never uses Google ads features.
    gtag('consent', 'default', {
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
    });
    gtag('js', new Date());
    gtag('config', GA4_ID, {
      send_page_view: true,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      page_type: getPageType(),
      content_group: getPageType(),
      debug_mode: /[?&]ga_debug=1/.test(location.search) || undefined,
    });
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(GA4_ID);
    s.onerror = function () { console.warn('[Sampoorna Analytics] Failed to load Google Analytics'); };
    document.head.appendChild(s);
    var gaTouch = getAiTouch();
    if (gaTouch) gtag('set', 'user_properties', { first_ai_referral_platform: gaTouch.platform });
    gtag('get', GA4_ID, 'client_id', function (cid) {
      gaClientId = cid || null;
      linkAnalyticsIds();
    });
    while (gaQueue.length) {
      var q = gaQueue.shift();
      sendToGa4(q.event, q.properties);
    }
  }

  // GA4 rules: event/param names [A-Za-z][A-Za-z0-9_]{0,39}, <= 25 params, string values <= 100 chars,
  // and some event names are reserved for Google's own events.
  var GA4_RESERVED = {
    click: 1, error: 1, file_download: 1, first_open: 1, first_visit: 1, form_start: 1, form_submit: 1,
    page_view: 1, scroll: 1, session_start: 1, user_engagement: 1, video_complete: 1, video_progress: 1,
    video_start: 1, view_search_results: 1, ad_click: 1, ad_exposure: 1, ad_impression: 1, ad_query: 1,
  };
  // Page views come from the GA4 tag itself (send_page_view), so these would double count.
  var GA4_SKIP = { '$pageview': 1, page_view: 1, '$pageleave': 1 };

  function ga4Name(name) {
    var n = String(name).replace(/^\$/, '').replace(/[^A-Za-z0-9_]/g, '_');
    if (!/^[A-Za-z]/.test(n)) n = 's_' + n;
    if (GA4_RESERVED[n.toLowerCase()]) n = 'sampoorna_' + n;
    return n.slice(0, 40);
  }

  function sendToGa4(event, props) {
    if (GA4_SKIP[event]) return;
    var params = {};
    var count = 0;
    for (var k in props) {
      if (!Object.prototype.hasOwnProperty.call(props, k)) continue;
      if (k === 'sampoorna_timestamp' || k === 'site' || k === 'sampoorna_session' || k === 'sampoorna_path' || k === 'sampoorna_llm_source') continue;
      var v = props[k];
      if (v === null || v === undefined || typeof v === 'object') continue;
      if (typeof v === 'string') v = v.slice(0, 100);
      params[ga4Name(k.replace(/^sampoorna_(?!session)/, ''))] = v;
      if (++count >= 25) break;
    }
    gtag('event', ga4Name(event), params);
  }

  function forwardToGa4(event, props) {
    // config not here yet: keep the event; loadGa4 drains the queue (or it is dropped if GA4 stays off)
    if (!GA4_ID) { if (!configReady) gaQueue.push({ event: event, properties: props }); return; }
    if (gaStarted) sendToGa4(event, props);
    else gaQueue.push({ event: event, properties: props });
  }

  // Tie one visitor together across PostHog and GA4 (runs when either side becomes ready).
  var linkedPhId = null;
  var linkedGaId = null;
  function linkAnalyticsIds() {
    if (!posthogReady || !window.posthog || !gaStarted) return;
    try {
      var phId = window.posthog.get_distinct_id && window.posthog.get_distinct_id();
      if (phId && phId !== linkedPhId) {
        linkedPhId = phId;
        gtag('set', 'user_properties', { posthog_distinct_id: String(phId).slice(0, 36) });
      }
      if (gaClientId && gaClientId !== linkedGaId) {
        linkedGaId = gaClientId;
        window.posthog.register({ ga_client_id: gaClientId });
        window.posthog.setPersonProperties({ ga_client_id: gaClientId });
      }
    } catch (e) { /* analytics must never break the page */ }
  }

  function loadAnalytics() {
    loadPosthog();
    loadGa4();
  }

  function getPageType() {
    var p = location.pathname;
    if (p === '/' || p === '/index.html') return 'homepage';
    if (p.indexOf('/funder-check') === 0) return 'funder_check';
    if (p.indexOf('/compliance/') === 0) return 'compliance';
    if (p.indexOf('/insights/compare') === 0) return 'compare';
    if (p.indexOf('/insights/') === 0) return 'insight';
    if (p.indexOf('/states/') === 0) return 'state';
    if (p.indexOf('/for/') === 0) return 'role';
    if (p.indexOf('/ngo/') === 0) return 'ngo_profile';
    if (p.indexOf('/funder/') === 0) return 'funder_profile';
    if (p.indexOf('/scorecard') === 0) return 'scorecard';
    if (p.indexOf('/data') === 0) return 'data_dashboard';
    if (p.indexOf('/tools/') === 0) return 'tool';
    if (p.indexOf('/about-sampoorna') === 0) return 'entity';
    if (p.indexOf('/ngo-profiles') === 0) return 'method';
    if (p.indexOf('/evidence-labs') === 0) return 'evidence_labs';
    if (p.indexOf('/privacy') === 0 || p.indexOf('/terms') === 0) return 'legal';
    return 'marketing';
  }

  function detectLlmReferrer() {
    var ref = document.referrer || '';
    if (!ref) return null;
    var llmHosts = {
      'chatgpt.com': 'chatgpt',
      'chat.openai.com': 'chatgpt',
      'perplexity.ai': 'perplexity',
      'gemini.google.com': 'gemini',
      'claude.ai': 'claude',
      'copilot.microsoft.com': 'copilot',
      'poe.com': 'poe',
      'you.com': 'you',
    };
    try {
      var host = new URL(ref).hostname.replace(/^www\./, '');
      return llmHosts[host] || null;
    } catch (e) {
      return null;
    }
  }

  // ---------------------------------------------------------------- AI source for the visit
  // The AI platform that sent the visitor, kept for the browser session (sessionStorage; platform
  // name and landing page only, no ID) so later steps (Funder Check, founders form) can be tied to
  // it. Same platform names as the Worker's ai_referral_visit. bing.com is not an AI source.
  var AI_TOUCH_KEY = 'sampoorna_ai_touch_v1';
  var AI_HOSTS = [
    ['chatgpt.com', 'ChatGPT'], ['chat.openai.com', 'ChatGPT'], ['openai.com', 'ChatGPT'],
    ['perplexity.ai', 'Perplexity'], ['claude.ai', 'Claude'], ['gemini.google.com', 'Gemini'],
    ['copilot.microsoft.com', 'Copilot'], ['copilot.cloud.microsoft', 'Copilot'],
    ['chat.deepseek.com', 'DeepSeek'], ['meta.ai', 'Meta AI'], ['grok.com', 'Grok'],
    ['chat.mistral.ai', 'Mistral Le Chat'], ['poe.com', 'Poe'], ['you.com', 'You.com'],
  ];

  function aiPlatformFor(host) {
    var h = String(host || '').toLowerCase().replace(/^www\./, '');
    for (var i = 0; i < AI_HOSTS.length; i++) {
      var d = AI_HOSTS[i][0];
      if (h === d || h.slice(-(d.length + 1)) === '.' + d) return AI_HOSTS[i][1];
    }
    return null;
  }

  function getAiTouch() {
    try {
      var saved = sessionStorage.getItem(AI_TOUCH_KEY);
      if (saved) return JSON.parse(saved);
    } catch (e) { /* ignore */ }
    var platform = null;
    try {
      if (document.referrer) {
        var refHost = new URL(document.referrer).hostname;
        if (refHost !== location.hostname) platform = aiPlatformFor(refHost);
      }
      if (!platform) {
        var src = new URLSearchParams(location.search).get('utm_source') || '';
        platform = src.toLowerCase() === 'llm' ? 'AI (tagged link)' : aiPlatformFor(src);
      }
    } catch (e) { /* ignore */ }
    if (!platform) return null;
    var touch = { platform: platform, landing: location.pathname };
    try { sessionStorage.setItem(AI_TOUCH_KEY, JSON.stringify(touch)); } catch (e) { /* ignore */ }
    return touch;
  }

  function stripPii(props) {
    var cleaned = {};
    for (var key in props) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) continue;
      var val = props[key];
      if (typeof val === 'string') {
        val = val.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email removed]');
        val = val.replace(/\b\d{10}\b/g, '[phone removed]');
      }
      cleaned[key] = val;
    }
    return cleaned;
  }

  function track(event, properties) {
    var props = properties || {};
    props.sampoorna_session = getSessionId();
    props.sampoorna_timestamp = new Date().toISOString();
    props.sampoorna_path = location.pathname;
    props.sampoorna_page_type = getPageType();
    props.site = 'marketing';
    var llmSource = detectLlmReferrer();
    if (llmSource) props.sampoorna_llm_source = llmSource;
    var aiTouch = getAiTouch();
    if (aiTouch) props.ai_referral_platform = aiTouch.platform;
    props = stripPii(props);
    forwardToGa4(event, props);

    if (window.posthog && posthogReady) {
      window.posthog.capture(event, props);
    } else {
      eventQueue.push({ event: event, properties: props });
      if (!POSTHOG_KEY && !GA4_ID) {
        console.log('[Sampoorna Analytics]', event, props);
      }
    }
  }

  function removeBanner() {
    var el = document.getElementById(BANNER_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function showConsentBanner() {
    if (!POSTHOG_KEY && !GA4_ID) return;
    if (hasConsent() || hasDeclined()) return;
    if (document.getElementById(BANNER_ID)) return;

    var style = document.createElement('style');
    style.textContent =
      '#' + BANNER_ID + '{position:fixed;left:16px;right:16px;bottom:16px;z-index:100000;' +
      'max-width:520px;margin:0 auto;padding:16px 18px;border-radius:6px;' +
      'background:#1b1915;color:#f3eee4;font:14px/1.5 "Hanken Grotesk",system-ui,sans-serif;' +
      'box-shadow:0 12px 40px rgba(0,0,0,.28);display:flex;flex-direction:column;gap:10px}' +
      '#' + BANNER_ID + ' strong{display:block;font:500 17px/1.3 "Newsreader",Georgia,serif;color:#fff;margin-bottom:4px}' +
      '#' + BANNER_ID + ' p{margin:0;color:#cfc8ba}' +
      '#' + BANNER_ID + ' a{color:#f3c66b;text-decoration:underline}' +
      '#' + BANNER_ID + ' .sac-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}' +
      '#' + BANNER_ID + ' button{border:0;border-radius:4px;padding:9px 16px;cursor:pointer;font:600 13px/1 "Hanken Grotesk",system-ui,sans-serif}' +
      '#' + BANNER_ID + ' .sac-accept{background:#f3eee4;color:#1b1915}' +
      '#' + BANNER_ID + ' .sac-decline{background:transparent;color:#cfc8ba;border:1px solid #5a534a}';
    document.head.appendChild(style);

    var banner = document.createElement('div');
    banner.id = BANNER_ID;
    banner.setAttribute('role', 'dialog');
    banner.setAttribute('aria-label', 'Cookie preference');
    banner.innerHTML =
      '<div><strong>Help us make this site more useful for NGOs</strong>' +
      '<p>We use PostHog and Google Analytics to see which pages help fundraising teams. ' +
      'No ads, no ad tracking, nothing sold, and you can say no. ' +
      '<a href="/privacy">Privacy policy</a></p></div>' +
      '<div class="sac-actions">' +
      '<button type="button" class="sac-accept">That\'s fine</button>' +
      '<button type="button" class="sac-decline">No thanks</button>' +
      '</div>';
    document.body.appendChild(banner);

    banner.querySelector('.sac-accept').addEventListener('click', function () {
      removeBanner();
      // The listener below loads both tools and sends one page view (this handler used to do
      // it as well, so every acceptance recorded two page views).
      window.dispatchEvent(new Event('sampoorna:consent-granted'));
    });
    banner.querySelector('.sac-decline').addEventListener('click', function () {
      declineConsent();
      removeBanner();
    });
  }

  // ---------------------------------------------------------------- interaction layer
  // One delegated layer measures the whole site. Markup opts in with data attributes:
  //   data-cta / data-track="id"     a link or button (cta_click; untagged header/nav/footer links -> nav_click)
  //   data-track-promo="id" + data-promo-slot   the founding offer (view_promotion / select_promotion)
  //   data-track-form="id"           a lead form (lead_form_view, lead_form_start; pages report the result)
  //   data-track-details="faq|figures" + data-track-id   a <details> (details_open)
  //   data-share-method="whatsapp|linkedin|copy_link"     share
  // Only fixed ids chosen in the markup are sent: never link text, typed text, names, emails or figures.
  var once = {};
  function onceKey(k) { if (once[k]) return false; once[k] = 1; return true; }
  function attr(el, n) { return (el && el.getAttribute && el.getAttribute(n)) || ''; }
  function sectionOf(el) {
    var s = el && el.closest && el.closest('[data-track-section],section[id],header,footer,nav');
    if (!s) return 'body';
    if (s.getAttribute('data-track-section')) return s.getAttribute('data-track-section');
    if (s.id) return s.id;
    var c = s.className || '';
    if (/strip/.test(c) || s.closest('.si-strip,.strip')) return 'offer_strip';
    if (s.tagName === 'FOOTER' || s.closest('footer')) return 'footer';
    return 'masthead';
  }
  function linkType(href) {
    if (!href) return 'button';
    if (href.charAt(0) === '#') return 'anchor';
    if (/^mailto:/i.test(href)) return 'mailto';
    if (/^tel:/i.test(href)) return 'tel';
    if (/\.(md|txt|pdf|xml)(\?|#|$)/i.test(href)) return 'resource';
    try {
      var u = new URL(href, location.href);
      if (u.hostname === 'app.sampoornaintelligence.com') return 'app';
      if (u.hostname !== location.hostname) return 'outbound';
      if (u.pathname === location.pathname && u.hash) return 'anchor';
      return 'internal';
    } catch (e) { return 'internal'; }
  }
  function linkTarget(href) {
    if (!href) return '';
    if (/^mailto:/i.test(href)) return 'mailto';
    try {
      var u = new URL(href, location.href);
      if (u.hostname !== location.hostname) return u.hostname.slice(0, 100);
      return (u.pathname + (u.hash || '')).slice(0, 100);
    } catch (e) { return ''; }
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var share = t.closest('[data-share-method]');
    if (share) { track('share', { method: attr(share, 'data-share-method'), content_type: getPageType() }); return; }
    var el = t.closest('[data-track],[data-cta],a[href]');
    if (!el) return;
    var href = attr(el, 'href');
    var promo = el.closest('[data-track-promo]');
    if (promo) {
      track('select_promotion', { promotion_id: attr(promo, 'data-track-promo'), promotion_name: 'Founding offer', creative_slot: attr(promo, 'data-promo-slot') || 'unknown' });
    }
    var id = attr(el, 'data-track') || attr(el, 'data-cta');
    var lt = linkType(href);
    if (id) {
      track('cta_click', { cta_id: id.slice(0, 60), section: sectionOf(el), link_type: lt, link_target: linkTarget(href) });
    } else if (el.closest('header,nav,footer')) {
      track('nav_click', { nav_area: el.closest('footer') ? 'footer' : (el.closest('header') ? 'masthead' : 'nav'), link_type: lt, link_target: linkTarget(href) });
    } else if (lt === 'outbound' || lt === 'mailto' || lt === 'app') {
      track('cta_click', { cta_id: 'untagged_' + lt, section: sectionOf(el), link_type: lt, link_target: linkTarget(href) });
    }
    if (lt === 'resource') {
      var ext = (href.match(/\.(md|txt|pdf|xml)/i) || [])[1] || '';
      track('resource_open', { resource_type: /llms/i.test(href) ? 'llms_txt' : (ext.toLowerCase() === 'md' ? 'markdown' : ext.toLowerCase()), link_target: linkTarget(href) });
    }
  }, true);

  // <details>: questions, the figures fold-out, anything else ("toggle" does not bubble; capture works)
  var detailsIndex = typeof WeakMap === 'function' ? new WeakMap() : null;
  // Only a person opening it counts: page scripts open/close <details> too (the footer folds its groups on
  // every load), which used to send five details_open events per page view (fixed 30 Nov 2026).
  var lastSummary = { el: null, t: 0 };
  document.addEventListener('click', function (e) {
    var sm = e.target && e.target.closest && e.target.closest('summary');
    if (sm && sm.parentElement && sm.parentElement.tagName === 'DETAILS') lastSummary = { el: sm.parentElement, t: Date.now() };
  }, true);
  document.addEventListener('toggle', function (e) {
    var d = e.target;
    if (!d || d.tagName !== 'DETAILS' || !d.open) return;
    if (lastSummary.el !== d || Date.now() - lastSummary.t > 1500) return;
    var type = attr(d, 'data-track-details') || (/faq/.test(d.className) || d.closest('.faq,.faq-section') ? 'faq' : (/figures/.test(d.className) ? 'figures' : 'other'));
    var did = attr(d, 'data-track-id');
    if (!did) {
      var all = Array.prototype.slice.call(document.querySelectorAll('details'));
      did = type + '_' + (all.indexOf(d) + 1);
    }
    track('details_open', { details_type: type, details_id: did.slice(0, 60), section: sectionOf(d) });
  }, true);

  // things seen: offer, sections, forms (once per page, after a short dwell)
  function observeOnce(selector, ratio, dwell, cb) {
    if (typeof IntersectionObserver !== 'function') return;
    var timers = typeof WeakMap === 'function' ? new WeakMap() : null;
    var done = typeof WeakSet === 'function' ? new WeakSet() : null;
    if (!timers || !done) return;
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var el = en.target;
        if (done.has(el)) return;
        if (en.isIntersecting && en.intersectionRatio >= ratio) {
          if (!timers.has(el)) timers.set(el, setTimeout(function () { done.add(el); io.unobserve(el); cb(el); }, dwell));
        } else if (timers.has(el)) { clearTimeout(timers.get(el)); timers.delete(el); }
      });
    }, { threshold: [0, ratio] });
    var seen = new WeakSet();
    function scan() {
      document.querySelectorAll(selector).forEach(function (el) { if (!seen.has(el)) { seen.add(el); io.observe(el); } });
    }
    scan();
    return scan;
  }

  var FORM_SEL = 'form[data-track-form], form.lead-capture-form, form[data-founders-form]';
  function formId(form) {
    var id = attr(form, 'data-track-form') || attr(form, 'data-founders-form');
    if (!id && attr(form, 'data-lead-context')) id = 'seo_' + attr(form, 'data-lead-context').replace(/^insight:|^seo:/, '');
    return (id || 'form_' + getPageType()).replace(/[^a-z0-9_:-]/gi, '_').slice(0, 60);
  }
  function leadType(fid) {
    if (/ngo_profile/.test(fid)) return 'ngo_profile';
    if (/playbook/.test(fid)) return 'playbook';
    if (/vote/.test(fid)) return 'vote';
    if (/^homepage|walkthrough/.test(fid)) return 'walkthrough';
    return 'seo';
  }
  var startedForms = typeof WeakSet === 'function' ? new WeakSet() : null;
  var formStartAt = {};
  document.addEventListener('focusin', function (e) {
    var form = e.target && e.target.closest && e.target.closest(FORM_SEL);
    if (!form || !startedForms || startedForms.has(form)) return;
    startedForms.add(form);
    var fid = formId(form);
    formStartAt[fid] = Date.now();
    track('lead_form_start', { form_id: fid });
  }, true);

  function secondsBucket(fid) {
    var t0 = formStartAt[fid];
    if (!t0) return 'unknown';
    var s = (Date.now() - t0) / 1000;
    return s < 30 ? 'under_30s' : s < 120 ? '30s_2m' : s < 600 ? '2m_10m' : 'over_10m';
  }

  function startWatchers() {
    var rescans = [];
    rescans.push(observeOnce('[data-track-promo]', 0.5, 1000, function (el) {
      track('view_promotion', { promotion_id: attr(el, 'data-track-promo'), promotion_name: 'Founding offer', creative_slot: attr(el, 'data-promo-slot') || 'unknown' });
    }));
    rescans.push(observeOnce('main > section[id], [data-track-section]', 0.4, 1000, function (el) {
      var all = Array.prototype.slice.call(document.querySelectorAll('main > section[id], [data-track-section]'));
      track('section_view', { section: (attr(el, 'data-track-section') || el.id).slice(0, 60), section_index: all.indexOf(el) + 1 });
    }));
    rescans.push(observeOnce(FORM_SEL, 0.4, 800, function (el) { track('lead_form_view', { form_id: formId(el) }); }));
    if (typeof MutationObserver === 'function' && document.body) {
      var pending = false;
      new MutationObserver(function () {
        if (pending) return;
        pending = true;
        setTimeout(function () { pending = false; rescans.forEach(function (f) { if (f) f(); }); }, 300);
      }).observe(document.body, { childList: true, subtree: true });
    }
  }

  // scroll depth (25/50/75/100) and reading: guides count as read at 75% after 30 s on the page
  var t0Page = Date.now();
  var READING = { insight: 1, compliance: 1, state: 1, role: 1, compare: 1, entity: 1, method: 1 };
  var scrollTick = false;
  function onScroll() {
    if (scrollTick) return;
    scrollTick = true;
    (window.requestAnimationFrame || setTimeout)(function () {
      scrollTick = false;
      var h = document.documentElement.scrollHeight - window.innerHeight;
      if (h <= 0) return;
      var pct = Math.min(100, Math.round((window.scrollY / h) * 100));
      [25, 50, 75, 100].forEach(function (m) {
        if (pct >= m && onceKey('scroll_' + m)) track('scroll_depth', { percent_scrolled: m });
      });
      if (READING[getPageType()] && pct >= 75) {
        var secs = (Date.now() - t0Page) / 1000;
        if (secs >= 30 && onceKey('content_read')) {
          track('content_read', { read_time_bucket: secs < 60 ? '30s_1m' : secs < 180 ? '1m_3m' : 'over_3m' });
        }
      }
    });
  }
  window.addEventListener('scroll', onScroll, { passive: true });

  // errors (at most 5 a page; text scrubbed of links, emails and long numbers)
  var errorCount = 0;
  function scrub(m) {
    return String(m || '').replace(/https?:\/\/\S+/g, '[url]').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]').replace(/\d{5,}/g, '[n]').slice(0, 100);
  }
  function reportError(type, message) {
    if (errorCount >= 5) return;
    var m = scrub(message);
    if (!m || /^Script error\.?$/i.test(m)) return;
    errorCount++;
    track('exception', { description: m, error_type: type, fatal: false });
  }
  window.addEventListener('error', function (e) {
    if (e && e.filename && e.filename.indexOf(location.origin) !== 0) return; // extensions, third parties
    reportError('js', e && e.message);
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    reportError('promise', r && (r.message || r));
  });

  // Core Web Vitals, measured natively (no extra library): LCP, CLS, INP (largest interaction), FCP, TTFB
  function vital(name, value, good, poor) {
    if (!onceKey('vital_' + name)) return;
    var v = name === 'CLS' ? Math.round(value * 1000) : Math.round(value);
    var limit = name === 'CLS' ? value : value;
    track('web_vitals', { metric_name: name, metric_value: v, metric_rating: limit <= good ? 'good' : (limit <= poor ? 'needs_improvement' : 'poor') });
  }
  function startVitals() {
    if (typeof PerformanceObserver !== 'function') return;
    var lcp = 0, cls = 0, inp = 0;
    try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (en) { lcp = en.startTime; }); }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) {}
    try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (en) { if (!en.hadRecentInput) cls += en.value; }); }).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
    try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (en) { if (en.interactionId && en.duration > inp) inp = en.duration; }); }).observe({ type: 'event', buffered: true, durationThreshold: 40 }); } catch (e) {}
    try {
      var nav = performance.getEntriesByType('navigation')[0];
      if (nav) vital('TTFB', nav.responseStart, 800, 1800);
      var fcp = performance.getEntriesByName('first-contentful-paint')[0];
      if (fcp) vital('FCP', fcp.startTime, 1800, 3000);
      else new PerformanceObserver(function (l) { l.getEntries().forEach(function (en) { if (en.name === 'first-contentful-paint') vital('FCP', en.startTime, 1800, 3000); }); }).observe({ type: 'paint', buffered: true });
    } catch (e) {}
    var flush = function () {
      if (lcp) vital('LCP', lcp, 2500, 4000);
      vital('CLS', cls, 0.1, 0.25);
      if (inp) vital('INP', inp, 200, 500);
    };
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });
    window.addEventListener('pagehide', flush);
  }

  function startLayer() {
    startWatchers();
    startVitals();
    if (document.querySelector('meta[name="sampoorna-status"][content="404"]')) {
      var ref = document.referrer;
      var rt = !ref ? 'none' : (ref.indexOf(location.origin) === 0 ? 'internal' : 'external');
      track('page_not_found', { referrer_type: rt, missing_path: location.pathname.slice(0, 100) });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startLayer);
  else startLayer();

  var pageViewSentFor = null;

  window.SAMPOORNA_ANALYTICS = {
    track: track,
    grantConsent: grantConsent,
    declineConsent: declineConsent,
    hasConsent: hasConsent,
    loadPosthog: loadPosthog,
    loadGa4: loadGa4,
    loadAnalytics: loadAnalytics,
    getGaClientId: function () { return gaClientId; },
    getAiReferral: function () { var t = getAiTouch(); return t ? t.platform : null; },
    // Lead forms report their result here. Call leadSubmitted only after /api/contact accepted it.
    leadSubmitted: function (form, type) {
      var fid = String(form || 'form_' + getPageType()).replace(/[^a-z0-9_:-]/gi, '_').slice(0, 60);
      track('generate_lead', { form_id: fid, lead_type: type || leadType(fid), seconds_to_submit: secondsBucket(fid) });
    },
    leadFailed: function (form, failureType) {
      track('lead_form_fail', { form_id: String(form || '').slice(0, 60), failure_type: String(failureType || 'unknown').slice(0, 40) });
    },
    formError: function (form, field, errorType) {
      track('lead_form_error', { form_id: String(form || '').slice(0, 60), error_field: field || 'unknown', error_type: errorType || 'missing' });
    },
    newsletterSubscribed: function (form) {
      track('newsletter_subscribe', { form_id: String(form || 'newsletter').slice(0, 60) });
    },
    getSessionId: getSessionId,
    showConsentBanner: showConsentBanner,

    // One custom page_view per page load. PostHog records $pageview itself (capture_pageview) and
    // GA4 its own page_view (send_page_view), so neither is sent manually here — boot() and app.jsx
    // both call this on the homepage, which used to record the visit several times.
    pageView: function (pageName) {
      if (pageViewSentFor === location.pathname) return;
      pageViewSentFor = location.pathname;
      track('page_view', { page_name: pageName || getPageType() });
    },
    ngoSearch: function (ngoName, sector, state) {
      track('funder_check_select', { ngo_sector: sector || null, ngo_state: state || null });
    },
    funderCheckResult: function (sector, state, funderCount, readinessScore) {
      track('funder_check_result', {
        ngo_sector: sector || null,
        ngo_state: state || null,
        funder_count: funderCount || 0,
        readiness_score: readinessScore || 0,
      });
    },
    trialSignupClick: function (source) {
      track('cta_click', { cta_id: 'funder_check_' + String(source || 'walkthrough').slice(0, 40), section: 'funder_check', link_type: 'anchor', link_target: '/#book' });
    },
    askSampoornaQuestion: function (questionLength, category) {
      track('chat_question', { question_length: questionLength || 0, question_category: category || 'unknown' });
    },
    compliancePageView: function (topic) {
      track('compliance_page_view', { topic: topic || 'unknown' });
    },
    readinessCheckComplete: function (itemsOnRecord, sector, state) {
      track('readiness_check_complete', {
        items_on_record: itemsOnRecord || 0,
        sector: sector || null,
        state: state || null,
      });
    },
    scorecardShare: function (ngoSlug, score) {
      track('scorecard_view', { readiness_score: score || 0 });
    },
    dataDashboardView: function () {
      track('data_dashboard_view', {});
    },
    funderPortalSearch: function (sector, state) {
      track('funder_portal_search', { sector: sector || null, state: state || null });
    },
    ngoPageView: function (slug, sector, state, status) {
      track('ngo_profile_view', { ngo_sector: sector || null, ngo_state: state || null, profile_status: status || 'found' });
    },
    llmReferrer: function (props) {
      track('llm_referrer', props || {});
    },
    foundersConnectClick: function (source) {
      track('cta_click', { cta_id: 'connect_' + String(source || 'unknown').slice(0, 40), section: 'body', link_type: 'anchor', link_target: '/#book' });
    },
    error: function (type, message) { reportError('api_' + String(type || 'unknown').slice(0, 30), message); },
  };

  function boot() {
    if (hasConsent()) {
      loadAnalytics();
      window.SAMPOORNA_ANALYTICS.pageView();
    } else if (!hasDeclined()) {
      // Wait for body so banner can mount
      if (document.body) {
        showConsentBanner();
      } else {
        document.addEventListener('DOMContentLoaded', showConsentBanner);
      }
    }
  }

  window.addEventListener('sampoorna:consent-granted', function () {
    var already = hasConsent() && (posthogReady || gaStarted);
    grantConsent();
    loadAnalytics();
    if (!already) window.SAMPOORNA_ANALYTICS.pageView();
  });

  ensureConfig(boot);
})();
