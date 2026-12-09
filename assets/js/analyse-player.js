// ─── AnalysePlayer v2 ─────────────────────────────────────────────
// Player audio adaptatif : single (1 piste + EQ 3 bandes) ou multitrack
// (N pistes synchronisées + M/S/vol par piste). Master volume + vitesse
// avec preservesPitch dans les deux modes.
//
// API publique :
//   const player = new AnalysePlayer({
//     container: document.body,
//     type: 'single' | 'multitrack',   // auto-detect via tracks.length si absent
//     title: "Mon morceau",
//     tracks: [{ id, label?, color?, url }, ...],
//     waveforms: { stem: peaks[] } | null,
//     readOnly: false,
//     onWaveformsCalculated: (peaks) => {},  // multitrack uniquement
//     separationId: '...',                    // pour cache IndexedDB (multitrack)
//   });
//   player.open();
//   player.destroy();
//
// Pipeline Web Audio mode multitrack :
//   <audio>×N → MediaElementSource×N → trackGain×N → masterGain → destination
//
// Pipeline Web Audio mode single :
//   <audio> → MediaElementSource → bass (lowshelf 200Hz)
//           → mid (peaking 1kHz Q=1) → treble (highshelf 4kHz)
//           → masterGain → destination
//
// Vitesse : 0.5× / 0.75× / 1× / 1.25× via playbackRate, preservesPitch
// (Chrome/Edge/Safari 15+/Firefox via .preservesPitch + alias webkit/moz).
//
// Sync multitrack : drift > 30ms → re-align via audio.currentTime.
// Cache IndexedDB (window.StemsCache) en mode multitrack uniquement.

