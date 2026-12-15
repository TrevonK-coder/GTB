// intranet-group.js
// The intranet's own pages, kept apart from TrendSync's daily work:
//   Overview "this week", Shift register, Ventures, Members (names across GTB), Investors and Media.
// TrendSync, the content factory and the Glad To Be shop are only READ here (with the signed-in
// person's own access); the one shared write is a media upload, which lands in TrendSync's own
// media vault the same way TrendSync's Media tab does it, so a file shows on both sites.
// Investor records and follow-up notes live in gtb_owner_records (migrations/2026-12-15-intranet-owner-records.sql),
// readable only by GTB oversight (members.is_admin).
(function () {
    'use strict';

    const sb = typeof gtbClient === 'function' ? gtbClient() : null;
    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const FLOOR = 'https://floor.gladtobuild.tech';
    const DAY = 86400000;
    const STAGES = ['Prospect', 'Introduced', 'Meeting', 'Reviewing', 'Committed', 'Declined'];
    const toast = (m) => { if (typeof showToast === 'function') showToast(m); };

    let me = null;
    let team = [];          // TrendSync team (id, name, role, role_level, email, auth_id)
    let tasks = [];         // TrendSync tasks
    let logs = [];          // TrendSync sign-in records, last 8 days
    let jobs = [];          // content factory jobs
    let showcase = null;    // factory posted work
    let stores = [];        // Glad To Be shop stores
    let owner = null;       // gtb_owner_records rows, or null when the table is not there yet
    let ownerNote = '';
    let shDay = null;       // the day the register shows (local midnight)
    const loaded = {};

    // ── small helpers ─────────────────────────────────────
    const midnight = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
    const ymd = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
    const hm = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const dayName = (d) => new Date(d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    const dur = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
    const lc = (s) => String(s || '').trim().toLowerCase();
    const initial = (n) => (String(n || '').replace(/^the\s+/i, '').charAt(0) || '?').toUpperCase();
    const safeUrl = (u) => (/^https:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '');
    const notThere = (e) => e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|schema cache/i.test(e.message || ''));
    const assignees = (t) => [t.assignee_id, ...(Array.isArray(t.assignee_ids) ? t.assignee_ids : [])].filter(Boolean);
    const isDone = (t) => t.status === 'done';

    // ── loading ───────────────────────────────────────────
    async function loadTeam() {
        const { data, error } = await sb.from('team').select('id, name, role, role_level, email, auth_id').order('name');
        if (error) { console.warn('[GTB] team', error); team = []; return; }
        team = data || [];
    }
    async function loadTasks() {
        const { data, error } = await sb.from('tasks').select('id, title, due_date, status, assignee_id, assignee_ids, submission_notes').limit(2000);
        tasks = error ? [] : (data || []);
    }
    async function loadLogs() {
        const from = new Date(midnight(Date.now()).getTime() - 30 * DAY).toISOString();
        const { data, error } = await sb.from('audit_logs').select('user_name, action, timestamp')
            .eq('category', 'auth').gte('timestamp', from).order('timestamp').limit(5000);
        logs = error ? [] : (data || []);
    }
    async function loadJobs() {
        const { data, error } = await sb.from('factory_jobs').select('id, status, assigned_to, title').neq('status', 'cancelled');
        jobs = error ? [] : (data || []);
    }
    async function loadStores() {
        const { data, error } = await sb.from('gtb_shop_members').select('store_name, title, team_name, email').order('store_name');
        stores = error ? [] : (data || []);
    }
    async function loadShowcase() {
        try {
            const r = await fetch(`${FLOOR}/api/showcase`);
            if (!r.ok) throw new Error(String(r.status));
            const d = await r.json();
            showcase = Array.isArray(d && d.items) ? d.items : [];
        } catch (e) { showcase = null; }
    }
    async function loadOwner() {
        const { data, error } = await sb.from('gtb_owner_records').select('*').order('updated_at', { ascending: false });
        if (error) {
            owner = null;
            ownerNote = notThere(error)
                ? 'This list switches on with the intranet database step, which waits for your yes.'
                : 'Only GTB oversight can see this list.';
            return;
        }
        owner = data || [];
        ownerNote = '';
    }
    async function once(key, fn) { if (!loaded[key]) loaded[key] = fn().catch((e) => console.warn('[GTB]', key, e)); return loaded[key]; }
    function reload(key, fn) { loaded[key] = null; return once(key, fn); }

    // ── shift register ────────────────────────────────────
    // A person's sign-in records on one day, as time ranges (several devices can overlap).
    function shiftsFor(name, dayStart) {
        const dayEnd = dayStart.getTime() + DAY;
        const mine = logs.filter((l) => lc(l.user_name) === lc(name));
        const ranges = [];
        let open = null;
        for (const l of mine) {
            const t = new Date(l.timestamp).getTime();
            if (l.action === 'LOGIN') { if (open === null) open = t; }
            else if (l.action === 'LOGOUT' || l.action === 'AUTO_LOGOUT') { if (open !== null) { ranges.push([open, t, l.action]); open = null; } }
        }
        if (open !== null) ranges.push([open, null, 'ON']);
        const now = Date.now();
        const onDay = ranges
            .map(([a, b, how]) => [Math.max(a, dayStart.getTime()), Math.min(b === null ? now : b, dayEnd), how, a, b])
            .filter(([a, b]) => b > a);
        const total = onDay.reduce((s, [a, b]) => s + (b - a), 0);
        const first = onDay.length ? Math.min(...onDay.map((r) => r[3])) : null;
        const lastRange = onDay[onDay.length - 1];
        return {
            total,
            first,
            stillOn: !!lastRange && lastRange[4] === null,
            lastOut: lastRange && lastRange[4] !== null ? lastRange[4] : null,
            autoOut: !!lastRange && lastRange[2] === 'AUTO_LOGOUT',
            signedIn: onDay.length > 0
        };
    }
    function tasksFor(id, dayStr) {
        const mine = tasks.filter((t) => assignees(t).includes(id));
        const today = ymd(Date.now());
        return {
            due: mine.filter((t) => t.due_date === dayStr),
            late: mine.filter((t) => !isDone(t) && t.due_date && t.due_date < today)
        };
    }
    function followupsFor(id) {
        return (owner || []).filter((r) => r.kind === 'followup' && r.subject === id && !(r.data && r.data.done));
    }
    // People the register follows: everyone on TrendSync's team who is not an admin there, then the admins.
    function registerPeople() {
        const rank = (p) => (p.role_level === 'admin' ? 1 : 0);
        return [...team].sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name)));
    }
    function renderShifts() {
        if (!shDay) shDay = midnight(Date.now());
        const dayStr = ymd(shDay);
        $('shDate').value = dayStr;
        $('shDate').max = ymd(Date.now());
        $('shNext').disabled = dayStr >= ymd(Date.now());
        const isToday = dayStr === ymd(Date.now());
        $('shDayLabel').textContent = `${isToday ? 'Today, ' : ''}${dayName(shDay)} · times in your time zone`;
        const people = registerPeople();
        if (!people.length) {
            $('shList').innerHTML = '<div class="empty-state">TrendSync\'s team list could not be read with this account.</div>';
            return;
        }
        let on = 0, due = 0, late = 0;
        $('shList').innerHTML = people.map((p) => {
            const s = shiftsFor(p.name, shDay);
            const t = tasksFor(p.id, dayStr);
            if (s.signedIn) on++;
            due += t.due.length;
            late += t.late.length;
            const doneN = t.due.filter(isDone).length;
            let status, tone;
            if (s.stillOn && isToday) { status = `On shift since ${hm(s.first)} · ${dur(s.total)}`; tone = 'on'; }
            else if (s.signedIn) {
                status = `${hm(s.first)} to ${s.lastOut ? hm(s.lastOut) : '…'} · ${dur(s.total)}${s.autoOut ? ' · signed out for being idle' : ''}`;
                tone = 'done';
            } else { status = 'No sign-in'; tone = 'off'; }
            const notes = followupsFor(p.id);
            const taskLine = [
                t.due.length ? `${doneN} of ${t.due.length} due tasks done` : 'No tasks due',
                t.late.length ? `<span class="gp-late">${t.late.length} late</span>` : ''
            ].filter(Boolean).join(' · ');
            const lateList = t.late.slice(0, 3).map((x) => `<li>${esc(x.title)} <span class="mono">due ${esc(x.due_date)}</span></li>`).join('');
            return `<div class="gp-person gp-${tone}">
                <div class="gp-avatar">${esc(initial(p.name))}</div>
                <div class="gp-pmain">
                    <div class="gp-pname">${esc(p.name)} <span class="gp-prole">${esc(p.role || '')}</span></div>
                    <div class="gp-pstatus"><span class="gp-dot"></span>${esc(status)}</div>
                    <div class="gp-ptasks">${taskLine}</div>
                    ${lateList ? `<ul class="gp-latelist">${lateList}</ul>` : ''}
                    ${notes.map(noteHtml).join('')}
                </div>
                <button class="btn btn-ghost btn-sm gp-pnote" type="button" data-note-for="${esc(p.id)}" data-note-name="${esc(p.name)}">Send or note</button>
            </div>`;
        }).join('');
        $('shOn').textContent = `${on}/${people.length}`;
        $('shDue').textContent = due;
        $('shLate').textContent = late;
        $('shList').querySelectorAll('[data-note-for]').forEach((b) => b.addEventListener('click', () => openFollowup(b.getAttribute('data-note-for'), b.getAttribute('data-note-name'))));
        $('shList').querySelectorAll('[data-note-done]').forEach((b) => b.addEventListener('click', () => closeFollowup(b.getAttribute('data-note-done'))));
        renderWeekGrid(people);
    }
    function renderWeekGrid(people) {
        const days = [];
        for (let i = 6; i >= 0; i--) days.push(new Date(midnight(Date.now()).getTime() - i * DAY));
        $('shWeekHead').innerHTML = `<tr><th>Person</th>${days.map((d) => `<th>${esc(new Date(d).toLocaleDateString([], { weekday: 'short' }))}</th>`).join('')}<th>Hours</th></tr>`;
        $('shWeek').innerHTML = people.map((p) => {
            let total = 0;
            const cells = days.map((d) => {
                const s = shiftsFor(p.name, d);
                total += s.total;
                return `<td class="gp-cell">${s.signedIn ? `<span class="gp-dot on" title="${esc(dur(s.total))}"></span>` : '<span class="gp-dot"></span>'}</td>`;
            }).join('');
            return `<tr><td>${esc(p.name)}</td>${cells}<td class="mono">${total ? esc(dur(total)) : '–'}</td></tr>`;
        }).join('');
    }

    // ── follow-up notes and investors (gtb_owner_records) ─
    function needOwnerTable() {
        if (owner) return false;
        toast(ownerNote || 'This list is not switched on yet.');
        return true;
    }
    let modalSave = null;
    function openModal(title, fieldsHtml, onSave, onDelete) {
        $('gpModalTitle').textContent = title;
        $('gpFields').innerHTML = fieldsHtml;
        modalSave = onSave;
        $('gpDelete').hidden = !onDelete;
        $('gpDelete').onclick = onDelete ? async () => { await onDelete(); closeModal(); } : null;
        $('gpModal').classList.remove('hidden');
        const first = $('gpFields').querySelector('input, textarea, select');
        if (first) first.focus();
    }
    function closeModal() { $('gpModal').classList.add('hidden'); modalSave = null; }
    async function saveRecord(row) {
        const payload = { ...row, updated_at: new Date().toISOString() };
        const q = row.id ? sb.from('gtb_owner_records').update(payload).eq('id', row.id) : sb.from('gtb_owner_records').insert(payload);
        const { error } = await q;
        if (error) { toast(error.message || 'Could not save.'); return false; }
        await reload('owner', loadOwner);
        return true;
    }
    // A note, task or money item for someone, kept here and (by default) sent to their TrendSync account
    // as a task, which shows on their Tasks tab and Home. TrendSync's code is unchanged: this only adds a
    // row to its tasks table, as a TrendSync admin can. Money items are records only: nothing is paid.
    const TS_CATEGORIES = ['Planning', 'Production', 'Asset Creation', 'Marketing', 'Release'];
    const TS_STATUS = { todo: 'Not started on TrendSync', in_progress: 'Seen, in progress on TrendSync', review: 'Sent back for your review on TrendSync', done: 'Done on TrendSync' };
    function noteHtml(n) {
        const d = n.data || {};
        const kind = d.type === 'task' ? 'Task' : d.type === 'money' ? 'Money' : 'Note';
        const t = d.ts_task_id ? tasks.find((x) => x.id === d.ts_task_id) : null;
        const where = d.ts_task_id ? (t ? TS_STATUS[t.status] || t.status : 'Sent to TrendSync') : 'Only here';
        const amount = d.type === 'money' && Number(d.amount_kes) ? ` · KES ${Number(d.amount_kes).toLocaleString()}` : '';
        const reply = t && t.submission_notes ? `<div class="gp-reply">Their note: ${esc(t.submission_notes)}</div>` : '';
        return `<div class="gp-note gp-note-${esc(d.type || 'note')}"><div><span class="gp-note-kind">${kind}${esc(amount)}</span> ${esc(d.text)}
            <div class="gp-note-where">${esc(where)}${d.due ? ` · due ${esc(d.due)}` : ''}</div>${reply}</div>
            <button class="btn btn-ghost btn-sm" type="button" data-note-done="${esc(n.id)}">Close</button></div>`;
    }
    function senderName() { return myTeamName(); }
    function tsTaskFor(type, teamId, text, due, category, amount) {
        const from = senderName();
        const first = text.split('\n')[0].slice(0, 90);
        const title = type === 'task' ? first
            : type === 'money' ? `Money: ${first}${amount ? ` (KES ${amount.toLocaleString()})` : ''}`
            : `Message from ${from}: ${first}`;
        const tail = type === 'money'
            ? `Sent from the GTB intranet by ${from}. This is a record to act on: nothing has been paid or charged. Move it to In progress once you have read it.`
            : `Sent from the GTB intranet by ${from}. Move it to In progress once you have read it.`;
        return {
            id: `gtb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            title: title.slice(0, 200),
            description: `${text}\n\n${tail}`,
            due_date: due,
            status: 'todo',
            assignee_id: teamId,
            category: type === 'task' && TS_CATEGORIES.includes(category) ? category : 'Planning'
        };
    }
    function openFollowup(teamId, name) {
        if (needOwnerTable()) return;
        const today = ymd(Date.now());
        openModal(`Send or note: ${name}`, `
            <div class="field"><label>WHAT IS IT</label><select id="gpType">
                <option value="note">A message</option><option value="task">A task</option><option value="money">A money item</option>
            </select></div>
            <div class="field"><label id="gpTextLabel">MESSAGE</label><textarea id="gpNoteText" rows="3" maxlength="1500" required placeholder="e.g. No sign-in on Tuesday and two tasks late. What got in the way?"></textarea></div>
            <div class="form-grid-2">
                <div class="field"><label>DUE</label><input type="date" id="gpDue" value="${today}" min="${today}"></div>
                <div class="field" id="gpCatField" hidden><label>TRENDSYNC CATEGORY</label><select id="gpCat">${TS_CATEGORIES.map((c) => `<option>${c}</option>`).join('')}</select></div>
                <div class="field" id="gpAmtField" hidden><label>AMOUNT (KES)</label><input type="number" id="gpAmt" min="0" step="1" inputmode="numeric"></div>
            </div>
            <label class="check-row"><input type="checkbox" id="gpSend" checked> Send it to ${esc(name)} on TrendSync (it shows on their Tasks tab)</label>
            <p class="gp-modal-note" id="gpMoneyNote" hidden>A money item is a record for them to act on. Nothing is paid or charged.</p>`,
            async () => {
                const type = $('gpType').value;
                const text = $('gpNoteText').value.trim();
                if (!text) return false;
                const due = $('gpDue').value || today;
                const amount = type === 'money' ? (Number($('gpAmt').value) || null) : null;
                let tsId = null;
                if ($('gpSend').checked) {
                    const row = tsTaskFor(type, teamId, text, due, $('gpCat').value, amount);
                    const { error } = await sb.from('tasks').insert(row);
                    if (error) { toast(`Not sent to TrendSync: ${error.message || 'try again'}`); return false; }
                    tsId = row.id;
                    tasks.push(row);
                }
                const ok = await saveRecord({ kind: 'followup', subject: teamId, data: { type, text, due, amount_kes: amount, ts_task_id: tsId, day: ymd(shDay || Date.now()), done: false } });
                if (ok && tsId) toast(`Sent to ${name} on TrendSync.`);
                return ok;
            });
        const sync = () => {
            const t = $('gpType').value;
            $('gpTextLabel').textContent = t === 'task' ? 'TASK' : t === 'money' ? 'WHAT THE MONEY IS FOR' : 'MESSAGE';
            $('gpCatField').hidden = t !== 'task';
            $('gpAmtField').hidden = t !== 'money';
            $('gpMoneyNote').hidden = t !== 'money';
        };
        $('gpType').addEventListener('change', sync);
        sync();
    }
    async function closeFollowup(id) {
        const row = (owner || []).find((r) => r.id === id);
        if (!row) return;
        if (await saveRecord({ id, data: { ...(row.data || {}), done: true, doneAt: new Date().toISOString() } })) renderShifts();
    }

    function investors() { return (owner || []).filter((r) => r.kind === 'investor'); }
    function renderInvestors() {
        const list = investors();
        if (!owner) {
            $('ivList').innerHTML = `<div class="empty-state">${esc(ownerNote)}</div>`;
            $('ivOpen').textContent = '–';
            $('ivCommitted').textContent = '–';
            return;
        }
        $('ivOpen').textContent = list.filter((r) => !['Committed', 'Declined'].includes(r.data && r.data.stage)).length;
        $('ivCommitted').textContent = list.filter((r) => r.data && r.data.stage === 'Committed').length;
        if (!list.length) { $('ivList').innerHTML = '<div class="empty-state">No investors yet. Add the first person you are talking to.</div>'; return; }
        const order = (r) => STAGES.indexOf((r.data && r.data.stage) || 'Prospect');
        $('ivList').innerHTML = [...list].sort((a, b) => order(a) - order(b)).map((r) => {
            const d = r.data || {};
            const kes = Number(d.interest_kes) > 0 ? `KES ${Number(d.interest_kes).toLocaleString()}` : '';
            return `<button class="gp-inv" type="button" data-inv="${esc(r.id)}">
                <span class="gp-stage gp-stage-${esc(lc(d.stage || 'prospect'))}">${esc(d.stage || 'Prospect')}</span>
                <span class="gp-inv-name">${esc(r.subject)}</span>
                <span class="gp-inv-meta">${esc([kes, d.next_step ? `Next: ${d.next_step}` : '', d.next_date ? `by ${d.next_date}` : ''].filter(Boolean).join(' · '))}</span>
            </button>`;
        }).join('');
        $('ivList').querySelectorAll('[data-inv]').forEach((b) => b.addEventListener('click', () => openInvestor(b.getAttribute('data-inv'))));
    }
    function openInvestor(id) {
        if (needOwnerTable()) return;
        const row = id ? investors().find((r) => r.id === id) : null;
        const d = (row && row.data) || {};
        openModal(row ? row.subject : 'New investor', `
            <div class="field"><label>NAME</label><input type="text" id="ivName" maxlength="120" required value="${esc(row ? row.subject : '')}"></div>
            <div class="form-grid-2">
                <div class="field"><label>STAGE</label><select id="ivStage">${STAGES.map((s) => `<option${s === (d.stage || 'Prospect') ? ' selected' : ''}>${s}</option>`).join('')}</select></div>
                <div class="field"><label>INTEREST (KES)</label><input type="number" id="ivKes" min="0" step="1" inputmode="numeric" value="${esc(d.interest_kes || '')}"></div>
            </div>
            <div class="field"><label>HOW YOU KNOW THEM</label><input type="text" id="ivHow" maxlength="200" value="${esc(d.how || '')}"></div>
            <div class="form-grid-2">
                <div class="field"><label>NEXT STEP</label><input type="text" id="ivNext" maxlength="200" value="${esc(d.next_step || '')}" placeholder="e.g. Send the ventures overview"></div>
                <div class="field"><label>BY</label><input type="date" id="ivNextDate" value="${esc(d.next_date || '')}"></div>
            </div>
            <div class="field"><label>NOTES</label><textarea id="ivNotes" rows="3" maxlength="2000">${esc(d.notes || '')}</textarea></div>`,
            async () => {
                const name = $('ivName').value.trim();
                if (!name) return false;
                return saveRecord({
                    ...(row ? { id: row.id } : {}),
                    kind: 'investor',
                    subject: name,
                    data: {
                        stage: $('ivStage').value,
                        interest_kes: Number($('ivKes').value) || null,
                        how: $('ivHow').value.trim(),
                        next_step: $('ivNext').value.trim(),
                        next_date: $('ivNextDate').value || null,
                        notes: $('ivNotes').value.trim()
                    }
                });
            },
            row ? async () => {
                if (!confirm(`Remove ${row.subject} from the investor list?`)) return;
                const { error } = await sb.from('gtb_owner_records').delete().eq('id', row.id);
                if (error) { toast(error.message || 'Could not remove.'); return; }
                await reload('owner', loadOwner);
                renderInvestors();
            } : null);
    }

    // ── ventures and posted work ──────────────────────────
    function workHtml(items, max) {
        if (showcase === null) return '<div class="empty-state">The content factory could not be reached just now.</div>';
        if (!items.length) return '<div class="empty-state">Nothing posted yet.</div>';
        return items.slice(0, max).map((it) => {
            const m = (it.media || [])[0];
            const src = m && /^\//.test(m.url) ? FLOOR + m.url : '';
            const link = safeUrl((it.links || [])[0]);
            const pic = !src ? '<div class="gp-mthumb gp-mnone"></div>'
                : m.kind === 'video' ? `<video class="gp-mthumb" src="${esc(src)}#t=0.5" muted playsinline preload="metadata"></video>`
                : `<img class="gp-mthumb" src="${esc(src)}" alt="" loading="lazy">`;
            const body = `${pic}<div class="gp-mcap"><span class="gp-mpage">${esc(it.page)}</span><span>${esc(it.title || it.hook || it.format || '')}</span></div>`;
            return link ? `<a class="gp-mitem" href="${esc(link)}" target="_blank" rel="noopener">${body}</a>` : `<div class="gp-mitem">${body}</div>`;
        }).join('');
    }
    function renderVentures() {
        const openTasks = tasks.filter((t) => !isDone(t)).length;
        const openJobs = jobs.filter((j) => !['done', 'approved', 'posted'].includes(j.status)).length;
        const posts = showcase ? showcase.length : null;
        const pages = showcase ? new Set(showcase.map((i) => i.page)).size : null;
        const matched = stores.filter((s) => s.team_name || s.email).length;
        const cards = [
            { k: 'Daily work', n: 'TrendSync', d: 'Where editors work every day: tasks, reels, trends, sign-in at the start and end of a shift.',
              stats: [[team.length, 'on the team'], [openTasks, 'open tasks']], href: 'https://studio.gladtobuild.tech/', go: 'Open TrendSync' },
            { k: 'Production', n: 'Content factory', d: 'Builds and posts short videos for our pages and clients. Nothing posts without your approval.',
              stats: [[openJobs, 'editor jobs open'], [posts === null ? '–' : posts, `posts live${pages ? ` on ${pages} pages` : ''}`]], href: 'https://floor.gladtobuild.tech/', go: 'Open the floor' },
            { k: 'Editing', n: 'Vidacut', d: 'The AI video editor. Its Script Room turns a brief into a script and shot list in the factory\'s format.',
              stats: [], href: 'https://vidacut.gladtobuild.tech/', go: 'Open Vidacut' },
            { k: 'Merchandise', n: 'Glad To Be shop', d: 'The members\' clothing and goods. Each store belongs to a GTB member.',
              stats: [[stores.length || '–', 'member stores'], [stores.length ? matched : '–', 'matched to a person']], chips: stores.map((s) => s.store_name) },
            { k: 'IT solution', n: 'ReviewJet', d: 'Texts customers a review link after a visit. Piloting with Motionsbymighty first.', stats: [] }
        ];
        $('vnCards').innerHTML = cards.map((c) => `<div class="gp-venture">
            <div class="cs-kicker">${esc(c.k)}</div>
            <h4>${esc(c.n)}</h4>
            <p>${esc(c.d)}</p>
            ${c.stats.length ? `<div class="gp-vstats">${c.stats.map(([v, l]) => `<div><strong>${esc(v)}</strong><span>${esc(l)}</span></div>`).join('')}</div>` : ''}
            ${c.chips && c.chips.length ? `<div class="gp-chips">${c.chips.map((x) => `<span>${esc(x)}</span>`).join('')}</div>` : ''}
            ${c.href ? `<a class="cs-go" href="${esc(c.href)}" target="_blank" rel="noopener">${esc(c.go)}</a>` : ''}
        </div>`).join('');
        $('vnWork').innerHTML = workHtml(showcase || [], 12);
        if (showcase) $('vnWorkSub').textContent = `${showcase.length} posts on ${pages} pages, live on Instagram`;
    }

    // ── members: one name per person across GTB ───────────
    async function renderNames() {
        const { data: memberRows } = await sb.from('members').select('id, display_name, email, is_admin');
        const mem = memberRows || [];
        const usedStores = new Set();
        const rows = team.map((t) => {
            const store = stores.find((s) => (s.email && lc(s.email) === lc(t.email)) || (s.team_name && lc(s.team_name) === lc(t.name)));
            if (store) usedStores.add(store.store_name);
            const m = mem.find((x) => x.email && lc(x.email) === lc(t.email));
            return { person: t.name, ts: `${t.role || ''}${t.role_level ? ` · ${t.role_level}` : ''}`, store: store ? store.store_name : '', intranet: m ? (m.is_admin ? 'Founding member · oversight' : 'Member') : '' };
        });
        stores.filter((s) => !usedStores.has(s.store_name)).forEach((s) => rows.push({ person: s.team_name || '', ts: '', store: s.store_name, intranet: '' }));
        mem.filter((m) => !team.some((t) => m.email && lc(t.email) === lc(m.email))).forEach((m) => rows.push({ person: m.display_name || m.id, ts: '', store: '', intranet: m.is_admin ? 'Founding member · oversight' : 'Member' }));
        $('gpNames').innerHTML = rows.map((r) => `<tr>
            <td>${r.person ? esc(r.person) : '<span class="perf-sub">Not matched to a person yet</span>'}</td>
            <td>${r.ts ? esc(r.ts) : '<span class="perf-sub">–</span>'}</td>
            <td>${r.store ? esc(r.store) : '<span class="perf-sub">–</span>'}</td>
            <td>${r.intranet ? esc(r.intranet) : '<span class="perf-sub">Not a member</span>'}</td>
        </tr>`).join('') || '<tr><td colspan="4" class="perf-sub">No one to show.</td></tr>';
    }

    // ── media: TrendSync's media vault, both ways ─────────
    function myTeamName() {
        const t = team.find((x) => me && me.user && x.auth_id === me.user.id);
        return (t && t.name) || (me && me.title) || 'GTB';
    }
    async function renderMedia() {
        const { data, error } = await sb.from('media_assets').select('*').order('created_at', { ascending: false }).limit(200);
        if (error) { $('mdList').innerHTML = '<div class="empty-state">TrendSync\'s media vault could not be read with this account.</div>'; return; }
        const rows = data || [];
        $('mdSub').textContent = `${rows.length} file${rows.length === 1 ? '' : 's'} · shared with TrendSync's Media tab`;
        $('mdList').innerHTML = rows.map((a) => {
            const url = safeUrl(a.download_url);
            const t = String(a.type || '');
            const pic = !url ? '<div class="gp-mthumb gp-mnone"></div>'
                : t.startsWith('image/') ? `<img class="gp-mthumb" src="${esc(url)}" alt="" loading="lazy">`
                : t.startsWith('video/') ? `<video class="gp-mthumb" src="${esc(url)}#t=0.5" muted playsinline preload="metadata"></video>`
                : `<div class="gp-mthumb gp-mnone"><span>${esc((t.split('/')[1] || 'file').toUpperCase())}</span></div>`;
            const size = Number(a.size_bytes) ? `${(Number(a.size_bytes) / 1048576).toFixed(1)} MB` : '';
            const body = `${pic}<div class="gp-mcap"><span class="gp-mpage">${esc(a.name)}</span><span>${esc([a.uploader, size].filter(Boolean).join(' · '))}</span></div>`;
            return url ? `<a class="gp-mitem" href="${esc(url)}" target="_blank" rel="noopener">${body}</a>` : `<div class="gp-mitem">${body}</div>`;
        }).join('') || '<div class="empty-state">No files yet. Anything added here or on TrendSync shows in both places.</div>';
    }
    async function uploadMedia(file) {
        if (!file) return;
        if (file.size > 200 * 1048576) { toast('That file is over 200 MB.'); return; }
        const ext = (file.name.split('.').pop() || 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
        const path = `${Date.now()}-${Math.random().toString(36).slice(2, 11)}.${ext}`;
        $('mdSub').textContent = `Uploading ${file.name}…`;
        const up = await sb.storage.from('media-vault').upload(path, file, { cacheControl: '3600', upsert: false });
        if (up.error) { toast(up.error.message || 'Upload failed.'); renderMedia(); return; }
        const { data: urlData } = sb.storage.from('media-vault').getPublicUrl(path);
        const { error } = await sb.from('media_assets').insert({
            id: `media-${Date.now()}`,
            name: file.name,
            size_bytes: file.size,
            type: file.type || 'application/octet-stream',
            uploader: myTeamName(),
            download_url: urlData.publicUrl
        });
        if (error) toast(error.message || 'The file uploaded but could not be listed.');
        else toast('Added. It shows on TrendSync too.');
        renderMedia();
    }

    // ── overview: this week across GTB ────────────────────
    function renderWeek() {
        const people = registerPeople();
        const todayStr = ymd(Date.now());
        const today = midnight(Date.now());
        const onToday = people.filter((p) => shiftsFor(p.name, today).signedIn).length;
        const dueToday = tasks.filter((t) => t.due_date === todayStr).length;
        const late = tasks.filter((t) => !isDone(t) && t.due_date && t.due_date < todayStr).length;
        const inTalks = owner ? investors().filter((r) => !['Committed', 'Declined'].includes(r.data && r.data.stage)).length : '–';
        $('statShiftToday').textContent = people.length ? `${onToday}/${people.length}` : '–';
        const tiles = [
            ['shifts', `${onToday} of ${people.length}`, 'signed in to TrendSync today'],
            ['shifts', `${dueToday}`, `TrendSync tasks due today${late ? `, ${late} late` : ''}`],
            ['investors', `${inTalks}`, 'investors in talks'],
            ['ventures', showcase ? `${showcase.length}` : '–', 'posts live from the content factory']
        ];
        $('gpWeek').innerHTML = tiles.map(([go, v, l]) => `<button class="gp-tile" type="button" data-gp-go="${go}"><strong>${esc(v)}</strong><span>${esc(l)}</span></button>`).join('');
        bindGo($('gpWeek'));
    }

    // ── navigation: retired pages fall back to the overview ─
    function bindGo(root) {
        root.querySelectorAll('[data-gp-go]').forEach((b) => b.addEventListener('click', () => window.switchView(b.getAttribute('data-gp-go'))));
    }
    function isRetired(view) { const el = $(`view-${view}`); return !!(el && el.hasAttribute('data-retired')); }
    function current() { return (location.hash || '#dashboard').slice(1) || 'dashboard'; }
    async function onView(view) {
        if (isRetired(view)) { window.switchView('dashboard'); return; }
        const title = document.querySelector(`.sidebar .nav-item[data-target="${view}"] .label`);
        if (title) $('pageTitle').textContent = title.textContent;
        try {
            if (view === 'shifts') { await Promise.all([once('team', loadTeam), reload('tasks', loadTasks), once('logs', loadLogs), once('owner', loadOwner)]); renderShifts(); }
            else if (view === 'ventures') { await Promise.all([once('team', loadTeam), once('tasks', loadTasks), once('jobs', loadJobs), once('stores', loadStores), once('showcase', loadShowcase)]); renderVentures(); }
            else if (view === 'investors') { await once('owner', loadOwner); renderInvestors(); }
            else if (view === 'roles') { await Promise.all([once('team', loadTeam), once('stores', loadStores)]); await renderNames(); }
            else if (view === 'media') { await once('team', loadTeam); await renderMedia(); }
            else if (view === 'dashboard') { await Promise.all([once('team', loadTeam), once('tasks', loadTasks), once('logs', loadLogs), once('owner', loadOwner), once('showcase', loadShowcase)]); renderWeek(); }
        } catch (e) { console.error('[GTB] group view', view, e); }
    }

    function setup() {
        bindGo(document);
        $('shPrev').addEventListener('click', () => { shDay = new Date(shDay.getTime() - DAY); renderShifts(); });
        $('shNext').addEventListener('click', () => { const n = new Date(shDay.getTime() + DAY); if (n <= midnight(Date.now())) { shDay = n; renderShifts(); } });
        $('shDate').addEventListener('change', () => { if ($('shDate').value) { const [y, m, d] = $('shDate').value.split('-').map(Number); shDay = new Date(y, m - 1, d); renderShifts(); } });
        $('ivAdd').addEventListener('click', () => openInvestor(null));
        $('mdFile').addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; uploadMedia(f); });
        $('gpForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!modalSave) return;
            const ok = await modalSave();
            if (ok === false) return;
            closeModal();
            onView(current());
        });
        $('gpModal').querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', closeModal));
        $('gpModal').addEventListener('click', (e) => { if (e.target.id === 'gpModal') closeModal(); });
        // Every route into a page (sidebar, phone bar, More sheet, links, #hash) ends with the view turning active.
        new MutationObserver((muts) => muts.forEach((m) => {
            const el = m.target;
            if (el.classList.contains('view') && el.classList.contains('active') && !String(m.oldValue || '').split(' ').includes('active')) onView(el.id.replace(/^view-/, ''));
        })).observe(document.querySelector('.views-container'), { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
        const active = document.querySelector('.views-container > .view.active');
        onView(active ? active.id.replace(/^view-/, '') : current());
    }

    // Start after the live intranet has signed the person in (workspace.js → gtbLiveInit).
    const liveInit = window.gtbLiveInit;
    window.gtbLiveInit = async function (member) {
        me = member;
        const r = liveInit ? await liveInit(member) : undefined;
        if (sb) setup();
        // The founder's own label, wherever the live script shows the role.
        if (member && member.isAdmin && !member.viewOnly && member.row) {
            const role = $('userRole');
            if (role) role.textContent = 'FOUNDING MEMBER · OVERSIGHT';
        }
        return r;
    };
})();
