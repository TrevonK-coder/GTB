// workspace.js
// GTB Intranet Logic

const sb = gtbClient();

let currentUser = null;
let currentMember = null;

// ── Global Helpers ──
function showToast(msg) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3500);
}

function isBlankCanvas(canvas) {
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    return data.every(v => v === 0);
}


// Initialize
document.addEventListener('DOMContentLoaded', async () => {
    // 1. Check Session: a real Supabase sign-in that is on the GTB member list.
    localStorage.removeItem('gtb_user'); // old browser-only session, no longer used
    currentMember = await gtbCurrentMember();
    if (!currentMember) {
        window.location.href = 'login.html';
        return;
    }
    currentUser = currentMember.user;

    if (currentMember) {
        // Setup UI
        document.getElementById('userName').textContent = currentMember.title;
        document.getElementById('dashWelcomeName').textContent = currentMember.title;
        document.getElementById('userRole').textContent = currentMember.role.replace('-', ' ').toUpperCase();
        document.getElementById('userAvatar').textContent = (currentMember.title.replace(/^the\s+/i, '').charAt(0) || 'M').toUpperCase();
        
        // Each module loads on its own, so one failing section never blanks the rest.
        const safe = (fn) => { try { fn(); } catch (e) { console.error('[GTB] module failed:', fn.name, e); } };
        safe(loadDocumentSystem);
        safe(loadTemplatesModule);
        safe(loadLeadershipView);
        safe(loadMarketplace);
        // Live data (chat, tasks, announcements, signatures, profile, mobile nav) lives in intranet-live.js.

        // Admin-only: show Command Center (the database enforces admin rights; this only shows the menu)
        if (currentMember.isAdmin) {
            const cmdNav = document.getElementById('commandNavItem');
            if (cmdNav) cmdNav.style.display = 'flex';
            safe(loadCommandCenter);
        }
        if (currentMember.viewOnly) showViewOnlyBanner();
        if (window.gtbLiveInit) window.gtbLiveInit(currentMember);
    } else {
        document.getElementById('userName').textContent = "Unknown User";
    }

    // 2. Event Listeners
    setupNavigation();
    setupActions();
});

// View-only ("minor") admin: can see everything, the database refuses changes.
function showViewOnlyBanner() {
    if (document.getElementById('viewOnlyBanner')) return;
    const bar = document.createElement('div');
    bar.id = 'viewOnlyBanner';
    bar.setAttribute('role', 'status');
    bar.textContent = 'View-only admin: you can see everything here, but changes, payments and approvals are blocked.';
    bar.style.cssText = 'position:sticky;top:0;z-index:50;padding:8px 14px;font:500 12px/1.4 "DM Mono",monospace;text-align:center;background:rgba(128,85,255,.16);color:#d9ccff;border-bottom:1px solid rgba(128,85,255,.35)';
    (document.querySelector('.content-area') || document.body).prepend(bar);
}

// Navigation Handling
function setupNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            navItems.forEach(n => n.classList.remove('active'));
            item.classList.add('active');
            
            const target = item.getAttribute('data-target');
            switchView(target);
            
            // Set Page Title
            document.getElementById('pageTitle').textContent = item.querySelector('.label').textContent;
        });
    });

    // Logout
    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            if (sb) await sb.auth.signOut();
            window.location.href = 'login.html';
        });
    }
}

function switchView(viewId) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    
    const targetEl = document.getElementById(`view-${viewId}`);
    if (targetEl) {
        targetEl.classList.add('active');
    }
}

// Setup Dashboard Actions (Forms, modals)
function setupActions() {
    // Notifications Toggle
    const notifToggle = document.getElementById('notifToggle');
    const notifDrop = document.getElementById('notifDropdown');
    
    if (notifToggle && notifDrop) {
        notifToggle.addEventListener('click', () => {
            notifDrop.classList.toggle('hidden');
        });

        // Close on outside click
        document.addEventListener('click', (e) => {
            if (!notifToggle.contains(e.target) && !notifDrop.contains(e.target)) {
                notifDrop.classList.add('hidden');
            }
        });
    }
    
    // Requests form (view-tools) is handled in intranet-money.js.

    // Ethics Form
    const ethicsForm = document.getElementById('ethicsForm');
    if (ethicsForm) {
        ethicsForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const input = ethicsForm.querySelector('input').value;
            const logBox = document.getElementById('ethicsLog');
            
            const entry = document.createElement('div');
            entry.className = 'doc-item';
            entry.innerHTML = `
                <div class="doc-info">
                    <span class="doc-icon">✅</span>
                    <div class="doc-meta">
                        <span class="doc-title">${input}</span>
                        <span class="doc-date">Logged today at ${new Date().toLocaleTimeString()}</span>
                    </div>
                </div>
            `;
            logBox.prepend(entry);
            ethicsForm.reset();
        });
    }
    
    // ── Signature Modal ──
    const cancelSignBtn = document.getElementById('cancelSign');
    if (cancelSignBtn) {
        cancelSignBtn.addEventListener('click', () => {
            document.getElementById('signModal').classList.add('hidden');
            const sigInput = document.getElementById('sigInput');
            if (sigInput) sigInput.value = '';
        });
    }

    // Signature pad (canvas draw)
    const sigCanvas = document.getElementById('sigCanvas');
    if (sigCanvas) {
        const ctx = sigCanvas.getContext('2d');
        let drawing = false;
        ctx.strokeStyle = '#f0f0f4';
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';

        const getPos = (e) => {
            const rect = sigCanvas.getBoundingClientRect();
            const src = e.touches ? e.touches[0] : e;
            return { x: src.clientX - rect.left, y: src.clientY - rect.top };
        };
        sigCanvas.addEventListener('mousedown', e => { drawing = true; ctx.beginPath(); const p = getPos(e); ctx.moveTo(p.x, p.y); });
        sigCanvas.addEventListener('mousemove', e => { if (!drawing) return; const p = getPos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); });
        sigCanvas.addEventListener('mouseup', () => drawing = false);
        sigCanvas.addEventListener('mouseleave', () => drawing = false);

        const sigClear = document.getElementById('sigClear');
        if (sigClear) sigClear.addEventListener('click', () => ctx.clearRect(0, 0, sigCanvas.width, sigCanvas.height));
    }

    // Typed signature preview
    const sigInput = document.getElementById('sigInput');
    const sigPreview = document.getElementById('sigPreviewText');
    if (sigInput && sigPreview) {
        sigInput.addEventListener('input', () => { sigPreview.textContent = sigInput.value; });
    }

    // Draw / Type tab toggle
    const sigDrawTab = document.getElementById('sigDrawTab');
    const sigTypeTab = document.getElementById('sigTypeTab');
    const sigDrawPanel = document.getElementById('sigDrawPanel');
    const sigTypePanel = document.getElementById('sigTypePanel');
    if (sigDrawTab && sigTypeTab) {
        sigDrawTab.addEventListener('click', () => {
            sigDrawTab.classList.add('active'); sigTypeTab.classList.remove('active');
            sigDrawPanel.style.display = ''; sigTypePanel.style.display = 'none';
        });
        sigTypeTab.addEventListener('click', () => {
            sigTypeTab.classList.add('active'); sigDrawTab.classList.remove('active');
            sigTypePanel.style.display = ''; sigDrawPanel.style.display = 'none';
        });
    }

    // Signing and chat are handled in initSignatureCanvas() and intranet-live.js.
}

