# Projet : piano-master-hub
Catégorie : commercial potentiel
Domaine : piano-master-hub.pages.dev
Conventions globales : ~/.claude/CLAUDE.md (chargé automatiquement)
Branche de production : master (Cloudflare Pages, déploiement à chaque push) — pas main

Portail des élèves du coaching Piano Master. Côté élève : tout est en lecture seule, sauf la réservation, les devoirs à cocher et les quiz. Côté admin (`/admin/`) : élèves, séances, sessions, analyse de morceaux.

## Stack
- HTML/CSS/JS vanilla, sans build ni package.json.
- Backend : OUI. Cloudflare Pages Functions dans `functions/api/`, code partagé dans `functions/api/_lib/`.
- Mails : Resend. Agenda : API Google Calendar par compte de service.

## Données
- KV `MASTERHUB_STUDENTS` : `eleves:list`, `eleve:<slug>`, `seances:<slug>`, `email:<email>`, sessions de connexion et liens magiques.
- KV `MASTERHUB_ANALYSE` : `analyse:<id>`. KV `MASTERHUB_QUIZ_HISTORY` : quiz. KV `MASTERHUB_HISTORY` : historique, dossiers, shorts. KV `MASTERHUB_LOOPS` : boucles.
- R2 `ANALYSE_R2` et `STEMS_R2` : fichiers audio et vidéo.
- Fichiers statiques : `data/notions.json` (103 notions, 8 familles) et `data/fiches/<id>.json`. Seules les lignes `status: "ok"` sont montrées à l'élève.

## Réservation
- Plages ouvertes : événements « Dispo cours » d'un agenda Google dédié. Cours réservés et blocs « Fermé » : agenda « Piano Master ». Ces réglages se changent dans Google Agenda, jamais dans le code.
- Blocs de 1 h 30 toutes les 30 min, 24 h de délai, sur 21 jours. L'heure s'affiche dans le fuseau de l'élève.
- L'élève ne voit jamais l'intitulé d'un événement, seulement les créneaux libres.
- Variables Cloudflare (noms seulement) : GOOGLE_SA_JSON, GCAL_AVAIL_ID, GCAL_DISPO_ID, GCAL_MAIN_ID, BOOKING_BCC, BOOKING_MODE (`native` ; `koalendar` = ancien widget).

## Où trouver quoi
- Fiche élève admin : `admin/eleves.html`, `assets/js/admin-*.js`
- Séances : `functions/api/_lib/save-seance.js` ; sessions de 8 cours : `_lib/sessions.js`
- Réservation : `functions/api/booking/`, `_lib/booking*.js`, `_lib/gcal.js`, `_lib/tz.js`, `assets/js/booking-*.js`
- Recherche des notions : `assets/js/notions-search.js`

## Règles
- Une branche par tâche, jamais de travail direct sur master. Merge seulement après tests.
- Aucun secret dans les fichiers. Aucun code déplacé entre Piano Key et Master Hub.
- La note coach n'est jamais envoyée à l'élève.
- Affichage et navigation simples et clairs ; garder les couleurs actuelles. Vérifier à 1280 px et 390 px.
- Pas de messagerie ni d'envoi de fichier par l'élève (Telegram suffit).

## Tests
- `node --test "tests/**/*.test.mjs"` : sans réseau ni secret.
- `node tools/check-notions.mjs` : après toute modification de `data/`.
