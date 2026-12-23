/* ============================================================================
   DSDA Proof-of-Creation — proof.js (SPA logic)
   Views: anchor (default), proof (?txid=...), FAQ (?view=faq)
   The backend API lives on bigboy (port 8796, served under /dsda/).
   ========================================================================== */

// API base URL. Cloudflare Tunnel (public, no Tailscale required).
// The backend sends CORS: *, so cross-origin works.
const API_BASE = 'https://api.ds-da.ca';
const NOTARY_ADDRESS = '14nn7V37RkgaYjieZQeafeYeyeWxgkJTsQ';

// --- helpers ---
// esc() escapes user-provided strings (title, creator) before innerHTML.
// txid + sha256 are hex-only (safe). So all innerHTML below is XSS-safe.
function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
async function api(path, opts, retries) {
    if (!opts) opts = {};
    if (!opts.credentials) opts.credentials = 'include';
    if (retries === undefined) retries = 2;
    try {
        const res = await fetch(API_BASE + path, opts);
        return res.json().then(j => ({ ok: res.ok, j }));
    } catch (e) {
        if (retries > 0) {
            // Network error — retry after a short delay
            await new Promise(r => setTimeout(r, 1000));
            return api(path, opts, retries - 1);
        }
        throw e;
    }
}
function apiPost(path, body, opts) {
    if (!opts) opts = {};
    return api(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        credentials: 'include',
        ...opts
    });
}

// --- view routing ---
function showView(name) {
    ['anchor', 'proof', 'faq', 'dashboard'].forEach(v => {
        const el = document.getElementById('view-' + v);
        if (el) el.style.display = (v === name) ? 'block' : 'none';
    });
}

// --- wallet status (HUD) ---
function loadStatus() {
    api('/api/status').then(({ j: s }) => {
        const el = document.getElementById('walletStatus');
        if (!el) return;
        if (s.funded) {
            el.innerHTML = 'Notary: <span class="funded">Funded</span> · ' +
                s.balance_bsv.toFixed(6) + ' BSV';
        } else {
            el.innerHTML = 'Notary: <span style="color:#dc2626">Unfunded</span>';
        }
    }).catch(() => {
        const el = document.getElementById('walletStatus');
        if (el) el.textContent = 'Notary: offline';
    });
}