function loadLeadershipView() {
    const statsContainer = document.getElementById('leadKpiStats');
    if (statsContainer) {
        // Sample numbers removed: they read as real team data.
        statsContainer.innerHTML = '';
    }

    const todoList = document.getElementById('leadershipTodoList');
    if (todoList) {
        todoList.innerHTML = `
            <li class="action-item">
                <div class="ai-text">
                    <strong>Your real tasks are in Tasks</strong>
                    <span>This list used to hold sample items. Nothing here is live.</span>
                </div>
            </li>
        `;
    }

    const sopList = document.getElementById('leadershipSopList');
    if (sopList) {
        sopList.innerHTML = `
            <p class="text-muted mb-4 pt-2" style="font-size:13px;line-height:1.5;">Simple guides for how we work. Everything here is a draft until Trev confirms it.</p>
            <div class="doc-list">
                <div class="doc-item">
                    <div class="doc-info">
                        <span class="doc-icon">📋</span>
                        <div class="doc-meta">
                            <span class="doc-title">How a role works at GTB (draft)</span>
                            <span class="doc-date">Open it in Documents</span>
                        </div>
                    </div>
                    <div class="doc-actions">
                        <button class="btn btn-ghost btn-sm" onclick="openDocViewer('gtb-role-sop')">View</button>
                    </div>
                </div>
            </div>
        `;
    }
}

// ════════════════════════════════════
// ARCHITECT COMMAND CENTER
// ════════════════════════════════════
function loadCommandCenter() {
    // The request queue, team snapshot and counts are live (intranet-live.js). Offers below are still sample data.
    // Offers & Partnerships
    const offers = document.getElementById('offersList');
    if (offers) {
        offers.insertAdjacentHTML('beforebegin', '<p class="sample-note">Sample offers: not connected to real data yet.</p>');
        const mockOffers = [
            { company: 'Nairobi Fashion Week 2026', detail: 'Official media & content team. 3-day shoot.', val: '$2,400' },
            { company: 'Gym Nation Kenya', detail: 'Wellness content sponsorship with The Specialist.', val: '$800/mo' },
            { company: 'WeBrief Agency', detail: 'Ghost-writing retainer for The Polymath. 8 articles/mo.', val: '$1,200/mo' },
        ];
        offers.innerHTML = mockOffers.map(o => `
            <div class="doc-item">
                <div class="doc-info">
                    <span class="doc-icon">🤝</span>
                    <div class="doc-meta">
                        <span class="doc-title">${o.company}</span>
                        <span class="doc-date">${o.detail}</span>
                    </div>
                </div>
                <div class="doc-actions" style="gap:8px;">
                    <span style="font-family:'DM Mono',monospace;font-size:11px;color:var(--accent);">${o.val}</span>
                    <button class="btn btn-sm" style="border-color:var(--green);color:var(--green);background:rgba(34,212,122,0.07);"
                        onclick="this.textContent='Accepted';this.disabled=true;this.style.opacity='0.5'">✓ Accept</button>
                    <button class="btn btn-sm" style="border-color:var(--red);color:var(--red);background:rgba(255,92,92,0.07);"
                        onclick="this.closest('.doc-item').style.opacity='0.4';this.disabled=true">✕ Decline</button>
                </div>
            </div>`).join('');
    }
}

