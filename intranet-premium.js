// GTB Intranet — premium finish helpers. Presentation only.
(function () {
    // Card and modal headings start with an emoji in the markup; the new look uses
    // type alone, so strip a leading emoji (and the space after it) from headings.
    const EMOJI_LEAD = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|‍|️|⃣)+\s*/u;
    function tidy(root) {
        root.querySelectorAll('.card-header h3, .modal h3, .wb-content h3').forEach((h) => {
            const n = h.firstChild;
            if (n && n.nodeType === 3 && EMOJI_LEAD.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(EMOJI_LEAD, '');
        });
    }
    tidy(document);
    new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach((n) => { if (n.nodeType === 1) tidy(n); })))
        .observe(document.body, { childList: true, subtree: true });

    // Content Studio: send a brief to Vidacut's Script Room.
    const form = document.getElementById('csBriefForm');
    if (form) form.addEventListener('submit', (e) => {
        e.preventDefault();
        const brief = (document.getElementById('csBrief').value || '').trim();
        if (!brief) return;
        window.open('https://vidacut.gladtobuild.tech/?brief=' + encodeURIComponent(brief.slice(0, 1500)), '_blank', 'noopener');
    });
})();