// ===================== ANCHOR VIEW =====================
function initAnchorView() {
    // State: array of files (batch anchoring)
    const state = { files: [], tier: 'basic', expected_sat: 1, priced: false };

    // --- lookup a proof by txid ---
    const lookupBtn = document.getElementById('lookupBtn');
    const lookupTxid = document.getElementById('lookupTxid');
    function doLookup() {
        const txid = lookupTxid.value.trim();
        const err = document.getElementById('lookupErr');
        err.style.display = 'none';
        if (!/^[0-9a-f]{64}$/i.test(txid)) {
            err.textContent = 'That does not look like a valid txid (64 hex chars).';
            err.style.display = 'block';
            return;
        }
        location.href = '?txid=' + txid;
    }
    if (lookupBtn) lookupBtn.addEventListener('click', doLookup);
    if (lookupTxid) lookupTxid.addEventListener('keydown', e => { if (e.key === 'Enter') doLookup(); });

    // --- tier selection ---
    const tiersEl = document.querySelector('.tiers');
    if (tiersEl) tiersEl.addEventListener('click', e => {
        const t = e.target.closest('.tier');
        if (!t) return;
        document.querySelectorAll('.tier').forEach(x => x.classList.remove('sel'));
        t.classList.add('sel');
        state.tier = t.getAttribute('data-tier');
        updateCostEstimate();
    });

    // --- file drop / browse (multiple files) ---
    const drop = document.getElementById('drop');
    const fileInput = document.getElementById('file');
    if (drop) {
        drop.addEventListener('click', () => fileInput.click());
        ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
        ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
        drop.addEventListener('drop', e => {
            if (e.dataTransfer.files.length) {
                Array.from(e.dataTransfer.files).forEach(f => addFile(f));
            }
        });
    }
    if (fileInput) {
        fileInput.setAttribute('multiple', 'true');
        fileInput.addEventListener('change', () => {
            if (fileInput.files.length) {
                Array.from(fileInput.files).forEach(f => addFile(f));
                fileInput.value = ''; // reset so the same file can be re-added
            }
        });
    }

    function addFile(f) {
        const reader = new FileReader();
        reader.onload = () => {
            state.files.push({
                name: f.name,
                size: f.size,
                content_b64: reader.result.split(',')[1]
            });
            renderFileList();
            updateCostEstimate();
        };
        reader.readAsDataURL(f);
    }

    function removeFile(index) {
        state.files.splice(index, 1);
        renderFileList();
        updateCostEstimate();
    }

    function renderFileList() {
        const el = document.getElementById('fileinfo');
        if (!el) return;
        if (state.files.length === 0) {
            el.style.display = 'none';
            return;
        }
        el.style.display = 'block';
        let html = '<div class="file-list">';
        state.files.forEach((f, i) => {
            const sizeStr = f.size < 1024 ? f.size + ' B'
                : f.size < 1048576 ? (f.size / 1024).toFixed(1) + ' KB'
                : (f.size / 1048576).toFixed(2) + ' MB';
            html += '<div class="file-item">' +
                '<span class="file-name">' + esc(f.name) + ' <span class="file-size">(' + sizeStr + ')</span></span>' +
                '<button class="file-remove" data-index="' + i + '" title="Remove">&times;</button>' +
                '</div>';
        });
        const totalBytes = state.files.reduce((sum, f) => sum + f.size, 0);
        const totalStr = totalBytes < 1024 ? totalBytes + ' B'
            : totalBytes < 1048576 ? (totalBytes / 1024).toFixed(1) + ' KB'
            : (totalBytes / 1048576).toFixed(2) + ' MB';
        html += '<div class="file-total">' + state.files.length + ' file' + (state.files.length > 1 ? 's' : '') + ' · ' + totalStr + ' total</div>';
        html += '</div>';
        el.innerHTML = html;
        // Wire up the remove buttons
        el.querySelectorAll('.file-remove').forEach(btn => {
            btn.addEventListener('click', () => removeFile(parseInt(btn.getAttribute('data-index'))));
        });
    }

    // --- live cost estimate + payment card ---
    function updateCostEstimate() {
        const el = document.getElementById('costEstimate');
        const ab = document.getElementById('anchorBtn');
        if (ab && state.lastAnchored && !state.anchoring) {
            // New content after a finished proof = a new proof with a new payment.
            // Drop the spent payment so the page asks for a fresh one.
            state.lastAnchored = null;
            state.payment_token = null;
            state.payment_txid = null;
            const pt = document.getElementById('payTxid');
            if (pt) pt.value = '';
            const wb = document.getElementById('walletPayBtn');
            if (wb) delete wb.dataset.busy;
            ab.disabled = false;
            ab.textContent = 'VERIFY PAYMENT + ANCHOR ON BSV';
        }
        const totalBytes = state.files.reduce((sum, f) => sum + f.size, 0);
        let size = totalBytes || 0;
        // UTF-8 bytes, not characters — the server prices the bytes it anchors
        if (!size) size = new TextEncoder().encode(document.getElementById('text').value).length;
        if (!size) { el.style.display = 'none'; state.priced = false; updatePaymentCard(); if (state.onPriced) state.onPriced(); return; }
        apiPost('/api/estimate', { size, tier: state.tier }).then(({ j: est }) => {
            const custCents = est.customer_sat * 0.00002;  // @ $20/BSV
            const custStr = custCents < 0.01 ? '<0.01¢' : custCents.toFixed(2) + '¢';
            document.getElementById('costVal').textContent = custStr + ' total';
            document.getElementById('costDetail').textContent =
                '  (' + est.customer_sat.toFixed(0) + ' sats · ' + est.tier + ' · ' + (size / 1024).toFixed(1) + ' KB · includes 3% service fee)';
            el.style.display = 'block';
            // update the payment card (amount + address + QR)
            state.expected_sat = Math.ceil(est.customer_sat);
            state.priced = true;  // real price known — auto-anchor allowed
            if (state.onPriced) state.onPriced();
            updatePaymentCard();
        }).catch(() => { el.style.display = 'none'; state.priced = false; updatePaymentCard(); if (state.onPriced) state.onPriced(); });
    }
    function updatePaymentCard() {
        document.getElementById('payAddress').textContent = NOTARY_ADDRESS;
        if (!state.priced) {
            // No real price yet (page just loaded, or the estimate failed): show no
            // amount and no QR, so nobody pays the 1-sat placeholder by accident.
            document.getElementById('payAmount').textContent = '— add your file or text to get a price';
            const qr = document.getElementById('payQR');
            if (qr) qr.innerHTML = '';
        } else {
            const sat = state.expected_sat || 0;
            const bsv = (sat / 1e8).toFixed(8);
            document.getElementById('payAmount').textContent =
                sat + ' sats (' + bsv + ' BSV)';
            // render the QR code (BIP21 URI)
            // toFixed(8): plain decimals; (sat / 1e8) alone gives "2.6e-7", which wallets can't parse
            const bip21 = 'bsv:' + NOTARY_ADDRESS + '?amount=' + bsv + '&label=DSDA%20Proof%20of%20Creation';
            renderQR(bip21, document.getElementById('payQR'));
        }
        document.getElementById('paymentCard').style.display = 'block';
        // Start the polling loop (auto-detect the payment + auto-anchor)
        startPaymentPolling();
    }
    let pollTimer = null;
    let blockWatcherTimer = null;
    let countdownTimer = null;
    let factsTimer = null;
    let countdownStart = null;
    const COUNTDOWN_SECS = 600; // ~10 min block time
    const BSV_FACTS = [
        "BSV blocks can hold up to 2 GB of data — 2000x larger than Bitcoin.",
        "The BSV blockchain has been running continuously since 2018. Zero downtime.",
        "A full MP3 song (~10 MB) costs less than a cent to store on BSV.",
        "BSV's unbounded blocks mean no more 'unconfirmed tx' anxiety for big data.",
        "The BSV network is secured by miners worldwide — no single point of failure.",
        "Your proof will outlive your hard drive, your phone, + probably your smartphone's successor.",
        "BSV data fees are ~0.1 sat/byte — a 1 MB file costs less than a satoshi.",
        "The blockchain is the ultimate notary: it never sleeps, never loses records, + never lies.",
    ];
    let factIndex = 0;

    function startCountdown() {
        if (countdownTimer) clearInterval(countdownTimer);
        countdownStart = Date.now();
        countdownTimer = setInterval(() => {
            const elapsed = Math.floor((Date.now() - countdownStart) / 1000);
            const remaining = Math.max(0, COUNTDOWN_SECS - elapsed);
            const min = Math.floor(remaining / 60);
            const sec = remaining % 60;
            const el = document.getElementById('blockCountdown');
            if (el) el.textContent = 'Next block in ~' + min + ':' + String(sec).padStart(2, '0');
            // Update progress bar
            const bar = document.getElementById('blockProgress');
            if (bar) bar.style.width = Math.min(100, (elapsed / COUNTDOWN_SECS) * 100) + '%';
            if (remaining <= 0) {
                clearInterval(countdownTimer);
                countdownTimer = null;
            }
        }, 1000);
    }
    function startFacts() {
        if (factsTimer) clearInterval(factsTimer);
        factIndex = Math.floor(Math.random() * BSV_FACTS.length);
        const el = document.getElementById('bsvFact');
        if (el) el.textContent = BSV_FACTS[factIndex];
        factsTimer = setInterval(() => {
            factIndex = (factIndex + 1) % BSV_FACTS.length;
            const e = document.getElementById('bsvFact');
            if (e) e.textContent = BSV_FACTS[factIndex];
        }, 15000);
    }
    function stopWaitingAnimations() {
        if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
        if (factsTimer) { clearInterval(factsTimer); factsTimer = null; }
    }

    // Payment watcher.
    // 0-conf: the backend's /api/tx-status decides whether a mempool tx is safe to
    // accept (seen on network, no double-spend, final inputs, under the 0-conf cap)
    // and says so in zero_conf_ok. The page anchors as soon as that's true — no
    // waiting for a block. Older backends don't send zero_conf_ok, so this falls
    // back to waiting for a confirmation exactly like before.
    // Polling: check right away when a txid is pasted, then every 15s; back off
    // to 30s/60s on errors or 429s so we don't hammer the API (or WOC behind it).
    const POLL_MS = 15000;
    const POLL_MAX_MS = 60000;
    let pollDelay = POLL_MS;
    let pollGen = 0;           // bumps on restart so stale loops die
    let anchoredFor = null;    // txid we've already fired the anchor for

    function stopPolling() {
        pollGen++;
        if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
        if (blockWatcherTimer) { clearInterval(blockWatcherTimer); blockWatcherTimer = null; }
    }

    function startPaymentPolling() {
        stopPolling();
        const gen = pollGen;
        const statusEl = document.getElementById('payStatus');
        if (statusEl) statusEl.textContent = '⏳ Waiting for payment… paste your txid below to confirm';
        let waitingStarted = false;
        pollDelay = POLL_MS;

        async function tick() {
            if (gen !== pollGen) return;
            const sat = state.expected_sat || 1;
            try {
                const payTxid = document.getElementById('payTxid').value.trim();
                // Only watch once the real price is known (the card renders on load
                // with a 1-sat placeholder before the estimate comes back).
                if (state.priced && /^[0-9a-f]{64}$/i.test(payTxid)) {
                    const { ok, j: txSt } = await apiPost('/api/tx-status', { txid: payTxid });
                    if (gen !== pollGen) return;
                    if (!ok || !txSt) throw new Error((txSt && txSt.error) || 'tx-status failed');
                    pollDelay = POLL_MS; // healthy answer — back to normal pace

                    if (txSt.found === false) {
                        // Backend couldn't find the tx anywhere yet (not broadcast, or still propagating)
                        if (statusEl) statusEl.textContent =
                            '🔎 Looking for your payment on the network… (if this sticks for more than a few minutes, check your wallet actually sent it)';
                        if (gen === pollGen) pollTimer = setTimeout(tick, pollDelay);
                        return;
                    }
                    if (txSt.double_spend) {
                        stopWaitingAnimations();
                        stopPolling();
                        if (statusEl) statusEl.innerHTML =
                            '⛔ That payment was flagged as a double-spend — it can\'t be used. Send a fresh payment.';
                        return;
                    }
                    const paysEnough = txSt.amount_sat >= sat;
                    if (paysEnough && (txSt.confirmed || txSt.zero_conf_ok)) {
                        if (anchoredFor === payTxid) return;
                        anchoredFor = payTxid;
                        stopWaitingAnimations();
                        stopPolling();
                        const waitSec = document.getElementById('waitingSection');
                        if (waitSec) waitSec.style.display = 'none';
                        if (statusEl) statusEl.innerHTML = txSt.confirmed
                            ? '✅ Payment confirmed! Anchoring…'
                            : '⚡ Payment seen on the network! Anchoring…';
                        const anchorBtn = document.getElementById('anchorBtn');
                        if (anchorBtn) anchorBtn.click();
                        return;
                    } else if (txSt.confirmations === 0 && txSt.amount_sat > 0) {
                        // In the mempool but not 0-conf eligible (old backend, over the
                        // 0-conf cap, non-final inputs, or short) — wait for a block.
                        if (!paysEnough) {
                            if (statusEl) statusEl.textContent =
                                '⚠️ Payment found but it\'s short: ' + txSt.amount_sat + ' of ' + sat + ' sats.';
                        } else {
                            if (!waitingStarted) {
                                waitingStarted = true;
                                startCountdown();
                                startFacts();
                                const waitSec = document.getElementById('waitingSection');
                                if (waitSec) waitSec.style.display = 'block';
                            }
                            if (statusEl) statusEl.innerHTML =
                                '🕐 Payment detected — waiting for block confirmation' +
                                (txSt.zero_conf_reason ? ' (' + esc(txSt.zero_conf_reason) + ')' : '');
                        }
                    } else if (txSt.confirmations === 0 && txSt.amount_sat === 0) {
                        if (statusEl) statusEl.textContent =
                            '🕐 Tx found — waiting for it to pay the notary address…';
                    }
                } else if (statusEl && statusEl.textContent.indexOf('Waiting') === 0) {
                    // No txid entered — don't auto-detect (avoids cross-user collisions)
                    statusEl.textContent = '⏳ Waiting for payment… paste your txid below to confirm';
                }
            } catch (e) {
                // API offline / rate-limited — back off quietly
                pollDelay = Math.min(pollDelay * 2, POLL_MAX_MS);
            }
            if (gen === pollGen) pollTimer = setTimeout(tick, pollDelay);
        }
        tick();
    }

    // Check immediately when a txid is pasted/typed instead of waiting for the next tick
    const payTxidEl = document.getElementById('payTxid');
    if (payTxidEl) {
        let pasteDebounce = null;
        payTxidEl.addEventListener('input', () => {
            clearTimeout(pasteDebounce);
            pasteDebounce = setTimeout(() => {
                if (/^[0-9a-f]{64}$/i.test(payTxidEl.value.trim())
                        && document.getElementById('paymentCard').style.display === 'block') {
                    startPaymentPolling();
                }
            }, 400);
        });
    }
    // --- one-tap pay through a BRC-100 wallet (Fundy, BSV Browser…) ---
    // The wallet builds + signs + broadcasts the payment itself (it picks the
    // inputs and the fee), hands back the txid, and the normal watcher above
    // takes it from there (0-conf → anchor). The manual QR/txid path stays as
    // the fallback for any other wallet.
    let notaryScriptHex = null;
    async function getNotaryScript() {
        if (notaryScriptHex) return notaryScriptHex;
        // P2PKH locking script derived from NOTARY_ADDRESS (so a notary key
        // rotation only has to change the one constant), checksum verified.
        const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
        let n = 0n;
        for (const c of NOTARY_ADDRESS) {
            const i = ALPHA.indexOf(c);
            if (i < 0) throw new Error('bad notary address');
            n = n * 58n + BigInt(i);
        }
        const bytes = new Uint8Array(25);
        for (let i = 24; i >= 0; i--) { bytes[i] = Number(n & 255n); n >>= 8n; }
        const h1 = await crypto.subtle.digest('SHA-256', bytes.slice(0, 21));
        const h2 = new Uint8Array(await crypto.subtle.digest('SHA-256', h1));
        for (let i = 0; i < 4; i++) if (h2[i] !== bytes[21 + i]) throw new Error('notary address checksum failed');
        if (bytes[0] !== 0x00) throw new Error('notary address is not mainnet P2PKH');
        const hex = Array.from(bytes.slice(1, 21), b => b.toString(16).padStart(2, '0')).join('');
        notaryScriptHex = '76a914' + hex + '88ac';
        return notaryScriptHex;
    }
    function walletCanPay() {
        return !!(window.CWI && typeof window.CWI.createAction === 'function');
    }
    const walletPayBtn = document.getElementById('walletPayBtn');
    const walletPayWrap = document.getElementById('walletPayWrap');
    function refreshWalletPay() {
        if (!walletPayWrap) return;
        walletPayWrap.style.display = walletCanPay() ? 'block' : 'none';
        if (walletPayBtn && !walletPayBtn.dataset.busy) {
            const ready = state.priced && state.expected_sat > 0;
            walletPayBtn.disabled = !ready;
            walletPayBtn.textContent = ready
                ? '⚡ PAY ' + state.expected_sat + ' SATS WITH WALLET'
                : 'ADD YOUR FILE OR TEXT FIRST';
        }
    }
    state.onPriced = refreshWalletPay;
    // Wallets can inject window.CWI a moment after load (or after unlock)
    refreshWalletPay();
    let cwiChecks = 0;
    const cwiTimer = setInterval(() => {
        refreshWalletPay();
        if (walletCanPay() || ++cwiChecks > 20) clearInterval(cwiTimer);
    }, 500);
    window.addEventListener('focus', refreshWalletPay);

    if (walletPayBtn) walletPayBtn.addEventListener('click', async () => {
        const statusEl = document.getElementById('payStatus');
        const err = document.getElementById('err');
        err.style.display = 'none';
        if (!walletCanPay()) { refreshWalletPay(); return; }
        if (!state.priced || !(state.expected_sat > 0)) return;
        const sat = state.expected_sat;
        walletPayBtn.dataset.busy = '1';
        walletPayBtn.disabled = true;
        walletPayBtn.textContent = 'CONFIRM IN YOUR WALLET…';
        try {
            const lockingScript = await getNotaryScript();
            const res = await window.CWI.createAction({
                description: 'DSDA Proof of Creation fee',
                outputs: [{
                    lockingScript,
                    satoshis: sat,
                    outputDescription: 'Proof of Creation fee'
                }],
                labels: ['dsda-proof'],
                options: {
                    // Broadcast before returning, so a failed broadcast is an
                    // error here instead of a txid that never hits the network
                    acceptDelayedBroadcast: false,
                    randomizeOutputs: false
                }
            });
            const txid = res && res.txid;
            if (!txid || !/^[0-9a-f]{64}$/i.test(txid)) throw new Error('wallet did not return a txid');
            const payTxidEl = document.getElementById('payTxid');
            payTxidEl.value = txid;
            if (statusEl) statusEl.innerHTML = '⚡ Paid from your wallet — checking the network…';
            walletPayBtn.textContent = '✓ PAID ' + sat + ' SATS';
            startPaymentPolling();
        } catch (e) {
            delete walletPayBtn.dataset.busy;
            refreshWalletPay();
            const msg = String((e && (e.message || e.description)) || e);
            const cancelled = /cancel|denied|reject|abort|user/i.test(msg);
            err.textContent = cancelled
                ? 'Payment cancelled in your wallet — nothing was sent.'
                : 'Wallet payment failed: ' + msg + ' — you can still pay with the QR code + paste the txid.';
            err.style.display = 'block';
        }
    });

    function renderQR(data, el) {
        if (!el) return;
        el.innerHTML = '';
        // Use a lightweight QR code generator (no external dependency)
        // We'll use the qrcode.js library (loaded via CDN)
        if (typeof QRCode !== 'undefined') {
            new QRCode(el, { text: data, width: 180, height: 180, colorDark: '#0a1628', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M });
        } else {
            // Fallback: show the BIP21 URI as text (the user can copy it)
            el.innerHTML = '<div class="qr-fallback">' + data + '</div>';
        }
    }
    const textEl = document.getElementById('text');
    if (textEl) textEl.addEventListener('input', updateCostEstimate);

    // --- anchor (verify payment first, then anchor all files) ---
    const anchorBtn = document.getElementById('anchorBtn');
    // What exactly is being anchored right now: payment + tier + content.
    // Used to stop the same proof being anchored twice (double tap, auto-anchor
    // racing a manual click) — a second run would spend from an already-spent
    // token, fail, and replace the good certificate with an error.
    function anchorSignature() {
        const t = document.getElementById('text').value;
        return [document.getElementById('payTxid').value.trim(), state.tier, t,
            state.files.map(f => f.name + ':' + f.size).join('|')].join('\u0001');
    }
    if (anchorBtn) anchorBtn.addEventListener('click', () => {
        if (state.anchoring) return;                       // a run is already in flight
        if (state.lastAnchored && state.lastAnchored === anchorSignature()) {
            const card = document.getElementById('resultCard');
            if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth' });
            return;                                        // already anchored — keep the certificate
        }
        const err = document.getElementById('err');
        err.style.display = 'none';
        const text = document.getElementById('text').value;
        if (state.files.length === 0 && !text) {
            err.textContent = 'Add a file or paste text first.'; err.style.display = 'block'; return;
        }
        anchorBtn.disabled = true; anchorBtn.textContent = 'VERIFYING PAYMENT…';
        state.anchoring = true;
        const runSig = anchorSignature();
        // Step 1: verify the payment (no payment, no anchor)
        const payTxid = document.getElementById('payTxid').value.trim();
        if (!/^[0-9a-f]{64}$/i.test(payTxid)) {
            err.textContent = 'Paste your payment txid first (step 3).'; err.style.display = 'block';
            state.anchoring = false;
            anchorBtn.disabled = false; anchorBtn.textContent = 'VERIFY PAYMENT + ANCHOR ON BSV'; return;
        }
        // A payment txid is verified ONCE. The server consumes it and mints a token;
        // re-verifying the same txid always fails with "payment already used".
        // So if we already hold a token for this txid (auto-anchor + a manual
        // click, a retry after a failed file, a second batch), reuse it — the
        // server tracks the token's remaining balance.
        const verified = (state.payment_token && state.payment_txid === payTxid)
            ? Promise.resolve({ j: { paid: true, payment_token: state.payment_token } })
            : apiPost('/api/verify-payment', { payment_txid: payTxid, expected_sat: state.expected_sat || 1 });
        verified
            .then(({ j: pay }) => {
                if (!pay.paid) {
                    // reason = the server's verdict; error = it couldn't check (rate limit, outage)
                    err.textContent = 'Payment not verified: ' +
                        (pay.reason || pay.error || 'no answer from the payment checker — try again');
                    const st = document.getElementById('payStatus');
                    if (st) st.textContent = '⚠️ Not anchored yet — see the message by the button.';
                    err.style.display = 'block'; anchorBtn.disabled = false; state.anchoring = false;
                    anchorBtn.textContent = 'VERIFY PAYMENT + ANCHOR ON BSV'; return null;
                }
                // The server mints a one-time payment token tied to the txid
                // + amount paid. Each anchor call spends from its balance
                // (server-side pricing) — pass it along.
                state.payment_token = pay.payment_token;
                state.payment_txid = payTxid;
                // Step 2: anchor all files (in sequence)
                const filesToAnchor = state.files.length > 0
                    ? state.files.map(f => ({
                        content_b64: f.content_b64,
                        title: f.name,
                        creator: document.getElementById('creator').value || 'anon',
                        tier: state.tier,
                        filename: f.name
                    }))
                    : [{
                        content_b64: btoa(unescape(encodeURIComponent(text))),
                        title: document.getElementById('title').value || 'untitled',
                        creator: document.getElementById('creator').value || 'anon',
                        tier: state.tier,
                        filename: ''
                    }];
                return anchorBatch(filesToAnchor, anchorBtn, err, runSig);
            })
            .catch(e => { state.anchoring = false; anchorBtn.disabled = false; anchorBtn.textContent = 'VERIFY PAYMENT + ANCHOR ON BSV';
                err.textContent = String(e); err.style.display = 'block'; });
    });

    // Anchor files one at a time (in sequence)
    function anchorBatch(files, anchorBtn, errEl, runSig) {
        const results = [];
        let i = 0;
        function next() {
            if (i >= files.length) {
                state.anchoring = false;
                const anyOk = results.some(r => !r.error);
                if (anyOk) {
                    // Done: this exact proof is anchored. Lock the button until the
                    // content or payment changes, so it can't be run (and fail) again.
                    state.lastAnchored = runSig;
                    state.hasCertificate = true;
                    anchorBtn.disabled = true;
                    anchorBtn.textContent = '✓ ANCHORED — change the file/text to anchor another';
                    showBatchResults(results);
                } else {
                    anchorBtn.disabled = false;
                    anchorBtn.textContent = 'VERIFY PAYMENT + ANCHOR ON BSV';
                    if (state.hasCertificate) {
                        // Keep the certificate that's already on screen; report the error above it
                        errEl.textContent = 'Anchor failed: ' + results.map(r => r.error).join('; ');
                        errEl.style.display = 'block';
                    } else {
                        showBatchResults(results);
                    }
                }
                return;
            }
            anchorBtn.textContent = 'ANCHORING ' + (i + 1) + '/' + files.length + '…';
            const body = { ...files[i], payment_token: state.payment_token };
            apiPost('/api/anchor', body).then(({ ok, j }) => {
                if (!ok) {
                    // This file failed — log it + move on
                    results.push({ title: body.title, error: j.error || 'anchor failed' });
                } else {
                    results.push(j);
                }
                i++;
                next();
            }).catch(e => {
                results.push({ title: body.title, error: String(e) });
                i++;
                next();
            });
        }
        next();
    }

    // Show the batch results
    function showBatchResults(results) {
        const card = document.getElementById('resultCard');
        card.style.display = 'block';
        const successes = results.filter(r => r.txid);
        const failures = results.filter(r => r.error);
        let badge = successes.length + ' anchored';
        if (failures.length > 0) badge += ' · ' + failures.length + ' failed';
        const badgeEl = document.getElementById('resBadge');
        badgeEl.textContent = badge;
        badgeEl.classList.toggle('ok', successes.length > 0);
        badgeEl.classList.toggle('no', successes.length === 0);
        let rows = [];
        successes.forEach(r => {
            rows.push(['TXID: ' + r.title, '<a href="?txid=' + r.txid + '" target="_blank">' + r.txid.substring(0, 24) + '…</a>']);
            rows.push(['SHA-256', r.sha256]);
            rows.push(['TIMESTAMP', new Date(r.ts * 1000).toISOString()]);
            rows.push(['DATA BYTES', r.data_bytes]);
            rows.push(['', '<a href="' + r.verify_url + '" target="_blank">Verify on-chain</a>']);
        });
        failures.forEach(r => {
            rows.push(['FAILED: ' + esc(r.title), esc(r.error)]);
        });
        document.getElementById('resKv').innerHTML = rows.map(r =>
            '<div><span class="k">' + r[0] + '</span><span class="v">' + r[1] + '</span></div>'
        ).join('');
        // Never claim an anchor that didn't happen
        document.getElementById('resNote').textContent = successes.length === 0
            ? 'Not anchored. Keep this page open and press the button again in a few minutes. Do not pay again yet.'
            : failures.length > 0
                ? 'The anchored proofs above are now immutable on the BSV blockchain. The failed ones are not anchored.'
                : 'This proof is now immutable on the BSV blockchain. Anyone can verify it at the proof page.';
        card.scrollIntoView({ behavior: 'smooth' });
    }
    // Render the payment card + QR code on page load (so the user can see the
    // address + QR code immediately, even before the cost estimate is calculated)
    updatePaymentCard();
}