// ════════════════════════════════════
// ROLES MARKETPLACE
// ════════════════════════════════════
const MARKETPLACE_ROLES = [
    {
        id: 'm1', icon: '📲', category: 'content',
        title: 'Social Media Manager',
        desc: 'Own all GTB social channels. Plan, schedule, and publish content across Instagram, TikTok, and YouTube. Drive engagement and follower growth.',
        kpis: ['Post 5× per week per platform', 'Grow followers by 10% per quarter', 'Report weekly engagement metrics'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm2', icon: '🤝', category: 'sales',
        title: 'Brand Partnerships Lead',
        desc: 'Prospect and close brand sponsorship deals for the collective. Manage relationships with sponsors and negotiate campaign terms.',
        kpis: ['Close 2+ deals per month', 'Maintain sponsor CRM', 'Deliver post-campaign ROI reports'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm3', icon: '📝', category: 'content',
        title: 'Content Strategist',
        desc: 'Build and maintain a content calendar for all GTB verticals. Ideate viral concepts aligned with each dimension\'s niche.',
        kpis: ['Monthly content calendar', '1 viral concept pitch per week', 'Cross-dimension content synergy'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm4', icon: '🎨', category: 'creative',
        title: 'Graphic Designer',
        desc: 'Design all visual assets — social graphics, merchandise layouts, presentations, and brand identity materials for GTB Collective.',
        kpis: ['Deliver assets within 48hrs', 'Maintain brand style guide', 'Design 20+ assets per month'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm5', icon: '📊', category: 'ops',
        title: 'Operations Coordinator',
        desc: 'Track project timelines, member deliverables, and internal communications. Ensure every dimension hits its weekly targets.',
        kpis: ['Weekly progress reports', 'On-time project delivery rate >90%', 'Manage tool stack & subscriptions'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm6', icon: '🎥', category: 'content',
        title: 'Video Editor',
        desc: 'Edit all GTB YouTube videos, reels, and TikToks. Maintain consistent visual language; color grade, cut, and export at broadcast quality.',
        kpis: ['Deliver edits within 72hrs of raw footage', 'Edit 12+ videos per month', 'Archive project files'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm7', icon: '💼', category: 'sales',
        title: 'Merch Sales Manager',
        desc: 'Drive sales for gladtobe.co.ke — manage campaigns, flash sales, and promotions. Coordinate with the store and logistics.',
        kpis: ['Hit monthly GMV target', 'Run 2+ promotions per month', 'Reduce cart abandonment rate'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm8', icon: '🌐', category: 'tech',
        title: 'SEO & Growth Hacker',
        desc: 'Optimize all GTB digital properties for search and organic growth. Run A/B tests and own the analytics stack.',
        kpis: ['Improve organic traffic 15% per quarter', 'Monthly SEO audit', 'Own Google Analytics dashboards'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm9', icon: '💡', category: 'creative',
        title: 'Creative Director (Freelance)',
        desc: 'Drive overarching creative vision for campaigns, events, and drops. Collaborate with The Visionary and The Artist on GTB brand directions.',
        kpis: ['Deliver 1 campaign brief per month', 'Attend weekly creative syncs', 'Maintain moodboard & direction doc'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm10', icon: '🤖', category: 'tech',
        title: 'AI Tools Integrator',
        desc: 'Research and implement AI automations across GTB workflows — content, analytics, and customer engagement. Work under The Architect.',
        kpis: ['Integrate 1 new tool per month', 'Document all automation flows', 'Reduce manual work by 20%'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm11', icon: '📣', category: 'sales',
        title: 'Affiliate & Influencer Manager',
        desc: 'Recruit and manage affiliate partners and micro-influencers who promote GTB merch and content. Track conversions and commissions.',
        kpis: ['Onboard 5+ affiliates per month', 'Track clicks & conversions', 'Payout affiliates on time'],
        revenue: 'To be agreed', status: 'available'
    },
    {
        id: 'm12', icon: '📋', category: 'ops',
        title: 'Finance & Invoicing Officer',
        desc: 'Manage invoices, expense tracking, and profit distribution records. Prepare monthly financial summaries for The Architect review.',
        kpis: ['Submit expense report by 5th of month', 'Zero overdue invoices', 'Maintain finance spreadsheet'],
        revenue: 'To be agreed', status: 'available'
    }
];

let activeApplyId = null;

function loadMarketplace() {
    renderMarketplace('all');

    // Filter tabs
    document.querySelectorAll('.mkt-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.mkt-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            renderMarketplace(tab.dataset.filter);
        });
    });

    // Apply Modal events
    document.getElementById('cancelApply').addEventListener('click', () => {
        document.getElementById('applyModal').classList.add('hidden');
    });

    document.getElementById('confirmApply').addEventListener('click', async () => {
        const reason = document.getElementById('applyReason').value.trim();
        const hours = document.getElementById('applyHours').value.trim();
        if (!reason || !hours) {
            alert('Please fill in all fields before submitting.');
            return;
        }

        const btn = document.getElementById('confirmApply');
        const origText = btn.textContent;
        btn.textContent = 'Submitting...';
        btn.disabled = true;

        const role = MARKETPLACE_ROLES.find(r => r.id === activeApplyId);
        
        try {
            const { error } = await sb.from('role_applications').insert([
                {
                    member_id: currentMember ? currentMember.email : 'Unknown',
                    role_id: activeApplyId,
                    role_title: role ? role.title : 'Unknown Role',
                    reason: reason,
                    hours: parseInt(hours),
                    status: 'pending'
                }
            ]);

            if (error) throw error;

            document.getElementById('applyModal').classList.add('hidden');
            document.getElementById('applyReason').value = '';
            document.getElementById('applyHours').value = '';
            const t = document.getElementById('toast');
            if (t) {
                t.textContent = `✓ Application for "${role ? role.title : 'Role'}" submitted! The Architect will review.`;
                t.classList.add('show');
                setTimeout(() => t.classList.remove('show'), 4000);
            }
        } catch (err) {
            console.error('Submit error:', err);
            alert('Failed to submit application: ' + err.message);
        } finally {
            btn.textContent = origText;
            btn.disabled = false;
        }
    });
}

function renderMarketplace(filter) {
    const grid = document.getElementById('mktGrid');
    if (!grid) return;

    const filtered = filter === 'all' ? MARKETPLACE_ROLES : MARKETPLACE_ROLES.filter(r => r.category === filter);
    const available = filtered.filter(r => r.status === 'available').length;

    const countEl = document.getElementById('mktAvailCount');
    const badgeEl = document.getElementById('mktBadge');
    const totalAvail = MARKETPLACE_ROLES.filter(r => r.status === 'available').length;
    if (countEl) countEl.textContent = filter === 'all' ? totalAvail : available;
    if (badgeEl) badgeEl.textContent = totalAvail;

    grid.innerHTML = `<p class="sample-note" style="grid-column:1/-1;">These roles are ideas, not filled positions. Pay and duties are agreed with each person before they start.</p>` + filtered.map(r => `
        <div class="mkt-card ${r.status === 'taken' ? 'taken' : ''}">
            <div class="mkt-card-top">
                <span class="mkt-icon">${r.icon}</span>
                <span class="mkt-category ${r.category}">${r.category}</span>
            </div>
            <div>
                <div class="mkt-role-title">${r.title}</div>
                <div class="mkt-role-desc">${r.desc}</div>
                <div class="mkt-kpis">
                    ${r.kpis.map(k => `<div class="mkt-kpi-row">${k}</div>`).join('')}
                </div>
            </div>
            <div class="mkt-card-footer">
                <div class="mkt-revenue">
                    <span class="rev-label">Pay</span>
                    <span class="rev-val">${r.revenue}</span>
                </div>
                ${r.status === 'available'
                    ? `<button class="btn btn-primary btn-sm" onclick="openApplyModal('${r.id}', '${r.title}')">Apply Now →</button>`
                    : `<span class="mkt-status-taken">Filled</span>`}
            </div>
        </div>
    `).join('');
}

window.openApplyModal = function(id, title) {
    activeApplyId = id;
    document.getElementById('applyModalRoleName').textContent = title;
    document.getElementById('applyModal').classList.remove('hidden');
    document.getElementById('applyReason').focus();
};

// Treasury, Shares & Equity: see intranet-money.js
// ════════════════════════════════════
// ROLE WORKSPACE PANEL
// ════════════════════════════════════
// Sample tasks and files were removed: they read as real work. Live tasks are in Tasks.
const ROLE_WORKSPACE_DATA = {
    architect: { tasks: [], files: [] }
};

const GLOBAL_REMINDERS = [
    { text: 'Documents here are drafts until Trev confirms them. Nothing needs signing yet.', type: 'info', icon: '📝' },
    { text: 'Your live tasks are in Tasks.', type: 'info', icon: '✅' },
];

function loadWorkspace() {
    const role = currentMember ? currentMember.role : null;
    const data = ROLE_WORKSPACE_DATA[role] || ROLE_WORKSPACE_DATA['architect'];
    const labelEl = document.getElementById('workspaceRoleLabel');
    if (labelEl && currentMember) {
        labelEl.textContent = `${currentMember.title.toUpperCase()} — ${currentMember.role.toUpperCase()} DIMENSION`;
    }

    // Tasks
    const taskList = document.getElementById('wsTaskList');
    if (taskList && data.tasks) {
        taskList.innerHTML = data.tasks.length ? '' : '<li class="ws-task"><div class="task-meta"><span>Nothing here yet. Your live tasks are in Tasks.</span></div></li>';
        taskList.innerHTML += data.tasks.map((t, i) => `
            <li class="ws-task" id="wst-${i}">
                <input type="checkbox" id="wstck-${i}" onchange="toggleWsTask(${i})">
                <div class="task-meta">
                    <span>${t.text}</span>
                    <span class="task-due ${t.urgent ? 'urgent' : ''}">Due: ${t.due}${t.urgent ? ' 🔴' : ''}</span>
                </div>
            </li>
        `).join('');
    }

    window.toggleWsTask = function(i) {
        const li = document.getElementById(`wst-${i}`);
        if (li) li.classList.toggle('done');
    };

    // Pin file button (quick demo)
    document.getElementById('addTaskBtn').addEventListener('click', () => {
        const name = prompt('Enter new task:');
        if (!name) return;
        const li = document.createElement('li');
        li.className = 'ws-task';
        li.innerHTML = `<input type="checkbox"><div class="task-meta"><span>${name}</span><span class="task-due">Due: TBD</span></div>`;
        taskList.prepend(li);
    });

    // Files
    const fileList = document.getElementById('wsFileList');
    if (fileList && data.files) {
        fileList.innerHTML = data.files.map(f => `
            <div class="ws-file-item">
                <span class="fi-icon">${f.icon}</span>
                <div class="ws-file-meta">
                    <span class="ws-file-name">${f.name}</span>
                    <span class="ws-file-type">${f.type}</span>
                </div>
                <span style="font-size:12px;color:var(--muted);">Open →</span>
            </div>
        `).join('');
    }

    document.getElementById('addFileBtn').addEventListener('click', () => {
        const name = prompt('Pin file name:');
        if (!name) return;
        const div = document.createElement('div');
        div.className = 'ws-file-item';
        div.innerHTML = `<span class="fi-icon">📎</span><div class="ws-file-meta"><span class="ws-file-name">${name}</span><span class="ws-file-type">Pinned</span></div>`;
        fileList.prepend(div);
    });

    // Reminders
    const remList = document.getElementById('wsReminderList');
    if (remList) {
        remList.innerHTML = GLOBAL_REMINDERS.map(r => `
            <div class="ws-reminder ${r.type}">
                <span class="rem-icon">${r.icon}</span>
                <span>${r.text}</span>
            </div>
        `).join('');
    }
}

// ════════════════════════════════════
// GTB ASSISTANT (8-HOUR REMINDER)
// ════════════════════════════════════
function initAssistant() {
    const INTERVAL_MS = 8 * 60 * 60 * 1000; // 8 hours
    const LS_KEY = 'gtb_assistant_last_shown';
    const overlay = document.getElementById('gtbAssistant');
    const fab = document.getElementById('assistantFab');
    const fabNotif = document.getElementById('fabNotif');

    function getUrgentTasks() {
        const role = currentMember ? currentMember.role : 'architect';
        const data = ROLE_WORKSPACE_DATA[role] || ROLE_WORKSPACE_DATA['architect'];
        const urgent = (data.tasks || []).filter(t => t.urgent);
        return urgent;
    }

    function buildAssistantContent() {
        const hour = new Date().getHours();
        let greeting;
        if (hour < 12) greeting = 'Good morning';
        else if (hour < 17) greeting = 'Good afternoon';
        else greeting = 'Good evening';

        const name = currentMember ? currentMember.title : 'Member';
        const greetEl = document.getElementById('assistantGreeting');
        const timeEl = document.getElementById('assistantTime');
        if (greetEl) greetEl.textContent = `${greeting}, ${name}. Here are your open action items that require attention right now:`;
        if (timeEl) timeEl.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute:'2-digit' });

        const urgentTasks = getUrgentTasks();
        const allReminders = [
            ...urgentTasks.map(t => ({ icon: '🔴', text: t.text, sub: `Due: ${t.due}`, level: 'critical' })),
            { icon: '💳', text: 'Monthly contribution', sub: 'Amount and due day are in Treasury', level: 'normal' },
        ];

        const tasksEl = document.getElementById('assistantTasks');
        if (tasksEl) {
            tasksEl.innerHTML = allReminders.map(r => `
                <div class="assist-task ${r.level}">
                    <span class="at-icon">${r.icon}</span>
                    <div class="at-body">
                        <strong>${r.text}</strong>
                        <span>${r.sub}</span>
                    </div>
                </div>
            `).join('');
        }
    }

    function showAssistant() {
        buildAssistantContent();
        overlay.classList.remove('hidden');
        fabNotif.classList.remove('show');
        localStorage.setItem(LS_KEY, Date.now().toString());
    }

    function hideAssistant() {
        overlay.classList.add('hidden');
    }

    function shouldShow() {
        const last = parseInt(localStorage.getItem(LS_KEY) || '0');
        return Date.now() - last >= INTERVAL_MS;
    }

    // Check on load — show after 3s if 8hr elapsed
    setTimeout(() => {
        if (shouldShow()) {
            showAssistant();
        } else {
            // Show FAB notification dot
            fabNotif.classList.add('show');
        }
    }, 3000);

    // Periodic interval check
    setInterval(() => {
        if (shouldShow()) {
            fabNotif.classList.add('show');
            showAssistant();
        }
    }, 60 * 1000); // check every minute

    // FAB click
    fab.addEventListener('click', () => {
        if (overlay.classList.contains('hidden')) {
            showAssistant();
        } else {
            hideAssistant();
        }
    });

    // Close button
    document.getElementById('assistantClose').addEventListener('click', hideAssistant);

    // Dismiss
    document.getElementById('assistantDismiss').addEventListener('click', () => {
        hideAssistant();
        const t = document.getElementById('toast');
        if (t) { t.textContent = '✓ Great! Your next check-in is in 8 hours.'; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 3000); }
    });

    // Snooze 2 hours
    document.getElementById('assistantSnooze').addEventListener('click', () => {
        hideAssistant();
        const snoozeTime = Date.now() - INTERVAL_MS + (2 * 60 * 60 * 1000);
        localStorage.setItem(LS_KEY, snoozeTime.toString());
        const t = document.getElementById('toast');
        if (t) { t.textContent = '⏰ Snoozed 2 hours. I\'ll remind you again soon.'; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 3000); }
    });
}
// ════════════════════════════════════
// DOCUMENT SYSTEM — PDF, SIGNING, VIDEO, AI CHAT
// ════════════════════════════════════

// ── GTB Document Registry ─────────────────────────────────────
// Every document here is a DRAFT. Nothing has been agreed, so nothing can be signed yet.
// When Trev confirms a document: remove its draft flag, set status 'needs-signature',
// and bump DOC_VERSION in intranet-live.js if the wording changed.
const DRAFT_BANNER = '<div class="clause"><strong>Draft, not in use.</strong> Nothing in this document is agreed yet, and it can\'t be signed until Trev confirms it.</div>';
const GTB_DOCS = [
    {
        id: 'gtb-member-agreement',
        title: 'GTB Member Agreement (draft)',
        type: 'Contract',
        category: 'Legal',
        draft: true,
        status: 'draft',
        date: 'Draft',
        icon: '📜',
        content: `
            <h2>GTB Member Agreement (draft)</h2>
            ${DRAFT_BANNER}
            <h3>What it will cover</h3>
            <p>1. What being a member means.<br>2. Monthly contribution: amount and due day (see Treasury).<br>3. Roles and what each member does.<br>4. Investments: how members agree to them.<br>5. Keeping internal information private.<br>6. Leaving GTB.</p>
            <p>Each point will be written and agreed together before anyone signs.</p>
        `
    },
    {
        id: 'gtb-nda',
        title: 'Non-Disclosure Agreement (draft)',
        type: 'NDA',
        category: 'Legal',
        draft: true,
        status: 'draft',
        date: 'Draft',
        icon: '🔒',
        content: `
            <h2>Non-Disclosure Agreement (draft)</h2>
            ${DRAFT_BANNER}
            <h3>What it will cover</h3>
            <p>1. What counts as private: money, plans, member details, unreleased work.<br>2. Not sharing it outside GTB without permission.<br>3. How long this lasts: to be agreed.</p>
        `
    },
    {
        id: 'gtb-investment-consent',
        title: 'Investment Consent Form (draft)',
        type: 'Investment',
        category: 'Finance',
        draft: true,
        status: 'draft',
        date: 'Draft',
        icon: '📈',
        content: `
            <h2>Investment Consent Form (draft)</h2>
            ${DRAFT_BANNER}
            <h3>What it will cover</h3>
            <p>1. What the investment is.<br>2. How much each member puts in.<br>3. How long the money is held.<br>4. How returns are shared.<br>5. The risks.</p>
            <p>No investment has been chosen, and no amounts are agreed.</p>
        `
    },
    {
        id: 'gtb-role-sop',
        title: 'How a role works at GTB (draft)',
        type: 'SOP',
        category: 'Operations',
        draft: true,
        status: 'draft',
        date: 'Draft',
        icon: '📋',
        content: `
            <h2>How a role works at GTB (draft)</h2>
            ${DRAFT_BANNER}
            <h3>Steps</h3>
            <p>1. <strong>Founder:</strong> writes the role in one line: what it is for.<br>
            2. <strong>Founder and member:</strong> agree the duties, hours and pay in writing.<br>
            3. <strong>Member:</strong> picks up tasks in Tasks and marks them done.<br>
            4. <strong>Member:</strong> posts a short update in Messages once a week.<br>
            5. <strong>Founder:</strong> checks in once a month and adjusts the role if needed.</p>
            <h3>Done looks like</h3>
            <p>Each member knows their role in one line, their tasks are in Tasks, and anything they agreed is written down.</p>
        `
    },
];


// ── Document List UI ──────────────────────────────────────────
function loadDocumentSystem() {
    renderDocList();
    initDocTabs();
    initSignatureCanvas();
    initVideoSystem();
    initAIDocAssistant();

    // Generate PDF button (generates the active/first doc)
    const genPdfBtn = document.getElementById('genPdfBtn');
    if (genPdfBtn) {
        genPdfBtn.addEventListener('click', () => generateGTBPdf(GTB_DOCS[0]));
    }
}

function renderDocList() {
    const list = document.getElementById('docList');
    if (!list) return;
    list.innerHTML = GTB_DOCS.map(doc => {
        const isSigned = doc.status === 'signed';
        const isDraft = Boolean(doc.draft);
        return `
        <div class="doc-item">
            <div class="doc-info">
                <span style="font-size:22px;">${doc.icon}</span>
                <div class="doc-meta">
                    <span class="doc-title">${doc.title}</span>
                    <span class="doc-date">${doc.category} &bull; ${doc.date}</span>
                </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
                ${isDraft
                    ? `<span class="tx-status">Draft, not for signing</span>`
                    : isSigned
                        ? `<span class="tx-status confirmed">✓ Signed</span>`
                        : `<span class="tx-status pending">⚠ Needs Signature</span>`}
                <button class="btn btn-ghost btn-sm" onclick="openDocViewer('${doc.id}')">View</button>
                <button class="btn btn-ghost btn-sm" onclick="generateGTBPdf('${doc.id}')">⬇️ PDF</button>
            </div>
        </div>`;
    }).join('');
}

window.openDocViewer = function(docId) {
    const doc = GTB_DOCS.find(d => d.id === docId);
    if (!doc) return;
    window.activeDocId = docId;
    sigStrokes = [];
    if (window.gtbLiveDocOpened) window.gtbLiveDocOpened(doc);
    document.getElementById('signModalTitle').textContent = doc.title;
    document.getElementById('docPreviewArea').innerHTML = doc.content;
    document.getElementById('signModal').classList.remove('hidden');

    // Clear canvas for fresh signing
    const canvas = document.getElementById('sigCanvas');
    if (canvas) {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const hint = canvas.parentElement.querySelector('.sig-canvas-hint');
        if (hint) hint.style.opacity = '1';
    }

    // Wire PDF download inside modal
    const dlBtn = document.getElementById('downloadPdfBtn');
    if (dlBtn) {
        dlBtn.onclick = () => generateGTBPdf(docId);
    }
};

// ── PDF Generation ────────────────────────────────────────────
window.generateGTBPdf = function(docOrId) {
    const doc = typeof docOrId === 'string'
        ? GTB_DOCS.find(d => d.id === docOrId)
        : docOrId;
    if (!doc) return;

    const { jsPDF } = window.jspdf || {};
    if (!jsPDF) { alert('PDF library not loaded. Check your internet connection.'); return; }

    const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

    // Header
    pdf.setFillColor(6, 6, 9);
    pdf.rect(0, 0, 210, 40, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFontSize(20);
    pdf.setFont('helvetica', 'bold');
    pdf.text('GTB COLLECTIVE', 20, 20);
    pdf.setFontSize(11);
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(160, 160, 180);
    pdf.text(`${doc.type} — ${doc.category}`, 20, 30);

    // Document title block
    pdf.setTextColor(30, 30, 30);
    pdf.setFontSize(16);
    pdf.setFont('helvetica', 'bold');
    pdf.text(doc.title, 20, 58);

    pdf.setFontSize(10);
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(100, 100, 120);
    pdf.text(`Document ID: ${doc.id}  |  Date: ${doc.date}  |  Status: ${doc.status.toUpperCase()}`, 20, 68);

    // Strip HTML for PDF content
    const parser = new DOMParser();
    const parsed = parser.parseFromString(doc.content, 'text/html');
    const plainText = parsed.body.innerText || parsed.body.textContent || '';
    const lines = pdf.splitTextToSize(plainText.trim(), 170);

    pdf.setTextColor(40, 40, 50);
    pdf.setFontSize(11);
    pdf.setFont('helvetica', 'normal');
    let y = 82;
    lines.forEach(line => {
        if (y > 265) { pdf.addPage(); y = 20; }
        pdf.text(line, 20, y);
        y += 6;
    });

    // Signature block
    y = Math.max(y + 16, 220);
    pdf.setDrawColor(200, 200, 220);
    pdf.line(20, y, 100, y);
    pdf.line(120, y, 190, y);
    pdf.setFontSize(9);
    pdf.setTextColor(120, 120, 140);
    pdf.text('Member Signature', 20, y + 6);
    pdf.text('Date', 120, y + 6);

    // Footer
    pdf.setFillColor(6, 6, 9);
    pdf.rect(0, 285, 210, 12, 'F');
    pdf.setTextColor(100, 100, 120);
    pdf.setFontSize(8);
    pdf.text(`Generated by GTB Intranet  |  ${new Date().toLocaleDateString('en-KE', { dateStyle: 'long' })}  |  CONFIDENTIAL`, 20, 292);

    pdf.save(`GTB_${doc.id}_${new Date().toISOString().split('T')[0]}.pdf`);
    showToast(`✓ PDF for "${doc.title}" downloaded.`);
};

// ── Signature Canvas ──────────────────────────────────────────
let sigStrokes = [];
let isDrawing = false;

function initSignatureCanvas() {
    const canvas = document.getElementById('sigCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.strokeStyle = '#7c6fff';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    function getPos(e) {
        const rect = canvas.getBoundingClientRect();
        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;
        const clientX = e.touches ? e.touches[0].clientX : e.clientX;
        const clientY = e.touches ? e.touches[0].clientY : e.clientY;
        return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY };
    }

    function startDraw(e) {
        e.preventDefault();
        isDrawing = true;
        const pos = getPos(e);
        ctx.beginPath();
        ctx.moveTo(pos.x, pos.y);
        sigStrokes.push([pos]);
        const hint = canvas.parentElement.querySelector('.sig-canvas-hint');
        if (hint) hint.style.opacity = '0';
    }
    function draw(e) {
        if (!isDrawing) return;
        e.preventDefault();
        const pos = getPos(e);
        ctx.lineTo(pos.x, pos.y);
        ctx.stroke();
        sigStrokes[sigStrokes.length - 1].push(pos);
    }
    function endDraw() { isDrawing = false; }

    canvas.addEventListener('mousedown', startDraw);
    canvas.addEventListener('mousemove', draw);
    canvas.addEventListener('mouseup', endDraw);
    canvas.addEventListener('touchstart', startDraw, { passive: false });
    canvas.addEventListener('touchmove', draw, { passive: false });
    canvas.addEventListener('touchend', endDraw);

    // Clear button
    document.getElementById('sigClear')?.addEventListener('click', () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        sigStrokes = [];
        const hint = canvas.parentElement.querySelector('.sig-canvas-hint');
        if (hint) hint.style.opacity = '1';
    });

    // Undo last stroke
    document.getElementById('sigUndo')?.addEventListener('click', () => {
        sigStrokes.pop();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.beginPath();
        sigStrokes.forEach(stroke => {
            stroke.forEach((pt, i) => {
                if (i === 0) { ctx.beginPath(); ctx.moveTo(pt.x, pt.y); }
                else { ctx.lineTo(pt.x, pt.y); ctx.stroke(); }
            });
        });
        if (sigStrokes.length === 0) {
            const hint = canvas.parentElement.querySelector('.sig-canvas-hint');
            if (hint) hint.style.opacity = '1';
        }
    });

    // Draw / Type toggle
    document.getElementById('sigDrawTab')?.addEventListener('click', () => {
        document.getElementById('sigDrawPanel').style.display = '';
        document.getElementById('sigTypePanel').style.display = 'none';
        document.getElementById('sigDrawTab').classList.add('active');
        document.getElementById('sigTypeTab').classList.remove('active');
    });
    document.getElementById('sigTypeTab')?.addEventListener('click', () => {
        document.getElementById('sigDrawPanel').style.display = 'none';
        document.getElementById('sigTypePanel').style.display = '';
        document.getElementById('sigTypeTab').classList.add('active');
        document.getElementById('sigDrawTab').classList.remove('active');
    });

    // Live type preview
    document.getElementById('sigInput')?.addEventListener('input', (e) => {
        const preview = document.getElementById('sigPreviewText');
        if (preview) preview.textContent = e.target.value;
    });

    // Confirm signing: saved to the database by intranet-live.js (one signature per member per document)
    document.getElementById('confirmSign')?.addEventListener('click', async (e) => {
        const hasDrawnSig = sigStrokes.length > 0;
        const typedSig = document.getElementById('sigInput')?.value?.trim();
        const typedMode = document.getElementById('sigTypePanel')?.style.display !== 'none';
        if (typedMode ? !typedSig : !hasDrawnSig) {
            showToast(typedMode ? '⚠ Type your full name to sign.' : '⚠ Draw your signature to sign.');
            return;
        }
        const doc = GTB_DOCS.find(d => d.id === window.activeDocId);
        if (!doc || !window.gtbLiveSign) return;
        const btn = e.currentTarget;
        btn.disabled = true;
        const ok = await window.gtbLiveSign(doc, typedMode
            ? { method: 'typed', name: typedSig }
            : { method: 'drawn', name: typedSig || currentMember?.title || '', image: canvas.toDataURL('image/png') });
        btn.disabled = false;
        if (ok) {
            sigStrokes = [];
            document.getElementById('signModal').classList.add('hidden');
        }
    });
}

// ── Doc Tab Switcher ──────────────────────────────────────────
function initDocTabs() {
    document.querySelectorAll('[data-tab]').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = btn.getAttribute('data-tab');
            document.querySelectorAll('.doc-tab').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.doc-tab-content').forEach(c => c.classList.remove('active'));
            btn.classList.add('active');
            document.getElementById(target)?.classList.add('active');
        });
    });
}

