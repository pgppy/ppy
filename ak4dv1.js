// ============================================================================
// ak4d.js — AK4D (ak4d.us.com) member deposit QRIS INSTANT
// Halaman: userarea.php?welcome (desktop) & /m/userarea.php?welcome (mobile)
// Form deposit AJAX → data.php?form=deposit / mdata.php?form=deposit
// Tab pertama di #depo-nav-pills (kiri, sebelum TSPAY/dll)
// Embed: <script src=".../ak4d.js?store_key=sk_xxx&min_depo=10000&max_depo=10000000"></script>
// Opsional: skip_store_key=1 → tab/panel tanpa health & tanpa store_key ke SDK (uji UI)
// Health: payment-health-v2 (X-Store-Key) — dilewati jika skip_store_key
// ============================================================================
(function () {
    'use strict';

    if (window.top !== window) return;
    if (window.__AK4D_QRIS_BOOTED__) return;
    window.__AK4D_QRIS_BOOTED__ = true;

    const LOG = '[AK4D-QRIS]';
    const VERSION = '1.0.3';
    const TAB_LI_ID = 'ak4d-poppay-tab';
    const PANE_ID = 'depoPOPPAY';
    const PANEL_INNER_ID = 'ak4d-poppay-panel';
    const SDK_URL = 'https://cdn.jsdelivr.net/npm/@poppackage/pg-ppy-sdk@1.0.0/dist/qris-sdk.umd.js';
    const PAYMENT_HEALTH_TTL = 30000;

    const params = new URLSearchParams(
        (document.currentScript && document.currentScript.src || '').split('?')[1] || ''
    );
    const PREVIEW = window.__AK4D_PREVIEW__ === true || params.get('preview') === '1';

    function parseBool(raw, fallback) {
        if (raw == null || raw === '') return !!fallback;
        const v = String(raw).trim().toLowerCase();
        if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
        if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
        return !!fallback;
    }

    const SKIP_STORE_KEY = parseBool(
        params.get('skip_store_key'),
        window.__AK4D_SKIP_STORE_KEY__ === true ||
        (window.AK4D_PG_CONFIG && window.AK4D_PG_CONFIG.SKIP_STORE_KEY === true)
    );

    const CFG = {
        STORE_KEY: (params.get('store_key') || window.__AK4D_STORE_KEY__ || '').trim(),
        HEALTH_BASE: 'https://payment.pg-poppay.com',
        MIN_AMOUNT: parseInt(params.get('min_depo') || '10000', 10),
        MAX_AMOUNT: parseInt(params.get('max_depo') || '10000000', 10),
        AMOUNTS: [10000, 20000, 50000, 100000, 200000, 500000, 1000000, 5000000, 10000000],
    };

    let paymentHealthCache = null;
    let paymentHealthCacheKey = '';
    let paymentHealthCacheAt = 0;
    let healthFlight = null;
    let healthOk = null;
    let payLock = false;
    let showingQr = false;
    let holdOurs = true;
    let hookedDeposit = false;
    let bootTimer = null;
    let bootInFlight = false;
    let injectReady = false;
    let usernameHtmlScanned = false;

    console.log(LOG, 'v' + VERSION, 'boot', location.pathname);

    function scheduleBoot(delayMs) {
        const ms = delayMs == null ? 250 : delayMs;
        if (bootTimer) clearTimeout(bootTimer);
        bootTimer = setTimeout(function () {
            bootTimer = null;
            void boot();
        }, ms);
    }

    function getScriptSrc() {
        try {
            const cur = document.currentScript;
            if (cur && cur.src) return cur.src;
            const scripts = Array.from(document.querySelectorAll('script[src]')).map((s) => s.src).reverse();
            return scripts.find((u) => /ak4d\.js(\?|$)/i.test(u)) || '';
        } catch (_) {
            return '';
        }
    }

    function getParam(name) {
        try {
            const src = getScriptSrc();
            if (!src) return null;
            return new URL(src, location.href).searchParams.get(name);
        } catch (_) {
            return null;
        }
    }

    if (!params.get('min_depo')) {
        const m = parseInt(getParam('min_depo') || '', 10);
        if (m > 0) CFG.MIN_AMOUNT = m;
    }
    if (!params.get('max_depo')) {
        const x = parseInt(getParam('max_depo') || '', 10);
        if (x > 0) CFG.MAX_AMOUNT = x;
    }
    CFG.AMOUNTS = CFG.AMOUNTS.filter((n) => n >= CFG.MIN_AMOUNT && n <= CFG.MAX_AMOUNT);
    if (!CFG.AMOUNTS.length) CFG.AMOUNTS = [CFG.MIN_AMOUNT];

    if (SKIP_STORE_KEY) {
        console.log(LOG, 'skip_store_key ON — health bypass, store_key tidak dikirim ke SDK');
    } else if (CFG.STORE_KEY) {
        console.log(LOG, 'store_key loaded');
    }

    function onShell() {
        const p = (location.pathname || '').toLowerCase();
        if (p.indexOf('userarea.php') === -1) return false;
        if (/mimin|adminarea/i.test(p)) return false;
        return true;
    }

    function isMobileShell() {
        return /\/m\//i.test(location.pathname) || /\/m\/userarea/i.test(location.pathname) || window.innerWidth < 768;
    }

    function onDepositView() {
        if (!onShell()) return false;
        const q = location.search || '';
        if (/[?&]deposit/i.test(q)) return true;
        const dep = document.getElementById('deposit');
        if (dep && dep.classList.contains('active')) return true;
        return !!document.getElementById('depo-nav-pills');
    }

    function rememberHealth(ok) {
        paymentHealthCache = ok;
        paymentHealthCacheKey = CFG.STORE_KEY;
        paymentHealthCacheAt = Date.now();
        healthOk = ok;
        return ok;
    }

    async function checkPaymentHealth() {
        if (PREVIEW || SKIP_STORE_KEY) return rememberHealth(true);
        if (!CFG.STORE_KEY) {
            console.warn(LOG, 'store_key missing');
            return rememberHealth(false);
        }
        const now = Date.now();
        if (
            paymentHealthCache !== null &&
            paymentHealthCacheKey === CFG.STORE_KEY &&
            (now - paymentHealthCacheAt) < PAYMENT_HEALTH_TTL
        ) {
            return paymentHealthCache;
        }
        if (healthFlight) return healthFlight;
        healthFlight = (async () => {
            const ac = new AbortController();
            const t = setTimeout(function () { ac.abort(); }, 8000);
            try {
                const base = CFG.HEALTH_BASE.replace(/\/+$/, '');
                const res = await fetch(base + '/api/payment-health-v2', {
                    method: 'GET',
                    cache: 'no-store',
                    headers: { Accept: 'application/json', 'X-Store-Key': CFG.STORE_KEY },
                    signal: ac.signal,
                });
                const body = await res.json().catch(() => ({}));
                const ok = res.ok && body && body.success === true;
                return rememberHealth(ok);
            } catch (err) {
                console.warn(LOG, 'health failed', err && err.message ? err.message : err);
                return rememberHealth(false);
            } finally {
                clearTimeout(t);
                healthFlight = null;
            }
        })();
        return healthFlight;
    }

    function isValidUser(t) {
        return /^[a-zA-Z0-9_]{3,32}$/.test(String(t || '').trim());
    }

    function pickUsername(raw) {
        let t = String(raw || '').replace(/\s+/g, ' ').trim();
        if (isValidUser(t)) return t;
        const m = t.match(/[a-zA-Z0-9_]{3,32}/g) || [];
        for (let i = m.length - 1; i >= 0; i--) {
            if (isValidUser(m[i])) return m[i];
        }
        return '';
    }

    function readUsername() {
            const sels = [
            '.navbar-right strong',
            '.nav.navbar-nav.navbar-right strong',
            'a[href*="toMyAccount"] strong',
            '.col-xs-6 span[style*="font-weight:bold"]',
        ];
        for (let i = 0; i < sels.length; i++) {
            const el = document.querySelector(sels[i]);
            const u = pickUsername(el && el.textContent);
            if (u) return u;
        }
        const mobUser = document.querySelector('.col-xs-6 a[href*="memo"]');
        if (mobUser && mobUser.parentElement) {
            const sib = mobUser.parentElement.querySelector('span[style*="font-weight:bold"]');
            const u2 = pickUsername(sib && sib.textContent);
            if (u2) return u2;
        }
        if (!usernameHtmlScanned) {
            usernameHtmlScanned = true;
            try {
                const html = document.documentElement.innerHTML;
                const m1 = html.match(/var\s+username\s*=\s*['"]([^'"]+)['"]/i);
                if (m1 && isValidUser(m1[1])) return m1[1];
                const m2 = html.match(/toMyAccount\(\)[^<]*<[^>]*>\s*<strong>([^<]+)</i);
                if (m2 && isValidUser(m2[1])) return m2[1];
            } catch (_) { /* ignore */ }
        }
        return '';
    }

    function depositPills() {
        return document.getElementById('depo-nav-pills') || document.getElementById('depo-nav-pills-m');
    }

    function depositTabContent() {
        const pills = depositPills();
        if (!pills) return null;
        const body = pills.closest('.panel-body') || pills.parentElement;
        if (!body) return null;
        let tc = body.querySelector(':scope > .tab-content');
        if (!tc) tc = body.querySelector('.tab-content');
        return tc;
    }

    function ensureStyle() {
        if (document.getElementById('ak4d-qris-style')) return;
        const st = document.createElement('style');
        st.id = 'ak4d-qris-style';
        const mob = isMobileShell() || window.innerWidth < 768;
        st.textContent =
            '#' + TAB_LI_ID + ' a strong{color:#00c853!important}' +
            '#' + TAB_LI_ID + '.active a strong{color:#69f0ae!important}' +
            '#' + PANEL_INNER_ID + '{background:#1a1c1e;color:#eee;padding:' + (mob ? '12px' : '16px') + ';border-radius:8px;border:1px solid rgba(0,200,83,.35);margin-bottom:8px;font-size:' + (mob ? '12px' : '13px') + '}' +
            '#' + PANEL_INNER_ID + ' h4{margin:0 0 8px;color:#69f0ae;font-size:' + (mob ? '14px' : '16px') + '}' +
            '#' + PANEL_INNER_ID + ' label{display:block;margin:8px 0 4px;color:#bbb}' +
            '#' + PANEL_INNER_ID + ' input[type=text],#' + PANEL_INNER_ID + ' input.ak4d-amt{width:100%;box-sizing:border-box;padding:10px;border:1px solid #444;border-radius:4px;background:#111;color:#fff}' +
            '#' + PANEL_INNER_ID + ' .ak4d-chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}' +
            '#' + PANEL_INNER_ID + ' .ak4d-chip{padding:8px 10px;border:1px solid rgba(0,200,83,.4);background:rgba(0,200,83,.08);color:#fff;border-radius:4px;cursor:pointer;font-size:12px}' +
            '#' + PANEL_INNER_ID + ' .ak4d-chip.active{background:#00c853;color:#000;font-weight:700}' +
            '#' + PANEL_INNER_ID + ' .ak4d-pay{width:100%;margin-top:10px;padding:12px;background:#00c853;color:#000;border:none;border-radius:4px;font-weight:700;cursor:pointer}' +
            '#' + PANEL_INNER_ID + ' .ak4d-pay:disabled{opacity:.55;cursor:not-allowed}' +
            '#' + PANEL_INNER_ID + ' #ak4d-qris-frame iframe{width:100%!important;min-height:' + (mob ? '480px' : '560px') + '!important;border:0}' +
            '@media (max-width:767px){#depo-nav-pills > li > a{padding-left:8px!important;padding-right:8px!important;font-size:11px}}';
        document.head.appendChild(st);
    }

    function teardown() {
        injectReady = false;
        const tab = document.getElementById(TAB_LI_ID);
        if (tab) tab.remove();
        const pane = document.getElementById(PANE_ID);
        if (pane) pane.remove();
    }

    function clearNativeActive(ul) {
        if (!ul) return;
        ul.querySelectorAll('li.active').forEach((li) => {
            if (li.id !== TAB_LI_ID) li.classList.remove('active');
        });
    }

    function hideNativePanes(tabContent) {
        if (!tabContent) return;
        tabContent.querySelectorAll('.tab-pane').forEach((pane) => {
            if (pane.id === PANE_ID) return;
            pane.classList.remove('in', 'active');
            pane.style.display = 'none';
        });
    }

    function ourPaneActive() {
        const pane = document.getElementById(PANE_ID);
        const tab = document.getElementById(TAB_LI_ID);
        return !!(pane && pane.classList.contains('active') && tab && tab.classList.contains('active'));
    }

    function showOurPane(tabContent) {
        const pane = document.getElementById(PANE_ID);
        if (!pane || !tabContent) return;
        if (holdOurs && ourPaneActive()) return;
        hideNativePanes(tabContent);
        pane.classList.add('in', 'active');
        pane.style.display = 'block';
        const ul = depositPills();
        if (ul) {
            clearNativeActive(ul);
            const tab = document.getElementById(TAB_LI_ID);
            if (tab) tab.classList.add('active');
        }
        try {
            sessionStorage.setItem('activeTab', 'depopoppay');
        } catch (_) { /* ignore */ }
    }

    function releaseNativePanes(tabContent) {
        if (!tabContent) return;
        const our = document.getElementById(PANE_ID);
        if (our) {
            our.classList.remove('in', 'active');
            our.style.display = 'none';
        }
        tabContent.querySelectorAll('.tab-pane').forEach((pane) => {
            if (pane.id === PANE_ID) return;
            pane.style.display = '';
        });
        const bank = document.getElementById('depobank');
        if (bank) {
            bank.classList.add('in', 'active');
        }
    }

    function setAmount(n, btn) {
        const el = document.getElementById('ak4d-amount');
        if (el) el.value = Number(n).toLocaleString('id-ID');
        document.querySelectorAll('#' + PANEL_INNER_ID + ' .ak4d-chip').forEach((b) => b.classList.remove('active'));
        if (btn) btn.classList.add('active');
    }

    function selectedAmount() {
        const el = document.getElementById('ak4d-amount');
        return parseInt(String(el && el.value || '').replace(/\D/g, ''), 10) || 0;
    }

    function resetQrForm() {
        showingQr = false;
        payLock = false;
        const form = document.getElementById('ak4d-form-wrap');
        const qr = document.getElementById('ak4d-qr-wrap');
        const frame = document.getElementById('ak4d-qris-frame');
        const result = document.getElementById('ak4d-qris-result');
        const pay = document.getElementById('ak4d-pay-btn');
        if (form) form.style.display = '';
        if (qr) qr.style.display = 'none';
        if (frame) frame.innerHTML = '';
        if (result) result.innerHTML = '';
        if (pay) {
            pay.disabled = false;
            pay.textContent = 'Generate QR Code';
        }
    }

    async function renderPanel(pane) {
        const user = readUsername();
        const chips = CFG.AMOUNTS.map((n) =>
            '<button type="button" class="ak4d-chip" data-amt="' + n + '">' + n.toLocaleString('id-ID') + '</button>'
        ).join('');
        pane.innerHTML =
            '<div id="' + PANEL_INNER_ID + '">' +
            '<div id="ak4d-form-wrap">' +
            '<h4>QRIS INSTANT</h4>' +
            '<p style="margin:0 0 10px;color:#aaa">Min. ' + CFG.MIN_AMOUNT.toLocaleString('id-ID') + ' — Otomatis masuk saldo</p>' +
            '<label>Username</label>' +
            '<input id="ak4d-user" type="text" readonly value="' + (user || '').replace(/"/g, '&quot;') + '">' +
            '<label>Nominal (Rp)</label>' +
            '<input id="ak4d-amount" class="ak4d-amt" type="text" inputmode="numeric" placeholder="Contoh: 50.000">' +
            '<div class="ak4d-chips">' + chips + '</div>' +
            '<button type="button" class="ak4d-pay" id="ak4d-pay-btn">Generate QR Code</button>' +
            '</div>' +
            '<div id="ak4d-qr-wrap" style="display:none">' +
            '<div id="ak4d-qris-frame"></div>' +
            '<div id="ak4d-qris-result"></div>' +
            '</div>' +
            '</div>';
        pane.querySelectorAll('.ak4d-chip').forEach((btn) => {
            btn.addEventListener('click', () => setAmount(parseInt(btn.getAttribute('data-amt'), 10), btn));
        });
        const pay = document.getElementById('ak4d-pay-btn');
        if (pay) pay.addEventListener('click', onPay);
        const amt = document.getElementById('ak4d-amount');
        if (amt) {
            amt.addEventListener('input', function () {
                const v = parseInt(String(amt.value).replace(/\D/g, ''), 10);
                if (v) amt.value = v.toLocaleString('id-ID');
            });
        }
        let tries = 0;
        const syncUser = function () {
            tries++;
            const field = document.getElementById('ak4d-user');
            const u = readUsername();
            if (field && u && !field.value) field.value = u;
            if ((!u || !field || !field.value) && tries < 12) setTimeout(syncUser, 500);
        };
        setTimeout(syncUser, 300);
    }

    function loadQrisSDK() {
        return new Promise((resolve, reject) => {
            if (window.QrisSDK) {
                resolve();
                return;
            }
            const script = document.createElement('script');
            script.src = SDK_URL;
            script.onload = () => resolve();
            script.onerror = () => reject(new Error('Gagal memuat QR SDK'));
            (document.head || document.documentElement).appendChild(script);
        });
    }

    async function onPay() {
        if (payLock) return;
        payLock = true;
        const user = (document.getElementById('ak4d-user') || {}).value || readUsername();
        const amount = selectedAmount();
        if (!user) {
            payLock = false;
            alert('Username tidak ditemukan. Silakan refresh / login ulang.');
            return;
        }
        if (amount < CFG.MIN_AMOUNT || amount > CFG.MAX_AMOUNT) {
            payLock = false;
            alert('Nominal antara ' + CFG.MIN_AMOUNT.toLocaleString('id-ID') + ' dan ' + CFG.MAX_AMOUNT.toLocaleString('id-ID'));
            return;
        }
        const ok = await checkPaymentHealth();
        if (!ok) {
            payLock = false;
            alert('QRIS instant sedang tidak tersedia. Coba lagi nanti.');
            return;
        }
        if (PREVIEW) {
            payLock = false;
            alert('Preview: QR tidak dibuat (' + user + ', Rp ' + amount.toLocaleString('id-ID') + ')');
            return;
        }
        const pay = document.getElementById('ak4d-pay-btn');
        if (pay) {
            pay.disabled = true;
            pay.textContent = 'Membuat QR...';
        }
        try {
            await loadQrisSDK();
            if (!window.QrisSDK) throw new Error('QR SDK tidak tersedia');
            showingQr = true;
            const form = document.getElementById('ak4d-form-wrap');
            const qr = document.getElementById('ak4d-qr-wrap');
            if (form) form.style.display = 'none';
            if (qr) qr.style.display = 'block';
            const invoice = 'AK4D' + Date.now();
            const payment = new window.QrisSDK(Object.assign({
                healthCheckEnabled: false,
                amount: amount,
                invoice: invoice,
                notes: 'QRIS ' + invoice,
                username: user,
                payor_name: user,
                payor_email: '',
                displayMode: 'inline',
                containerId: 'ak4d-qris-frame',
                resultContainerId: 'ak4d-qris-result',
                onSuccess: function () {
                    const result = document.getElementById('ak4d-qris-result');
                    if (result) result.innerHTML = '<p style="color:#69f0ae">Pembayaran berhasil. Deposit diproses.</p>';
                    setTimeout(resetQrForm, 8000);
                },
                onFailed: function () {
                    alert('Gagal membuat QR. Coba lagi.');
                    resetQrForm();
                },
                onCancel: function () { resetQrForm(); },
            }, SKIP_STORE_KEY || !CFG.STORE_KEY ? {} : {
                storeKey: CFG.STORE_KEY,
                store_key: CFG.STORE_KEY,
            }));
            payment.openPayment();
        } catch (err) {
            console.warn(LOG, err);
            alert((err && err.message) || 'Gagal membuat QR.');
            resetQrForm();
        }
    }

    function pinOurTabFirst(ul, tabLi) {
        if (!ul || !tabLi || tabLi.parentElement !== ul) return;
        const breakEl = document.getElementById('depo-row-break') || document.getElementById('depo-row-break-m');
        if (breakEl && breakEl.parentElement === ul) {
            if (tabLi.nextElementSibling !== breakEl && tabLi !== breakEl.nextElementSibling) {
                ul.insertBefore(tabLi, breakEl.nextElementSibling || breakEl);
            }
            if (ul.firstElementChild !== tabLi && ul.firstElementChild !== breakEl) {
                ul.insertBefore(tabLi, ul.firstChild);
            }
            return;
        }
        if (ul.firstElementChild !== tabLi) {
            ul.insertBefore(tabLi, ul.firstChild);
        }
    }

    function onOurTabClick(ev) {
        holdOurs = true;
        const tabContent = depositTabContent();
        showOurPane(tabContent);
        if (ev) {
            ev.preventDefault();
        }
    }

  function bindPills(ul, tabContent) {
    if (ul.dataset.ak4dBound) return;
    ul.dataset.ak4dBound = '1';
    ul.addEventListener('click', function (ev) {
      const a = ev.target.closest('a[data-toggle="tab"], a[data-toggle="pill"]');
      if (!a || !ul.contains(a)) return;
      const href = a.getAttribute('href') || '';
      if (href === '#' + PANE_ID) {
        holdOurs = true;
        showOurPane(tabContent);
        return;
      }
      holdOurs = false;
      releaseNativePanes(tabContent);
    }, true);
  }

    function ensureTabLi(ul) {
        let tabLi = document.getElementById(TAB_LI_ID);
        if (tabLi && tabLi.parentElement !== ul) {
            tabLi.remove();
            tabLi = null;
        }
        if (!tabLi) {
            tabLi = document.createElement('li');
            tabLi.id = TAB_LI_ID;
            tabLi.innerHTML =
                '<a data-toggle="tab" href="#' + PANE_ID + '" style="padding-left:10px;padding-right:10px">' +
                '<strong>QRIS INSTANT</strong>' +
                '</a>';
            const anchor = tabLi.querySelector('a');
            if (anchor) anchor.addEventListener('click', onOurTabClick);
            ul.appendChild(tabLi);
        }
        pinOurTabFirst(ul, tabLi);
        return tabLi;
    }

    async function placeInject() {
        const ul = depositPills();
        const tabContent = depositTabContent();
        if (!ul || !tabContent) return false;

        ensureStyle();
        bindPills(ul, tabContent);
        const tabLi = ensureTabLi(ul);

        let pane = document.getElementById(PANE_ID);
        if (!pane) {
            pane = document.createElement('div');
            pane.id = PANE_ID;
            pane.className = 'tab-pane fade';
            tabContent.insertBefore(pane, tabContent.firstChild);
            await renderPanel(pane);
        }

        if (holdOurs || (!showingQr && tabLi.classList.contains('active'))) {
            showOurPane(tabContent);
        }
        return true;
    }

    function hookDepositLoader() {
        if (hookedDeposit) return;
        const names = ['getDeposit'];
        let hit = false;
        names.forEach((fn) => {
            if (typeof window[fn] !== 'function') return;
            const orig = window[fn];
            window[fn] = function () {
                injectReady = false;
                const out = orig.apply(this, arguments);
                scheduleBoot(400);
                scheduleBoot(1200);
                return out;
            };
            hit = true;
        });
        if (hit) hookedDeposit = true;
    }

    async function boot() {
        if (bootInFlight) return;
        if (!onShell()) {
            teardown();
            return;
        }
        bootInFlight = true;
        try {
            hookDepositLoader();
            const ok = await checkPaymentHealth();
            if (!ok) {
                teardown();
                return;
            }
            const placed = await placeInject();
            if (placed) injectReady = true;
        } finally {
            bootInFlight = false;
        }
    }

    function start() {
        void boot();
        if (window.__AK4D_QRIS_WATCH__) return;
        window.__AK4D_QRIS_WATCH__ = true;

        document.addEventListener('click', function (ev) {
            const chip = ev.target.closest && ev.target.closest('#' + PANEL_INNER_ID + ' .ak4d-chip');
            if (chip) {
                ev.preventDefault();
                setAmount(parseInt(chip.getAttribute('data-amt'), 10), chip);
            }
        }, true);

        function watchDepositBox() {
            const box = document.getElementById('deposit_form') || document.querySelector('.deposit-wrap, #deposit');
            if (!box || box.dataset.ak4dDepObs) return;
            box.dataset.ak4dDepObs = '1';
            const depObs = new MutationObserver(function () {
                if (!onShell() || healthOk !== true) return;
                injectReady = false;
                scheduleBoot(300);
            });
            depObs.observe(box, { childList: true });
        }
        watchDepositBox();

        document.addEventListener('click', function (ev) {
            const dep = ev.target.closest && ev.target.closest('#menu_dashboard_deposit, a[href="#deposit"]');
            if (dep) {
                holdOurs = true;
                scheduleBoot(600);
            }
        }, true);

        if (typeof window.toDeposit === 'function' && !window.__ak4dToDepositHooked__) {
            window.__ak4dToDepositHooked__ = true;
            const origTo = window.toDeposit;
            window.toDeposit = function () {
                holdOurs = true;
                injectReady = false;
                const r = origTo.apply(this, arguments);
                scheduleBoot(500);
                return r;
            };
        }

        let pollTicks = 0;
        const pollId = setInterval(function () {
            if (!onShell()) return;
            if (injectReady) {
                clearInterval(pollId);
                return;
            }
            pollTicks++;
            if (pollTicks > 25) {
                clearInterval(pollId);
                return;
            }
            scheduleBoot(0);
        }, 4000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