// ===================== PROOF VIEW =====================
function initProofView(txid) {
    document.getElementById('proofTxid').textContent = txid;
    let cert = null;
    let b64 = null;

    function renderCert(c) {
        const rows = [
            ['TXID', c.txid],
            ['SHA-256', c.sha256],
            ['TIER', c.tier],
            ['TITLE', esc(c.title)],
            ['CREATOR', esc(c.creator)],
            ['TIMESTAMP', new Date(c.ts * 1000).toISOString()],
            ['SOURCE', c.source || 'archive'],
            ['EXPLORER', '<a href="https://whatsonchain.com/tx/' + c.txid + '" target="_blank">whatsonchain.com/tx/' + c.txid + '</a>']
        ];
        document.getElementById('kv').innerHTML = rows.map(r =>
            '<div><span class="k">' + r[0] + '</span><span class="v">' + r[1] + '</span></div>'
        ).join('');
        // On-chain content for Premium-tier anchors (recovered from the chain)
        if (c.tier === 'premium') {
            document.getElementById('contentCard').style.display = 'block';
            const contentUrl = API_BASE + '/proof/' + c.txid + '/content';
            const display = document.getElementById('contentDisplay');
            const img = document.createElement('img');
            img.src = contentUrl;
            img.alt = 'On-chain content: ' + c.title;
            img.onerror = () => { display.innerHTML = '<a href="' + contentUrl + '" style="color:var(--cyan);font-weight:600">Download the on-chain file</a>'; };
            display.appendChild(img);
        }
    }

    // Load the cert (from the archive, or pull from the chain if not present)
    api('/api/lookup/' + txid).then(({ j: onchain }) => {
        if (onchain.txid) { cert = onchain; renderCert(cert); }
        else { document.getElementById('kv').innerHTML = '<span class="v">No on-chain data found for this txid.</span>'; }
        // Render the proof QR code (scan → opens this proof page)
        const proofUrl = location.origin + location.pathname + '?txid=' + txid;
        const qrEl = document.getElementById('proofQR');
        if (qrEl && typeof QRCode !== 'undefined') {
            new QRCode(qrEl, {
                text: proofUrl,
                width: 160,
                height: 160,
                colorDark: '#0a1628',
                colorLight: '#ffffff',
                correctLevel: QRCode.CorrectLevel.M
            });
        }
    }).catch(() => {
        document.getElementById('kv').innerHTML = '<span class="v">Lookup failed — check the txid.</span>';
    });

    // --- share / email ---
    const proofUrl = location.href;
    const shareBtn = document.getElementById('shareBtn');
    const shareMenu = document.getElementById('shareMenu');
    const shareStatus = document.getElementById('shareStatus');
    if (shareBtn) shareBtn.addEventListener('click', () => {
        shareMenu.style.display = shareMenu.style.display === 'none' ? 'block' : 'none';
    });
    const shareEmail = document.getElementById('shareEmail');
    if (shareEmail) shareEmail.addEventListener('click', () => {
        const c = cert || { title: 'unknown', creator: 'anon', tier: 'unknown', ts: 0, sha256: '', txid };
        const subject = encodeURIComponent('DSDA Proof of Creation: ' + c.title);
        const body = encodeURIComponent(
            'Proof of Creation Certificate\n\n' +
            'Title: ' + c.title + '\n' +
            'Creator: ' + c.creator + '\n' +
            'Tier: ' + c.tier + '\n' +
            'Anchored: ' + new Date(c.ts * 1000).toLocaleString() + '\n' +
            'SHA-256: ' + c.sha256 + '\n' +
            'BSV Transaction: ' + c.txid + '\n\n' +
            'Verify this proof (no login, no trust in us):\n' + proofUrl + '\n\n' +
            '— DSDA Proof of Creation (ds-da.ca)');
        location.href = 'mailto:?subject=' + subject + '&body=' + body;
    });
    const shareCopy = document.getElementById('shareCopy');
    if (shareCopy) shareCopy.addEventListener('click', () => {
        navigator.clipboard.writeText(proofUrl).then(() => { shareStatus.textContent = '✓ Link copied to clipboard'; })
            .catch(() => { shareStatus.textContent = 'Link: ' + proofUrl; });
    });
    const shareSocial = document.getElementById('shareSocial');
    if (shareSocial) shareSocial.addEventListener('click', () => {
        const c = cert || { title: 'unknown' };
        const shareData = {
            title: 'DSDA Proof of Creation: ' + c.title,
            text: 'I anchored "' + c.title + '" on the BSV blockchain. Verify it: ',
            url: proofUrl
        };
        if (navigator.share) { navigator.share(shareData).then(() => { shareStatus.textContent = '✓ Shared'; }).catch(() => {}); }
        else {
            const tweetUrl = 'https://twitter.com/intent/tweet?text=' +
                encodeURIComponent('I anchored "' + c.title + '" on the BSV blockchain. Verify it: ' + proofUrl);
            window.open(tweetUrl, '_blank');
        }
    });
    const sharePdf = document.getElementById('sharePdf');
    if (sharePdf) sharePdf.addEventListener('click', () => {
        const c = cert || { title: 'unknown', creator: 'anon', tier: 'unknown', ts: 0, sha256: '', txid };
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ unit: 'pt', format: 'letter' });
        const W = doc.internal.pageSize.getWidth();
        const M = 60; // margin
        let y = 80;
        // Header
        doc.setFontSize(24);
        doc.setFont('helvetica', 'bold');
        doc.text('DSDA', W / 2, y, { align: 'center' });
        y += 30;
        doc.setFontSize(14);
        doc.setFont('helvetica', 'normal');
        doc.text('Proof of Creation Certificate', W / 2, y, { align: 'center' });
        y += 10;
        doc.setDrawColor(201, 162, 39);
        doc.setLineWidth(2);
        doc.line(M, y, W - M, y);
        y += 30;
        // Certificate details
        const fields = [
            ['Title', c.title],
            ['Creator', c.creator],
            ['Tier', c.tier],
            ['Anchored', new Date(c.ts * 1000).toLocaleString()],
            ['SHA-256', c.sha256],
            ['BSV Transaction', c.txid],
            ['Verify', proofUrl]
        ];
        fields.forEach(([label, value]) => {
            doc.setFontSize(10);
            doc.setFont('helvetica', 'bold');
            doc.text(label.toUpperCase(), M, y);
            doc.setFont('helvetica', 'normal');
            doc.text(String(value), M + 120, y);
            y += 20;
        });
        y += 10;
        // QR code (if available)
        const qrEl = document.getElementById('proofQR');
        if (qrEl && qrEl.querySelector('img')) {
            const qrImg = qrEl.querySelector('img');
            const qrData = qrImg.src;
            const qrSize = 120;
            doc.addImage(qrData, 'PNG', W / 2 - qrSize / 2, y, qrSize, qrSize);
            y += qrSize + 20;
            doc.setFontSize(9);
            doc.text('Scan to verify this proof', W / 2, y, { align: 'center' });
        }
        // Footer
        y = 720;
        doc.setFontSize(9);
        doc.text('This certificate is anchored on the BSV blockchain.', W / 2, y, { align: 'center' });
        y += 14;
        doc.text('Verify at: ' + proofUrl, W / 2, y, { align: 'center' });
        y += 14;
        doc.text('© 2026 Dream Syndicate Digital Assets', W / 2, y, { align: 'center' });
        // Save the PDF
        doc.save('dsda-proof-' + c.txid.substring(0, 8) + '.pdf');
        shareStatus.textContent = '✓ PDF downloaded';
    });

    // --- verify the content ---
    const drop = document.getElementById('dropVerify');
    const fileInput = document.getElementById('fileVerify');
    if (drop) {
        drop.addEventListener('click', () => fileInput.click());
        ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
        ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
        drop.addEventListener('drop', e => { if (e.dataTransfer.files.length) readFile(e.dataTransfer.files[0]); });
    }
    if (fileInput) fileInput.addEventListener('change', () => { if (fileInput.files.length) readFile(fileInput.files[0]); });
    function readFile(f) {
        const reader = new FileReader();
        reader.onload = () => { b64 = reader.result.split(',')[1];
            document.getElementById('verifyBtn').disabled = false;
            drop.innerHTML = '✓ ' + esc(f.name) + ' (' + f.size + ' bytes)'; };
        reader.readAsDataURL(f);
    }
    const verifyBtn = document.getElementById('verifyBtn');
    if (verifyBtn) verifyBtn.addEventListener('click', () => {
        if (!b64 || !cert) return;
        verifyBtn.disabled = true; verifyBtn.textContent = 'VERIFYING…';
        apiPost('/api/verify', { content_b64: b64, cert: cert }).then(({ j: res }) => {
            verifyBtn.disabled = false; verifyBtn.textContent = 'VERIFY';
            const v = document.getElementById('ver');
            v.style.display = 'block';
            const ok = res.verified;
            v.innerHTML = '<span class="badge-status ' + (ok ? 'ok' : 'no') + '">' +
                (ok ? '✅ VERIFIED' : '❌ MISMATCH') + '</span>' +
                '<div class="kv" style="margin-top:12px">' +
                '<div><span class="k">content hash matches certificate</span><span class="v">' + res.local_match + '</span></div>' +
                '<div><span class="k">anchor found on-chain</span><span class="v">' + res.on_chain_match + '</span></div>' +
                '</div>';
        }).catch(e => { verifyBtn.disabled = false; verifyBtn.textContent = 'VERIFY';
            const v = document.getElementById('ver'); v.style.display = 'block'; v.textContent = String(e); });
    });
}