// ── Video System ──────────────────────────────────────────────
const VIDEO_FEED_MOCK = [
];

function initVideoSystem() {
    renderVideoFeed(VIDEO_FEED_MOCK);

    document.getElementById('pickVideoBtn')?.addEventListener('click', () => {
        document.getElementById('videoFileInput')?.click();
    });

    document.getElementById('videoFileInput')?.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const url = URL.createObjectURL(file);
        const preview = document.getElementById('videoPreview');
        preview.src = url;
        document.getElementById('videoDropZone').style.display = 'none';
        document.getElementById('videoPreviewWrap').style.display = '';
    });

    document.getElementById('cancelVideoBtn')?.addEventListener('click', () => {
        document.getElementById('videoDropZone').style.display = '';
        document.getElementById('videoPreviewWrap').style.display = 'none';
        document.getElementById('videoFileInput').value = '';
    });

    document.getElementById('shareVideoBtn')?.addEventListener('click', () => {
        const title = document.getElementById('videoTitle')?.value || 'Untitled Update';
        const desc = document.getElementById('videoDesc')?.value || '';
        const cat = document.getElementById('videoCat')?.value || 'Progress Update';
        const member = currentMember ? currentMember.title : 'A Member';

        const newVideo = {
            id: Date.now(), title, member, category: cat,
            date: new Date().toLocaleDateString('en-KE', { month: 'short', day: 'numeric', year: 'numeric' }),
            desc, reactions: { '👍': 0 },
            blobUrl: document.getElementById('videoPreview')?.src || ''
        };

        VIDEO_FEED_MOCK.unshift(newVideo);
        renderVideoFeed(VIDEO_FEED_MOCK);

        document.getElementById('videoDropZone').style.display = '';
        document.getElementById('videoPreviewWrap').style.display = 'none';
        document.getElementById('videoFileInput').value = '';
        document.getElementById('videoTitle').value = '';
        document.getElementById('videoDesc').value = '';
        showToast(`🚀 Your video "${title}" has been shared with the team!`);
    });

    // Category filter
    document.getElementById('videoFilter')?.addEventListener('change', (e) => {
        const val = e.target.value;
        const filtered = val === 'all' ? VIDEO_FEED_MOCK : VIDEO_FEED_MOCK.filter(v => v.category === val);
        renderVideoFeed(filtered);
    });

    // Drag & drop
    const dropZone = document.getElementById('videoDropZone');
    dropZone?.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('dragging'); });
    dropZone?.addEventListener('dragleave', () => dropZone.classList.remove('dragging'));
    dropZone?.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('dragging');
        const file = e.dataTransfer.files[0];
        if (!file || !file.type.startsWith('video/')) return;
        const url = URL.createObjectURL(file);
        document.getElementById('videoPreview').src = url;
        dropZone.style.display = 'none';
        document.getElementById('videoPreviewWrap').style.display = '';
    });
}

