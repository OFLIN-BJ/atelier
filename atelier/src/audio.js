// audio.js — la piste : montage non destructif sur la forme d'onde.
//
// Le montage est une liste de morceaux, joués bout à bout :
//   { de, a }      un morceau de l'enregistrement d'origine (secondes)
//   { silence }    un blanc (secondes)
// La forme d'onde affiche directement le RÉSULTAT de ce montage : un silence ajouté
// se voit comme un blanc, une partie supprimée disparaît. L'original n'est jamais modifié.
"use strict";

const Son = (() => {
  let source = null;        // Float32Array mono de l'original
  let taux = 48000;         // fréquence de l'original
  let dureeSource = 0;
  let pistes = [];          // le montage
  let resultat = new Float32Array(0);
  let pics = [];
  let canvas, ctx, zoneTemps;
  let selection = null;     // { a, b } dans le temps du résultat
  let curseur = 0;
  let decor = { fondu_entree: 0, fondu_sortie: 0 };
  let rappels = { surEdition: () => {}, surCurseur: () => {}, surMenu: () => {} };
  let glisse = null;
  let historique = [], refaire = [];
  let lecteur = null, urlLecteur = null, lecteurAJour = false, finLecture = null;

  const R = (x) => Math.round(x * 1000) / 1000;
  const longueur = (p) => (p.silence != null ? p.silence : p.a - p.de);
  const duree = () => resultat.length / taux;
  const fmt = (s) => {
    if (s == null || isNaN(s)) return "–";
    const m = Math.floor(s / 60);
    return `${m}:${(s % 60).toFixed(1).padStart(4, "0")}`;
  };

  // ------------------------------------------------------------ montage

  // Ancien format (debut / fin / silences) → morceaux
  function depuisEdition(ed) {
    if (Array.isArray(ed?.pistes) && ed.pistes.length) return ed.pistes.map((p) => ({ ...p }));
    const debut = ed?.debut || 0;
    const fin = ed?.fin ?? dureeSource;
    const silences = (ed?.silences || []).filter((s) => s.t > debut && s.t < fin).sort((x, y) => x.t - y.t);
    const res = [];
    let t = debut;
    for (const s of silences) {
      res.push({ de: R(t), a: R(s.t) }, { silence: R(Math.min(3, s.duree)) });
      t = s.t;
    }
    res.push({ de: R(t), a: R(fin) });
    return res;
  }

  function nettoyer(liste) {
    const res = [];
    for (const p of liste) {
      if (longueur(p) < 0.005) continue;
      const der = res[res.length - 1];
      if (der && der.silence != null && p.silence != null) der.silence = R(der.silence + p.silence);
      else if (der && der.silence == null && p.silence == null && Math.abs(der.a - p.de) < 0.001) der.a = p.a;
      else res.push({ ...p });
    }
    return res;
  }

  // Coupe le morceau qui contient l'instant t du résultat ; renvoie l'indice du morceau qui commence en t.
  function couperA(t) {
    let debut = 0;
    for (let i = 0; i < pistes.length; i++) {
      const p = pistes[i], l = longueur(p);
      if (t <= debut + 0.0005) return i;
      if (t < debut + l - 0.0005) {
        const k = t - debut;
        const g = p.silence != null ? { silence: R(k) } : { de: p.de, a: R(p.de + k) };
        const d = p.silence != null ? { silence: R(l - k) } : { de: R(p.de + k), a: p.a };
        pistes.splice(i, 1, g, d);
        return i + 1;
      }
      debut += l;
    }
    return pistes.length;
  }

  function memoriser() {
    historique.push(JSON.stringify(pistes));
    if (historique.length > 100) historique.shift();
    refaire = [];
  }

  function signaler() {
    rappels.surEdition(pistes.map((p) => ({ ...p })));
  }

  function appliquer(action) {
    memoriser();
    action();
    pistes = nettoyer(pistes);
    if (!pistes.length) pistes = [{ silence: 0.1 }];
    reconstruire();
    signaler();
  }

  function insererSilence(t, d) {
    selection = null;
    appliquer(() => {
      const i = couperA(Math.min(Math.max(0, t), duree()));
      pistes.splice(i, 0, { silence: R(Math.min(3, Math.max(0.05, d))) });
    });
  }

  function supprimerSelection() {
    if (!selection) return;
    const { a, b } = selection;
    selection = null;
    appliquer(() => {
      const i = couperA(a), j = couperA(b);
      pistes.splice(i, j - i);
    });
    curseur = Math.min(a, duree());
    rappels.surCurseur(curseur);
    dessiner();
  }

  function garderSelection() {
    if (!selection) return;
    const { a, b } = selection;
    selection = null;
    appliquer(() => {
      const i = couperA(a), j = couperA(b);
      pistes = pistes.slice(i, j);
    });
    curseur = 0;
    rappels.surCurseur(curseur);
    dessiner();
  }

  function reinitialiser() {
    selection = null;
    appliquer(() => { pistes = [{ de: 0, a: R(dureeSource) }]; });
  }

  function annuler() {
    if (!historique.length) return;
    refaire.push(JSON.stringify(pistes));
    pistes = JSON.parse(historique.pop());
    selection = null;
    reconstruire();
    signaler();
  }

  function retablir() {
    if (!refaire.length) return;
    historique.push(JSON.stringify(pistes));
    pistes = JSON.parse(refaire.pop());
    selection = null;
    reconstruire();
    signaler();
  }

  // ------------------------------------------------------------ résultat

  function reconstruire() {
    if (!source) return;
    const n = pistes.reduce((s, p) => s + Math.round(longueur(p) * taux), 0);
    resultat = new Float32Array(Math.max(1, n));
    let pos = 0;
    for (const p of pistes) {
      const l = Math.round(longueur(p) * taux);
      if (p.silence == null) {
        const i = Math.round(p.de * taux);
        resultat.set(source.subarray(i, Math.min(i + l, source.length)), pos);
      }
      pos += l;
    }
    lecteurAJour = false;
    if (selection && selection.b > duree()) selection = null;
    curseur = Math.min(curseur, duree());
    calculerPics();
    dessiner();
  }

  async function charger(octets, typeMime, edition) {
    arreter();
    const contexte = new AudioContext();
    let tampon;
    try {
      tampon = await contexte.decodeAudioData(octets.slice(0));
    } finally {
      contexte.close();
    }
    taux = tampon.sampleRate;
    dureeSource = tampon.duration;
    source = new Float32Array(tampon.length);
    for (let c = 0; c < tampon.numberOfChannels; c++) {
      const d = tampon.getChannelData(c);
      for (let i = 0; i < d.length; i++) source[i] += d[i] / tampon.numberOfChannels;
    }
    pistes = nettoyer(depuisEdition(edition));
    historique = [];
    refaire = [];
    selection = null;
    curseur = 0;
    rappels.surCurseur(0);
    reconstruire();
    return pistes.map((p) => ({ ...p }));
  }

  // ------------------------------------------------------------ dessin

  function init(c, t, r) {
    canvas = c;
    ctx = c.getContext("2d");
    zoneTemps = t;
    rappels = { ...rappels, ...r };
    new ResizeObserver(() => { calculerPics(); dessiner(); }).observe(canvas);
    canvas.addEventListener("mousedown", appui);
    window.addEventListener("mousemove", deplacement);
    window.addEventListener("mouseup", relache);
    canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (!source) return;
      const t = xVersTemps(e.offsetX);
      if (!(selection && t >= selection.a && t <= selection.b)) {
        selection = null;
        curseur = R(t);
        rappels.surCurseur(curseur);
      }
      dessiner();
      rappels.surMenu(e, { selection: !!selection, annuler: historique.length > 0, retablir: refaire.length > 0 });
    });
  }

  function calculerPics() {
    if (!canvas) return;
    const l = Math.max(1, Math.floor(canvas.clientWidth));
    const pas = Math.max(1, Math.floor(resultat.length / l));
    pics = new Array(l);
    for (let x = 0; x < l; x++) {
      let max = 0;
      for (let i = x * pas; i < (x + 1) * pas && i < resultat.length; i += 4) {
        const v = Math.abs(resultat[i]);
        if (v > max) max = v;
      }
      pics[x] = max;
    }
    const plafond = Math.max(0.05, ...pics);
    pics = pics.map((p) => p / plafond);
  }

  const xVersTemps = (x) => Math.min(Math.max(0, (x / canvas.clientWidth) * duree()), duree());
  const tempsVersX = (t) => (t / (duree() || 1)) * canvas.clientWidth;

  function dessiner() {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const l = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = l * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, l, h);
    if (!source) return;
    const style = getComputedStyle(document.documentElement);

    // morceaux : silences teintés, jonctions marquées
    let t = 0;
    ctx.font = "11px sans-serif";
    for (const p of pistes) {
      const x0 = tempsVersX(t), x1 = tempsVersX(t + longueur(p));
      if (p.silence != null) {
        ctx.fillStyle = "rgba(178,107,0,.14)";
        ctx.fillRect(x0, 0, x1 - x0, h);
        ctx.fillStyle = "#b26b00";
        if (x1 - x0 > 30) ctx.fillText(`blanc ${p.silence}s`, x0 + 3, h - 4);
      }
      if (t > 0) {
        ctx.fillStyle = "rgba(127,127,127,.55)";
        ctx.fillRect(x0, 0, 1, h);
      }
      t += longueur(p);
    }

    const xa = selection ? tempsVersX(selection.a) : -1, xb = selection ? tempsVersX(selection.b) : -1;
    if (selection) {
      ctx.fillStyle = style.getPropertyValue("--selection");
      ctx.fillRect(xa, 0, xb - xa, h);
    }
    for (let x = 0; x < pics.length; x++) {
      const hauteur = pics[x] > 0.002 ? Math.max(1, pics[x] * (h - 16)) : 1;
      ctx.fillStyle = x >= xa && x <= xb ? style.getPropertyValue("--onde-sel") : style.getPropertyValue("--onde");
      ctx.fillRect(x, (h - hauteur) / 2, 1, hauteur);
    }

    // fondus du fichier final
    ctx.fillStyle = "rgba(0,0,0,.16)";
    const fe = tempsVersX(decor.fondu_entree || 0);
    if (fe > 0) { ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(fe, 0); ctx.lineTo(0, h); ctx.closePath(); ctx.fill(); }
    const fs = tempsVersX(decor.fondu_sortie || 0);
    if (fs > 0) { ctx.beginPath(); ctx.moveTo(l, 0); ctx.lineTo(l - fs, 0); ctx.lineTo(l, h); ctx.closePath(); ctx.fill(); }

    ctx.fillStyle = "#2c6fbb";
    ctx.fillRect(tempsVersX(curseur) - 0.5, 0, 1.5, h);
    if (lecteur && !lecteur.paused) {
      ctx.fillStyle = "#c0392b";
      ctx.fillRect(tempsVersX(lecteur.currentTime), 0, 2, h);
    }
    const sel = selection
      ? `sélection ${fmt(selection.a)} → ${fmt(selection.b)} (${(selection.b - selection.a).toFixed(2)} s) · clic droit pour agir`
      : `curseur ${fmt(curseur)} · glisser pour sélectionner, clic droit pour agir`;
    zoneTemps.innerHTML = `<span>0:00.0</span><span>${sel}</span><span>${fmt(duree())}</span>`;
  }

  // glisser = sélectionner ; clic = placer le curseur
  function appui(e) {
    if (!source || e.button !== 0) return;
    glisse = { depart: e.offsetX, bouge: false };
  }
  function deplacement(e) {
    if (!glisse) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.min(Math.max(0, e.clientX - rect.left), rect.width);
    if (Math.abs(x - glisse.depart) > 3) {
      glisse.bouge = true;
      const a = xVersTemps(glisse.depart), b = xVersTemps(x);
      selection = { a: R(Math.min(a, b)), b: R(Math.max(a, b)) };
      dessiner();
    }
  }
  function relache() {
    if (!glisse) return;
    if (!glisse.bouge) {
      selection = null;
      curseur = R(xVersTemps(glisse.depart));
      rappels.surCurseur(curseur);
      if (lecteur && !lecteur.paused) lecteur.currentTime = curseur;
    }
    glisse = null;
    dessiner();
  }

  // ------------------------------------------------------------ lecture (vitesse d'écoute sans changer la voix)

  function wav(donnees, frequence) {
    const n = donnees.length;
    const vue = new DataView(new ArrayBuffer(44 + n * 2));
    const ecrire = (pos, txt) => [...txt].forEach((c, i) => vue.setUint8(pos + i, c.charCodeAt(0)));
    ecrire(0, "RIFF"); vue.setUint32(4, 36 + n * 2, true); ecrire(8, "WAVE");
    ecrire(12, "fmt "); vue.setUint32(16, 16, true); vue.setUint16(20, 1, true); vue.setUint16(22, 1, true);
    vue.setUint32(24, frequence, true); vue.setUint32(28, frequence * 2, true); vue.setUint16(32, 2, true); vue.setUint16(34, 16, true);
    ecrire(36, "data"); vue.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const v = Math.max(-1, Math.min(1, donnees[i]));
      vue.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    return new Uint8Array(vue.buffer);
  }

  function preparerLecteur() {
    if (lecteur && lecteurAJour) return;
    if (lecteur) lecteur.pause();
    if (urlLecteur) URL.revokeObjectURL(urlLecteur);
    urlLecteur = URL.createObjectURL(new Blob([wav(resultat, taux)], { type: "audio/wav" }));
    lecteur = new window.Audio(urlLecteur);
    lecteur.preservesPitch = true;
    lecteurAJour = true;
  }

  function boucle() {
    if (!lecteur || lecteur.paused) return dessiner();
    if (finLecture != null && lecteur.currentTime >= finLecture) {
      lecteur.pause();
      return dessiner();
    }
    dessiner();
    requestAnimationFrame(boucle);
  }

  function lire(debut, fin, vitesse) {
    if (!source) return;
    preparerLecteur();
    lecteur.playbackRate = vitesse || 1;
    lecteur.currentTime = debut;
    finLecture = fin;
    lecteur.play();
    requestAnimationFrame(boucle);
  }
  const lireSelection = (v) => (selection ? lire(selection.a, selection.b, v) : lire(curseur, null, v));
  const lireTout = (v) => lire(0, null, v);
  function arreter() {
    if (lecteur) lecteur.pause();
    dessiner();
  }

  // ------------------------------------------------------------ rendus

  // WAV 16 kHz mono quand ffmpeg n'est pas là : montage + volume + fondus
  // (le débruitage, l'égalisation et la vitesse du fichier demandent ffmpeg).
  async function rendreWav(edition = {}) {
    const f = 16000;
    const hors = new OfflineAudioContext(1, Math.max(1, Math.ceil(duree() * f)), f);
    const b = hors.createBuffer(1, resultat.length, taux);
    b.copyToChannel(resultat, 0);
    const src = hors.createBufferSource();
    src.buffer = b;
    src.connect(hors.destination);
    src.start();
    const pcm = (await hors.startRendering()).getChannelData(0);
    const gain = Math.pow(10, (edition.gain_db || 0) / 20);
    const fe = Math.round((edition.fondu_entree || 0) * f), fs = Math.round((edition.fondu_sortie || 0) * f);
    const N = pcm.length;
    for (let i = 0; i < N; i++) {
      let g = gain;
      if (fe && i < fe) g *= i / fe;
      if (fs && i > N - fs) g *= (N - i) / fs;
      pcm[i] *= g;
    }
    return wav(pcm, f);
  }

  // Forme d'onde d'un son déjà rendu (onglet Sortie)
  async function dessinerResultat(toile, octets) {
    const contexte = new AudioContext();
    let b;
    try {
      b = await contexte.decodeAudioData(octets.slice(0));
    } finally {
      contexte.close();
    }
    const dpr = window.devicePixelRatio || 1;
    const l = toile.clientWidth, h = toile.clientHeight;
    toile.width = l * dpr;
    toile.height = h * dpr;
    const c = toile.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, l, h);
    const d = b.getChannelData(0);
    const pas = Math.max(1, Math.floor(d.length / l));
    c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--onde-sel");
    for (let x = 0; x < l; x++) {
      let max = 0;
      for (let i = x * pas; i < (x + 1) * pas && i < d.length; i += 4) max = Math.max(max, Math.abs(d[i]));
      const hh = Math.max(1, max * (h - 6));
      c.fillRect(x, (h - hh) / 2, 1, hh);
    }
    return b.duration;
  }

  function lireBlob(octets, type, vitesse) {
    const a = new window.Audio(URL.createObjectURL(new Blob([octets], { type })));
    a.preservesPitch = true;
    a.playbackRate = vitesse || 1;
    a.onended = () => URL.revokeObjectURL(a.src);
    a.play();
    return a;
  }

  function definirDecor(d) {
    decor = { fondu_entree: d.fondu_entree || 0, fondu_sortie: d.fondu_sortie || 0 };
    dessiner();
  }

  return {
    init, charger, lireSelection, lireTout, arreter, rendreWav, lireBlob, dessinerResultat, definirDecor, fmt,
    insererSilence, supprimerSelection, garderSelection, reinitialiser, annuler, retablir,
    get pistes() { return pistes.map((p) => ({ ...p })); },
    get selection() { return selection ? { ...selection } : null; },
    get curseur() { return curseur; },
    get duree() { return duree(); },
    get dureeSource() { return dureeSource; },
  };
})();