// ===================== LOGIN + DASHBOARD =====================
function initLogin() {
    const loginBtn = document.getElementById('loginBtn');
    const loginModal = document.getElementById('loginModal');
    const loginModalClose = document.getElementById('loginModalClose');
    const loginSubmit = document.getElementById('loginSubmit');
    const logoutBtn = document.getElementById('logoutBtn');

    // Check if the user is already logged in
    api('/api/me', { credentials: 'include' }).then(({ j }) => {
        if (j.logged_in && j.user) {
            // Hide the login button, show the dashboard link
            if (loginBtn) loginBtn.style.display = 'none';
            const navDash = document.getElementById('navDashboard');
            if (navDash) navDash.style.display = 'inline';
        } else {
            // Show the login button, hide the dashboard link
            if (loginBtn) loginBtn.style.display = 'inline-block';
            const navDash = document.getElementById('navDashboard');
            if (navDash) navDash.style.display = 'none';
        }
    }).catch(() => {});

    // Open the login modal
    if (loginBtn) loginBtn.addEventListener('click', () => {
        if (loginModal) loginModal.style.display = 'flex';
    });
    // Close the login modal
    if (loginModalClose) loginModalClose.addEventListener('click', () => {
        if (loginModal) loginModal.style.display = 'none';
    });
    if (loginModal) loginModal.addEventListener('click', (e) => {
        if (e.target === loginModal) loginModal.style.display = 'none';
    });

    // Submit the login
    if (loginSubmit) loginSubmit.addEventListener('click', async () => {
        const status = document.getElementById('loginStatus');
        const name = document.getElementById('loginName').value.trim();
        const wif = document.getElementById('loginWif').value.trim();
        loginSubmit.disabled = true;
        loginSubmit.textContent = 'Signing…';

        try {
            // Get a nonce from the server
            const { j: nonceRes } = await api('/api/login-nonce');
            const nonce = nonceRes.nonce;

            let sigAddress, signature;
            let cwiPublicKey = null;

            // Method 0: BRC-100 / BSV Browser (window.CWI) — preferred when present
            if (window.CWI && typeof window.CWI.getPublicKey === 'function'
                    && typeof window.CWI.createSignature === 'function') {
                try {
                    status.textContent = '🔐 Approve the signature request in BSV Browser…';
                    // Fixed protocolID + keyID => a stable login key/address per wallet.
                    const proto = { protocolID: [0, 'dsda ca login'], keyID: 'login', counterparty: 'anyone' };
                    // forSelf:true is REQUIRED: createSignature signs with the
                    // for-self derivation; without it getPublicKey returns a
                    // different key and the server can't verify.
                    const { publicKey } = await window.CWI.getPublicKey({ ...proto, forSelf: true });
                    const { signature: derSig } = await window.CWI.createSignature({
                        data: Array.from(BSV.deps.Buffer.from(nonce, 'utf8')), ...proto
                    });
                    // createSignature returns a byte array; hex-encode for JSON.
                    signature = Array.from(derSig).map(b => b.toString(16).padStart(2, '0')).join('');
                    cwiPublicKey = publicKey;
                    // Address.fromPublicKey() needs a PublicKey *instance*, not a hex string.
                    sigAddress = BSV.Address.fromPublicKey(new BSV.PublicKey(publicKey)).toString();
                } catch (walletErr) {
                    status.textContent = '❌ Signature request rejected in BSV Browser.';
                    loginSubmit.disabled = false;
                    loginSubmit.textContent = 'Sign + Login';
                    return;
                }
            }
            // Method 1: Wallet extension (Unstoppable/Green)
            else if (window.bsv && typeof window.bsv.sign === 'function') {
                try {
                    status.textContent = '🔐 Approve the signature request in your wallet…';
                    const result = await window.bsv.sign(nonce);
                    // result: { address, signature } (signature is base64)
                    sigAddress = result.address;
                    signature = result.signature;
                } catch (walletErr) {
                    // User rejected the signature request
                    status.textContent = '❌ Signature request rejected in wallet.';
                    loginSubmit.disabled = false;
                    loginSubmit.textContent = 'Sign + Login';
                    return;
                }
            }
            // Method 2: WIF (fallback — no wallet extension)
            else if (wif) {
                // Trim + validate the WIF before parsing
                const cleanWif = wif.trim();
                if (!/^[5KL][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(cleanWif)) {
                    status.textContent = '❌ WIF looks invalid (got ' + cleanWif.length + ' chars, expected 51-52). Should start with 5, K, or L. Check for stray spaces/newlines.';
                    loginSubmit.disabled = false;
                    loginSubmit.textContent = 'Sign + Login';
                    return;
                }
                const key = new BSV.PrivateKey(cleanWif);
                sigAddress = key.toAddress().toString();  // convert to string
                // Bitcoin message signing format (matches Python bsv library)
                const BBuf = BSV.deps.Buffer;
                const magic = 'Bitcoin Signed Message:\n';
                const magicBuf = BBuf.from(magic, 'utf8');
                const nonceBuf = BBuf.from(nonce, 'utf8');
                const msgParts = [
                    BBuf.from([magicBuf.length]),
                    magicBuf,
                    BBuf.from([nonceBuf.length]),
                    nonceBuf
                ];
                const message = BBuf.concat(msgParts);
                const hash = BSV.crypto.Hash.sha256sha256(message);
                const sig = BSV.crypto.ECDSA.sign(hash, key);
                // Send all 4 recovery variants — server tries each
                const sigs = [];
                for (let i = 0; i < 4; i++) {
                    try {
                        sig.i = i;
                        sigs.push(sig.toCompact().toString('base64'));
                    } catch(e) {}
                }
                signature = JSON.stringify(sigs);  // send as JSON array
            }
            // Method 3: No WIF + no wallet extension
            else {
                status.textContent = 'Install a BSV wallet extension (Unstoppable/Green) or paste your WIF.';
                loginSubmit.disabled = false;
                loginSubmit.textContent = 'Sign + Login';
                return;
            }

            // Send the signature to the server
            const { ok, j } = await apiPost('/api/login', {
                nonce, address: sigAddress, signature, display_name: name,
                ...(cwiPublicKey ? { publicKey: cwiPublicKey } : {})
            });

            if (ok) {
                // Server returned 200 = login successful (cookie is set)
                location.href = '?view=dashboard';
            } else {
                status.textContent = '❌ ' + (j.error || 'Login failed');
            }
        } catch (e) {
            status.textContent = '❌ ' + String(e);
        }
        loginSubmit.disabled = false;
        loginSubmit.textContent = 'Sign + Login';
    });

    // Logout
    if (logoutBtn) logoutBtn.addEventListener('click', async () => {
        await apiPost('/api/logout', {}, { credentials: 'include' });
        // Redirect to the anchor view (fresh page = logged-out state)
        location.href = '?view=anchor';
    });
}

function initDashboard() {
    // Load the user's data
    api('/api/me', { credentials: 'include' }).then(({ j }) => {
        if (!j.logged_in || !j.user) {
            // Not logged in — redirect to anchor
            location.href = '?view=anchor';
            return;
        }
        const user = j.user;
        // Welcome message
        const welcome = document.getElementById('dashWelcome');
        if (welcome) welcome.textContent = 'Welcome, ' + (user.display_name || user.address) + '!';
        // Stats
        document.getElementById('statProofs').textContent = user.total_proofs || 0;
        document.getElementById('statSpent').textContent = (user.total_spent_sat || 0).toLocaleString();
        document.getElementById('statSince').textContent = new Date(user.created_at * 1000).toLocaleDateString();
        // Account info
        const acct = document.getElementById('dashAccount');
        if (acct) {
            acct.innerHTML =
                '<div><span class="k">ADDRESS</span><span class="v">' + esc(user.address) + '</span></div>' +
                '<div><span class="k">NAME</span><span class="v">' + esc(user.display_name || '—') + '</span></div>' +
                '<div><span class="k">WALLET BALANCE</span><span class="v" id="walletBalance">loading…</span></div>' +
                '<div><span class="k">MEMBER SINCE</span><span class="v">' + new Date(user.created_at * 1000).toLocaleDateString() + '</span></div>' +
                '<div><span class="k">LAST LOGIN</span><span class="v">' + new Date(user.last_login * 1000).toLocaleString() + '</span></div>';
            // Fetch wallet balance
            api('/api/wallet-balance?address=' + user.address, { credentials: 'include' }).then(({ j }) => {
                const el = document.getElementById('walletBalance');
                if (el) {
                    if (j.balance_sat !== undefined) {
                        el.textContent = j.balance_sat.toLocaleString() + ' sats (' + j.balance_bsv.toFixed(8) + ' BSV)';
                    } else {
                        el.textContent = 'unavailable';
                    }
                }
            }).catch(() => {
                const el = document.getElementById('walletBalance');
                if (el) el.textContent = 'unavailable';
            });
        }
        // Load proofs (with tags + rename)
        api('/api/my-proofs', { credentials: 'include' }).then(({ j }) => {
            const el = document.getElementById('dashProofs');
            if (!el) return;
            if (!j.proofs || j.proofs.length === 0) {
                el.innerHTML = '<p class="muted">No proofs yet. Anchor something to get started!</p>';
                return;
            }
            el.innerHTML = j.proofs.map(p => {
                const tags = p.tags ? (typeof p.tags === 'string' ? JSON.parse(p.tags) : p.tags) : [];
                const tagHtml = tags.map(t => '<span class="dash-tag">' + esc(t) + '</span>').join('');
                const lastVerified = p.last_verified ? new Date(p.last_verified).toLocaleString() : 'never';
                return '<div class="dash-item" data-txid="' + p.txid + '">' +
                    '<div class="dash-item-row">' +
                    '<a href="?txid=' + p.txid + '" class="dash-item-title">' + esc(p.title || 'untitled') + '</a>' +
                    '<button class="dash-rename-btn" title="Rename">✏️</button>' +
                    '<button class="dash-verify-btn" title="Mark as verified">✓</button>' +
                    '</div>' +
                    '<span class="dash-item-meta">' + p.tier + ' · ' + (p.size_bytes || 0).toLocaleString() + ' bytes · ' +
                    new Date(p.created_at * 1000).toLocaleDateString() + ' · verified: ' + lastVerified + '</span>' +
                    '<div class="dash-tags">' + tagHtml + '<button class="dash-add-tag-btn" title="Add tag">+ tag</button></div>' +
                    '<input type="text" class="dash-tag-input" placeholder="Add a tag…" style="display:none">' +
                    '</div>';
            }).join('');
            // Wire up the rename + tag buttons
            el.querySelectorAll('.dash-rename-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const item = btn.closest('.dash-item');
                    const txid = item.getAttribute('data-txid');
                    const titleEl = item.querySelector('.dash-item-title');
                    const currentTitle = titleEl.textContent;
                    const newTitle = prompt('Rename this proof:', currentTitle);
                    if (newTitle && newTitle.trim() && newTitle !== currentTitle) {
                        apiPost('/api/rename-proof', { txid, title: newTitle.trim() }, { credentials: 'include' })
                            .then(({ j }) => {
                                if (j.ok) titleEl.textContent = newTitle.trim();
                            });
                    }
                });
            });
            el.querySelectorAll('.dash-add-tag-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const item = btn.closest('.dash-item');
                    const input = item.querySelector('.dash-tag-input');
                    input.style.display = 'block';
                    input.focus();
                    input.onkeydown = (e) => {
                        if (e.key === 'Enter' && input.value.trim()) {
                            const txid = item.getAttribute('data-txid');
                            const tagsEl = item.querySelector('.dash-tags');
                            const existing = Array.from(tagsEl.querySelectorAll('.dash-tag')).map(t => t.textContent);
                            const newTag = input.value.trim();
                            if (!existing.includes(newTag)) {
                                const tagSpan = document.createElement('span');
                                tagSpan.className = 'dash-tag';
                                tagSpan.textContent = newTag;
                                tagsEl.insertBefore(tagSpan, btn);
                                apiPost('/api/tag-proof', { txid, tags: [...existing, newTag] }, { credentials: 'include' });
                            }
                            input.value = '';
                            input.style.display = 'none';
                        }
                        if (e.key === 'Escape') {
                            input.style.display = 'none';
                        }
                    };
                });
            });
            // Wire up the verify button
            el.querySelectorAll('.dash-verify-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const item = btn.closest('.dash-item');
                    const txid = item.getAttribute('data-txid');
                    api('/api/verify-proof-history?txid=' + txid, { credentials: 'include' }).then(({ j }) => {
                        if (j.ok) {
                            const metaEl = item.querySelector('.dash-item-meta');
                            if (metaEl) {
                                // Update the verified timestamp in the meta
                                const now = new Date().toLocaleString();
                                metaEl.textContent = metaEl.textContent.replace(/verified: .*$/, 'verified: ' + now);
                            }
                            btn.textContent = '✓✓';
                            btn.title = 'Verified just now';
                        }
                    });
                });
            });
        }).catch(() => {});
        // Export CSV button
        const exportBtn = document.getElementById('dashExportBtn');
        if (exportBtn) exportBtn.addEventListener('click', () => {
            // Trigger a download of the CSV
            const link = document.createElement('a');
            link.href = API_BASE + '/api/export-proofs';
            link.download = 'dsda-proofs.csv';
            // Need to use fetch + blob for CORS + cookies
            fetch(API_BASE + '/api/export-proofs', { credentials: 'include' })
                .then(res => res.blob())
                .then(blob => {
                    const url = URL.createObjectURL(blob);
                    link.href = url;
                    link.click();
                    URL.revokeObjectURL(url);
                });
        });
        // Load collections
        loadCollections();
        // Create collection button
        const colCreateBtn = document.getElementById('colCreateBtn');
        if (colCreateBtn) colCreateBtn.addEventListener('click', () => {
            const name = document.getElementById('colName').value.trim();
            if (!name) return;
            apiPost('/api/collections', { name }, { credentials: 'include' }).then(({ j }) => {
                if (j.ok) {
                    document.getElementById('colName').value = '';
                    loadCollections();
                }
            });
        });
        // Load payments
        api('/api/my-payments', { credentials: 'include' }).then(({ j }) => {
            const el = document.getElementById('dashPayments');
            if (!el) return;
            if (!j.payments || j.payments.length === 0) {
                el.innerHTML = '<p class="muted">No payments yet.</p>';
                return;
            }
            el.innerHTML = j.payments.map(p =>
                '<div class="dash-item">' +
                '<span class="dash-item-title">' + p.amount_sat.toLocaleString() + ' sats</span>' +
                '<span class="dash-item-meta">' +
                '<a href="https://whatsonchain.com/tx/' + p.txid + '" target="_blank">' + p.txid.substring(0, 16) + '…</a> · ' +
                new Date(p.created_at * 1000).toLocaleDateString() + '</span>' +
                '</div>'
            ).join('');
        }).catch(() => {});
        // Load API key status
        api('/api/key', { credentials: 'include' }).then(({ j }) => {
            const el = document.getElementById('apiKeySection');
            if (!el) return;
            if (j.has_key) {
                el.innerHTML = '<p class="muted">API key active since ' + (j.info ? new Date(j.info.created_at).toLocaleDateString() : '—') + '</p>' +
                    '<div class="api-key-actions">' +
                    '<button class="btn btn-secondary" id="apiKeyRevokeBtn" style="width:auto">Revoke Key</button>' +
                    '</div>';
            } else {
                el.innerHTML = '<p class="muted">No API key yet.</p>' +
                    '<button class="btn btn-secondary" id="apiKeyGenBtn" style="margin-top:8px;width:auto">Generate API Key</button>';
            }
        }).catch(() => {});
        // API key button handlers (event delegation — buttons are re-created on load)
        document.getElementById('apiKeySection').addEventListener('click', (e) => {
            if (e.target.id === 'apiKeyGenBtn') {
                fetch(API_BASE + '/api/key', {
                    method: 'POST',
                    body: '{}',
                    credentials: 'include'
                }).then(r => r.json()).then(j => {
                    if (j.ok && j.key) {
                        const el = document.getElementById('apiKeySection');
                        el.innerHTML = '<p class="muted"><strong>Save this key now — it won\'t be shown again:</strong></p>' +
                            '<code class="api-key-display">' + j.key + '</code>' +
                            '<button class="btn btn-secondary" id="apiKeyCopyBtn" style="margin-top:8px;width:auto">Copy to Clipboard</button>' +
                            '<p class="muted" style="margin-top:8px;font-size:0.75rem">' + (j.warning || '') + '</p>';
                    } else {
                        alert('Failed to generate API key: ' + (j.error || 'unknown error'));
                    }
                }).catch((err) => {
                    alert('Failed to generate API key: ' + String(err));
                });
            }
            if (e.target.id === 'apiKeyRevokeBtn') {
                if (confirm('Revoke your API key? Any integrations using it will stop working.')) {
                    fetch(API_BASE + '/api/key', { method: 'DELETE', credentials: 'include' })
                        .then(r => r.json())
                        .then(rj => {
                            if (rj.ok) loadDashboard();
                        });
                }
            }
            if (e.target.id === 'apiKeyCopyBtn') {
                const codeEl = document.querySelector('.api-key-display');
                if (codeEl) {
                    navigator.clipboard.writeText(codeEl.textContent).then(() => {
                        e.target.textContent = '✓ Copied!';
                    });
                }
            }
        });
    }).catch(() => {
        location.href = '?view=anchor';
    });
}