function renderVideoFeed(videos) {
    const feed = document.getElementById('videoFeed');
    if (!feed) return;
    if (videos.length === 0) { feed.innerHTML = `<div class="empty-state mono" style="grid-column:1/-1;">No videos found for this category.</div>`; return; }
    feed.innerHTML = videos.map(v => `
        <div class="video-card">
            <div class="video-thumb" id="vthumb-${v.id}">
                ${v.blobUrl
                    ? `<video src="${v.blobUrl}" preload="metadata"></video>`
                    : `<span style="font-size:48px;opacity:0.3;">🎬</span>`}
                <div class="video-play-overlay">▶️</div>
            </div>
            <div class="video-card-body">
                <span class="video-cat-tag">${v.category}</span>
                <div class="video-card-title" style="margin-top:8px;">${v.title}</div>
                <div class="video-card-meta"><span>${v.member}</span><span>${v.date}</span></div>
                <div class="video-card-desc">${v.desc}</div>
            </div>
            <div class="video-review-bar">
                ${Object.entries(v.reactions).map(([emoji, count]) =>
                    `<button class="video-reaction" onclick="reactToVideo(${v.id},'${emoji}')">${emoji} ${count}</button>`
                ).join('')}
                <input class="video-comment-input" placeholder="Leave a comment..." onkeydown="if(event.key==='Enter'){showToast('💬 Comment posted!');this.value='';}">
            </div>
        </div>
    `).join('');
}

