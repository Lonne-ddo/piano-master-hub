// ─── Page d'un cours : /cours?eleve=<slug>&id=<id de séance> ───────
// Devoirs cochables (localStorage uniquement), livrable, « Ce qu'on a vu »,
// pastilles des notions qui ont une fiche, cours précédent / suivant.
// Lecture seule : GET /api/eleves/:slug/seances (jamais de note coach).

var coursParams = new URLSearchParams(window.location.search);
var coursSlug = String(coursParams.get('eleve') || '').toLowerCase().trim();
var coursId = String(coursParams.get('id') || '');
var coursApp = document.getElementById('app');
var C = window.MHCours;

var COURS_BACK_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"></path></svg>';

function coursHomeUrl() {
    return '/?eleve=' + encodeURIComponent(coursSlug);
}

function coursMessage(text) {
    coursApp.setAttribute('aria-busy', 'false');
    coursApp.innerHTML = '<div class="page-msg"><p>' + C.escapeHtml(text) + '</p>' +
        '<a href="' + coursHomeUrl() + '" class="press">Retour à l\'accueil</a></div>';
}

// « Transposer : la même suite… » → <strong>Transposer</strong> · la même suite…
function coursSeenItem(text) {
    var s = String(text);
    var m = s.match(/^(.{1,40}?)\s+:\s+(.+)$/);
    if (m) return '<p><strong>' + C.escapeHtml(m[1]) + '</strong> · ' + C.escapeHtml(m[2]) + '</p>';
    return '<p>' + C.escapeHtml(s) + '</p>';
}

function coursKicker(s) {
    var parts = [];
    if (s.session) parts.push('Session ' + s.session);
    parts.push(C.coursLabel(s));
    if (s.date) parts.push(C.fmtLong(s.date));
    return parts.join(' · ');
}

function coursTodosHtml(s) {
    var done = C.readDone(coursSlug, s.id);
    var devoirs = s.devoirs || [];
    if (!devoirs.length) return '<p class="empty-note">Pas de devoir pour ce cours.</p>';
    return devoirs.map(function (d, i) {
        var on = done.indexOf(i) !== -1;
        return '<button type="button" class="check press" data-index="' + i + '" aria-pressed="' + on + '">' +
            '<span class="check-box">' + (on ? '✓' : '') + '</span>' +
            '<span class="check-text">' + C.escapeHtml(d) + '</span>' +
        '</button>';
    }).join('');
}

function coursDoneLabel(s) {
    var total = (s.devoirs || []).length;
    if (!total) return '';
    var done = C.readDone(coursSlug, s.id).filter(function (i) { return i < total; }).length;
    return done + ' / ' + total + ' faits';
}

function coursNavHtml(list, index) {
    var prev = index > 0 ? list[index - 1] : null;
    var next = index < list.length - 1 ? list[index + 1] : null;
    if (!prev && !next) return '';
    var html = '<nav class="nav" aria-label="Autres cours">';
    if (prev) {
        html += '<a href="' + C.coursUrl(coursSlug, prev.id) + '" class="press">' +
            '<small>← ' + C.escapeHtml(C.coursLabel(prev)) + '</small><span>' + C.escapeHtml(prev.titre) + '</span></a>';
    }
    if (next) {
        html += '<a href="' + C.coursUrl(coursSlug, next.id) + '" class="press next">' +
            '<small>' + C.escapeHtml(C.coursLabel(next)) + ' →</small><span>' + C.escapeHtml(next.titre) + '</span></a>';
    }
    return html + '</nav>';
}

function coursRender(data) {
    var list = C.chronological((data && data.seances) || []);
    var index = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === coursId) index = i;
    if (index === -1) { coursMessage('Ce cours est introuvable.'); return; }
    var s = list[index];
    document.title = 'Master Hub — ' + s.titre;

    var resume = s.resume || [];
    var notions = (s.notions || []).filter(function (n) { return n.fiche; });

    coursApp.innerHTML =
        '<header class="head">' +
            '<a href="' + coursHomeUrl() + '" class="back press" aria-label="Retour à l\'accueil">' + COURS_BACK_ICON + '</a>' +
            '<div class="head-text">' +
                '<span class="kicker">' + C.escapeHtml(coursKicker(s)) + '</span>' +
                '<h1>' + C.escapeHtml(s.titre) + '</h1>' +
            '</div>' +
        '</header>' +
        '<div class="scroll">' +
            '<section class="todo" aria-label="Devoirs">' +
                '<div class="todo-head"><span class="kicker">Devoirs</span><span class="todo-count" id="todo-count">' + C.escapeHtml(coursDoneLabel(s)) + '</span></div>' +
                coursTodosHtml(s) +
                (s.livrable ? '<p class="livrable"><strong>À m\'envoyer</strong> · ' + C.escapeHtml(C.lowerFirst(s.livrable)) + '</p>' : '') +
            '</section>' +
            (resume.length
                ? '<section class="block seen"><span class="kicker">Ce qu\'on a vu</span>' + resume.map(coursSeenItem).join('') + '</section>'
                : '') +
            (notions.length
                ? '<section class="block"><span class="kicker">Notions vues · revois les fiches</span><div class="chips">' +
                    notions.map(function (n) {
                        return '<a class="chip press" href="' + C.ficheUrl(coursSlug, n.id) + '">' + C.escapeHtml(n.name) + '</a>';
                    }).join('') +
                  '</div></section>'
                : '') +
            coursNavHtml(list, index) +
        '</div>';
    coursApp.setAttribute('aria-busy', 'false');

    Array.prototype.forEach.call(coursApp.querySelectorAll('.check'), function (btn) {
        btn.addEventListener('click', function () {
            var on = C.toggleDone(coursSlug, s.id, Number(btn.getAttribute('data-index')));
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            var box = btn.querySelector('.check-box');
            box.textContent = on ? '✓' : '';
            box.classList.toggle('pop', on);
            document.getElementById('todo-count').textContent = coursDoneLabel(s);
        });
    });
}

function coursStart() {
    if (!coursId) { coursMessage('Ce cours est introuvable.'); return; }
    fetch('/api/eleves/' + encodeURIComponent(coursSlug) + '/seances', { credentials: 'same-origin' })
        .then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
        })
        .then(coursRender)
        .catch(function () { coursMessage('Ce cours n\'a pas pu être chargé. Réessaie dans un instant.'); });
}

window.requireValidEleve(coursSlug).then(function (ok) {
    if (ok) coursStart();
});