// ===================== COLLECTIONS =====================
function loadCollections() {
    api('/api/collections', { credentials: 'include' }).then(({ j }) => {
        const el = document.getElementById('dashCollections');
        if (!el) return;
        if (!j.collections || j.collections.length === 0) {
            el.innerHTML = '<p class="muted">No collections yet. Create one above.</p>';
            return;
        }
        el.innerHTML = j.collections.map(c =>
            '<div class="dash-item" data-colid="' + c.id + '">' +
            '<div class="dash-item-row">' +
            '<span class="dash-item-title">' + esc(c.name) + ' <span class="muted">(' + c.proof_count + ' proofs)</span></span>' +
            '<div class="dash-item-actions">' +
            '<button class="dash-col-view-btn" title="View">👁️</button>' +
            '<button class="dash-col-del-btn" title="Delete">🗑️</button>' +
            '</div>' +
            '</div>' +
            '<div class="dash-col-items" style="display:none"></div>' +
            '</div>'
        ).join('');
        // Wire up view + delete buttons
        el.querySelectorAll('.dash-col-view-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const item = btn.closest('.dash-item');
                const colId = item.getAttribute('data-colid');
                const itemsEl = item.querySelector('.dash-col-items');
                if (itemsEl.style.display !== 'none') {
                    itemsEl.style.display = 'none';
                    return;
                }
                api('/api/collections/' + colId + '/items', { credentials: 'include' }).then(({ j }) => {
                    if (!j.items || j.items.length === 0) {
                        itemsEl.innerHTML = '<p class="muted">Empty collection.</p>';
                    } else {
                        itemsEl.innerHTML = j.items.map(p =>
                            '<div class="dash-col-proof">' +
                            '<a href="?txid=' + p.txid + '">' + esc(p.title || 'untitled') + '</a>' +
                            '<span class="muted">' + p.tier + ' · ' + (p.size_bytes || 0).toLocaleString() + ' B</span>' +
                            '<button class="dash-col-proof-remove" data-txid="' + p.txid + '">×</button>' +
                            '</div>'
                        ).join('');
                        // Wire up remove buttons
                        itemsEl.querySelectorAll('.dash-col-proof-remove').forEach(rmBtn => {
                            rmBtn.addEventListener('click', () => {
                                const txid = rmBtn.getAttribute('data-txid');
                                apiPost('/api/collections/' + colId + '/remove', { txid }, { credentials: 'include' })
                                    .then(() => { loadCollections(); });
                            });
                        });
                    }
                    itemsEl.style.display = 'block';
                });
            });
        });
        el.querySelectorAll('.dash-col-del-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const item = btn.closest('.dash-item');
                const colId = item.getAttribute('data-colid');
                const name = item.querySelector('.dash-item-title').textContent;
                if (confirm('Delete collection "' + name.trim() + '"?')) {
                    apiPost('/api/collections/' + colId + '/delete', {}, { credentials: 'include' })
                        .then(() => { loadCollections(); });
                }
            });
        });
    }).catch(() => {});
}