window.reactToVideo = function(id, emoji) {
    const v = VIDEO_FEED_MOCK.find(v => v.id === id);
    if (v) { v.reactions[emoji] = (v.reactions[emoji] || 0) + 1; renderVideoFeed(VIDEO_FEED_MOCK); }
};

// ── AI Document Assistant ─────────────────────────────────────
const AI_KNOWLEDGE_BASE = {
    'sign': () => `Nothing needs signing right now. Every document here is a draft until Trev confirms it.`,
    'contribution': () => `The monthly contribution amount and due day are shown in Treasury. Ask Trev if you're unsure how to pay.`,
    'exit': () => `How leaving GTB works hasn't been agreed yet. It will be in the Member Agreement once it's confirmed.`,
    'investment': () => `No investment rules are agreed yet. The Investment Consent Form is a draft.`,
    'nda': () => `The NDA is a draft. Nobody has signed it yet.`,
    'role': () => `Roles are agreed one by one with Trev. See "How a role works at GTB (draft)" in Documents.`,
    'summary': () => `**Documents:**\n${GTB_DOCS.map(d => `• ${d.icon} ${d.title}: ${d.draft ? 'draft, not for signing' : d.status === 'signed' ? 'signed' : 'needs your signature'}`).join('\n')}`,
    'default': (q) => `I understand you're asking about: "${q}". The documents here are drafts, so nothing in them is agreed yet. Ask Trev directly.`,
};

