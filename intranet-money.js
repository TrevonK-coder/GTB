// intranet-money.js
// Live Treasury and Shares & Equity for the GTB Intranet.
// Data: gtb_settings, gtb_ledger, gtb_fundraisers, gtb_investments, gtb_investment_votes,
// gtb_shareholdings (migrations/2026-12-14-treasury-shares.sql). RLS decides who may write;
// this file only decides what to show.
(function () {
    'use strict';

    const sb = gtbClient();
    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const kes = (n) => 'KES ' + Math.round(Number(n) || 0).toLocaleString();
    const kesShort = (n) => {
        n = Number(n) || 0;
        if (Math.abs(n) >= 1e6) return 'KES ' + (n / 1e6).toFixed(n % 1e6 ? 1 : 0) + 'M';
        if (Math.abs(n) >= 1e4) return 'KES ' + Math.round(n / 1e3) + 'k';
        if (Math.abs(n) >= 1e3) return 'KES ' + (Math.round(n / 100) / 10) + 'k';
        return kes(n);
    };
    const toast = (m) => { if (typeof showToast === 'function') showToast(m); };

    let me = null;
    let members = [];
    const byId = {};
    let settings = { treasury: { monthly_kes: 3000, due_day: 5, pay_text: '' }, company: { authorized_shares: 1000000, steps: [] } };
    let ledger = [];
    let funds = [];
    let invs = [];
    let votes = [];
    let holdings = [];
    let ledgerFilter = 'all';
    let notSetUp = false;
    let editingHolding = null;
    let requests = [];

    const monthStart = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    const monthLabel = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString([], { month: 'long', year: 'numeric' });
    const nameOf = (id) => (byId[id] && (byId[id].display_name || byId[id].id)) || (id ? id : 'GTB');
    const emojiOf = (id) => (byId[id] && byId[id].emoji) || '👤';
    const shortDate = (ts) => new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });

    function errText(error, fallback) {
        const m = `${error?.code || ''} ${error?.message || ''}`;
        if (/42P01|PGRST205|does not exist|Could not find the table/i.test(m)) return 'Treasury is not switched on yet (run the treasury SQL).';
        if (error?.code === '23505') return 'That transaction code is already recorded.';
        if (/row-level security|permission denied/i.test(m)) return 'Not allowed for your account.';
        return `${fallback} (${error?.message || 'unknown error'})`;
    }

    function setupNote() {
        return me && me.isAdmin
            ? '<div class="empty-state">Needs the treasury SQL. Run <code>migrations/2026-12-14-treasury-shares.sql</code> in Supabase, then refresh.</div>'
            : '<div class="empty-state">Not switched on yet. The Architect is setting this up.</div>';
    }

    function openModal(id) { $(id).classList.remove('hidden'); }
    function closeModal(id) { $(id).classList.add('hidden'); }

    // ── load everything ────────────────────────────────────
    async function loadAll() {
        const [st, lg, fr, iv, vt, hd, rq] = await Promise.all([
            sb.from('gtb_settings').select('key, value'),
            sb.from('gtb_ledger').select('*').order('created_at', { ascending: false }).limit(1000),
            sb.from('gtb_fundraisers').select('*').order('status').order('deadline', { ascending: true, nullsFirst: false }),
            sb.from('gtb_investments').select('*').order('created_at', { ascending: false }),
            sb.from('gtb_investment_votes').select('investment_id, member_id, vote'),
            sb.from('gtb_shareholdings').select('*').order('shares', { ascending: false }),
            sb.from('gtb_requests').select('*').order('created_at', { ascending: false }).limit(200)
        ]);
        const firstErr = [st, lg, fr, iv, vt, hd].find((r) => r.error);
        notSetUp = !!(firstErr && /42P01|PGRST205|does not exist|Could not find the table/i.test(`${firstErr.error.code} ${firstErr.error.message}`));
        if (notSetUp) { renderNotSetUp(); return; }
        (st.data || []).forEach((r) => { settings[r.key] = { ...settings[r.key], ...(r.value || {}) }; });
        ledger = lg.data || [];
        funds = fr.data || [];
        invs = iv.data || [];
        votes = vt.data || [];
        holdings = hd.data || [];
        requests = rq.data || [];
        renderTreasury();
        renderRequests();
        renderShares();
        if (window.gtbLiveRefreshNeeds) window.gtbLiveRefreshNeeds();
    }

    function renderNotSetUp() {
        ['contributionList', 'payInfo', 'fundraiserList', 'investGrid', 'ledgerList', 'capList', 'myMoney', 'strategyGrid', 'reqList'].forEach((id) => { if ($(id)) $(id).innerHTML = setupNote(); });
        ['treasuryBalance', 'membersPaidCount', 'totalInvested', 'shAuthorized', 'shIssued', 'shMine'].forEach((id) => { if ($(id)) $(id).textContent = '–'; });
    }

    // ── numbers ────────────────────────────────────────────
    const confirmed = () => ledger.filter((l) => l.status === 'confirmed');
    function balance() { return confirmed().reduce((s, l) => s + (l.direction === 'in' ? 1 : -1) * Number(l.amount_kes), 0); }
    function paidThisMonth(memberId) {
        const p = monthStart();
        const rows = ledger.filter((l) => l.kind === 'contribution' && l.member_id === memberId && l.period === p && l.status !== 'rejected');
        const sum = (st) => rows.filter((r) => r.status === st).reduce((s, r) => s + Number(r.amount_kes), 0);
        return { confirmed: sum('confirmed'), pending: sum('pending') };
    }
    function raised(fid) { return confirmed().filter((l) => l.fundraiser_id === fid && l.direction === 'in').reduce((s, l) => s + Number(l.amount_kes), 0); }
    const invested = () => invs.filter((i) => i.status === 'active').reduce((s, i) => s + Number(i.amount_kes), 0);

    // ── Treasury ───────────────────────────────────────────
    function renderTreasury() {
        const monthly = Number(settings.treasury.monthly_kes) || 0;
        const p = monthStart();
        $('contribMonth').textContent = `${kes(monthly)} each · ${monthLabel(p)} · due on the ${ordinal(settings.treasury.due_day || 5)}`;
        $('treasuryBalance').textContent = kesShort(balance());
        $('totalInvested').textContent = kesShort(invested());
        const paid = members.filter((m) => paidThisMonth(m.id).confirmed >= monthly).length;
        $('membersPaidCount').textContent = `${paid}/${members.length}`;

        // contributions this month
        $('contributionList').innerHTML = members.map((m) => {
            const s = paidThisMonth(m.id);
            const state = s.confirmed >= monthly ? ['PAID', 'contrib-paid'] : s.pending > 0 ? ['CHECKING', 'contrib-pending'] : lateNow() ? ['LATE', 'contrib-late'] : ['NOT YET', 'contrib-none'];
            const amt = s.confirmed + s.pending;
            return `<div class="doc-item row-compact">
                <div class="doc-info"><span class="doc-icon">${esc(emojiOf(m.id))}</span>
                    <div class="doc-meta"><span class="doc-title">${esc(m.display_name || m.id)}${m.id === me.id ? ' (you)' : ''}</span>
                    <span class="doc-date">${amt ? kes(amt) : '—'}${s.pending ? ' · waiting for an admin' : ''}</span></div></div>
                <span class="pill ${state[1]}">${state[0]}</span>
            </div>`;
        }).join('') || '<div class="empty-state">No members yet.</div>';

        const mine = paidThisMonth(me.id);
        const btn = $('payContribBtn');
        if (mine.confirmed >= monthly && monthly) { btn.textContent = '✓ Paid this month'; btn.disabled = true; }
        else if (mine.pending) { btn.textContent = 'Waiting for confirmation'; btn.disabled = true; }
        else { btn.textContent = 'Record my payment'; btn.disabled = false; }

        // how to pay
        const t = settings.treasury;
        const txt = String(t.pay_text || '').trim();
        const lines = [];
        if (t.mpesa_number) lines.push(`<div class="pay-line"><span class="mono">M-PESA · SEND MONEY</span><strong>${esc(t.mpesa_number)}</strong>${t.mpesa_name ? `<span>${esc(t.mpesa_name)}</span>` : ''}</div>`);
        if (t.mpesa_number) lines.push(`<div class="pay-line"><span class="mono">FROM ABROAD</span><strong>Remitly → M-Pesa</strong><span>to the same number</span></div>`);
        if (t.till) lines.push(`<div class="pay-line"><span class="mono">${t.account ? 'PAYBILL' : 'TILL (BUY GOODS)'}</span><strong>${esc(t.till)}</strong>${t.account ? `<span>Account: ${esc(t.account)}</span>` : ''}</div>`);
        if (txt) lines.push(`<div class="pay-text">${esc(txt)}</div>`);
        $('payInfo').innerHTML = lines.join('')
            || `<div class="empty-state">${me.isAdmin ? 'Add the M-Pesa number members should send to (tap Edit).' : 'Payment details are not set yet. Ask the Architect.'}</div>`;

        renderFundraisers();
        renderInvestments('investGrid');
        renderLedger();
    }

    function lateNow() { return new Date().getDate() > (Number(settings.treasury.due_day) || 5); }
    function ordinal(n) { n = Number(n); const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }

    function renderFundraisers() {
        $('fundraiserList').innerHTML = funds.map((f) => {
            const r = raised(f.id);
            const pct = Math.min(100, Math.round((r / Number(f.target_kes)) * 100));
            const open = f.status === 'open';
            return `<div class="doc-item fund-item">
                <div class="fund-top">
                    <span class="doc-icon">${pct >= 100 ? '✅' : open ? '🎉' : '📦'}</span>
                    <div class="doc-meta" style="flex:1;min-width:0;">
                        <span class="doc-title">${esc(f.name)}${open ? '' : ' <span class="pill contrib-none">CLOSED</span>'}</span>
                        <span class="doc-date">${f.deadline ? 'By ' + shortDate(f.deadline + 'T00:00:00') : 'No deadline'}${f.description ? ' · ' + esc(f.description) : ''}</span>
                    </div>
                </div>
                <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
                <div class="fundraiser-meta"><span>${kes(r)} raised</span><strong>${kes(f.target_kes)} goal · ${pct}%</strong></div>
                <div class="fund-actions">
                    ${open ? `<button class="btn btn-primary btn-sm" type="button" data-fund-pay="${f.id}">+ I contributed</button>` : ''}
                    ${me.isAdmin ? `<button class="btn btn-ghost btn-sm" type="button" data-fund-toggle="${f.id}">${open ? 'Close' : 'Reopen'}</button>` : ''}
                </div>
            </div>`;
        }).join('') || `<div class="empty-state">No fundraisers yet.${me.isAdmin ? ' Tap + New to start one.' : ''}</div>`;
        $('fundraiserList').querySelectorAll('[data-fund-pay]').forEach((b) => b.addEventListener('click', () => openLedger({ purpose: 'fund:' + b.getAttribute('data-fund-pay') })));
        $('fundraiserList').querySelectorAll('[data-fund-toggle]').forEach((b) => b.addEventListener('click', async () => {
            const f = funds.find((x) => String(x.id) === b.getAttribute('data-fund-toggle'));
            const { error } = await sb.from('gtb_fundraisers').update({ status: f.status === 'open' ? 'closed' : 'open' }).eq('id', f.id);
            if (error) return toast('⚠ ' + errText(error, 'Could not update'));
            loadAll();
        }));
    }

    function renderInvestments(gridId) {
        const grid = $(gridId);
        if (!grid) return;
        grid.innerHTML = invs.map((i) => {
            const vs = votes.filter((v) => v.investment_id === i.id);
            const yes = vs.filter((v) => v.vote === 'yes').length;
            const no = vs.length - yes;
            const mineV = vs.find((v) => v.member_id === me.id)?.vote;
            const open = i.status === 'proposed';
            return `<div class="invest-card">
                <div class="invest-card-header"><span class="invest-card-title">${esc(i.title)}</span><span class="invest-tag ${esc(i.status)}">${esc(i.status)}</span></div>
                ${i.description ? `<p class="invest-desc">${esc(i.description)}</p>` : ''}
                <div class="invest-meta">
                    <div><span class="invest-amount-label">${esc(i.vehicle)}</span><span class="invest-amount">${kes(i.amount_kes)}</span></div>
                    <div class="invest-roi"><span>${esc(i.horizon || 'Return')}</span><strong>${esc(i.expected_return || '—')}</strong></div>
                </div>
                <div class="vote-row">
                    <span class="mono vote-count">✅ ${yes} · ❌ ${no} of ${members.length}</span>
                    ${open ? `<div class="vote-btns">
                        <button class="btn btn-ghost btn-xs${mineV === 'yes' ? ' voted' : ''}" type="button" data-vote="${i.id}" data-v="yes">👍 Yes</button>
                        <button class="btn btn-ghost btn-xs${mineV === 'no' ? ' voted' : ''}" type="button" data-vote="${i.id}" data-v="no">👎 No</button></div>` : ''}
                </div>
                <div class="invest-foot mono">Proposed by ${esc(nameOf(i.proposed_by))} · ${shortDate(i.created_at)}</div>
                ${me.isAdmin ? `<div class="admin-row"><select class="inv-status" data-inv-status="${i.id}" aria-label="Status">
                    ${['proposed', 'approved', 'active', 'completed', 'rejected'].map((s) => `<option${s === i.status ? ' selected' : ''}>${s}</option>`).join('')}</select></div>` : ''}
            </div>`;
        }).join('') || '<div class="empty-state">No investment proposals yet. Tap + Propose.</div>';
        grid.querySelectorAll('[data-vote]').forEach((b) => b.addEventListener('click', () => vote(+b.getAttribute('data-vote'), b.getAttribute('data-v'))));
        grid.querySelectorAll('[data-inv-status]').forEach((s) => s.addEventListener('change', async () => {
            const { error } = await sb.from('gtb_investments').update({ status: s.value }).eq('id', s.getAttribute('data-inv-status'));
            if (error) return toast('⚠ ' + errText(error, 'Could not update'));
            toast('✓ Status updated');
            loadAll();
        }));
    }

    async function vote(id, v) {
        const mineV = votes.find((x) => x.investment_id === id && x.member_id === me.id);
        const { error } = mineV && mineV.vote === v
            ? await sb.from('gtb_investment_votes').delete().eq('investment_id', id).eq('member_id', me.id)
            : await sb.from('gtb_investment_votes').upsert({ investment_id: id, member_id: me.id, vote: v });
        if (error) return toast('⚠ ' + errText(error, 'Vote not saved'));
        votes = votes.filter((x) => !(x.investment_id === id && x.member_id === me.id));
        if (!(mineV && mineV.vote === v)) votes.push({ investment_id: id, member_id: me.id, vote: v });
        renderInvestments('investGrid');
        renderInvestments('strategyGrid');
    }

    const KIND_LABEL = { contribution: 'Contribution', fundraiser: 'Fundraiser', investment: 'Investment', return: 'Return', expense: 'Expense', other: 'Other' };

    function purposeOf(l) {
        if (l.kind === 'contribution' && l.period) return `Contribution · ${new Date(l.period + 'T00:00:00').toLocaleDateString([], { month: 'short', year: 'numeric' })}`;
        if (l.kind === 'fundraiser') return 'Fundraiser · ' + (funds.find((f) => f.id === l.fundraiser_id)?.name || '');
        if (l.kind === 'investment' || l.kind === 'return') return KIND_LABEL[l.kind] + ' · ' + (invs.find((i) => i.id === l.investment_id)?.title || '');
        if (l.kind === 'expense' && l.member_id && l.direction === 'out') return 'Payout';
        return KIND_LABEL[l.kind] || l.kind;
    }

    function renderLedger() {
        let rows = ledger;
        if (ledgerFilter === 'pending') rows = rows.filter((l) => l.status === 'pending');
        if (ledgerFilter === 'mine') rows = rows.filter((l) => l.member_id === me.id || l.created_by === me.id);
        rows = rows.slice(0, 100);
        $('ledgerList').innerHTML = rows.map((l) => {
            const out = l.direction === 'out';
            const canDel = l.status === 'pending' && (me.isAdmin || l.created_by === me.id);
            return `<div class="ledger-row ${esc(l.status)}">
                <div class="lr-main">
                    <span class="lr-who">${l.member_id ? esc(emojiOf(l.member_id)) + ' ' + esc(nameOf(l.member_id)) : '🏦 GTB'}</span>
                    <span class="lr-what">${esc(purposeOf(l))}${l.note ? ' · ' + esc(l.note) : ''}</span>
                    <span class="lr-meta mono">${shortDate(l.created_at)}${l.reference ? ' · ' + esc(l.reference) : ''}</span>
                </div>
                <div class="lr-side">
                    <span class="lr-amt ${out ? 'out' : 'in'}">${out ? '−' : '+'}${kes(l.amount_kes)}</span>
                    <span class="pill ${l.status === 'confirmed' ? 'contrib-paid' : l.status === 'pending' ? 'contrib-pending' : 'contrib-late'}">${l.status.toUpperCase()}</span>
                </div>
                ${(me.isAdmin && l.status === 'pending') || canDel ? `<div class="lr-actions">
                    ${me.isAdmin && l.status === 'pending' ? `<button class="btn btn-sm btn-ok" type="button" data-lg="${l.id}" data-to="confirmed">✓ Confirm</button>
                        <button class="btn btn-sm btn-no" type="button" data-lg="${l.id}" data-to="rejected">✕ Reject</button>` : ''}
                    ${canDel ? `<button class="icon-x" type="button" data-lg-del="${l.id}" aria-label="Delete entry">✕</button>` : ''}
                </div>` : ''}
            </div>`;
        }).join('') || `<div class="empty-state">${ledgerFilter === 'pending' ? 'Nothing waiting for confirmation.' : 'No entries yet.'}</div>`;
        $('ledgerList').querySelectorAll('[data-lg]').forEach((b) => b.addEventListener('click', async () => {
            const { error } = await sb.from('gtb_ledger').update({ status: b.getAttribute('data-to') }).eq('id', b.getAttribute('data-lg'));
            if (error) return toast('⚠ ' + errText(error, 'Could not update'));
            toast(b.getAttribute('data-to') === 'confirmed' ? '✓ Payment confirmed' : 'Entry rejected');
            loadAll();
        }));
        $('ledgerList').querySelectorAll('[data-lg-del]').forEach((b) => b.addEventListener('click', async () => {
            if (!confirm('Delete this entry?')) return;
            const { error } = await sb.from('gtb_ledger').delete().eq('id', b.getAttribute('data-lg-del'));
            if (error) return toast('⚠ ' + errText(error, 'Could not delete'));
            loadAll();
        }));
    }

    // ── record a payment / admin entry ────────────────────
    let ledgerMode = 'member';
    function openLedger({ purpose = 'contribution', admin = false } = {}) {
        if (notSetUp) return toast('⚠ Treasury is not switched on yet (run the treasury SQL).');
        ledgerMode = admin ? 'admin' : 'member';
        $('ledgerModal').classList.toggle('admin-mode', admin);
        $('ledgerModalTitle').textContent = admin ? 'Add a ledger entry' : 'Record a payment';
        $('ledgerModalSub').textContent = admin
            ? 'Money in or out of the treasury. Confirmed entries count in the balance right away.'
            : 'After you send the money (M-Pesa or Remitly), add the transaction code. An admin will confirm it.';
        $('lgMember').innerHTML = `<option value="">— GTB (no member) —</option>` + members.map((m) => `<option value="${esc(m.id)}">${esc(m.display_name || m.id)}</option>`).join('');
        $('lgMember').value = admin ? '' : me.id;
        const opts = [['contribution', 'Monthly contribution']]
            .concat(funds.filter((f) => f.status === 'open').map((f) => ['fund:' + f.id, 'Fundraiser: ' + f.name]));
        if (admin) {
            opts.push(['payout', 'Pay a member / editor (money out)']);
            opts.push(['expense', 'Expense (money out)']);
            invs.filter((i) => ['approved', 'active', 'completed'].includes(i.status)).forEach((i) => {
                opts.push(['inv-out:' + i.id, `Invest in: ${i.title} (money out)`]);
                opts.push(['inv-ret:' + i.id, `Return from: ${i.title} (money in)`]);
            });
            opts.push(['other-in', 'Other money in'], ['other-out', 'Other money out']);
        }
        $('lgPurpose').innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
        $('lgPurpose').value = opts.some((o) => o[0] === purpose) ? purpose : 'contribution';
        $('lgAmount').value = settings.treasury.monthly_kes || '';
        $('lgPeriod').value = monthStart().slice(0, 7);
        $('lgRef').value = ''; $('lgNote').value = ''; $('lgMethod').value = settings.treasury.till ? 'Till' : 'M-Pesa';
        $('lgConfirmed').checked = true;
        syncPurpose();
        openModal('ledgerModal');
    }

    function syncPurpose() {
        const p = $('lgPurpose').value;
        $('lgPeriodField').style.display = p === 'contribution' ? '' : 'none';
        if (p !== 'contribution' && Number($('lgAmount').value) === Number(settings.treasury.monthly_kes)) $('lgAmount').value = '';
        if (p === 'contribution' && !$('lgAmount').value) $('lgAmount').value = settings.treasury.monthly_kes || '';
    }

    async function submitLedger(e) {
        e.preventDefault();
        const p = $('lgPurpose').value;
        const amount = Number($('lgAmount').value);
        if (!(amount > 0)) return toast('⚠ Enter an amount.');
        const ref = $('lgRef').value.trim().toUpperCase();
        const admin = ledgerMode === 'admin';
        const method = $('lgMethod').value;
        if (!admin && method !== 'Cash' && ref.length < 4) return toast('⚠ Add the transaction code (M-Pesa SMS or Remitly receipt).');
        const row = {
            amount_kes: amount, reference: ref || null, note: [method, $('lgNote').value.trim()].filter(Boolean).join(' · ').slice(0, 500), created_by: me.id,
            member_id: admin ? ($('lgMember').value || null) : me.id, direction: 'in', status: admin && $('lgConfirmed').checked ? 'confirmed' : 'pending'
        };
        if (p === 'contribution') { row.kind = 'contribution'; row.period = ($('lgPeriod').value || monthStart().slice(0, 7)) + '-01'; }
        else if (p.startsWith('fund:')) { row.kind = 'fundraiser'; row.fundraiser_id = +p.slice(5); }
        else if (p === 'expense') { row.kind = 'expense'; row.direction = 'out'; }
        else if (p === 'payout') { row.kind = 'expense'; row.direction = 'out'; if (!row.member_id) return toast('⚠ Pick who you paid.'); }
        else if (p.startsWith('inv-out:')) { row.kind = 'investment'; row.direction = 'out'; row.investment_id = +p.slice(8); }
        else if (p.startsWith('inv-ret:')) { row.kind = 'return'; row.investment_id = +p.slice(8); }
        else if (p === 'other-out') { row.kind = 'other'; row.direction = 'out'; }
        else row.kind = 'other';
        if (row.kind === 'contribution' && !row.member_id) return toast('⚠ Pick the member this contribution is from.');
        $('lgSubmit').disabled = true;
        const { error } = await sb.from('gtb_ledger').insert(row);
        $('lgSubmit').disabled = false;
        if (error) return toast('⚠ ' + errText(error, 'Could not save'));
        closeModal('ledgerModal');
        toast(row.status === 'confirmed' ? '✓ Entry saved' : '✓ Recorded. An admin will confirm it.');
        loadAll();
    }

    // ── Shares & Equity ────────────────────────────────────
    const PALETTE = ['#7c6fff', '#a457ff', '#4d9eff', '#22d47a', '#fbbf24', '#ff7a59', '#2dd4bf', '#f472b6'];

    function renderShares() {
        const auth = Number(settings.company.authorized_shares) || 0;
        const issued = holdings.reduce((s, h) => s + Number(h.shares), 0);
        const mine = holdings.find((h) => h.member_id === me.id);
        const pct = (n) => (auth ? (100 * n / auth) : 0);
        const fmtPct = (n) => { const v = pct(n); return (v >= 10 || v === 0 ? v.toFixed(0) : v.toFixed(1)) + '%'; };
        $('shAuthorized').textContent = auth >= 1e6 ? (auth / 1e6).toLocaleString() + 'M' : auth.toLocaleString();
        $('shIssued').textContent = auth ? fmtPct(issued) : issued.toLocaleString();
        $('shMine').textContent = mine ? fmtPct(mine.shares) : '0%';

        // registration steps
        const steps = Array.isArray(settings.company.steps) ? settings.company.steps : [];
        $('regTimeline').innerHTML = steps.map((s) => `<div class="reg-step ${s.status === 'done' ? 'done' : s.status === 'now' ? 'active' : ''}">
            <div class="reg-dot">${s.status === 'done' ? '✓' : s.status === 'now' ? '●' : ''}</div>
            <div class="reg-step-label">${esc(s.label)}</div></div>`).join('') || '<div class="empty-state">No registration steps yet.</div>';

        // donut
        const slices = holdings.filter((h) => Number(h.shares) > 0).map((h, i) => ({ label: `${nameOf(h.member_id)} (${h.holder_type})`, n: Number(h.shares), color: PALETTE[i % PALETTE.length] }));
        if (auth > issued) slices.push({ label: 'Not issued', n: auth - issued, color: '#2a2a38' });
        drawDonut(slices, auth || issued);
        $('equityLegend').innerHTML = slices.map((s) => `<div class="legend-item"><div style="display:flex;align-items:center;min-width:0;"><span class="legend-color" style="background:${s.color};"></span><span class="legend-name">${esc(s.label)}</span></div><span class="legend-val">${fmtPct(s.n)}</span></div>`).join('')
            || '<div class="empty-state">No shares issued yet.</div>';

        // cap table
        $('capList').innerHTML = holdings.map((h) => `<div class="cap-row">
            <span class="cap-who">${esc(emojiOf(h.member_id))} ${esc(nameOf(h.member_id))}${h.member_id === me.id ? ' (you)' : ''}</span>
            <span class="pill contrib-none">${esc(h.holder_type)}</span>
            <span class="cap-num mono">${Number(h.shares).toLocaleString()} · ${fmtPct(h.shares)}</span>
            <span class="cap-vote mono">${esc(h.voting)} vote${h.vesting ? ' · ' + esc(h.vesting) : ''}</span>
            ${me.isAdmin ? `<button class="btn btn-ghost btn-xs" type="button" data-hold="${esc(h.member_id)}">Edit</button>` : ''}
        </div>`).join('') || `<div class="empty-state">No shareholdings recorded.${me.isAdmin ? ' Tap + Holder.' : ''}</div>`;
        if (auth && issued > auth) $('capList').insertAdjacentHTML('afterbegin', `<p class="sample-note">⚠ ${issued.toLocaleString()} shares issued but only ${auth.toLocaleString()} authorised.</p>`);
        $('capList').querySelectorAll('[data-hold]').forEach((b) => b.addEventListener('click', () => openHolding(b.getAttribute('data-hold'))));

        // my money
        const myRows = ledger.filter((l) => l.member_id === me.id && l.direction === 'in' && l.status !== 'rejected');
        const myConfirmed = myRows.filter((l) => l.status === 'confirmed').reduce((s, l) => s + Number(l.amount_kes), 0);
        const yr = String(new Date().getFullYear());
        const myYear = myRows.filter((l) => l.status === 'confirmed' && l.created_at.startsWith(yr)).reduce((s, l) => s + Number(l.amount_kes), 0);
        const myPending = myRows.filter((l) => l.status === 'pending').reduce((s, l) => s + Number(l.amount_kes), 0);
        $('myMoney').innerHTML = `
            <div class="my-money-stats">
                <div><span class="mono">PAID IN (ALL TIME)</span><strong>${kes(myConfirmed)}</strong></div>
                <div><span class="mono">THIS YEAR</span><strong>${kes(myYear)}</strong></div>
                <div><span class="mono">WAITING</span><strong class="txt-yellow">${kes(myPending)}</strong></div>
                <div><span class="mono">MY SHARES</span><strong class="accent">${mine ? Number(mine.shares).toLocaleString() : '0'}</strong></div>
            </div>
            <div class="mini-ledger">${myRows.slice(0, 5).map((l) => `<div class="mini-row"><span>${esc(purposeOf(l))}</span><span class="mono">${kes(l.amount_kes)} · ${l.status === 'confirmed' ? '✓' : '…'}</span></div>`).join('') || '<div class="empty-state">No payments recorded yet.</div>'}</div>
            <button class="btn btn-ghost btn-sm w-full" type="button" id="myMoneyPay">Record a payment</button>`;
        $('myMoneyPay').addEventListener('click', () => openLedger());

        renderInvestments('strategyGrid');
    }

    function drawDonut(slices, total) {
        const canvas = $('equityCanvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const x = canvas.width / 2, y = canvas.height / 2;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        let a = -0.5 * Math.PI;
        if (!total) { slices = [{ n: 1, color: '#2a2a38' }]; total = 1; }
        slices.forEach((s) => {
            const sweep = (s.n / total) * 2 * Math.PI;
            ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, 90, a, a + sweep); ctx.closePath();
            ctx.fillStyle = s.color; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#0e0e16'; ctx.stroke();
            a += sweep;
        });
        ctx.beginPath(); ctx.arc(x, y, 55, 0, 2 * Math.PI); ctx.fillStyle = '#0e0e16'; ctx.fill();
        const auth = Number(settings.company.authorized_shares) || 0;
        ctx.fillStyle = '#fff'; ctx.font = 'bold 20px Syne, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(auth >= 1e6 ? (auth / 1e6) + 'M' : auth >= 1e3 ? Math.round(auth / 1e3) + 'k' : String(auth), x, y - 8);
        ctx.fillStyle = '#a0a0b4'; ctx.font = '11px "DM Mono", monospace'; ctx.fillText('SHARES', x, y + 12);
    }

    function openHolding(memberId) {
        editingHolding = memberId || null;
        const h = holdings.find((x) => x.member_id === memberId) || {};
        $('hdMember').innerHTML = members.map((m) => `<option value="${esc(m.id)}">${esc(m.display_name || m.id)}</option>`).join('');
        $('hdMember').value = memberId || (members.find((m) => !holdings.some((x) => x.member_id === m.id))?.id || members[0]?.id || '');
        $('hdMember').disabled = !!memberId;
        $('hdType').value = h.holder_type || 'Member';
        $('hdShares').value = h.shares ?? '';
        $('hdVoting').value = h.voting || 'Standard';
        $('hdVesting').value = h.vesting || '';
        $('hdDelete').style.display = memberId ? '' : 'none';
        openModal('holdingModal');
    }

    // ── Requests (expense / leave / resource) ─────────────
    const REQ_LABEL = { expense: '💳 Expense', leave: '🌴 Leave', resource: '📦 Resource' };
    function renderRequests() {
        const list = $('reqList');
        if (!list) return;
        $('reqListTitle').textContent = me.isAdmin ? 'Requests from the team' : 'My requests';
        const rows = requests.slice().sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1));
        list.innerHTML = rows.map((r) => `<li class="action-item req-item">
            <div class="ai-icon">${REQ_LABEL[r.type].split(' ')[0]}</div>
            <div class="ai-text">
                <strong>${me.isAdmin ? esc(nameOf(r.member_id)) + ' · ' : ''}${REQ_LABEL[r.type].split(' ')[1]}${r.amount_kes ? ' · ' + kes(r.amount_kes) : ''}</strong>
                <span>${esc(r.details)}</span>
                <span class="mono req-meta">${shortDate(r.created_at)}${r.status !== 'pending' ? ` · ${r.status} by ${esc(nameOf(r.decided_by))}` : ''}${r.decision_note ? ' · “' + esc(r.decision_note) + '”' : ''}</span>
            </div>
            <span class="pill ${r.status === 'approved' ? 'contrib-paid' : r.status === 'pending' ? 'contrib-pending' : 'contrib-late'}">${r.status.toUpperCase()}</span>
            ${me.isAdmin && r.status === 'pending' ? `<div class="req-actions">
                <button class="btn btn-sm btn-ok" type="button" data-req="${r.id}" data-to="approved">✓ Approve</button>
                <button class="btn btn-sm btn-no" type="button" data-req="${r.id}" data-to="declined">✕ Decline</button></div>`
            : r.status === 'pending' && r.member_id === me.id ? `<div class="req-actions"><button class="btn btn-ghost btn-sm" type="button" data-req-del="${r.id}">Withdraw</button></div>` : ''}
        </li>`).join('') || `<li class="empty-state">${me.isAdmin ? 'No requests from the team yet.' : 'You have not made any requests.'}</li>`;
        list.querySelectorAll('[data-req]').forEach((b) => b.addEventListener('click', async () => {
            const to = b.getAttribute('data-to');
            const note = to === 'declined' ? (prompt('Reason (optional):') || '') : '';
            const { error } = await sb.from('gtb_requests').update({ status: to, decision_note: note.slice(0, 500) }).eq('id', b.getAttribute('data-req'));
            if (error) return toast('⚠ ' + errText(error, 'Could not update'));
            const r = requests.find((x) => String(x.id) === b.getAttribute('data-req'));
            toast(to === 'approved' ? (r && r.type === 'expense' ? '✓ Approved. Add the payout in the Treasury ledger when you pay it.' : '✓ Approved') : 'Request declined');
            loadAll();
        }));
        list.querySelectorAll('[data-req-del]').forEach((b) => b.addEventListener('click', async () => {
            if (!confirm('Withdraw this request?')) return;
            const { error } = await sb.from('gtb_requests').delete().eq('id', b.getAttribute('data-req-del'));
            if (error) return toast('⚠ ' + errText(error, 'Could not withdraw'));
            loadAll();
        }));
    }

    function wireRequests() {
        const sync = () => { $('reqAmountField').style.display = $('reqType').value === 'leave' ? 'none' : ''; };
        $('reqType').addEventListener('change', sync); sync();
        $('toolForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            if (notSetUp) return toast('⚠ Requests are not switched on yet (run the treasury SQL).');
            const type = $('reqType').value;
            const amt = Number($('reqAmount').value);
            const row = { member_id: me.id, type, details: $('reqDetails').value.trim(), amount_kes: type !== 'leave' && amt > 0 ? amt : null };
            if (!row.details) return;
            const btn = e.submitter; if (btn) btn.disabled = true;
            const { error } = await sb.from('gtb_requests').insert(row);
            if (btn) btn.disabled = false;
            if (error) return toast('⚠ ' + errText(error, 'Request not sent'));
            $('toolForm').reset(); sync();
            toast('✓ Sent to the admins');
            loadAll();
        });
    }

    // ── wiring ─────────────────────────────────────────────
    function wire() {
        document.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => b.closest('.modal').classList.add('hidden')));
        if (me.isAdmin) document.querySelectorAll('#view-treasury .admin-only, #view-shares .admin-only').forEach((el) => { el.style.display = ''; });

        wireRequests();
        $('payContribBtn').addEventListener('click', () => openLedger({ purpose: 'contribution' }));
        $('recordPayBtn').addEventListener('click', () => openLedger());
        $('adminEntryBtn').addEventListener('click', () => openLedger({ admin: true }));
        $('lgPurpose').addEventListener('change', syncPurpose);
        $('ledgerForm').addEventListener('submit', submitLedger);
        $('lgRef').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase(); });
        $('ledgerFilter').querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => {
            $('ledgerFilter').querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
            ledgerFilter = b.getAttribute('data-filter');
            renderLedger();
        }));

        $('newFundraiserBtn').addEventListener('click', () => { $('fundraiserForm').reset(); openModal('fundraiserModal'); });
        $('fundraiserForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const row = { name: $('frName').value.trim(), target_kes: Number($('frTarget').value), deadline: $('frDeadline').value || null, description: $('frDesc').value.trim(), created_by: me.id };
            const { error } = await sb.from('gtb_fundraisers').insert(row);
            if (error) return toast('⚠ ' + errText(error, 'Could not create'));
            closeModal('fundraiserModal'); toast(`✓ Fundraiser "${row.name}" created`); loadAll();
        });

        document.querySelectorAll('[data-propose-invest]').forEach((b) => b.addEventListener('click', () => {
            if (notSetUp) return toast('⚠ Treasury is not switched on yet (run the treasury SQL).');
            $('investForm').reset(); openModal('investModal');
        }));
        $('investForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const row = { title: $('invName').value.trim(), vehicle: $('invVehicle').value, amount_kes: Number($('invAmount').value), expected_return: $('invROI').value.trim(), horizon: $('invHorizon').value.trim(), description: $('invRationale').value.trim(), proposed_by: me.id, status: 'proposed' };
            const { data, error } = await sb.from('gtb_investments').insert(row).select().single();
            if (error) return toast('⚠ ' + errText(error, 'Could not submit'));
            if (data) await sb.from('gtb_investment_votes').upsert({ investment_id: data.id, member_id: me.id, vote: 'yes' });
            closeModal('investModal'); toast('🗳️ Proposal sent to the team for a vote'); loadAll();
        });

        $('editPayInfoBtn').addEventListener('click', () => {
            $('piAmount').value = settings.treasury.monthly_kes || '';
            $('piDueDay').value = settings.treasury.due_day || 5;
            $('piText').value = settings.treasury.pay_text || '';
            $('piMpesa').value = settings.treasury.mpesa_number || '';
            $('piMpesaName').value = settings.treasury.mpesa_name || '';
            $('piTill').value = settings.treasury.till || '';
            $('piAccount').value = settings.treasury.account || '';
            openModal('payInfoModal');
        });
        $('payInfoForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const value = { ...settings.treasury, monthly_kes: Number($('piAmount').value), due_day: Math.min(28, Math.max(1, Number($('piDueDay').value) || 5)), pay_text: $('piText').value.trim(),
                mpesa_number: $('piMpesa').value.trim(), mpesa_name: $('piMpesaName').value.trim(), till: $('piTill').value.trim(), account: $('piAccount').value.trim() };
            const { error } = await sb.from('gtb_settings').upsert({ key: 'treasury', value });
            if (error) return toast('⚠ ' + errText(error, 'Could not save'));
            closeModal('payInfoModal'); toast('✓ Payment details saved'); loadAll();
        });

        $('sharesSetupBtn').addEventListener('click', () => {
            $('ssAuthorized').value = settings.company.authorized_shares || '';
            $('ssSteps').value = (settings.company.steps || []).map((s) => s.label + (s.status === 'done' ? ' | done' : s.status === 'now' ? ' | now' : '')).join('\n');
            openModal('sharesSetupModal');
        });
        $('sharesSetupForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const steps = $('ssSteps').value.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 12).map((l) => {
                const [label, st] = l.split('|').map((x) => x.trim());
                return { label: label.slice(0, 60), status: /^done$/i.test(st || '') ? 'done' : /^now$/i.test(st || '') ? 'now' : 'pending' };
            });
            const value = { ...settings.company, authorized_shares: Math.floor(Number($('ssAuthorized').value)), steps };
            const { error } = await sb.from('gtb_settings').upsert({ key: 'company', value });
            if (error) return toast('⚠ ' + errText(error, 'Could not save'));
            closeModal('sharesSetupModal'); toast('✓ Company setup saved'); loadAll();
        });

        $('addHoldingBtn').addEventListener('click', () => openHolding(null));
        $('holdingForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const row = { member_id: $('hdMember').value, holder_type: $('hdType').value, shares: Math.floor(Number($('hdShares').value)), voting: $('hdVoting').value, vesting: $('hdVesting').value.trim() };
            const { error } = await sb.from('gtb_shareholdings').upsert(row);
            if (error) return toast('⚠ ' + errText(error, 'Could not save'));
            closeModal('holdingModal'); toast('✓ Cap table updated'); loadAll();
        });
        $('hdDelete').addEventListener('click', async () => {
            if (!editingHolding || !confirm('Remove this holder from the cap table?')) return;
            const { error } = await sb.from('gtb_shareholdings').delete().eq('member_id', editingHolding);
            if (error) return toast('⚠ ' + errText(error, 'Could not remove'));
            closeModal('holdingModal'); loadAll();
        });

        if (sb.channel) {
            sb.channel('gtb-money')
                .on('postgres_changes', { event: '*', schema: 'public', table: 'gtb_ledger' }, () => loadAll())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'gtb_investment_votes' }, () => loadAll())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'gtb_requests' }, () => loadAll())
                .subscribe();
        }
    }

    // ── hooks used by intranet-live.js ─────────────────────
    window.gtbMoneyNeedsYou = function () {
        if (notSetUp || !me) return [];
        const items = [];
        const monthly = Number(settings.treasury.monthly_kes) || 0;
        const s = paidThisMonth(me.id);
        if (monthly && s.confirmed < monthly && !s.pending) {
            items.push({ icon: '💳', title: `Monthly contribution · ${kes(monthly)}`, sub: lateNow() ? 'Late this month' : `Due on the ${ordinal(settings.treasury.due_day || 5)}`, badge: lateNow() ? 'Late' : null, go: 'treasury' });
        }
        const openVotes = invs.filter((i) => i.status === 'proposed' && !votes.some((v) => v.investment_id === i.id && v.member_id === me.id));
        if (openVotes.length) items.push({ icon: '🗳️', title: `${openVotes.length} investment vote${openVotes.length > 1 ? 's' : ''} need you`, sub: openVotes[0].title, go: 'treasury' });
        if (me.isAdmin) {
            const pend = ledger.filter((l) => l.status === 'pending').length;
            if (pend) items.push({ icon: '🏦', title: `${pend} payment${pend > 1 ? 's' : ''} to confirm`, sub: 'Treasury ledger', badge: 'Admin', go: 'treasury' });
            const reqs = requests.filter((r) => r.status === 'pending').length;
            if (reqs) items.push({ icon: '📋', title: `${reqs} request${reqs > 1 ? 's' : ''} to decide`, sub: 'Expense, leave and resource requests', badge: 'Admin', go: 'tools' });
        }
        return items;
    };

    window.gtbMoneyInit = async function (member, memberRows) {
        me = member;
        members = memberRows || [];
        members.forEach((m) => { byId[m.id] = m; });
        if (!sb) return;
        wire();
        await loadAll();
    };
})();