// ===================== CREATE WALLET =====================
// The WIF shown here exists ONLY in this modal — if it's lost, the wallet is lost.
// So: no accidental close (backdrop click does nothing), a real backup download,
// an explicit "I saved it" checkbox before Done, and the secret is wiped from the DOM on close.
function initCreateWallet() {
    const createBtn = document.getElementById('createWalletBtn');
    const walletModal = document.getElementById('walletModal');
    const walletClose = document.getElementById('walletModalClose');
    const walletDone = document.getElementById('walletDoneBtn');
    const savedChk = document.getElementById('walletSavedChk');
    const dlBtn = document.getElementById('walletDownloadBtn');
    if (!createBtn || !walletModal) return;

    const addrEl = document.getElementById('walletAddress');
    const wifEl = document.getElementById('walletWif');

    createBtn.addEventListener('click', () => {
        try {
            const key = new BSV.PrivateKey(); // random key (crypto.getRandomValues)
            addrEl.value = key.toAddress().toString();
            wifEl.value = key.toWIF();
            savedChk.checked = false;
            walletDone.disabled = true;
            document.getElementById('loginModal').style.display = 'none';
            walletModal.style.display = 'flex';
        } catch (e) {
            alert('Error creating wallet: ' + e.message);
        }
    });

    savedChk.addEventListener('change', () => { walletDone.disabled = !savedChk.checked; });

    // Wipe the secret from the page
    const wipe = () => { wifEl.value = ''; addrEl.value = ''; savedChk.checked = false; walletDone.disabled = true; };

    // Downloading a backup counts as a (strong) step toward saving, but the user still has to tick the box.
    dlBtn.addEventListener('click', () => {
        if (!wifEl.value) return;
        const text =
            'DSDA Proof of Creation — wallet backup\n' +
            'Created: ' + new Date().toISOString() + '\n\n' +
            'Address: ' + addrEl.value + '\n' +
            'WIF (PRIVATE KEY): ' + wifEl.value + '\n\n' +
            'Anyone with this WIF can spend the BSV at this address and log in as you.\n' +
            'Keep this file offline and private. There is no recovery.\n';
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = 'dsda-wallet-' + addrEl.value.slice(0, 8) + '.txt';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        dlBtn.textContent = '✓ Backup downloaded';
    });

    // X button: only closes after an explicit confirmation if the user hasn't ticked the box
    walletClose.addEventListener('click', () => {
        if (!savedChk.checked && !confirm('You have not confirmed you saved your WIF.\n\nIf you close this, the key is gone for good and this wallet cannot be recovered.\n\nClose anyway?')) return;
        walletModal.style.display = 'none';
        wipe();
        dlBtn.textContent = '⬇ Download backup (.txt)';
    });

    walletDone.addEventListener('click', () => {
        if (!savedChk.checked) return;
        // Pre-fill the WIF in the login form so they can log in immediately
        const loginWif = document.getElementById('loginWif');
        if (wifEl.value && loginWif) loginWif.value = wifEl.value;
        walletModal.style.display = 'none';
        wipe();
        dlBtn.textContent = '⬇ Download backup (.txt)';
        document.getElementById('loginModal').style.display = 'flex';
    });

    // Backdrop click does NOT close this modal — a stray click must never destroy the only copy of a key.
    walletModal.addEventListener('click', (e) => {
        if (e.target === walletModal) {
            const m = walletModal.querySelector('.modal');
            m.classList.remove('shake'); void m.offsetWidth; m.classList.add('shake');
        }
    });

    // Copy buttons
    document.querySelectorAll('.btn-copy').forEach(btn => {
        btn.addEventListener('click', () => {
            const input = document.getElementById(btn.dataset.copy);
            if (input && input.value) {
                navigator.clipboard.writeText(input.value).then(() => {
                    btn.textContent = '✓';
                    setTimeout(() => btn.textContent = '⧉', 1500);
                });
            }
        });
    });
}

// ===================== INIT =====================
function init() {
    const params = new URLSearchParams(location.search);
    const txid = params.get('txid');
    const view = params.get('view') || 'anchor';
    if (txid) { showView('proof'); initProofView(txid); }
    else if (view === 'faq') { showView('faq'); }
    else if (view === 'dashboard') { showView('dashboard'); initDashboard(); }
    else { showView('anchor'); initAnchorView(); }
    loadStatus();
    initLogin();
    initCreateWallet();
}
document.addEventListener('DOMContentLoaded', init);