function getAIResponse(question, role) {
    const q = question.toLowerCase();
    if (q.includes('sign') || q.includes('signature') || q.includes('need to sign')) return AI_KNOWLEDGE_BASE['sign'](role);
    if (q.includes('contribution') || q.includes('3000') || q.includes('payment') || q.includes('mpesa')) return AI_KNOWLEDGE_BASE['contribution']();
    if (q.includes('exit') || q.includes('leave') || q.includes('quit')) return AI_KNOWLEDGE_BASE['exit']();
    if (q.includes('invest')) return AI_KNOWLEDGE_BASE['investment']();
    if (q.includes('nda') || q.includes('confiden')) return AI_KNOWLEDGE_BASE['nda']();
    if (q.includes('role') || q.includes('sop') || q.includes('kpi') || q.includes('summary of my role')) return AI_KNOWLEDGE_BASE['role'](role);
    if (q.includes('summary') || q.includes('status') || q.includes('overview')) return AI_KNOWLEDGE_BASE['summary'](role);
    return AI_KNOWLEDGE_BASE['default'](question);
}

function initAIDocAssistant() {
    const input = document.getElementById('aiChatInput');
    const sendBtn = document.getElementById('aiChatSend');
    const messagesEl = document.getElementById('aiChatMessages');

    function sendMessage(text) {
        if (!text.trim()) return;
        appendAIMsg(text, 'user');
        input && (input.value = '');

        // Show typing indicator
        const typingId = 'typing-' + Date.now();
        appendAIMsg('...', 'ai', typingId);

        setTimeout(() => {
            const role = currentMember ? currentMember.title : 'Member';
            const response = getAIResponse(text, role);
            // Remove typing
            document.getElementById(typingId)?.remove();
            appendAIMsg(response, 'ai');
        }, 900 + Math.random() * 600);
    }

    function appendAIMsg(text, sender, id) {
        if (!messagesEl) return;
        const div = document.createElement('div');
        div.className = `ai-msg ${sender}`;
        if (id) div.id = id;
        div.innerHTML = `
            <span class="ai-avatar">${sender === 'ai' ? '🤖' : '👤'}</span>
            <div class="ai-bubble">${text.replace(/\n/g, '<br>').replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').replace(/•/g, '&bull;')}</div>
        `;
        messagesEl.appendChild(div);
        messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    sendBtn?.addEventListener('click', () => sendMessage(input?.value || ''));
    input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendMessage(input.value); });

    // Quick prompts
    document.querySelectorAll('.ai-prompt-btn').forEach(btn => {
        btn.addEventListener('click', () => sendMessage(btn.getAttribute('data-q')));
    });
}

