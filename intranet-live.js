// intranet-live.js
// Live, database-backed parts of the GTB Intranet: navigation (desktop + phone), team chat,
// announcements, tasks, document signatures, the member directory and profile, and the
// admin Command Center queue. Every read and write goes through Supabase with RLS
// (migrations/2026-12-14-intranet-live.sql); the browser only decides what to show.
(function () {
    'use strict';

    const sb = gtbClient();
    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '');
    const DOC_VERSION = '1';
    const CHANNELS = {
        'general': 'Team-wide chat. Everyone in GTB sees this.',
        'creative-sync': 'Shoots, edits, drops and creative feedback.',
        'profit-discussions': 'Money, deals and splits.',
        'wins': 'Post a win, big or small.'
    };

    let me = null;
    let members = [];
    const byId = {};
    let tasks = [];
    let taskFilter = 'mine';
    let anns = [];
    let mySigs = [];
    let allSigs = [];
    let pendingReqs = 0;
    let chatChannel = 'general';
    const chatSeen = new Set();
    const unread = {};
    let setupNeeded = false;

    // ── helpers ────────────────────────────────────────────
    function toast(msg) { if (typeof showToast === 'function') showToast(msg); }

    function notReady(error) {
        if (!error) return false;
        const m = `${error.code || ''} ${error.message || ''}`;
        if (/42P01|PGRST205|does not exist|Could not find the table/i.test(m)) { setupNeeded = true; return true; }
        return false;
    }

    function setupNote() {
        return me && me.isAdmin
            ? '<div class="empty-state">This part needs the intranet SQL. Run <code>migrations/2026-12-14-intranet-live.sql</code> in Supabase, then refresh.</div>'
            : '<div class="empty-state">Not switched on yet. The Architect is setting this up.</div>';
    }

    function errText(error, fallback) {
        if (!error) return fallback;
        if (/row-level security|permission denied|violates/i.test(error.message || '')) return 'Not allowed for your account.';
        return `${fallback} (${error.message || 'unknown error'})`;
    }

    function initialOf(name) { return (String(name || '').replace(/^the\s+/i, '').charAt(0) || 'M').toUpperCase(); }
    function nameOf(id) { return (byId[id] && (byId[id].display_name || byId[id].id)) || id || 'Former member'; }
    function emojiOf(id) { return (byId[id] && byId[id].emoji) || initialOf(nameOf(id)); }

    function when(ts) {
        const d = new Date(ts);
        const now = new Date();
        const sameDay = d.toDateString() === now.toDateString();
        const y = new Date(now); y.setDate(now.getDate() - 1);
        const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        if (sameDay) return t;
        if (d.toDateString() === y.toDateString()) return `Yesterday ${t}`;
        return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ` ${t}`;
    }

    function today() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
    function dueInfo(dateStr) {
        if (!dateStr) return { label: 'No due date', cls: '' };
        const d = new Date(dateStr + 'T00:00:00');
        const days = Math.round((d - today()) / 86400000);
        if (days < 0) return { label: `Overdue · ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}`, cls: 'urgent', days };
        if (days === 0) return { label: 'Due today', cls: 'urgent', days };
        if (days === 1) return { label: 'Due tomorrow', cls: 'soon', days };
        return { label: `Due ${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`, cls: days <= 3 ? 'soon' : '', days };
    }

    function setBadge(id, n) {
        const el = $(id);
        if (!el) return;
        el.textContent = n > 99 ? '99+' : String(n);
        el.hidden = !n;
    }

    // ── navigation: sidebar, phone bottom bar, "More" sheet, #hash routes ──
    const baseSwitch = window.switchView;
    function go(view, opts = {}) {
        if (!document.getElementById(`view-${view}`)) view = 'dashboard';
        if (view === 'command' && !(me && me.isAdmin)) view = 'dashboard';
        baseSwitch(view);
        document.querySelectorAll('[data-target]').forEach((el) => el.classList.toggle('active', el.getAttribute('data-target') === view));
        const side = document.querySelector(`.sidebar .nav-item[data-target="${view}"] .label`);
        if (side) $('pageTitle').textContent = side.textContent;
        if (!opts.fromHash && location.hash !== `#${view}`) history.replaceState(null, '', `#${view}`);
        closeSheet();
        const scroller = document.querySelector('.content-area');
        if (scroller) scroller.scrollTop = 0;
        window.scrollTo(0, 0);
        if (view === 'chat') { unread[chatChannel] = 0; renderChatBadges(); scrollChat(); }
    }
    window.switchView = (v) => go(v);

    function openSheet() { $('moreSheet').classList.remove('hidden'); document.body.classList.add('no-scroll'); }
    function closeSheet() { const s = $('moreSheet'); if (s) s.classList.add('hidden'); document.body.classList.remove('no-scroll'); }

    function setupNav() {
        // Sidebar clicks already call switchView (now go); keep hash + bottom bar in sync.
        document.querySelectorAll('.bottom-nav .bn-item[data-target]').forEach((a) => {
            a.addEventListener('click', (e) => { e.preventDefault(); go(a.getAttribute('data-target')); });
        });
        $('bnMore').addEventListener('click', openSheet);
        $('moreSheet').addEventListener('click', (e) => { if (e.target.id === 'moreSheet') closeSheet(); });

        const grid = $('moreGrid');
        grid.innerHTML = '';
        document.querySelectorAll('.sidebar .nav-item').forEach((item) => {
            if (item.style.display === 'none') return;
            const t = item.getAttribute('data-target');
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'sheet-item';
            b.setAttribute('data-target', t);
            b.innerHTML = `<span class="si-ico">${item.querySelector('.icon').textContent}</span><span>${esc(item.querySelector('.label').textContent)}</span>`;
            b.addEventListener('click', () => go(t));
            grid.appendChild(b);
        });
        $('sheetProfile').addEventListener('click', () => { closeSheet(); openProfile(); });
        $('sheetLogout').addEventListener('click', async () => { if (sb) await sb.auth.signOut(); location.href = 'login.html'; });

        document.querySelectorAll('.stat-link').forEach((b) => b.addEventListener('click', () => {
            go(b.getAttribute('data-go'));
            const target = b.getAttribute('data-scroll');
            if (target) $(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }));

        window.addEventListener('hashchange', () => go(location.hash.slice(1), { fromHash: true }));
        go(location.hash.slice(1) || 'dashboard', { fromHash: true });
    }

    // ── members, directory, profile ───────────────────────
    async function loadMembers() {
        const cols = 'id, display_name, role, emoji, tags, bio, instagram, tiktok, youtube, github, cv, is_admin' + (me.isAdmin ? ', email' : '');
        const { data, error } = await sb.from('members').select(cols).order('display_name');
        if (error) { $('directoryGrid').innerHTML = `<div class="empty-state">${esc(errText(error, 'Could not load the team'))}</div>`; return; }
        members = data || [];
        members.forEach((m) => { byId[m.id] = m; });
        $('statMembers').textContent = members.length;
        if ($('cmdMembers')) $('cmdMembers').textContent = members.length;
        renderDirectory();
        fillAssignees();
    }

    function renderDirectory() {
        const links = (m) => [['instagram', 'IG'], ['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['github', 'GitHub'], ['cv', 'CV']]
            .map(([k, label]) => (safeUrl(m[k]) ? `<a href="${esc(safeUrl(m[k]))}" target="_blank" rel="noopener">${label}</a>` : ''))
            .filter(Boolean).join('');
        $('directoryGrid').innerHTML = members.map((m) => `
            <div class="dir-card${m.id === me.id ? ' is-me' : ''}">
                <div class="dir-emoji">${esc(m.emoji || initialOf(m.display_name || m.id))}</div>
                <div class="dir-title">${esc(m.display_name || m.id)}${m.is_admin ? ' <span class="admin-pill">ADMIN</span>' : ''}</div>
                <div class="dir-role">${esc(String(m.role || m.id).replace(/-/g, ' '))}</div>
                ${m.tags ? `<div class="dir-desc">${esc(m.tags)}</div>` : ''}
                ${m.bio ? `<div class="dir-bio">${esc(m.bio)}</div>` : ''}
                ${links(m) ? `<div class="dir-links">${links(m)}</div>` : ''}
                ${m.id === me.id ? '<button class="btn btn-ghost btn-sm dir-edit" type="button" data-profile>✏️ Edit my profile</button>' : ''}
            </div>`).join('') || '<div class="empty-state">No members yet. Add them in admin.</div>';
        $('directoryGrid').querySelectorAll('[data-profile]').forEach((b) => b.addEventListener('click', openProfile));
    }

    function openProfile() {
        const m = byId[me.id] || {};
        $('pfName').value = m.display_name || '';
        $('pfEmoji').value = m.emoji || '';
        $('pfTags').value = m.tags || '';
        $('pfBio').value = m.bio || '';
        $('pfInstagram').value = m.instagram || '';
        $('pfTiktok').value = m.tiktok || '';
        $('pfYoutube').value = m.youtube || '';
        $('pfGithub').value = m.github || '';
        $('profileModal').classList.remove('hidden');
    }

    function setupProfile() {
        ['profileBtn', 'mobileProfileBtn'].forEach((id) => $(id)?.addEventListener('click', openProfile));
        $('pfCancel').addEventListener('click', () => $('profileModal').classList.add('hidden'));
        $('profileForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const patch = {
                display_name: $('pfName').value.trim(),
                emoji: $('pfEmoji').value.trim() || null,
                tags: $('pfTags').value.trim() || null,
                bio: $('pfBio').value.trim() || null,
                instagram: safeUrl($('pfInstagram').value) || null,
                tiktok: safeUrl($('pfTiktok').value) || null,
                youtube: safeUrl($('pfYoutube').value) || null,
                github: safeUrl($('pfGithub').value) || null,
                updated_at: new Date().toISOString()
            };
            if (!patch.display_name) { toast('⚠ Add a display name.'); return; }
            const btn = e.submitter; if (btn) btn.disabled = true;
            const { error } = await sb.from('members').update(patch).eq('id', me.id);
            if (btn) btn.disabled = false;
            if (error) { toast('⚠ ' + errText(error, 'Could not save your profile')); return; }
            Object.assign(byId[me.id] || {}, patch);
            me.title = patch.display_name;
            $('userName').textContent = me.title;
            $('dashWelcomeName').textContent = me.title;
            paintAvatar();
            renderDirectory();
            $('profileModal').classList.add('hidden');
            toast('✓ Profile saved');
        });
    }

    function paintAvatar() {
        const m = byId[me.id];
        const a = (m && m.emoji) || initialOf(me.title);
        $('userAvatar').textContent = a;
        if ($('mobileAvatar')) $('mobileAvatar').textContent = a;
    }

    // ── announcements ─────────────────────────────────────
    async function loadAnnouncements() {
        const { data, error } = await sb.from('gtb_announcements').select('*').order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(12);
        if (error) { $('annList').innerHTML = notReady(error) ? setupNote() : `<div class="empty-state">${esc(errText(error, 'Could not load announcements'))}</div>`; return; }
        anns = data || [];
        renderAnnouncements();
        renderNeedsYou();
    }

    function renderAnnouncements() {
        $('annList').innerHTML = anns.map((a) => `
            <div class="ann-item${a.pinned ? ' pinned' : ''}">
                <div class="ann-top">
                    <strong>${a.pinned ? '📌 ' : ''}${esc(a.title)}</strong>
                    ${me.isAdmin ? `<button class="icon-x" type="button" data-del-ann="${a.id}" aria-label="Delete announcement">✕</button>` : ''}
                </div>
                ${a.body ? `<p>${esc(a.body)}</p>` : ''}
                <span class="ann-meta mono">${esc(nameOf(a.created_by))} · ${when(a.created_at)}</span>
            </div>`).join('') || `<div class="empty-state">No announcements yet.${me.isAdmin ? ' Post the first one.' : ''}</div>`;
        $('annList').querySelectorAll('[data-del-ann]').forEach((b) => b.addEventListener('click', async () => {
            if (!confirm('Delete this announcement for everyone?')) return;
            const { error } = await sb.from('gtb_announcements').delete().eq('id', b.getAttribute('data-del-ann'));
            if (error) { toast('⚠ ' + errText(error, 'Could not delete')); return; }
            loadAnnouncements();
        }));
    }

    function setupAnnouncements() {
        if (!me.isAdmin) return;
        $('newAnnBtn').style.display = '';
        $('newAnnBtn').addEventListener('click', () => { $('annForm').classList.toggle('hidden'); $('annTitle').focus(); });
        $('annCancel').addEventListener('click', () => $('annForm').classList.add('hidden'));
        $('annForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const row = { title: $('annTitle').value.trim(), body: $('annBody').value.trim(), pinned: $('annPinned').checked, created_by: me.id };
            if (!row.title) return;
            const { error } = await sb.from('gtb_announcements').insert(row);
            if (error) { toast('⚠ ' + (notReady(error) ? 'Run the intranet SQL first.' : errText(error, 'Could not post'))); return; }
            $('annForm').reset();
            $('annForm').classList.add('hidden');
            toast('📣 Posted to the team');
            loadAnnouncements();
        });
    }

    // ── tasks ─────────────────────────────────────────────
    function fillAssignees() {
        const sel = $('taskAssignee');
        if (!sel) return;
        const list = me.isAdmin ? members : members.filter((m) => m.id === me.id);
        sel.innerHTML = list.map((m) => `<option value="${esc(m.id)}"${m.id === me.id ? ' selected' : ''}>${esc(m.id === me.id ? 'Me' : (m.display_name || m.id))}</option>`).join('')
            || `<option value="${esc(me.id)}">Me</option>`;
        sel.disabled = !me.isAdmin;
    }

    async function loadTasks() {
        const { data, error } = await sb.from('gtb_tasks').select('*').order('due_date', { ascending: true, nullsFirst: false }).order('created_at', { ascending: false }).limit(300);
        if (error) { $('wsTaskList').innerHTML = notReady(error) ? setupNote() : `<div class="empty-state">${esc(errText(error, 'Could not load tasks'))}</div>`; return; }
        tasks = data || [];
        renderTasks();
        renderNeedsYou();
        renderTeamSnapshot();
    }

    function renderTasks() {
        const open = tasks.filter((t) => t.status !== 'done');
        const mine = open.filter((t) => t.assignee === me.id);
        $('statTasks').textContent = mine.length;
        if ($('cmdOpenTasks')) $('cmdOpenTasks').textContent = open.length;
        let list = taskFilter === 'mine' ? mine : taskFilter === 'team' ? open : tasks.filter((t) => t.status === 'done').sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)).slice(0, 30);
        const empty = { mine: 'Nothing on your plate. Add a task or check the team board.', team: 'The team board is clear.', done: 'Nothing finished yet.' }[taskFilter];
        $('wsTaskList').innerHTML = list.map((t) => {
            const due = dueInfo(t.due_date);
            const canEdit = me.isAdmin || t.assignee === me.id || t.created_by === me.id;
            const canDel = me.isAdmin || t.created_by === me.id;
            return `<li class="ws-task${t.status === 'done' ? ' done' : ''}${t.status === 'doing' ? ' doing' : ''}">
                <input type="checkbox" aria-label="Mark done" data-done="${t.id}" ${t.status === 'done' ? 'checked' : ''} ${canEdit ? '' : 'disabled'}>
                <div class="task-meta">
                    <span class="task-title">${esc(t.title)}</span>
                    ${t.notes ? `<span class="task-notes">${esc(t.notes)}</span>` : ''}
                    <span class="task-sub">
                        <span class="task-due ${t.status === 'done' ? '' : due.cls}">${t.status === 'done' ? 'Done ' + when(t.updated_at) : due.label}</span>
                        ${taskFilter !== 'mine' ? `<span class="task-who">${esc(emojiOf(t.assignee))} ${esc(nameOf(t.assignee))}</span>` : ''}
                        ${t.status === 'doing' ? '<span class="task-doing">IN PROGRESS</span>' : ''}
                    </span>
                </div>
                <div class="task-actions">
                    ${canEdit && t.status === 'todo' ? `<button class="btn btn-ghost btn-xs" type="button" data-start="${t.id}">Start</button>` : ''}
                    ${canDel ? `<button class="icon-x" type="button" data-del-task="${t.id}" aria-label="Delete task">✕</button>` : ''}
                </div>
            </li>`;
        }).join('') || `<li class="empty-state">${empty}</li>`;

        $('wsTaskList').querySelectorAll('[data-done]').forEach((c) => c.addEventListener('change', () => updateTask(c.getAttribute('data-done'), { status: c.checked ? 'done' : 'todo' })));
        $('wsTaskList').querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => updateTask(b.getAttribute('data-start'), { status: 'doing' })));
        $('wsTaskList').querySelectorAll('[data-del-task]').forEach((b) => b.addEventListener('click', async () => {
            if (!confirm('Delete this task?')) return;
            const { error } = await sb.from('gtb_tasks').delete().eq('id', b.getAttribute('data-del-task'));
            if (error) { toast('⚠ ' + errText(error, 'Could not delete')); return; }
            tasks = tasks.filter((t) => String(t.id) !== b.getAttribute('data-del-task'));
            renderTasks(); renderNeedsYou();
        }));
    }

    async function updateTask(id, patch) {
        const { error } = await sb.from('gtb_tasks').update(patch).eq('id', id);
        if (error) { toast('⚠ ' + errText(error, 'Could not update the task')); renderTasks(); return; }
        const t = tasks.find((x) => String(x.id) === String(id));
        if (t) Object.assign(t, patch, { updated_at: new Date().toISOString() });
        if (patch.status === 'done') toast('✓ Nice. Task done.');
        renderTasks(); renderNeedsYou(); renderTeamSnapshot();
    }

    function setupTasks() {
        $('addTaskBtn').addEventListener('click', () => { $('taskForm').classList.toggle('hidden'); $('taskTitle').focus(); });
        $('taskCancel').addEventListener('click', () => $('taskForm').classList.add('hidden'));
        $('taskFilter').querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => {
            $('taskFilter').querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
            taskFilter = b.getAttribute('data-filter');
            renderTasks();
        }));
        $('taskForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const row = {
                title: $('taskTitle').value.trim(),
                notes: $('taskNotes').value.trim(),
                due_date: $('taskDue').value || null,
                assignee: me.isAdmin ? ($('taskAssignee').value || me.id) : me.id,
                created_by: me.id
            };
            if (!row.title) return;
            const btn = e.submitter; if (btn) btn.disabled = true;
            const { data, error } = await sb.from('gtb_tasks').insert(row).select().single();
            if (btn) btn.disabled = false;
            if (error) { toast('⚠ ' + (notReady(error) ? 'Run the intranet SQL first.' : errText(error, 'Could not add the task'))); return; }
            if (data && !tasks.some((t) => t.id === data.id)) tasks.push(data);
            $('taskForm').reset(); fillAssignees();
            $('taskForm').classList.add('hidden');
            toast(row.assignee === me.id ? '✓ Task added' : `✓ Task sent to ${nameOf(row.assignee)}`);
            renderTasks(); renderNeedsYou(); renderTeamSnapshot();
        });
    }

    // ── documents & signatures ────────────────────────────
    // Draft documents can't be signed and don't count toward "to sign".
    function docs() { return typeof GTB_DOCS !== 'undefined' ? GTB_DOCS.filter((d) => !d.draft) : []; }

    async function loadSignatures() {
        const { data, error } = await sb.from('gtb_signatures').select('doc_id, doc_version, member_id, signed_name, method, signed_at').order('signed_at', { ascending: false });
        if (error) { notReady(error); applySigs(); return; }
        allSigs = data || [];
        mySigs = allSigs.filter((s) => s.member_id === me.id);
        applySigs();
        renderTeamSnapshot();
    }

    function sigFor(docId) { return mySigs.find((s) => s.doc_id === docId && s.doc_version === DOC_VERSION); }

    function applySigs() {
        docs().forEach((d) => { d.status = sigFor(d.id) ? 'signed' : 'needs-signature'; });
        if (typeof renderDocList === 'function') renderDocList();
        const toSign = docs().filter((d) => d.status !== 'signed').length;
        $('statSign').textContent = toSign;
        setBadge('docBadge', toSign);
        setBadge('bnDocBadge', toSign);
        renderNeedsYou();
    }

    window.gtbLiveSign = async function (doc, sig) {
        if (doc.draft) { toast('This is a draft. It can\'t be signed until Trev confirms it.'); return false; }
        const name = String(sig.name || '').trim();
        if (name.length < 2) { toast('⚠ Type your full name so the signature has a name on it.'); return false; }
        const row = { doc_id: doc.id, doc_version: DOC_VERSION, member_id: me.id, signed_name: name, method: sig.method, signature: sig.method === 'drawn' ? sig.image : null };
        const { error } = await sb.from('gtb_signatures').insert(row);
        if (error) {
            if (error.code === '23505') { toast('You already signed this one.'); await loadSignatures(); return true; }
            toast('⚠ ' + (notReady(error) ? 'Signing is not switched on yet (intranet SQL).' : errText(error, 'Could not save your signature')));
            return false;
        }
        mySigs.unshift({ ...row, signed_at: new Date().toISOString() });
        allSigs.unshift({ ...row, signed_at: new Date().toISOString() });
        applySigs();
        renderTeamSnapshot();
        toast(`✅ "${doc.title}" signed by ${name}`);
        return true;
    };

    window.gtbLiveDocOpened = function (doc) {
        const s = sigFor(doc.id);
        const section = document.querySelector('#signModal .sig-section');
        if (section) section.style.display = (s || doc.draft) ? 'none' : '';
        if (s) {
            $('docPreviewArea').insertAdjacentHTML('beforeend',
                `<div class="signed-stamp">✓ Signed by <strong>${esc(s.signed_name)}</strong> on ${new Date(s.signed_at).toLocaleString()} (${esc(s.method)})</div>`);
        } else {
            const typed = $('sigInput'); if (typed) typed.value = '';
            const prev = $('sigPreviewText'); if (prev) prev.textContent = '';
        }
    };

    // ── "Needs you" + notifications ───────────────────────
    function needsYouItems() {
        const items = [];
        docs().filter((d) => d.status !== 'signed').forEach((d) => items.push({ icon: '✍️', title: `Sign: ${d.title}`, sub: `${d.category} · needs your signature`, badge: 'Sign', go: 'documents', doc: d.id }));
        tasks.filter((t) => t.assignee === me.id && t.status !== 'done' && t.due_date).forEach((t) => {
            const d = dueInfo(t.due_date);
            if (d.days <= 2) items.push({ icon: '✅', title: t.title, sub: d.label, badge: d.days < 0 ? 'Overdue' : null, go: 'dashboard', scroll: 'workspacePanel' });
        });
        const fresh = anns.filter((a) => Date.now() - new Date(a.created_at) < 3 * 86400000);
        fresh.slice(0, 2).forEach((a) => items.push({ icon: '📣', title: a.title, sub: `Announcement · ${when(a.created_at)}`, go: 'dashboard' }));
        if (window.gtbMoneyNeedsYou) { try { items.push(...window.gtbMoneyNeedsYou()); } catch (e) { console.error(e); } }
        if (me.isAdmin && pendingReqs) items.push({ icon: '🏗️', title: `${pendingReqs} application${pendingReqs > 1 ? 's' : ''} or profile change${pendingReqs > 1 ? 's' : ''} waiting`, sub: 'Command Center', badge: 'Admin', go: 'command' });
        return items;
    }

    function renderNeedsYou() {
        const items = needsYouItems();
        const html = items.map((it, i) => `
            <li class="action-item" data-i="${i}" tabindex="0">
                <div class="ai-icon">${it.icon}</div>
                <div class="ai-text"><strong>${esc(it.title)}</strong><span>${esc(it.sub)}</span></div>
                ${it.badge ? `<div class="ai-badge red">${esc(it.badge)}</div>` : ''}
            </li>`).join('');
        const bind = (root) => root.querySelectorAll('[data-i]').forEach((li) => li.addEventListener('click', () => {
            const it = items[+li.getAttribute('data-i')];
            $('notifDropdown')?.classList.add('hidden');
            go(it.go);
            if (it.doc && window.openDocViewer) window.openDocViewer(it.doc);
            if (it.scroll) $(it.scroll)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }));
        $('quickActions').innerHTML = html || '<li class="empty-state">You are all caught up ✨</li>';
        bind($('quickActions'));
        $('notifList').innerHTML = html ? `<ul class="action-list">${html}</ul>` : '<div class="empty-state">No notifications.</div>';
        bind($('notifList'));
        const dot = $('notifDot'); if (dot) dot.hidden = !items.length;
        $('dashSubline').textContent = items.length ? `${items.length} thing${items.length > 1 ? 's' : ''} need${items.length > 1 ? '' : 's'} you today.` : 'Nothing urgent. Good time to get ahead.';
    }

    // ── chat ──────────────────────────────────────────────
    function scrollChat() { const a = $('chatArea'); if (a) a.scrollTop = a.scrollHeight; }

    function msgHtml(m) {
        const own = m.member_id === me.id;
        return `<div class="msg${own ? ' own' : ''}" data-id="${m.id}">
            ${own ? '' : `<div class="msg-avatar">${esc(emojiOf(m.member_id))}</div>`}
            <div class="msg-content">
                <div class="msg-meta"><span class="msg-author">${esc(own ? 'You' : nameOf(m.member_id))}</span><span class="msg-time">${when(m.created_at)}</span>
                ${own || me.isAdmin ? `<button class="msg-del" type="button" data-del-msg="${m.id}" aria-label="Delete message">✕</button>` : ''}</div>
                <div class="msg-text">${esc(m.body)}</div>
            </div>
        </div>`;
    }

    function appendMsg(m) {
        if (chatSeen.has(m.id)) return;
        chatSeen.add(m.id);
        const area = $('chatArea');
        area.querySelector('.empty-state')?.remove();
        const nearBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 120;
        area.insertAdjacentHTML('beforeend', msgHtml(m));
        bindMsgDelete(area.lastElementChild);
        if (nearBottom || m.member_id === me.id) scrollChat();
    }

    function bindMsgDelete(root) {
        root.querySelectorAll('[data-del-msg]').forEach((b) => b.addEventListener('click', async () => {
            if (!confirm('Delete this message?')) return;
            const id = b.getAttribute('data-del-msg');
            const { error } = await sb.from('gtb_messages').delete().eq('id', id);
            if (error) { toast('⚠ ' + errText(error, 'Could not delete')); return; }
            b.closest('.msg')?.remove();
        }));
    }

    async function loadChat(channel) {
        chatChannel = channel;
        chatSeen.clear();
        unread[channel] = 0;
        renderChatBadges();
        document.querySelectorAll('#chatChannels .channel').forEach((li) => li.classList.toggle('active', li.getAttribute('data-channel') === channel));
        $('chatTitle').textContent = `# ${channel}`;
        $('chatSub').textContent = CHANNELS[channel] || '';
        $('chatInput').placeholder = `Message #${channel}`;
        $('chatArea').innerHTML = '<div class="empty-state">Loading messages…</div>';
        const { data, error } = await sb.from('gtb_messages').select('*').eq('channel', channel).order('created_at', { ascending: false }).limit(100);
        if (chatChannel !== channel) return;
        if (error) { $('chatArea').innerHTML = notReady(error) ? setupNote() : `<div class="empty-state">${esc(errText(error, 'Could not load chat'))}</div>`; return; }
        const rows = (data || []).reverse();
        $('chatArea').innerHTML = rows.length ? '' : `<div class="empty-state">No messages in #${esc(channel)} yet. Say hi 👋</div>`;
        rows.forEach((m) => { chatSeen.add(m.id); $('chatArea').insertAdjacentHTML('beforeend', msgHtml(m)); });
        bindMsgDelete($('chatArea'));
        scrollChat();
    }

    function renderChatBadges() {
        const total = Object.values(unread).reduce((a, b) => a + b, 0);
        setBadge('chatBadge', total);
        setBadge('bnChatBadge', total);
        document.querySelectorAll('#chatChannels .channel').forEach((li) => {
            const n = unread[li.getAttribute('data-channel')] || 0;
            let b = li.querySelector('.ch-badge');
            if (!b) { b = document.createElement('span'); b.className = 'ch-badge'; li.appendChild(b); }
            b.textContent = n; b.hidden = !n;
        });
    }

    function setupChat() {
        document.querySelectorAll('#chatChannels .channel').forEach((li) => li.addEventListener('click', () => loadChat(li.getAttribute('data-channel'))));
        $('chatForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const input = $('chatInput');
            const body = input.value.trim();
            if (!body) return;
            input.value = '';
            const { data, error } = await sb.from('gtb_messages').insert({ channel: chatChannel, member_id: me.id, body }).select().single();
            if (error) {
                input.value = body;
                toast('⚠ ' + (notReady(error) ? 'Chat is not switched on yet (intranet SQL).' : errText(error, 'Message not sent')));
                return;
            }
            if (data) appendMsg(data);
        });
        loadChat('general');
    }

    // ── Command Center (admins) ───────────────────────────
    async function loadCommand() {
        if (!me.isAdmin) return;
        const queue = $('requestQueue');
        const [apps, changes] = await Promise.all([
            sb.from('role_applications').select('*').eq('status', 'pending').order('created_at', { ascending: false }),
            sb.from('pending_changes').select('id, member_id, member_title, created_at').eq('status', 'pending').order('created_at', { ascending: false })
        ]);
        const appRows = apps.data || [];
        const changeRows = changes.data || [];
        pendingReqs = appRows.length + changeRows.length;
        $('cmdPendingCount').textContent = pendingReqs;
        setBadge('commandBadge', pendingReqs);
        const byEmail = {};
        members.forEach((m) => { if (m.email) byEmail[String(m.email).toLowerCase()] = m; });
        queue.innerHTML = [
            ...appRows.map((a) => {
                const who = byEmail[String(a.member_id || '').toLowerCase()];
                return `<li class="action-item req-item">
                    <div class="ai-icon">🛒</div>
                    <div class="ai-text"><strong>${esc(who ? (who.display_name || who.id) : a.member_id)} → ${esc(a.role_title || a.role_id)}</strong>
                    <span>${esc(a.reason || 'No reason given')}${a.hours ? ` · ${esc(a.hours)} h/week` : ''} · ${when(a.created_at)}</span></div>
                    <div class="req-actions">
                        <button class="btn btn-sm btn-ok" type="button" data-app="${a.id}" data-to="approved">✓ Approve</button>
                        <button class="btn btn-sm btn-no" type="button" data-app="${a.id}" data-to="rejected">✕ Decline</button>
                    </div>
                </li>`;
            }),
            ...changeRows.map((c) => `<li class="action-item req-item">
                    <div class="ai-icon">✏️</div>
                    <div class="ai-text"><strong>${esc(c.member_title || nameOf(c.member_id))}: profile change</strong><span>Requested ${when(c.created_at)}</span></div>
                    <div class="req-actions"><a class="btn btn-sm btn-ghost" href="admin.html">Review in admin →</a></div>
                </li>`)
        ].join('') || '<li class="empty-state">No pending requests.</li>';
        queue.querySelectorAll('[data-app]').forEach((b) => b.addEventListener('click', async () => {
            const { error } = await sb.from('role_applications').update({ status: b.getAttribute('data-to') }).eq('id', b.getAttribute('data-app'));
            if (error) { toast('⚠ ' + errText(error, 'Could not update')); return; }
            toast(`✓ Application ${b.getAttribute('data-to')}`);
            loadCommand();
        }));
        renderNeedsYou();
    }

    function renderTeamSnapshot() {
        const panel = $('teamDataPanel');
        if (!panel || !me.isAdmin) return;
        const nDocs = docs().length;
        panel.innerHTML = `<div class="doc-list">${members.map((m) => {
            const open = tasks.filter((t) => t.assignee === m.id && t.status !== 'done');
            const overdue = open.filter((t) => t.due_date && dueInfo(t.due_date).days < 0).length;
            const signed = new Set(allSigs.filter((s) => s.member_id === m.id && s.doc_version === DOC_VERSION).map((s) => s.doc_id)).size;
            return `<div class="doc-item">
                <div class="doc-info">
                    <span class="doc-icon">${esc(m.emoji || initialOf(m.display_name || m.id))}</span>
                    <div class="doc-meta">
                        <span class="doc-title">${esc(m.display_name || m.id)}</span>
                        <span class="doc-date">${open.length} open task${open.length === 1 ? '' : 's'}${overdue ? ` · <b class="txt-red">${overdue} overdue</b>` : ''} · docs signed ${signed}/${nDocs}</span>
                    </div>
                </div>
            </div>`;
        }).join('') || '<div class="empty-state">No members yet.</div>'}</div>`;
        renderPerformance();
    }

    // ── member performance (Command Center): real activity only ─────────
    let perf = { msgs: {}, paid: {}, loaded: false };
    async function loadPerformance() {
        if (!me.isAdmin) return;
        const since30 = new Date(Date.now() - 30 * 864e5).toISOString();
        const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 2);
        const since3 = d.toISOString().slice(0, 7) + '-01';
        const [m, l] = await Promise.all([
            sb.from('gtb_messages').select('member_id').gte('created_at', since30).limit(5000),
            sb.from('gtb_ledger').select('member_id, period').eq('kind', 'contribution').eq('status', 'confirmed').gte('period', since3).limit(5000)
        ]);
        perf = { msgs: {}, paid: {}, loaded: true };
        (m.data || []).forEach((r) => { perf.msgs[r.member_id] = (perf.msgs[r.member_id] || 0) + 1; });
        (l.data || []).forEach((r) => { if (r.member_id) (perf.paid[r.member_id] = perf.paid[r.member_id] || new Set()).add(r.period); });
        renderPerformance();
    }

    function renderPerformance() {
        const body = $('perfTableBody');
        if (!body || !me.isAdmin) return;
        if (!perf.loaded) return;
        const since90 = Date.now() - 90 * 864e5;
        const nDocs = docs().length;
        const pct = (n, d) => (d ? Math.round((n / d) * 100) : null);
        const rows = members.map((m) => {
            const mine = tasks.filter((t) => t.assignee === m.id && new Date(t.created_at).getTime() >= since90);
            const done = mine.filter((t) => t.status === 'done').length;
            const signed = new Set(allSigs.filter((s) => s.member_id === m.id && s.doc_version === DOC_VERSION).map((s) => s.doc_id)).size;
            const months = perf.paid[m.id] ? perf.paid[m.id].size : 0;
            const parts = [pct(done, mine.length), pct(signed, nDocs), pct(Math.min(months, 3), 3)].filter((x) => x !== null);
            const score = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : 0;
            return { m, score, done, total: mine.length, signed, months, msgs: perf.msgs[m.id] || 0 };
        }).sort((a, b) => b.score - a.score || b.msgs - a.msgs);
        body.innerHTML = rows.map((r, i) => `<tr>
            <td>${i + 1}</td>
            <td><strong>${esc(r.m.emoji || '')} ${esc(r.m.display_name || r.m.id)}</strong></td>
            <td><span class="perf-score">${r.score}</span><span class="perf-sub">/100</span></td>
            <td class="perf-sub">${r.total ? `${r.done}/${r.total}` : 'No tasks'}</td>
            <td class="perf-sub">${r.signed}/${nDocs}</td>
            <td class="perf-sub">${r.months}/3</td>
            <td class="perf-sub">${r.msgs}</td>
        </tr>`).join('') || '<tr><td colspan="7" class="perf-sub">No members yet.</td></tr>';
    }

    // ── realtime ──────────────────────────────────────────
    function setupRealtime() {
        if (!sb.channel) return;
        sb.channel('gtb-intranet')
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'gtb_messages' }, ({ new: m }) => {
                const chatOpen = $('view-chat')?.classList.contains('active');
                if (m.channel === chatChannel) appendMsg(m);
                if (m.member_id !== me.id && (m.channel !== chatChannel || !chatOpen)) {
                    unread[m.channel] = (unread[m.channel] || 0) + 1;
                    renderChatBadges();
                }
            })
            .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'gtb_messages' }, ({ old }) => {
                document.querySelector(`#chatArea .msg[data-id="${old.id}"]`)?.remove();
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'gtb_tasks' }, () => loadTasks())
            .on('postgres_changes', { event: '*', schema: 'public', table: 'gtb_announcements' }, () => loadAnnouncements())
            .subscribe();
    }

    // ── start ─────────────────────────────────────────────
    window.gtbLiveInit = async function (member) {
        me = member;
        if (!sb) return;
        setupNav();
        setupProfile();
        setupTasks();
        setupAnnouncements();
        applySigs();
        await loadMembers();
        paintAvatar();
        window.gtbLiveRefreshNeeds = renderNeedsYou;
        if (window.gtbMoneyInit) window.gtbMoneyInit(me, members).catch((e) => console.error('[GTB] money', e));
        setupChat();
        $('refreshTeamData')?.addEventListener('click', () => { loadTasks(); loadSignatures(); loadCommand(); loadPerformance(); });
        await Promise.all([loadAnnouncements(), loadTasks(), loadSignatures(), loadCommand(), loadPerformance()]);
        setupRealtime();
        if (setupNeeded && me.isAdmin) toast('⚙️ Run the intranet SQL in Supabase to switch on chat, tasks and signing.');
    };
})();