(function (global) {
  'use strict';

  const PEAK_RESOLUTION = 2000;
  const DRIFT_TOLERANCE_S = 0.03; // 30 ms
  // Vidéo muette (original téléversé en vidéo) : suit l'horloge audio,
  // recalée si l'écart dépasse 0,3 s.
  const VIDEO_DRIFT_S = 0.3;
  const STEM_KEYS = ['vocals', 'drums', 'bass', 'piano', 'guitar', 'other'];

  function fmtTime(s) {
    if (!Number.isFinite(s) || s < 0) s = 0;
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return m + ':' + (sec < 10 ? '0' : '') + sec;
  }

  // ─── preservesPitch cross-browser ────────────────────────────
  // Chrome/Edge ≥78, Safari ≥15 (iOS 15+), Firefox ≥25. Sur les anciens
  // browsers, la propriété n'existe pas → la vitesse altère le pitch
  // (dégradation acceptable). On set toutes les variantes connues.
  function setPreservesPitch(audio, value) {
    ['preservesPitch', 'webkitPreservesPitch', 'mozPreservesPitch'].forEach(function (prop) {
      if (prop in audio) audio[prop] = value;
    });
  }

  // ─── EQ presets (mode single uniquement) ─────────────────────
  const EQ_PRESETS = {
    vocal:  { bass: -3, mid:  6, treble:  2 },
    bass:   { bass:  6, mid:  0, treble: -2 },
    reset:  { bass:  0, mid:  0, treble:  0 },
  };
  const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25];

  function fmtDb(v) {
    if (v === 0) return '0 dB';
    return (v > 0 ? '+' : '') + v.toFixed(1).replace(/\.0$/, '') + ' dB';
  }

  // Downsample une Float32Array (channel data) à PEAK_RESOLUTION valeurs
  // normalisées dans [0,1] représentant la magnitude max sur chaque bucket.
  function computePeaks(channelData, resolution) {
    const len = channelData.length;
    const bucketSize = Math.max(1, Math.floor(len / resolution));
    const peaks = new Array(resolution);
    let max = 0;
    for (let i = 0; i < resolution; i++) {
      const start = i * bucketSize;
      const end = Math.min(start + bucketSize, len);
      let bucketMax = 0;
      for (let j = start; j < end; j++) {
        const v = Math.abs(channelData[j]);
        if (v > bucketMax) bucketMax = v;
      }
      peaks[i] = bucketMax;
      if (bucketMax > max) max = bucketMax;
    }
    // Normalisation : si max trop bas, on évite division par zéro.
    if (max > 0.001) {
      for (let i = 0; i < resolution; i++) peaks[i] = peaks[i] / max;
    }
    // Arrondi 3 décimales (compat avec validation côté serveur)
    for (let i = 0; i < resolution; i++) {
      peaks[i] = Math.round(peaks[i] * 1000) / 1000;
    }
    return peaks;
  }

  function AnalysePlayer(opts) {
    this.opts = opts || {};
    this.tracks = (opts.tracks || []).slice();
    this.title = opts.title || '';
    this.readOnly = !!opts.readOnly;
    this.separationId = opts.separationId || '';
    this.waveformsCache = opts.waveforms || null;
    this.onWaveformsCalculated = opts.onWaveformsCalculated || null;

    // Auto-detect mode si non fourni : 1 track → single, sinon multitrack.
    this.type = opts.type || (this.tracks.length <= 1 ? 'single' : 'multitrack');

    this.audioCtx = null;
    this.masterGain = null;   // GainNode global, inséré entre trackGain et destination
    this.masterVolume = 0.8;  // slider linéaire 0..1, gain.value = masterVolume² (pseudo-log)
    this.audioEls = {};       // track id → HTMLAudioElement
    this.gainNodes = {};      // track id → GainNode (en multitrack, par piste)
    this.canvases = {};       // track id → HTMLCanvasElement
    this.peaks = {};          // track id → number[]
    this.volumes = {};        // track id → 0..1.5 (default 1)
    this.mutedSet = new Set();
    this.soloedStem = null;
    this.unavailableStems = new Set(); // tracks qui ont échoué à charger

    // ── Vidéo (optionnelle) : { url, hiddenForStudent } ──
    // <video> muet affiché au-dessus du lecteur ; le son reste celui des pistes.
    this.videoOpt = (opts.video && opts.video.url) ? opts.video : null;
    this.videoEl = null;
    this.videoState = 'normal'; // normal | large | collapsed

    // ── Mode single uniquement : EQ 3 bandes + presets ──
    this.eqFilters = { bass: null, mid: null, treble: null };
    this.eqGains = { bass: 0, mid: 0, treble: 0 }; // dB

    // ── Toujours : vitesse ──
    this.speed = 1;
    this.speedBtns = [];

    this.modal = null;
    this.duration = 0;
    this.isPlaying = false;
    this.rafId = null;
    this.peaksPostedToServer = false;
    this._destroyed = false;

    // Pré-modal : overlay fullscreen + container off-screen pour les <audio>.
    // On charge tout (buffers audio + peaks) AVANT de monter le modal pour
    // qu'il apparaisse avec waveforms dessinés et play prêt — zéro lag perçu.
    this._preloadOverlay = null;
    this._preloadHost = null;
    this._preloadTimeoutId = null;
  }

  // Open async : overlay → preload all → build modal → render → hide overlay.
  // Si timeout 30s, on ouvre quand même (le player continuera à charger lazy).
  AnalysePlayer.prototype.open = function () {
    const self = this;
    this._showPreloadOverlay();

    const PRELOAD_TIMEOUT_MS = 30000;
    let timedOut = false;
    const timeoutPromise = new Promise(function (resolve) {
      self._preloadTimeoutId = setTimeout(function () {
        timedOut = true;
        console.warn('[AnalysePlayer] preload timeout 30s — opening modal anyway');
        resolve('timeout');
      }, PRELOAD_TIMEOUT_MS);
    });

    Promise.race([this._preloadResources(), timeoutPromise]).then(function () {
      if (self._preloadTimeoutId) {
        clearTimeout(self._preloadTimeoutId);
        self._preloadTimeoutId = null;
      }
      if (self._destroyed) return;

      // Si peaks calculés pendant le preload, alimenter le cache pour le rendu.
      if (!self.waveformsCache && Object.keys(self.peaks).length) {
        self.waveformsCache = self.peaks;
      }

      self._buildUI();
      if (self.waveformsCache) self._renderWaveformsFromCache();
      else self._renderWaveformsPlaceholders();
      self._hidePreloadOverlay();

      if (timedOut) {
        // Cas dégradé : certains audios pas encore prêts. On laisse le browser
        // continuer à streamer ; le 1er play peut laguer mais tout marche.
        console.warn('[AnalysePlayer] modal opened in degraded mode');
      }
    });
  };

  AnalysePlayer.prototype.destroy = function () {
    if (this._destroyed) return;
    this._destroyed = true;
    // Libère le registre des raccourcis clavier s'il pointe sur ce player.
    if (global.__mhActivePlayer === this) global.__mhActivePlayer = null;
    if (this.rafId != null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this._preloadTimeoutId) {
      clearTimeout(this._preloadTimeoutId);
      this._preloadTimeoutId = null;
    }
    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.removeAttribute('src');
        this.videoEl.load();
      } catch (e) {}
      this.videoEl = null;
    }
    Object.values(this.audioEls).forEach(function (a) {
      try {
        a.pause();
        // Révoque les blob URLs créées par createObjectURL pour libérer la RAM
        const src = a.currentSrc || a.src;
        if (src && src.indexOf('blob:') === 0) {
          try { URL.revokeObjectURL(src); } catch (e) {}
        }
        a.removeAttribute('src');
        a.load();
      } catch (e) {}
    });
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      try { this.audioCtx.close(); } catch (e) {}
    }
    if (this.modal && this.modal.parentNode) {
      this.modal.parentNode.removeChild(this.modal);
    }
    if (this._preloadOverlay && this._preloadOverlay.parentNode) {
      this._preloadOverlay.parentNode.removeChild(this._preloadOverlay);
      this._preloadOverlay = null;
    }
    if (this._preloadHost && this._preloadHost.parentNode) {
      this._preloadHost.parentNode.removeChild(this._preloadHost);
      this._preloadHost = null;
    }
    document.body.style.overflow = '';
  };

  // ─── UI ───────────────────────────────────────────────────────
  AnalysePlayer.prototype._buildUI = function () {
    const self = this;
    const root = document.createElement('div');
    root.className = 'mtp-modal';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');

    // Header
    const header = document.createElement('div');
    header.className = 'mtp-header';
    const titleEl = document.createElement('div');
    titleEl.className = 'mtp-title';
    titleEl.textContent = this.title || 'Lecture multipiste';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'mtp-close';
    closeBtn.setAttribute('aria-label', 'Fermer');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', function () { self.destroy(); });
    header.appendChild(titleEl);
    header.appendChild(closeBtn);

    // Tracks (multitrack only) ou panneau EQ (single only)
    const tracksWrap = document.createElement('div');
    tracksWrap.className = 'mtp-tracks';
    if (this.type === 'multitrack') {
      this.tracks.forEach(function (t) {
        tracksWrap.appendChild(self._buildTrackRow(t));
      });
    } else {
      // Mode single : panneau EQ + presets à la place des track rows
      tracksWrap.appendChild(this._buildEqPanel());
    }

    // Transport
    const transport = document.createElement('div');
    transport.className = 'mtp-transport';
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'mtp-play';
    playBtn.setAttribute('aria-label', 'Lecture');
    playBtn.innerHTML = '▶';
    playBtn.title = 'Lecture (espace)';
    playBtn.addEventListener('click', function () { self._togglePlay(); });
    const timeEl = document.createElement('div');
    timeEl.className = 'mtp-time';
    timeEl.textContent = '0:00 / 0:00';
    const seekBar = document.createElement('input');
    seekBar.type = 'range';
    seekBar.className = 'mtp-seek';
    seekBar.min = '0';
    seekBar.max = '1000';
    seekBar.value = '0';
    seekBar.step = '1';
    seekBar.addEventListener('input', function () {
      if (!self.duration) return;
      const ratio = Number(seekBar.value) / 1000;
      self._seekAll(ratio * self.duration);
    });
    transport.appendChild(playBtn);
    transport.appendChild(timeEl);
    transport.appendChild(seekBar);

    // ── Speed buttons (toujours présents, single + multitrack) ──
    // Wrappé dans un group flex pour grouper avec wrap mobile cohérent.
    const speedGroup = document.createElement('div');
    speedGroup.className = 'mtp-speed-group';
    SPEED_OPTIONS.forEach(function (s) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mtp-speed-btn' + (s === 1 ? ' active' : '');
      btn.setAttribute('data-speed', String(s));
      btn.textContent = s + '×';
      btn.title = 'Vitesse ' + s + '× (pitch préservé)';
      btn.addEventListener('click', function () { self._setSpeed(s); });
      speedGroup.appendChild(btn);
      self.speedBtns.push(btn);
    });
    transport.appendChild(speedGroup);

    // ── Master volume : group sticky en bout de la transport bar ──
    // Desktop : reste sur la même ligne après seek (flex-shrink: 0).
    // Mobile (<600px) : wrap → 2e ligne full-width (flex-basis: 100%).
    const masterVolGroup = document.createElement('div');
    masterVolGroup.className = 'mtp-master-vol-group';
    const masterVolSlider = document.createElement('input');
    masterVolSlider.type = 'range';
    masterVolSlider.className = 'mtp-master-vol-slider';
    masterVolSlider.min = '0';
    masterVolSlider.max = '1';
    masterVolSlider.step = '0.01';
    masterVolSlider.value = String(self.masterVolume);
    masterVolSlider.title = 'Volume global (double-clic pour reset)';
    masterVolSlider.setAttribute('aria-label', 'Volume global');
    const masterVolValue = document.createElement('div');
    masterVolValue.className = 'mtp-master-vol-value';
    masterVolValue.textContent = Math.round(self.masterVolume * 100) + '%';
    function applyMasterVolume(v) {
      self.masterVolume = v;
      if (self.masterGain) self.masterGain.gain.value = Math.pow(v, 2);
      masterVolValue.textContent = Math.round(v * 100) + '%';
    }
    masterVolSlider.addEventListener('input', function () {
      applyMasterVolume(Number(masterVolSlider.value));
    });
    masterVolSlider.addEventListener('dblclick', function () {
      masterVolSlider.value = '0.8';
      applyMasterVolume(0.8);
    });
    masterVolGroup.appendChild(masterVolSlider);
    masterVolGroup.appendChild(masterVolValue);
    transport.appendChild(masterVolGroup);

    root.appendChild(header);
    if (this.videoOpt) root.appendChild(this._buildVideo());
    root.appendChild(tracksWrap);
    root.appendChild(transport);

    // Esc pour fermer. L'Espace + ← sont gérés par keyboard-shortcuts.js via
    // le registre window.__mhActivePlayer (déclaré actif ci-dessous).
    this._onKey = function (e) {
      if (e.key === 'Escape') self.destroy();
    };
    document.addEventListener('keydown', this._onKey);

    // Stocke refs DOM
    this.modal = root;
    this.playBtn = playBtn;
    this.timeEl = timeEl;
    this.seekBar = seekBar;

    // Player modal exclusif : il devient le player actif pour les raccourcis
    // clavier dès l'ouverture (Espace marche play ET pause). Libéré au destroy.
    global.__mhActivePlayer = this;

    // Mount + lock body scroll
    (this.opts.container || document.body).appendChild(root);
    document.body.style.overflow = 'hidden';
  };

  AnalysePlayer.prototype._buildTrackRow = function (track) {
    const self = this;
    const isUnavailable = this.unavailableStems.has(track.id);
    const row = document.createElement('div');
    row.className = 'mtp-track' + (isUnavailable ? ' mtp-unavailable' : '');
    row.setAttribute('data-stem', track.id);
    row.style.setProperty('--stem-color', track.color || '#888');

    // Controls col (left) — sur mobile passe en haut de la card
    const ctrls = document.createElement('div');
    ctrls.className = 'mtp-track-ctrls';

    const labelEl = document.createElement('div');
    labelEl.className = 'mtp-track-label';
    labelEl.textContent = track.label || track.id;
    if (isUnavailable) {
      const tag = document.createElement('span');
      tag.className = 'mtp-track-tag-unavail';
      tag.textContent = 'indisponible';
      tag.title = 'Cette piste n\'a pas pu être chargée (problème réseau ou fichier R2). Recharge la page pour réessayer.';
      labelEl.appendChild(tag);
    }

    const btnRow = document.createElement('div');
    btnRow.className = 'mtp-track-btns';
    const muteBtn = document.createElement('button');
    muteBtn.type = 'button'; muteBtn.className = 'mtp-mute'; muteBtn.textContent = 'M';
    muteBtn.title = 'Mute';
    muteBtn.addEventListener('click', function () { self._toggleMute(track.id); });
    const soloBtn = document.createElement('button');
    soloBtn.type = 'button'; soloBtn.className = 'mtp-solo'; soloBtn.textContent = 'S';
    soloBtn.title = 'Solo';
    soloBtn.addEventListener('click', function () { self._toggleSolo(track.id); });
    btnRow.appendChild(muteBtn);
    btnRow.appendChild(soloBtn);

    const volWrap = document.createElement('div');
    volWrap.className = 'mtp-vol-wrap';
    const volSlider = document.createElement('input');
    volSlider.type = 'range';
    volSlider.className = 'mtp-vol';
    volSlider.min = '0'; volSlider.max = '1.5'; volSlider.step = '0.01'; volSlider.value = '1';
    volSlider.title = 'Volume';
    volSlider.addEventListener('input', function () {
      self._setVolume(track.id, Number(volSlider.value));
    });
    volWrap.appendChild(volSlider);

    ctrls.appendChild(labelEl);
    ctrls.appendChild(btnRow);
    ctrls.appendChild(volWrap);

    // Bouton télécharger (optionnel — uniquement si callback fourni)
    if (typeof this.opts.onDownload === 'function') {
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'mtp-dl-btn';
      dlBtn.title = 'Télécharger ' + (track.label || track.id);
      dlBtn.setAttribute('aria-label', dlBtn.title);
      dlBtn.innerHTML = '<span class="mtp-dl-icon">⬇</span>';
      dlBtn.addEventListener('click', function () {
        if (dlBtn.classList.contains('loading')) return;
        self.opts.onDownload(track.id, dlBtn);
      });
      btnRow.appendChild(dlBtn);
    }

    // Waveform col (right) — canvas + overlay playhead
    const wave = document.createElement('div');
    wave.className = 'mtp-track-wave';
    const canvas = document.createElement('canvas');
    canvas.className = 'mtp-canvas';
    canvas.height = 60;
    canvas.width = 800; // resized on mount via ResizeObserver
    canvas.addEventListener('click', function (e) {
      if (!self.duration) return;
      const rect = canvas.getBoundingClientRect();
      const ratio = (e.clientX - rect.left) / rect.width;
      self._seekAll(ratio * self.duration);
    });
    const playhead = document.createElement('div');
    playhead.className = 'mtp-playhead';
    wave.appendChild(canvas);
    wave.appendChild(playhead);

    row.appendChild(ctrls);
    row.appendChild(wave);

    // Refs DOM
    this.canvases[track.id] = canvas;
    this.volumes[track.id] = 1;
    row._refs = { row, muteBtn, soloBtn, volSlider, canvas, playhead };
    if (!this._trackRefs) this._trackRefs = {};
    this._trackRefs[track.id] = row._refs;

    return row;
  };

  // ─── Preload (overlay + audios off-screen + peaks) ────────────
  // Affiche un overlay fullscreen avec spinner pendant qu'on charge tout.
  AnalysePlayer.prototype._showPreloadOverlay = function () {
    const overlay = document.createElement('div');
    overlay.className = 'mtp-preload-overlay';
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    const spinner = document.createElement('div');
    spinner.className = 'mtp-preload-spinner';
    const txt = document.createElement('div');
    txt.className = 'mtp-preload-text';
    txt.textContent = 'Chargement…';
    overlay.appendChild(spinner);
    overlay.appendChild(txt);
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden'; // lock scroll dès l'overlay
    this._preloadOverlay = overlay;
  };

  AnalysePlayer.prototype._hidePreloadOverlay = function () {
    if (!this._preloadOverlay) return;
    const ov = this._preloadOverlay;
    ov.classList.add('mtp-preload-hidden');
    setTimeout(function () {
      if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
    }, 250);
    this._preloadOverlay = null;
  };

  // Charge en parallèle :
  //   - les 6 <audio> (dans un host off-screen, preload='auto', attente
  //     canplaythrough/loadeddata/error)
  //   - les 6 peaks waveforms (fetch + decodeAudioData + downsample) si pas
  //     déjà fournis via opts.waveforms
  // Retourne une Promise qui résout quand tout est prêt (ou échec individuel).
  AnalysePlayer.prototype._preloadResources = function () {
    const self = this;

    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) {
      console.warn('[AnalysePlayer] Web Audio API non supportée');
      return Promise.resolve();
    }
    this.audioCtx = new Ctx();

    // masterGain inséré entre tous les trackGain et la destination, créé AVANT
    // la boucle des tracks pour qu'ils s'y connectent dès leur init.
    // Courbe pseudo-log : gain.value = volume² → perception linéaire à l'oreille.
    this.masterGain = this.audioCtx.createGain();
    this.masterGain.gain.value = Math.pow(this.masterVolume, 2);

    // Mode single : insère 3 BiquadFilters (bass/mid/treble) entre trackGain et masterGain.
    // Le tail (treble.connect(masterGain)) finit la chain partielle ; masterGain → destination
    // est connecté ensuite. En mode multitrack, masterGain est directement connecté à destination.
    if (this.type === 'single') {
      this.eqFilters.bass = this.audioCtx.createBiquadFilter();
      this.eqFilters.bass.type = 'lowshelf';
      this.eqFilters.bass.frequency.value = 200;
      this.eqFilters.bass.gain.value = this.eqGains.bass;

      this.eqFilters.mid = this.audioCtx.createBiquadFilter();
      this.eqFilters.mid.type = 'peaking';
      this.eqFilters.mid.frequency.value = 1000;
      this.eqFilters.mid.Q.value = 1;
      this.eqFilters.mid.gain.value = this.eqGains.mid;

      this.eqFilters.treble = this.audioCtx.createBiquadFilter();
      this.eqFilters.treble.type = 'highshelf';
      this.eqFilters.treble.frequency.value = 4000;
      this.eqFilters.treble.gain.value = this.eqGains.treble;

      // Bass → Mid → Treble → masterGain (chain en série, ordre canonique)
      this.eqFilters.bass.connect(this.eqFilters.mid);
      this.eqFilters.mid.connect(this.eqFilters.treble);
      this.eqFilters.treble.connect(this.masterGain);
    }

    this.masterGain.connect(this.audioCtx.destination);

    // Container off-screen pour les <audio>. MediaElementAudioSource exige
    // que les éléments soient dans le DOM — on les laisse ici jusqu'à destroy.
    const host = document.createElement('div');
    host.className = 'mtp-preload-host';
    host.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;height:0;overflow:hidden;';
    document.body.appendChild(host);
    this._preloadHost = host;

    // Stratégie unifiée par piste :
    //   1. Cache IndexedDB hit (audio + peaks) → audio.src = blob URL,
    //      peaks chargés → 0 réseau.
    //   2. Cache miss → fetch() le blob, le mettre en cache, decodeAudioData
    //      pour calculer les peaks, mettre peaks en cache. Audio.src = blob URL.
    //
    // Avantage : 1 seul fetch par stem (au lieu de 2 : audio.src + fetch peaks).
    //
    // Pas de `crossOrigin = 'anonymous'` sur <audio> (same-origin proxy R2 sans
    // onRequestOptions, déclencherait preflight bloquant — bug commit D fixé).
    const sepId = this.separationId;
    const cacheAvailable = typeof global !== 'undefined' && global.StemsCache;
    const skipPeaksCalc = !!this.waveformsCache; // peaks déjà fournies via R2
    let cacheHits = 0;
    let cacheMisses = 0;
    const allPeaks = {};

    const trackPromises = this.tracks.map(function (t) {
      return Promise.resolve().then(function () {
        // 1) Tentative récupération depuis IndexedDB
        const audioPromise = (cacheAvailable && sepId)
          ? global.StemsCache.getAudio(sepId, t.id) : Promise.resolve(null);
        const peaksPromise = (cacheAvailable && sepId && !skipPeaksCalc)
          ? global.StemsCache.getPeaks(sepId, t.id) : Promise.resolve(null);
        return Promise.all([audioPromise, peaksPromise]);
      }).then(function (cached) {
        const cachedBlob = cached[0];
        const cachedPeaks = cached[1];
        const needsAudio = !(cachedBlob instanceof Blob);
        const needsPeaks = !skipPeaksCalc && !Array.isArray(cachedPeaks);

        if (!needsAudio && !needsPeaks) cacheHits++;
        else cacheMisses++;

        // 2) Si quelque chose manque → fetch. On télécharge UNE fois et on
        // utilise le blob pour audio.src ET decodeAudioData (peaks).
        // Catch défensif : si fetch fail (401, 5xx, network), on tombe sur
        // blob=null. L'<audio>.src = t.url (fallback ligne ~507) tentera un
        // direct stream ; si ça fail aussi, le error handler retentera 1x.
        let blobPromise;
        if (needsAudio || needsPeaks) {
          blobPromise = fetch(t.url, { credentials: 'same-origin' })
            .then(function (r) {
              if (!r.ok) throw new Error('fetch_' + r.status);
              return r.blob();
            })
            .catch(function (e) {
              console.log('[AnalysePlayer] initial fetch failed', t.id, e && e.message);
              return null;
            });
        } else {
          blobPromise = Promise.resolve(cachedBlob);
        }

        return blobPromise.then(function (blob) {
          // 3) Cache write si on a fetch (et IndexedDB dispo)
          if (cacheAvailable && sepId && needsAudio && blob) {
            global.StemsCache.setAudio(sepId, t.id, blob);
          }

          // 4) Peaks : si miss, decodeAudioData + downsample + cache
          let peaksPromise2 = Promise.resolve(cachedPeaks);
          if (needsPeaks && blob) {
            peaksPromise2 = blob.arrayBuffer()
              .then(function (buf) {
                return new Promise(function (res, rej) {
                  self.audioCtx.decodeAudioData(buf.slice(0), res, rej);
                });
              })
              .then(function (audioBuf) {
                if (!audioBuf) return null;
                const ch = audioBuf.getChannelData(0);
                const peaks = computePeaks(ch, PEAK_RESOLUTION);
                if (cacheAvailable && sepId) {
                  global.StemsCache.setPeaks(sepId, t.id, peaks);
                }
                return peaks;
              })
              .catch(function (e) {
                console.warn('[AnalysePlayer] peaks calc failed', t.id, e?.message);
                return null;
              });
          }

          return peaksPromise2.then(function (peaks) {
            if (Array.isArray(peaks)) {
              self.peaks[t.id] = peaks;
              allPeaks[t.id] = peaks;
            }
            return blob;
          });
        });
      }).then(function (blob) {
        // 5) Crée <audio> + Web Audio graph + attend canplaythrough
        return new Promise(function (resolve) {
          const audio = document.createElement('audio');
          audio.preload = 'auto';
          if (blob instanceof Blob) {
            audio.src = URL.createObjectURL(blob);
          } else {
            // Fallback : fetch a échoué et pas de cache → on tente quand même
            // l'URL distante (le browser stream natif). Modal s'ouvrira en
            // mode dégradé.
            audio.src = t.url;
          }
          host.appendChild(audio);

          try {
            const source = self.audioCtx.createMediaElementSource(audio);
            const gain = self.audioCtx.createGain();
            gain.gain.value = 1;
            // Chain :
            //   single     : source → trackGain → bass → mid → treble → masterGain → destination
            //   multitrack : source → trackGain → masterGain → destination
            if (self.type === 'single' && self.eqFilters.bass) {
              source.connect(gain).connect(self.eqFilters.bass);
            } else {
              source.connect(gain).connect(self.masterGain);
            }
            self.audioEls[t.id] = audio;
            self.gainNodes[t.id] = gain;
            self.volumes[t.id] = 1;
            // preservesPitch sur l'<audio> pour que la vitesse ne dénature pas le pitch.
            setPreservesPitch(audio, true);
          } catch (e) {
            console.warn('[AnalysePlayer] createMediaElementSource failed', t.id, e);
            resolve();
            return;
          }

          audio.addEventListener('loadedmetadata', function () {
            if (!self.duration && Number.isFinite(audio.duration)) {
              self.duration = audio.duration;
            }
          });
          audio.addEventListener('ended', function () {
            self._pauseAll();
            self._seekAll(0);
          });

          let resolved = false;
          let retryDone = false;
          function done() {
            if (resolved) return;
            resolved = true;
            if (!Number.isFinite(audio.duration)) {
              console.log('[AnalysePlayer] audio ready but duration NaN', t.id, {
                readyState: audio.readyState,
                networkState: audio.networkState,
                src: audio.currentSrc,
              });
            }
            resolve();
          }
          audio.addEventListener('canplaythrough', done, { once: true });
          audio.addEventListener('loadeddata', done, { once: true });
          audio.addEventListener('error', function () {
            console.log('[AnalysePlayer] audio load failed', t.id, {
              errorCode: audio.error?.code,
              errorMessage: audio.error?.message,
            });
            // Retry défensif : invalide cache IndexedDB + re-fetch fresh.
            // Si retry réussit, le nouvel audio.src déclenchera canplaythrough → done().
            // Si retry fail, on marque la piste indisponible et on resolve quand même
            // pour ne pas bloquer le modal (les autres pistes restent jouables).
            if (retryDone) { done(); return; }
            retryDone = true;
            const doRetry = (cacheAvailable && sepId)
              ? global.StemsCache.deleteAudio(sepId, t.id).catch(function () {})
              : Promise.resolve();
            doRetry
              .then(function () {
                return fetch(t.url, { credentials: 'same-origin', cache: 'no-store' });
              })
              .then(function (r) {
                if (!r.ok) throw new Error('retry_fetch_' + r.status);
                return r.blob();
              })
              .then(function (blob) {
                if (cacheAvailable && sepId) {
                  try { global.StemsCache.setAudio(sepId, t.id, blob); } catch (e) {}
                }
                const oldSrc = audio.currentSrc || audio.src;
                if (oldSrc && oldSrc.indexOf('blob:') === 0) {
                  try { URL.revokeObjectURL(oldSrc); } catch (e) {}
                }
                audio.src = URL.createObjectURL(blob);
                audio.load();
                console.log('[AnalysePlayer] retry succeeded', t.id);
              })
              .catch(function (e) {
                console.log('[AnalysePlayer] retry failed', t.id, e && e.message);
                self.unavailableStems.add(t.id);
                done();
              });
          });
        });
      });
    });

    return Promise.all(trackPromises).then(function () {
      // Stats cache pour debug
      const hitTotal = self.tracks.length;
      console.log('[StemsCache] ' + cacheHits + '/' + hitTotal + ' HIT, '
        + cacheMisses + '/' + hitTotal + ' MISS');

      // POST cache R2 si on a calculé des peaks (et callback fourni)
      if (!skipPeaksCalc && Object.keys(allPeaks).length >= 1
          && self.onWaveformsCalculated && !self.peaksPostedToServer) {
        self.peaksPostedToServer = true;
        try { self.onWaveformsCalculated(allPeaks); } catch (e) {}
      }
    });
  };

  AnalysePlayer.prototype._togglePlay = function () {
    if (this.isPlaying) this._pauseAll();
    else this._playAll();
  };

  // ─── Interface raccourcis clavier (keyboard-shortcuts.js) ──────
  // Espace toggle le MASTER (toutes les pistes ensemble en multitrack).
  AnalysePlayer.prototype.togglePlayPause = function () {
    this._togglePlay();
  };
  AnalysePlayer.prototype.seekBy = function (delta) {
    if (!this.duration) return;
    this._seekAll(this._currentTime() + delta); // _seekAll clamp [0, duration]
  };

  // Play sériel (await chaque audio.play()) avec compensation de timing.
  //
  // Pourquoi : iOS Safari refuse les play() multiples hors gesture user. Le
  // forEach parallèle (microtask) faisait que seule la 1re piste démarrait,
  // les autres throw NotAllowedError silencieusement (catch ignoré). Le
  // sériel garantit que chaque play() est tenté avec autorisation valide.
  //
  // Coût : le sériel induit un drift de quelques ms (network/decode latency)
  // entre la 1re et la dernière piste. Compensation : on note audioCtx.currentTime
  // au 1er play réussi (baseCtxTime + baseAudioTime), puis on re-seek chaque
  // audio suivant à baseAudioTime + (audioCtx.currentTime - baseCtxTime).
  // Le _syncDriftCheck RAF affine ensuite.
  //
  // Skip explicite des stems dans unavailableStems (retry fetch a échoué).
  AnalysePlayer.prototype._playAll = async function () {
    const self = this;
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      try { await this.audioCtx.resume(); } catch (e) {}
    }

    this.isPlaying = true;
    this.playBtn.innerHTML = '⏸';
    this._startRaf();

    let baseCtxTime = null;
    let baseAudioTime = null;
    const ids = Object.keys(this.audioEls);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (this.unavailableStems.has(id)) {
        console.log('[AnalysePlayer] skip unavailable', id);
        continue;
      }
      const audio = this.audioEls[id];
      if (!audio) continue;
      // Alignement : si on a déjà un baseTime, recale le currentTime sur
      // l'horloge audio pour compenser le drift accumulé par le sériel.
      if (baseCtxTime !== null && this.audioCtx) {
        const elapsed = this.audioCtx.currentTime - baseCtxTime;
        try { audio.currentTime = baseAudioTime + Math.max(0, elapsed); } catch (e) {}
      }
      try {
        await audio.play();
        if (baseCtxTime === null && this.audioCtx) {
          baseCtxTime = this.audioCtx.currentTime;
          baseAudioTime = audio.currentTime;
        }
      } catch (e) {
        console.log('[AnalysePlayer] play rejected', id, e && (e.name || e.message));
        // Continue la chaîne, les autres pistes peuvent démarrer
      }
    }
    this._syncVideo(this._currentTime());
  };

  AnalysePlayer.prototype._pauseAll = function () {
    Object.values(this.audioEls).forEach(function (a) { try { a.pause(); } catch (e) {} });
    if (this.videoEl) { try { this.videoEl.pause(); } catch (e) {} }
    this.isPlaying = false;
    this.playBtn.innerHTML = '▶';
    if (this.rafId != null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  };

  AnalysePlayer.prototype._seekAll = function (timeS) {
    if (!this.duration) return;
    const t = Math.max(0, Math.min(timeS, this.duration));
    Object.values(this.audioEls).forEach(function (a) {
      try { a.currentTime = t; } catch (e) {}
    });
    if (this.videoEl) { try { this.videoEl.currentTime = t; } catch (e) {} }
    this._renderTime();
    this._renderPlayhead();
  };

  AnalysePlayer.prototype._startRaf = function () {
    const self = this;
    function tick() {
      if (!self.isPlaying || self._destroyed) return;
      self._syncDriftCheck();
      self._renderTime();
      self._renderPlayhead();
      self.rafId = requestAnimationFrame(tick);
    }
    this.rafId = requestAnimationFrame(tick);
  };

  // Si une piste dérive de plus de DRIFT_TOLERANCE_S, on la re-aligne sur
  // la piste master (premier <audio> stable).
  AnalysePlayer.prototype._syncDriftCheck = function () {
    const ids = Object.keys(this.audioEls);
    if (!ids.length) return;
    const masterId = ids[0];
    const master = this.audioEls[masterId];
    if (!master) return;
    const masterTime = master.currentTime;
    for (let i = 1; i < ids.length; i++) {
      const other = this.audioEls[ids[i]];
      if (!other || other.paused) continue;
      if (Math.abs(other.currentTime - masterTime) > DRIFT_TOLERANCE_S) {
        try { other.currentTime = masterTime; } catch (e) {}
      }
    }
    this._syncVideo(masterTime);
  };

  // ─── Vidéo synchronisée (muette, suit l'horloge audio) ───────
  AnalysePlayer.prototype._syncVideo = function (masterTime) {
    const v = this.videoEl;
    if (!v || this.videoState === 'collapsed') return;
    if (v.readyState < 1) return; // métadonnées pas encore là
    if (Math.abs(v.currentTime - masterTime) > VIDEO_DRIFT_S) {
      try { v.currentTime = masterTime; } catch (e) {}
    }
    if (Math.abs(v.playbackRate - this.speed) > 0.001) {
      try { v.playbackRate = this.speed; } catch (e) {}
    }
    if (this.isPlaying && v.paused && !v.ended) {
      const p = v.play();
      if (p && p.catch) p.catch(function () {});
    }
  };

  AnalysePlayer.prototype._buildVideo = function () {
    const self = this;
    const wrap = document.createElement('div');
    wrap.className = 'mtp-video';
    wrap.setAttribute('data-state', this.videoState);

    const frame = document.createElement('div');
    frame.className = 'mtp-video-frame';
    const video = document.createElement('video');
    video.className = 'mtp-video-el';
    // Muet + inline : lecture auto autorisée (iOS) et son = pistes audio
    video.muted = true;
    video.defaultMuted = true;
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('disablepictureinpicture', '');
    video.preload = 'metadata';
    video.src = this.videoOpt.url;
    video.addEventListener('loadedmetadata', function () {
      try { video.currentTime = self._currentTime(); } catch (e) {}
    });
    frame.appendChild(video);

    const bar = document.createElement('div');
    bar.className = 'mtp-video-bar';
    const label = document.createElement('span');
    label.className = 'mtp-video-label';
    label.textContent = 'Vidéo';
    bar.appendChild(label);
    if (this.videoOpt.hiddenForStudent) {
      const note = document.createElement('span');
      note.className = 'mtp-video-note';
      note.textContent = 'masquée pour l’élève';
      bar.appendChild(note);
    }
    const sizeBtn = document.createElement('button');
    sizeBtn.type = 'button';
    sizeBtn.className = 'mtp-video-btn';
    const foldBtn = document.createElement('button');
    foldBtn.type = 'button';
    foldBtn.className = 'mtp-video-btn';
    function refresh() {
      wrap.setAttribute('data-state', self.videoState);
      foldBtn.textContent = self.videoState === 'collapsed' ? 'Afficher' : 'Replier';
      foldBtn.setAttribute('aria-expanded', self.videoState === 'collapsed' ? 'false' : 'true');
      sizeBtn.textContent = self.videoState === 'large' ? 'Réduire' : 'Agrandir';
      sizeBtn.hidden = self.videoState === 'collapsed';
    }
    foldBtn.addEventListener('click', function () {
      if (self.videoState === 'collapsed') {
        self.videoState = 'normal';
        self._syncVideo(self._currentTime());
      } else {
        self.videoState = 'collapsed';
        try { video.pause(); } catch (e) {}
      }
      refresh();
    });
    sizeBtn.addEventListener('click', function () {
      self.videoState = self.videoState === 'large' ? 'normal' : 'large';
      refresh();
    });
    bar.appendChild(sizeBtn);
    bar.appendChild(foldBtn);
    refresh();

    wrap.appendChild(frame);
    wrap.appendChild(bar);
    this.videoEl = video;
    // Recalage aussi sur l'horloge audio (timeupdate ~4/s) : la boucle
    // d'affichage peut être ralentie (économie d'énergie, onglet en fond).
    const masterId = Object.keys(this.audioEls)[0];
    const master = masterId ? this.audioEls[masterId] : null;
    if (master) {
      master.addEventListener('timeupdate', function () {
        if (self.isPlaying && !self._destroyed) self._syncVideo(master.currentTime);
      });
    }
    return wrap;
  };

  AnalysePlayer.prototype._currentTime = function () {
    const ids = Object.keys(this.audioEls);
    if (!ids.length) return 0;
    return this.audioEls[ids[0]].currentTime || 0;
  };

  AnalysePlayer.prototype._renderTime = function () {
    const t = this._currentTime();
    const d = this.duration;
    this.timeEl.textContent = fmtTime(t) + ' / ' + fmtTime(d);
    if (d > 0) {
      const ratio = Math.min(1, t / d);
      this.seekBar.value = String(Math.round(ratio * 1000));
    }
  };

  AnalysePlayer.prototype._renderPlayhead = function () {
    const self = this;
    if (!this.duration) return;
    const ratio = Math.min(1, this._currentTime() / this.duration);
    Object.keys(this._trackRefs || {}).forEach(function (id) {
      const ph = self._trackRefs[id].playhead;
      if (ph) ph.style.left = (ratio * 100) + '%';
    });
  };

  // ─── Mute / Solo / Volume ─────────────────────────────────────
  AnalysePlayer.prototype._toggleMute = function (stem) {
    const refs = this._trackRefs[stem];
    if (this.mutedSet.has(stem)) {
      this.mutedSet.delete(stem);
      refs.muteBtn.classList.remove('active');
    } else {
      this.mutedSet.add(stem);
      refs.muteBtn.classList.add('active');
    }
    this._applyGains();
  };

  AnalysePlayer.prototype._toggleSolo = function (stem) {
    const self = this;
    if (this.soloedStem === stem) {
      // Désactive le solo
      const refs = this._trackRefs[stem];
      refs.soloBtn.classList.remove('active');
      this.soloedStem = null;
    } else {
      // Active le solo (et désactive l'ancien)
      Object.keys(this._trackRefs).forEach(function (id) {
        self._trackRefs[id].soloBtn.classList.remove('active');
      });
      this._trackRefs[stem].soloBtn.classList.add('active');
      this.soloedStem = stem;
    }
    this._applyGains();
  };

  AnalysePlayer.prototype._setVolume = function (stem, val) {
    this.volumes[stem] = val;
    this._applyGains();
  };

  // ─── Speed (single + multitrack) ───────────────────────────────
  AnalysePlayer.prototype._setSpeed = function (value) {
    this.speed = value;
    const audios = this.audioEls;
    Object.keys(audios).forEach(function (id) {
      const a = audios[id];
      if (!a) return;
      // Re-set preservesPitch au cas où le browser l'aurait reset après un seek
      setPreservesPitch(a, true);
      try { a.playbackRate = value; } catch (e) {}
    });
    if (this.videoEl) { try { this.videoEl.playbackRate = value; } catch (e) {} }
    this.speedBtns.forEach(function (btn) {
      const v = Number(btn.getAttribute('data-speed'));
      btn.classList.toggle('active', v === value);
    });
  };

  // ─── EQ panel (mode single uniquement) ─────────────────────────
  AnalysePlayer.prototype._buildEqPanel = function () {
    const self = this;
    const panel = document.createElement('div');
    panel.className = 'mtp-eq-panel';

    const title = document.createElement('div');
    title.className = 'mtp-eq-title';
    title.textContent = 'EQ';
    panel.appendChild(title);

    const bands = document.createElement('div');
    bands.className = 'mtp-eq-bands';
    ['bass', 'mid', 'treble'].forEach(function (band) {
      const wrap = document.createElement('div');
      wrap.className = 'mtp-eq-band';
      wrap.setAttribute('data-band', band);

      const value = document.createElement('div');
      value.className = 'mtp-eq-value';
      value.textContent = '0 dB';

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.className = 'mtp-eq-slider';
      slider.min = '-12'; slider.max = '12'; slider.step = '0.5'; slider.value = '0';
      slider.setAttribute('aria-label', band);
      slider.addEventListener('input', function () {
        self._setEqGain(band, Number(slider.value));
      });
      slider.addEventListener('change', function () {
        // Snap à 0 dB si proche
        if (Math.abs(Number(slider.value)) < 0.5) self._setEqGain(band, 0);
      });
      slider.addEventListener('dblclick', function () { self._setEqGain(band, 0); });

      const label = document.createElement('div');
      label.className = 'mtp-eq-label';
      label.textContent = band === 'bass' ? 'Bass' : band === 'mid' ? 'Mid' : 'Treble';

      wrap.appendChild(value);
      wrap.appendChild(slider);
      wrap.appendChild(label);
      bands.appendChild(wrap);
    });
    panel.appendChild(bands);

    const presets = document.createElement('div');
    presets.className = 'mtp-eq-presets';
    [
      { id: 'vocal',  label: 'Vocal boost' },
      { id: 'bass',   label: 'Bass boost' },
      { id: 'reset',  label: 'Reset' },
    ].forEach(function (p) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mtp-eq-preset';
      btn.textContent = p.label;
      btn.title = p.label;
      btn.addEventListener('click', function () { self._applyEqPreset(p.id); });
      presets.appendChild(btn);
    });
    panel.appendChild(presets);

    return panel;
  };

  AnalysePlayer.prototype._setEqGain = function (band, value) {
    this.eqGains[band] = value;
    if (this.eqFilters[band]) this.eqFilters[band].gain.value = value;
    // Sync UI value + slider
    if (this.modal) {
      const bandEl = this.modal.querySelector('.mtp-eq-band[data-band="' + band + '"]');
      if (bandEl) {
        const slider = bandEl.querySelector('.mtp-eq-slider');
        const valueEl = bandEl.querySelector('.mtp-eq-value');
        if (slider && Number(slider.value) !== value) slider.value = String(value);
        if (valueEl) valueEl.textContent = fmtDb(value);
        bandEl.classList.toggle('boosted', value > 0.5);
        bandEl.classList.toggle('cut', value < -0.5);
      }
    }
  };

  AnalysePlayer.prototype._applyEqPreset = function (id) {
    const p = EQ_PRESETS[id];
    if (!p) return;
    this._setEqGain('bass', p.bass);
    this._setEqGain('mid', p.mid);
    this._setEqGain('treble', p.treble);
  };

  AnalysePlayer.prototype._applyGains = function () {
    const self = this;
    const ctxTime = this.audioCtx ? this.audioCtx.currentTime : 0;
    Object.keys(this.gainNodes).forEach(function (id) {
      const g = self.gainNodes[id];
      let target;
      if (self.soloedStem && self.soloedStem !== id) target = 0;
      else if (self.mutedSet.has(id)) target = 0;
      else target = self.volumes[id];
      try { g.gain.setTargetAtTime(target, ctxTime, 0.01); }
      catch (e) { g.gain.value = target; }
    });
  };

  // ─── Waveforms ────────────────────────────────────────────────
  AnalysePlayer.prototype._renderWaveformsFromCache = function () {
    const self = this;
    this.tracks.forEach(function (t) {
      const peaks = self.waveformsCache[t.id];
      if (Array.isArray(peaks) && peaks.length) {
        self.peaks[t.id] = peaks;
        self._drawWaveform(t.id, peaks, t.color);
      } else {
        self._drawSkeleton(t.id, t.color);
      }
    });
  };

  AnalysePlayer.prototype._renderWaveformsPlaceholders = function () {
    const self = this;
    this.tracks.forEach(function (t) {
      self._drawSkeleton(t.id, t.color);
    });
  };

  AnalysePlayer.prototype._drawWaveform = function (stem, peaks, color) {
    const canvas = this.canvases[stem];
    if (!canvas) return;
    // Resize canvas selon sa width réelle CSS (DPI-aware)
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || canvas.parentElement.clientWidth || 800;
    const cssH = canvas.clientHeight || 60;
    if (canvas.width !== Math.floor(cssW * dpr)) {
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const w = canvas.width;
    const h = canvas.height;
    const mid = h / 2;
    const len = peaks.length;
    const barWidth = Math.max(1, w / len);

    ctx.fillStyle = color || '#888';
    for (let i = 0; i < len; i++) {
      const p = peaks[i] || 0;
      const barH = Math.max(1, p * h * 0.92);
      ctx.fillRect(i * barWidth, mid - barH / 2, Math.max(1, barWidth - 0.5), barH);
    }
  };

  AnalysePlayer.prototype._drawSkeleton = function (stem, color) {
    const canvas = this.canvases[stem];
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || canvas.parentElement.clientWidth || 800;
    const cssH = canvas.clientHeight || 60;
    if (canvas.width !== Math.floor(cssW * dpr)) {
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Ligne fine au milieu = placeholder en attendant les peaks
    ctx.fillStyle = (color || '#888') + '40';
    ctx.fillRect(0, canvas.height / 2 - 1, canvas.width, 2);
  };

  // Expose globalement
  global.AnalysePlayer = AnalysePlayer;
  global.MULTITRACK_STEM_KEYS = STEM_KEYS;
})(window);
