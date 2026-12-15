// ── GTB Collective — Supabase + Groq Config ─────────────
const SUPABASE_URL = 'https://tniprxbgdcixrjoilprx.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRuaXByeGJnZGNpeHJqb2lscHJ4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI2MDAyMzUsImV4cCI6MjA4ODE3NjIzNX0.sfnt8YrJe8OdXkTP0waPxwMJ8EhW0nFlPFYclzsgOX8';
// Groq API key is stored in the browser (localStorage) — entered once by admin
function getGroqKey() { return localStorage.getItem('gtb_groq_key') || ''; }
function setGroqKey(key) { localStorage.setItem('gtb_groq_key', key); }

// ── Sign-in ───────────────────────────────────────────
// Accounts live in Supabase Auth (shared with the Glad To Build sign-in). No passwords in this file.
// Who is a GTB member, their role and admin rights live in the `members` table, guarded by RLS
// (see migrations/). The browser only decides what to show; the database decides what is allowed.
let _gtbClient = null;
function gtbClient() {
    // One sign-in for every *.gladtobuild.tech site (see gtb-auth.js).
    if (!_gtbClient && window.supabase) {
        _gtbClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { ...(window.gtbAuth ? window.gtbAuth() : {}) } });
        // Signed out after 30 minutes without use of any Glad To Build site (see gtb-auth.js); working keeps you in.
        if (window.gtbIdleWatch) window.gtbIdleWatch(_gtbClient, { reload: true });
    }
    return _gtbClient;
}

// The signed-in person's member row, or null when signed out / not on the member list.
// First links an unclaimed member row whose email matches the account (set up by an admin).
async function gtbCurrentMember() {
    const sb = gtbClient();
    if (!sb) return null;
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return null;
    await sb.rpc('gtb_claim_member');
    const { data } = await sb.from('members').select('*').eq('user_id', session.user.id).maybeSingle();
    // The intranet is for GTB members only (a row in public.members). Admin rights on other Glad To Build
    // sites (public.platform_admins: super_admin / viewer_admin) no longer open it on their own.
    // GTB oversight is members.is_admin (Trev, the founding member).
    if (!data) return null;
    return {
        id: data.id,
        email: session.user.email,
        role: data.role || data.id,
        title: data.display_name || data.id,
        isAdmin: data.is_admin === true,
        viewOnly: false,
        row: data,
        user: session.user
    };
}

const GTB_NOT_MEMBER = 'The GTB intranet is for GTB members only. Trev adds members once they are onboarded.';

// ── Default Member Data ─────────────────────────────────
const DEFAULT_MEMBERS = {
    polymath: { display_name: 'The Polymath', emoji: '🎙️', tags: 'Artist · Journalist · Producer', bio: 'Narrates the GTB story with rhythmic precision and journalistic integrity.', instagram: '', tiktok: '', youtube: '' },
    performer: { display_name: 'The Performer', emoji: '🎭', tags: 'Actor · Front-End Developer', bio: 'Bridges human charisma with technical logic.', instagram: '', tiktok: '', youtube: '' },
    visionary: { display_name: 'The Visionary', emoji: '🎬', tags: 'Videographer · Visual Tech Dev', bio: 'Cinematic aesthetics meet high-performance code.', instagram: '', tiktok: '', youtube: '' },
    specialist: { display_name: 'The Specialist', emoji: '💊', tags: 'Doctor · Gym Enthusiast', bio: 'Medical accuracy meets elite physical output.', instagram: '', tiktok: '', youtube: '' },
    gastronomist: { display_name: 'The Gastronomist', emoji: '🍽️', tags: 'Chef · Performance Nutrition', bio: 'Culinary arts for high-performance living.', instagram: 'https://www.instagram.com/chef.kenah/', tiktok: 'https://www.tiktok.com/@chef_kenah', youtube: '' },
    architect: { display_name: 'The Architect', emoji: '🏗️', tags: 'Lead Dev · Backend · APIs · Security', bio: 'The GTB foundation. Heavy-duty backend, API bridges, system security.', instagram: '', tiktok: '', youtube: '', github: 'https://github.com/TrevonK-coder', cv: 'https://trevonk-coder.github.io/myCV/' },
    artist: { display_name: 'The Artist', emoji: '🎵', tags: 'Music · Creative Direction', bio: 'The sonic pulse of GTB. Experimental soundscapes and creative purity.', instagram: 'https://www.instagram.com/gtbemzee/', tiktok: 'https://www.tiktok.com/@gtbemzee', youtube: 'https://www.youtube.com/@gtbemzee' },
    artist2: { display_name: 'The Artist II', emoji: '🎨', tags: 'Music · Visual Art', bio: 'Creative force and co-founder of GTB. Art without limits.', instagram: 'https://www.instagram.com/lecco.man/', tiktok: '', youtube: '' },
    engineer: { display_name: 'The Engineer', emoji: '⚙️', tags: 'Full-Stack · Deployment · Scaling', bio: 'Rapid deployment and scaling. The glue for all GTB digital properties.', instagram: '', tiktok: '', youtube: '' },
};
