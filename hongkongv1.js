// ============================================================================
// Hongkongtoto.co — QRIS Auto: desktop lobby?page=cashier (#bankCategory), mobile /cashier (#bankTabs).
// Tab pertama di #bankCategory, di atas Bank Transfer.
// Klik tab tidak pindah halaman. Form tampil di kolom kanan kasir.
// Embed: <script src="...hongkongtoto.js?store_key=sk_xxx"></script>
// ============================================================================

(function () {
    'use strict';

    if (window.top !== window) return;
    if (window.__HKT_QRIS_BOOTED__) return;
    window.__HKT_QRIS_BOOTED__ = true;

    const LOG = '[HKT-QRIS]';
    const VERSION = '1.0.4';
    const TAB_ID = 'hkt-qris-tab';
    const PANEL_ID = 'hkt-qris-panel';

    const params = new URLSearchParams(
        (document.currentScript && document.currentScript.src || '').split('?')[1] || ''
    );
    const PREVIEW = window.__HKT_PREVIEW__ === true || params.get('preview') === '1';
    const CFG = {
        STORE_KEY: (params.get('store_key') || window.__HKT_STORE_KEY__ || '').trim(),
        HEALTH_BASE: 'https://payment.pg-poppay.com',
        MIN_AMOUNT: parseInt(params.get('min_depo') || '25000', 10),
        MAX_AMOUNT: parseInt(params.get('max_depo') || '10000000', 10),
        AMOUNTS: [10000, 20000, 25000, 50000, 100000, 200000, 500000, 1000000],
    };
    const PAYMENT_HEALTH_TTL = 30000;
    const SDK_URL = 'https://cdn.jsdelivr.net/npm/@poppackage/pg-ppy-sdk@1.0.0/dist/qris-sdk.umd.js';

    let paymentHealthCache = null;
    let paymentHealthCacheKey = '';
    let paymentHealthCacheAt = 0;
    let healthFlight = null;
    let holdOurs = true;
    let opening = false;
    let showingQr = false;
    let payLock = false;
    let healthOk = null;

    console.log(LOG, 'v' + VERSION, 'boot', location.pathname);

    function onShell() {
        const path = location.pathname;
        if (path === '/cashier') return true;
        if (path === '/lobby' || path === '/lobby/') {
            return (
                /page=cashier/i.test(location.search) ||
                !!document.getElementById('bankCategory') ||
                !!document.getElementById('bankTabs')
            );
        }
        return false;
    }

    function looksEncrypted(u) {
        return /^[A-Za-z0-9+/=]{16,}$/.test(u) && !/[@.]/.test(u);
    }

    /** Ambil username sebelum "IDR", bukan teks menu dropdown. */
    function parseUsernameFromText(raw) {
        const t = String(raw || '').replace(/\s+/g, ' ').trim();
        if (!t || /ganti password|logout/i.test(t) && !/\bIDR\b/.test(t)) return '';
        const m = t.match(/(?:^|\s)([A-Za-z0-9._-]{3,32})\s+IDR\b/i);
        if (m) return m[1];
        const labeled = t.match(/Username\s*:\s*([A-Za-z0-9._-]{3,32})/i);
        return labeled ? labeled[1] : '';
    }

    function readUsername() {
        const mob = document.querySelector('.mb-lobby-username');
        const fromMob = mob && (mob.textContent || '').trim();
        if (fromMob && !looksEncrypted(fromMob)) return fromMob;
        const cur = document.getElementById('current-user');
        if (cur) {
            const link = cur.querySelector('a.dropdown-toggle, a.options, a[data-toggle="dropdown"]');
            const fromLink = parseUsernameFromText(link && link.innerText);
            if (fromLink) return fromLink;
            const fromCur = parseUsernameFromText(cur.innerText);
            if (fromCur) return fromCur;
        }
        const b2b = document.getElementById('b2b-username');
        const fromB2b = b2b && (b2b.value || b2b.textContent || '').trim();
        if (fromB2b && !looksEncrypted(fromB2b)) return fromB2b;
        const right = document.querySelector('ul.nav.navbar-nav.quick-actions.rightz');
        const fromNav = parseUsernameFromText(right && right.innerText);
        if (fromNav) return fromNav;
        return parseUsernameFromText(document.body && document.body.innerText) || '';
    }

    function rememberHealth(ok) {
        paymentHealthCache = ok;
        paymentHealthCacheKey = CFG.STORE_KEY;
        paymentHealthCacheAt = Date.now();
        healthOk = ok;
        return ok;
    }

    async function checkPaymentHealth() {
        if (PREVIEW) return rememberHealth(true);
        if (!CFG.STORE_KEY) return rememberHealth(false);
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
            try {
                const res = await fetch(CFG.HEALTH_BASE + '/api/payment-health-v2', {
                    method: 'GET',
                    cache: 'no-store',
                    headers: { 'X-Store-Key': CFG.STORE_KEY, 'Accept': 'application/json' },
                });
                const body = await res.json().catch(() => null);
                return rememberHealth(!!(res.ok && body && body.success === true));
            } catch (err) {
                console.warn(LOG, 'health failed', err && err.message);
                return rememberHealth(false);
            } finally {
                healthFlight = null;
            }
        })();
        return healthFlight;
    }

    function resolveQrLogo() {
        const path = '/assets/menu-icon/qr-payment.png';
        const tabs = document.getElementById('bankTabs');
        if (tabs) {
            const peer = tabs.querySelector('button img.menu-icon[src*="qr"], button img[src*="qr-payment"]');
            const src = peer && peer.getAttribute('src');
            if (src) {
                if (src.startsWith('/')) return src;
                try {
                    return new URL(src, location.origin).pathname.endsWith('qr-payment.png')
                        ? new URL(src, location.origin).pathname
                        : path;
                } catch (_) {}
            }
        }
        return path;
    }

    function absAsset(path) {
        const p = path || resolveQrLogo();
        if (/^https?:\/\//i.test(p)) return p;
        try {
            return new URL(p, location.origin).href;
        } catch (_) {
            return p;
        }
    }

    function wireTabIcon(btn) {
        const img = btn && btn.querySelector('img.menu-icon');
        if (!img) return;
        const fallback = absAsset(resolveQrLogo());
        img.addEventListener('error', function onErr() {
            img.removeEventListener('error', onErr);
            if (img.src !== fallback) img.src = fallback;
        }, { once: true });
    }

    /** Mobile: class tab-pcjaa + ::before theme = ikon QR dobel & membesar. */
    function normalizeMobileTab(btn) {
        if (!btn || btn.id !== TAB_ID) return;
        btn.classList.remove('tab-pcjaa');
        btn.classList.add('hkt-qris-mtab');
        btn.style.backgroundImage = 'none';
        const imgs = btn.querySelectorAll('img');
        for (let i = 1; i < imgs.length; i++) imgs[i].remove();
        const img = btn.querySelector('img');
        if (img) {
            img.classList.add('menu-icon');
            img.removeAttribute('style');
            img.width = 40;
            img.height = 40;
        }
    }

    function ensureStyle() {
        if (document.getElementById('hkt-qris-style')) return;
        const style = document.createElement('style');
        style.id = 'hkt-qris-style';
        style.textContent = [
            'html.hkt-scroll,html.hkt-scroll body{overflow-y:auto!important;height:auto!important;position:static!important;touch-action:pan-y!important}',
            '@media (max-width:800px){html,body,#wrap,#content,.overflow-visible,.pg-container{overflow:visible!important;overflow-y:visible!important;height:auto!important;max-height:none!important;position:static!important}}',
            '#bankTabs button#' + TAB_ID + '::before,#bankTabs button#' + TAB_ID + '::after{display:none!important;content:none!important;background:none!important}',
            '#bankTabs button#' + TAB_ID + '{background-image:none!important;background-size:0!important;position:relative;overflow:visible}',
            '#bankTabs button#' + TAB_ID + ' img{display:block!important;width:40px!important;height:40px!important;max-width:40px!important;max-height:40px!important;margin:0 auto 6px!important;object-fit:contain!important;position:static!important;transform:none!important;opacity:1!important}',
            '#bankTabs button#' + TAB_ID + ' img ~ img{display:none!important}',
            '#bankTabs button#' + TAB_ID + ' .category-title{display:block;font-size:11px;line-height:1.2}',
            '#' + TAB_ID + '.hkt-on{background:#f6d365!important;color:#1a1a1a!important;box-shadow:none!important}',
            '#' + TAB_ID + '.hkt-on .category-title,#' + TAB_ID + '.hkt-on h4{color:#1a1a1a!important}',
            '#' + PANEL_ID + '{box-sizing:border-box;padding:16px 14px 28px;font-family:inherit}',
            '#' + PANEL_ID + ' h3{margin:0 0 4px;font-size:18px;font-weight:700}',
            '#' + PANEL_ID + ' .hkt-note{margin:0 0 14px;font-size:12px;opacity:.75}',
            '#' + PANEL_ID + ' label{display:block;font-size:13px;margin:12px 0 6px;font-weight:600}',
            '#' + PANEL_ID + ' input{display:block;width:100%;max-width:none;box-sizing:border-box;margin:0;padding:12px 14px;border-radius:10px;font-size:16px}',
            '#' + PANEL_ID + ' .hkt-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:12px 0 4px}',
            '#' + PANEL_ID + ' button{font-family:inherit;cursor:pointer}',
            '#' + PANEL_ID + ' button.hkt-amt{width:100%;padding:11px 4px;border-radius:10px;font-size:13px;font-weight:600}',
            '#' + PANEL_ID + ' button.hkt-pay{display:block;width:100%;margin-top:16px;padding:14px;border:none;border-radius:12px;font-size:16px;font-weight:800}',
            '#' + PANEL_ID + '.hkt-mobile{background:#161616;color:#f3f3f3;border-radius:14px;margin:10px 10px 28px}',
            '#' + PANEL_ID + '.hkt-mobile input{background:#141414;color:#fff;border:1px solid #3a3a3a}',
            '#' + PANEL_ID + '.hkt-mobile button.hkt-amt{background:#1b1b1b;color:#fff;border:1px solid #4a4a4a}',
            '#' + PANEL_ID + '.hkt-mobile button.hkt-amt.active{border-color:#f6d365;color:#f6d365;background:#242014}',
            '#' + PANEL_ID + '.hkt-mobile button.hkt-pay{background:linear-gradient(#ffe27a,#e0b32a);color:#1a1a1a}',
            '#' + PANEL_ID + '.hkt-desk{background:#fff;color:#1a1a1a;border-radius:12px}',
            '#' + PANEL_ID + '.hkt-desk input{background:#fff;color:#111;border:1px solid #ddd}',
            '#' + PANEL_ID + '.hkt-desk button.hkt-amt{background:#fff;color:#222;border:1px solid #ddd}',
            '#' + PANEL_ID + '.hkt-desk button.hkt-amt.active{border-color:#c9a227;color:#8a6a10;background:#fffaf0}',
            '#' + PANEL_ID + '.hkt-desk button.hkt-pay{background:#111;color:#f6d365}',
            '#' + PANEL_ID + ',#' + PANEL_ID + ' #hkt-qr,#' + PANEL_ID + ' #hkt-qris-frame{overflow:visible!important;height:auto!important;max-height:none!important}',
            '#' + PANEL_ID + ' #hkt-qris-frame iframe{width:100%!important;min-height:640px!important;border:0!important;display:block!important}',
            '#' + PANEL_ID + ' .hkt-off{color:#e11d48;font-weight:600}',
        ].join('');
        (document.head || document.documentElement).appendChild(style);
    }

    function methodTab(bar) {
        if (bar && bar.id === 'bankTabs') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.id = TAB_ID;
            btn.className = 'tablinks hkt-qris-mtab';
            const logo = absAsset(resolveQrLogo());
            btn.innerHTML =
                '<img class="menu-icon" src="' + logo + '" alt="" width="40" height="40" loading="eager" decoding="async">' +
                '<span class="category-title">QRIS Auto</span>';
            normalizeMobileTab(btn);
            wireTabIcon(btn);
            btn.addEventListener('click', onTabClick);
            return btn;
        }
        const li = document.createElement('li');
        li.id = TAB_ID;
        li.className = 'p-4 py-6 cursor-pointer transition duration-150 ease-in-out mop-menu hover:bg-white';
        li.innerHTML =
            '<div class="text-left leading-none">' +
            '<h4 class="text-md font-bold text-menu-pcjaa">QRIS Auto</h4>' +
            '</div>';
        li.addEventListener('click', onTabClick);
        return li;
    }

    function pinFirst(parent, node) {
        if (!parent || !node) return;
        if (parent.firstElementChild !== node) parent.insertBefore(node, parent.firstElementChild);
    }

    function depositBar() {
        return document.getElementById('bankCategory') || document.getElementById('bankTabs');
    }

    function dedupeId(id) {
        const all = document.querySelectorAll('[id="' + id + '"]');
        for (let i = 1; i < all.length; i++) all[i].remove();
    }

    function placeTabs() {
        if (!onShell() || healthOk !== true) {
            teardown();
            return;
        }
        const bar = depositBar();
        if (!bar) {
            teardown();
            return;
        }
        ensureStyle();
        dedupeId(TAB_ID);
        let tab = document.getElementById(TAB_ID);
        if (!tab || tab.parentElement !== bar) {
            if (tab) tab.remove();
            tab = methodTab(bar);
        }
        if (bar.id === 'bankTabs') normalizeMobileTab(tab);
        pinFirst(bar, tab);
        if (!bar.dataset.hktBound) {
            bar.dataset.hktBound = '1';
            bar.addEventListener('click', (ev) => {
                const item = ev.target.closest('li, button');
                if (!item || item.id === TAB_ID) return;
                if (!ev.isTrusted) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
                    return;
                }
                holdOurs = false;
                document.documentElement.classList.remove('hkt-scroll');
                releasePanes();
            }, true);
        }
    }

    function teardown() {
        releasePanes();
        const panel = document.getElementById(PANEL_ID);
        if (panel) panel.remove();
        const tab = document.getElementById(TAB_ID);
        if (tab) tab.remove();
    }

    function depositWrap() {
        const bar = depositBar();
        if (!bar) return null;
        if (bar.id === 'bankTabs') return bar.parentElement;
        return bar.closest('.pg-wrapper');
    }

    function contentPanes() {
        const bar = depositBar();
        const wrap = depositWrap();
        if (!wrap) return [];
        return Array.from(wrap.children).filter((el) => el.id !== PANEL_ID && el !== bar && !el.contains(bar));
    }

    function hideOtherPanes() {
        contentPanes().forEach((el) => {
            if (el.dataset.hktHide == null) el.dataset.hktHide = el.style.display || '';
            el.style.display = 'none';
        });
    }

    function releasePanes() {
        contentPanes().forEach((el) => {
            if (el.dataset.hktHide == null) return;
            el.style.display = el.dataset.hktHide;
            delete el.dataset.hktHide;
        });
        const tab = document.getElementById(TAB_ID);
        if (tab) tab.classList.remove('hkt-on');
        const panel = document.getElementById(PANEL_ID);
        if (panel) panel.style.display = 'none';
    }

    function unlockScroll() {
        document.documentElement.classList.add('hkt-scroll');
        let n = document.getElementById(PANEL_ID);
        for (let i = 0; i < 8 && n; i++) {
            const cs = getComputedStyle(n);
            if (/(hidden|clip)/.test(cs.overflowY) || /(hidden|clip)/.test(cs.overflow)) {
                n.style.setProperty('overflow-y', 'auto', 'important');
                n.style.setProperty('max-height', 'none', 'important');
            }
            n = n.parentElement;
        }
    }

    function markActive() {
        const bar = depositBar();
        const tab = document.getElementById(TAB_ID);
        if (!bar || !tab) return;
        bar.querySelectorAll('li, button').forEach((el) => {
            if (el === tab) return;
            el.classList.remove('active', 'bg-white', 'hkt-on');
        });
        tab.classList.add('hkt-on');
        if (bar.id === 'bankTabs') tab.classList.add('active');
        else tab.classList.add('bg-white');
    }

    async function ensureOurs() {
        if (!depositBar()) return;
        if (opening) return;
        opening = true;
        try {
            const ok = await checkPaymentHealth();
            if (!ok) {
                teardown();
                return;
            }
            if (!holdOurs) return;
            dedupeId(PANEL_ID);
            const panel = document.getElementById(PANEL_ID);
            if (showingQr || (panel && panel.isConnected && panel.style.display !== 'none')) {
                if (!holdOurs) return;
                hideOtherPanes();
                markActive();
                unlockScroll();
                return;
            }
            await renderPanel();
        } finally {
            opening = false;
            dedupeId(PANEL_ID);
        }
    }

    function selectedAmount() {
        const el = document.getElementById('hkt-amount');
        return parseInt(String(el && el.value || '').replace(/\D/g, ''), 10) || 0;
    }

    function setAmount(n, btn) {
        const el = document.getElementById('hkt-amount');
        if (el) el.value = Number(n).toLocaleString('id-ID');
        document.querySelectorAll('#' + PANEL_ID + ' .hkt-amt').forEach((b) => b.classList.remove('active'));
        if (btn) btn.classList.add('active');
    }

    async function renderPanel() {
        showingQr = false;
        const ok = await checkPaymentHealth();
        if (!ok) {
            teardown();
            return;
        }
        ensureStyle();
        dedupeId(PANEL_ID);
        let panel = document.getElementById(PANEL_ID);
        if (!panel) {
            panel = document.createElement('div');
            panel.id = PANEL_ID;
        }
        const bar = depositBar();
        const wrap = depositWrap();
        const mobile = bar && bar.id === 'bankTabs';
        if (wrap && panel.parentElement !== wrap) {
            if (mobile && bar) bar.insertAdjacentElement('afterend', panel);
            else wrap.appendChild(panel);
        }
        const user = readUsername();
        const chips = CFG.AMOUNTS.filter((n) => n >= CFG.MIN_AMOUNT).map((n) =>
            '<button type="button" class="hkt-amt" data-amt="' + n + '">' + n.toLocaleString('id-ID') + '</button>'
        ).join('');
        panel.innerHTML =
            '<div id="hkt-form">' +
            '<h3>QRIS Auto</h3>' +
            '<p class="hkt-note">Minimal ' + CFG.MIN_AMOUNT.toLocaleString('id-ID') + '</p>' +
            '<label>Username</label>' +
            '<input id="hkt-user" readonly value="' + user.replace(/"/g, '') + '">' +
            '<label>Nominal</label>' +
            '<input id="hkt-amount" inputmode="numeric" placeholder="Masukkan nominal" value="">' +
            '<div class="hkt-row">' + chips + '</div>' +
            '<button type="button" class="hkt-pay" id="hkt-pay">Buat QR</button>' +
            '</div>' +
            '<div id="hkt-qr" style="display:none">' +
            '<div id="hkt-qris-frame"></div>' +
            '<div id="hkt-qris-result"></div>' +
            '</div>';
        panel.className = mobile ? 'hkt-mobile' : 'hkt-desk w-9/12';
        panel.style.display = 'block';
        document.documentElement.style.overflowY = 'auto';
        document.body.style.overflowY = 'auto';
        panel.querySelectorAll('.hkt-amt').forEach((btn) => {
            btn.addEventListener('click', () => setAmount(parseInt(btn.getAttribute('data-amt'), 10), btn));
        });
        const pay = document.getElementById('hkt-pay');
        if (pay) pay.addEventListener('click', onPay);
        if (wrap && panel.parentElement !== wrap) {
            if (mobile && bar) bar.insertAdjacentElement('afterend', panel);
            else wrap.appendChild(panel);
        }
        if (!holdOurs) {
            releasePanes();
            return;
        }
        hideOtherPanes();
        markActive();
        unlockScroll();
    }

    function onTabClick(ev) {
        if (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        }
        if (!depositBar()) return false;
        holdOurs = true;
        ensureOurs();
        return false;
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

    function resetQrForm() {
        showingQr = false;
        const form = document.getElementById('hkt-form');
        const qr = document.getElementById('hkt-qr');
        const frame = document.getElementById('hkt-qris-frame');
        const result = document.getElementById('hkt-qris-result');
        const pay = document.getElementById('hkt-pay');
        if (form) form.style.display = '';
        if (qr) qr.style.display = 'none';
        if (frame) frame.innerHTML = '';
        if (result) result.innerHTML = '';
        if (pay) {
            pay.disabled = false;
            pay.textContent = 'Buat QR';
        }
        payLock = false;
    }

    function clickEl(ev) {
        const node = ev.target && ev.target.nodeType === 1 ? ev.target : ev.target && ev.target.parentElement;
        return node && node.closest ? node : null;
    }

    function onDocClick(ev) {
        const node = clickEl(ev);
        if (!node || !document.getElementById(PANEL_ID)) return;
        const chip = node.closest('#' + PANEL_ID + ' .hkt-amt');
        if (chip) {
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
            setAmount(parseInt(chip.getAttribute('data-amt'), 10), chip);
            return;
        }
        const pay = node.closest('#hkt-pay');
        if (!pay || pay.disabled) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        onPay(ev);
    }

    async function onPay(ev) {
        if (ev) ev.preventDefault();
        if (payLock) return;
        payLock = true;
        const amount = selectedAmount();
        const user = (document.getElementById('hkt-user') || {}).value || readUsername();
        if (!user) {
            payLock = false;
            alert('Username tidak ketemu. Login dulu.');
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
            alert('Auto deposit sedang OFF.');
            return;
        }
        if (PREVIEW) {
            payLock = false;
            console.log(LOG, 'preview, tidak membuat transaksi', user, amount);
            alert('Preview: QR tidak dibuat.');
            return;
        }
        const pay = document.getElementById('hkt-pay');
        const form = document.getElementById('hkt-form');
        const qr = document.getElementById('hkt-qr');
        const frame = document.getElementById('hkt-qris-frame');
        const result = document.getElementById('hkt-qris-result');
        if (pay) {
            pay.disabled = true;
            pay.textContent = 'Membuat QR...';
        }
        try {
            await loadQrisSDK();
            if (!window.QrisSDK) throw new Error('QR SDK tidak tersedia');
            showingQr = true;
            if (form) form.style.display = 'none';
            if (qr) qr.style.display = 'block';
            if (frame) frame.innerHTML = '';
            if (result) result.innerHTML = '';
            const invoice = 'HKT-' + Date.now();
            const payment = new window.QrisSDK({
                healthCheckEnabled: false,
                storeKey: CFG.STORE_KEY,
                store_key: CFG.STORE_KEY,
                amount: amount,
                invoice: invoice,
                notes: 'QRIS ' + invoice,
                username: user,
                payor_name: user,
                payor_email: '',
                displayMode: 'inline',
                containerId: 'hkt-qris-frame',
                resultContainerId: 'hkt-qris-result',
                onSuccess: function () {
                    if (result) {
                        result.innerHTML = '<p class="hkt-note">Pembayaran berhasil. Deposit diproses.</p>';
                    }
                    setTimeout(resetQrForm, 8000);
                },
                onFailed: function () {
                    alert('Gagal membuat QR. Coba lagi.');
                    resetQrForm();
                },
                onCancel: function () { resetQrForm(); },
            });
            payment.openPayment();
            const panel = document.getElementById(PANEL_ID);
            if (panel && panel.scrollIntoView) panel.scrollIntoView({ block: 'nearest' });
        } catch (err) {
            console.warn(LOG, err && err.message);
            alert((err && err.message) || 'Gagal membuat QR.');
            resetQrForm();
        }
    }

    async function boot() {
        if (!onShell()) {
            teardown();
            return;
        }
        const ok = await checkPaymentHealth();
        if (!ok) {
            teardown();
            return;
        }
        placeTabs();
        ensureOurs();
    }

    function start() {
        if (!document.documentElement) return;
        boot();
        if (window.__HKT_QRIS_WATCH__) return;
        window.__HKT_QRIS_WATCH__ = true;
        document.addEventListener('click', onDocClick, true);
    const obs = new MutationObserver(() => {
        if (!onShell() || healthOk !== true) return;
        const bar = depositBar();
        const ok = bar && bar.firstElementChild && bar.firstElementChild.id === TAB_ID;
        if (!ok) placeTabs();
    });
    if (document.documentElement) {
        obs.observe(document.documentElement, { childList: true, subtree: true });
    }
    setInterval(() => {
        if (!onShell()) return;
        boot();
    }, 300);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    }
    start();
    setInterval(start, 500);
})();