// ════════════════════════════════════
// DOCUMENT TEMPLATES LIBRARY
// ════════════════════════════════════

const TEMPLATES = [
    { id: 't1', title: 'Non-Disclosure Agreement', category: 'universal', role: 'all', icon: '🔒', desc: 'Standard 3-year mutual NDA for external partners and contractors.' },
    { id: 't2', title: 'Contractor Service Agreement', category: 'legal', role: 'all', icon: '📝', desc: 'Baseline legal contract for hiring freelancers or external agencies.' },
    { id: 't3', title: 'Monthly Expense Claim Form', category: 'finance', role: 'all', icon: '💵', desc: 'Template for submitting out-of-pocket expenses to the treasury.' },
    { id: 't4', title: 'Weekly KPI Report Tracker', category: 'operations', role: 'all', icon: '📊', desc: 'Standard spreadsheet template for Friday KPI submissions.' },
    
    // Role-specific templates
    { id: 't5', title: 'Technical Architecture Brief', category: 'operations', role: 'architect', icon: '🏗️', desc: 'Template for proposing new system integrations or IT infrastructure.' },
    { id: 't6', title: 'Brand Identity Guidelines', category: 'operations', role: 'visionary', icon: '🎨', desc: 'Master template for GTB visual identity, colors, and typography.' },
    { id: 't7', title: 'Meeting Minutes & Agenda', category: 'operations', role: 'director', icon: '📋', desc: 'Official template for conducting and recording GTB monthly sit-downs.' },
    { id: 't8', title: 'Partnership MoU', category: 'legal', role: 'connector', icon: '🤝', desc: 'Memorandum of Understanding for initial partnership discussions.' },
    { id: 't9', title: 'Media Release Form', category: 'legal', role: 'performer', icon: '📸', desc: 'Consent form for individuals appearing in GTB digital content.' },
    { id: 't10', title: 'Incident Resolution Log', category: 'operations', role: 'fixer', icon: '🔧', desc: 'Form for documenting crisis interventions and technical bug fixes.' },
    { id: 't11', title: 'Data Analytics Dashboard Spec', category: 'operations', role: 'analyst', icon: '📈', desc: 'Requirement documentation template for custom analytics views.' },
    { id: 't12', title: 'Specialized Consulting Proposal', category: 'operations', role: 'specialist', icon: '🧠', desc: 'Client-facing proposal format outlining specific domain expertise.' },
];

function loadTemplatesModule() {
    renderTemplates('all');
    document.getElementById('tmplCount').textContent = TEMPLATES.length;
    
    const myRole = currentMember ? currentMember.role : 'member';
    const myCount = TEMPLATES.filter(t => t.role === myRole || t.role === 'all').length;
    document.getElementById('myTmplCount').textContent = myCount;

    document.querySelectorAll('#tmplTabs .doc-tab').forEach(btn => {
        btn.addEventListener('click', (e) => {
            document.querySelectorAll('#tmplTabs .doc-tab').forEach(t => t.classList.remove('active'));
            btn.classList.add('active');
            renderTemplates(btn.getAttribute('data-tmpl-cat'));
        });
    });
}

function renderTemplates(filter) {
    const grid = document.getElementById('tmplGrid');
    if (!grid) return;
    
    const myRole = currentMember ? currentMember.role : 'member';
    
    let filtered = TEMPLATES;
    if (filter === 'myrole') {
        filtered = TEMPLATES.filter(t => t.role === myRole || t.role === 'all');
    } else if (filter !== 'all') {
        filtered = TEMPLATES.filter(t => t.category === filter);
    }

    if (filtered.length === 0) {
        grid.innerHTML = `<div class="empty-state mono" style="grid-column:1/-1;">No templates found for this filter.</div>`;
        return;
    }

    grid.innerHTML = filtered.map(t => `
        <div class="tmpl-card">
            <div style="display:flex;gap:12px;align-items:flex-start;">
                <div class="tmpl-icon">${t.icon}</div>
                <div>
                    <div class="tmpl-title">${t.title}</div>
                    <div style="margin-top:6px;">
                        ${t.role !== 'all' ? `<span class="tmpl-role-tag">Only for ${t.role.toUpperCase()}</span>` : '<span class="tmpl-role-tag" style="background:var(--surface2);border-color:var(--border);color:var(--text);">UNIVERSAL</span>'}
                    </div>
                </div>
            </div>
            <div class="tmpl-desc">${t.desc}</div>
            <div class="tmpl-actions">
                <span class="pill pill-soon">File coming soon</span>
            </div>
        </div>
    `).join('');
}

// ════════════════════════════════════
// GLOBAL UTILS
// ════════════════════════════════════

function showToast(msg) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3500);
}
