// moteur.js — le moteur audio unique de l'Atelier.
//
// Règle d'or : CE QUE TU ENTENDS = CE QUI SORT.
// L'écoute et l'export passent par la même fonction `graphe()` (sur un AudioContext pour l'écoute,
// sur un OfflineAudioContext pour l'export) et lisent le même montage `mix`.
//
//   original          l'enregistrement capturé, jamais modifié (touche W)
//   sources           par source (clé "" = l'enregistrement capturé, "prise-…" = une prise au micro) :
//                       brut       le son tel qu'enregistré
//                       traite     débruité / à la vitesse / à la hauteur voulues (préparé par ffmpeg)
//                       sansEffets à la vitesse voulue seulement (Maj+W)
//   mix               le montage : clips posés sur la piste, avec leur gain et leurs fondus
//   graphe            mix → égaliseur (6 filtres) → normalisation × volume général → sortie
//
// Un clip : { id, t, de, a, gain_db, fondu_in, fondu_out, inverse }
//   src      source du clip : absent = l'enregistrement capturé, sinon le nom d'une prise au micro
//   t        position sur la piste (secondes du résultat)
//   de, a    morceau de l'enregistrement d'origine (secondes de l'original)
// À la vitesse v, le clip dure (a − de) / v sur la piste.
"use strict";

const Moteur = (() => {
  const ANTI_CLIC = 0.004; // micro-fondu automatique à chaque bord de clip (évite les « clics »)
  let ctx = null;
  let original = null;            // { donnees: Float32Array, taux, duree }
  const sources = new Map();      // clé → { brut, traite, sansEffets, pics }
  let edition = { clips: [], vitesse: 1, gain_db: 0, normaliser: false, egaliseur: null };
  let mix = null, mixSansEffets = null;
  let gainNorm = 1;
  let lecture = null;             // { noeud, gain, mode, depart, offset, fin, boucle }
  let analyseur = null;
  let rappelFin = () => {};

  const dB = (x) => Math.pow(10, (x || 0) / 20);
  const longueur = (c) => (c.a - c.de) / (edition.vitesse || 1);
  const contexte = () => (ctx ||= new AudioContext({ latencyHint: "interactive" }));

  // ------------------------------------------------------------ chargement

  async function decoder(octets) {
    const b = await contexte().decodeAudioData(octets.slice(0));
    const d = new Float32Array(b.length);
    for (let c = 0; c < b.numberOfChannels; c++) {
      const x = b.getChannelData(c);
      for (let i = 0; i < x.length; i++) d[i] += x[i] / b.numberOfChannels;
    }
    return { donnees: d, taux: b.sampleRate, duree: b.duration };
  }

  async function chargerOriginal(octets) {
    arreter();
    original = await decoder(octets);
    sources.clear();
    sources.set("", { brut: original, traite: original, sansEffets: null, pics: construirePics(original) });
    return original.duree;
  }

  // Une prise au micro (ou toute autre source du montage)
  async function ajouterSource(cle, octets) {
    const brut = await decoder(octets);
    sources.set(cle, { brut, traite: brut, sansEffets: null, pics: construirePics(brut) });
    return brut.duree;
  }

  async function definirSource(octets, sansEffets, cle = "", remixerApres = true) {
    const s = sources.get(cle);
    if (!s) return;
    s.traite = octets ? await decoder(octets) : s.brut;
    s.sansEffets = sansEffets ? await decoder(sansEffets) : null;
    s.pics = construirePics(s.traite);
    if (remixerApres) remixer();
  }

  // Pics min/max par blocs de 16, 32, 64… échantillons : la forme d'onde reste nette à tout zoom.
  function construirePics(son) {
    const d = son.donnees;
    const pics = [];
    let taille = 16, prec = null;
    while (true) {
      const n = Math.ceil(d.length / taille);
      const mn = new Float32Array(n), mx = new Float32Array(n);
      if (!prec) {
        for (let b = 0; b < n; b++) {
          let a = 1, z = -1;
          for (let i = b * 16, f = Math.min(d.length, i + 16); i < f; i++) {
            const v = d[i];
            if (v < a) a = v;
            if (v > z) z = v;
          }
          mn[b] = a; mx[b] = z;
        }
      } else {
        for (let b = 0; b < n; b++) {
          const i = 2 * b, j = Math.min(i + 1, prec.mn.length - 1);
          mn[b] = Math.min(prec.mn[i], prec.mn[j]);
          mx[b] = Math.max(prec.mx[i], prec.mx[j]);
        }
      }
      prec = { taille, mn, mx };
      pics.push(prec);
      if (n <= 64) break;
      taille *= 2;
    }
    return pics;
  }

  // [min, max] de la source entre deux positions (secondes de la source traitée)
  function crete(t0, t1, cle = "") {
    const s = sources.get(cle || "");
    if (!s) return [0, 0];
    const d = s.traite.donnees, r = s.traite.taux, pics = s.pics;
    let i0 = Math.max(0, Math.floor(t0 * r)), i1 = Math.min(d.length, Math.ceil(t1 * r));
    if (i1 <= i0) i1 = Math.min(d.length, i0 + 1);
    if (i0 >= d.length) return [0, 0];
    const n = i1 - i0;
    if (n < 32) {
      let a = 1, z = -1;
      for (let i = i0; i < i1; i++) { const v = d[i]; if (v < a) a = v; if (v > z) z = v; }
      return [a, z];
    }
    let niv = pics[0];
    for (const p of pics) { if (p.taille * 2 <= n) niv = p; else break; }
    const b0 = Math.floor(i0 / niv.taille), b1 = Math.min(niv.mn.length, Math.ceil(i1 / niv.taille));
    let a = 1, z = -1;
    for (let b = b0; b < b1; b++) { if (niv.mn[b] < a) a = niv.mn[b]; if (niv.mx[b] > z) z = niv.mx[b]; }
    return [a, z];
  }

  // ------------------------------------------------------------ montage

  // choix : "traite" (ce qu'on entend) ou "sansEffets" (Maj+W)
  function rendreMix(choix, avecGains) {
    if (!original) return null;
    const v = edition.vitesse || 1, r = original.taux;
    const fin = edition.clips.reduce((m, c) => Math.max(m, c.t + longueur(c)), 0);
    const sortie = new Float32Array(Math.max(1, Math.ceil(fin * r)));
    for (const c of edition.clips) {
      const s = sources.get(c.src || "");
      if (!s) continue;
      // sans effets : la version « vitesse seule », ou le brut si la vitesse est normale
      const d = (choix === "sansEffets" ? s.sansEffets || ((edition.vitesse || 1) === 1 ? s.brut : s.traite) : s.traite).donnees;
      const N = Math.round(longueur(c) * r);
      const i0 = Math.round(c.t * r), s0 = Math.round((c.de / v) * r);
      const sFin = Math.round((c.a / v) * r) - 1; // clip inversé : on part de la fin du morceau
      const g = avecGains ? dB(c.gain_db) : 1;
      const fi = Math.max(1, Math.round(Math.max(c.fondu_in || 0, ANTI_CLIC) * r));
      const fo = Math.max(1, Math.round(Math.max(c.fondu_out || 0, ANTI_CLIC) * r));
      for (let k = 0; k < N; k++) {
        const e = c.inverse ? sFin - k : s0 + k, o = i0 + k;
        if (e < 0 || e >= d.length) continue;
        if (o >= sortie.length) break;
        let w = g;
        if (k < fi) w *= Math.sin((k / fi) * Math.PI / 2);
        if (k > N - fo) w *= Math.sin(((N - k) / fo) * Math.PI / 2);
        sortie[o] += d[e] * w;
      }
    }
    return { donnees: sortie, taux: r, duree: sortie.length / r };
  }

  function remixer() {
    if (!original) return;
    mix = rendreMix("traite", true);
    mixSansEffets = null;
    gainNorm = edition.normaliser ? gainNormalisation(mix) : 1;
    if (lecture && lecture.mode !== "original") relancer();
    else majGain();
  }

  function definirEdition(ed) {
    edition = { clips: ed.clips || [], vitesse: ed.vitesse || 1, gain_db: ed.gain_db || 0, normaliser: !!ed.normaliser, egaliseur: ed.egaliseur || null };
    remixer();
  }

  // Volume général seul : pas besoin de refaire le montage
  function definirVolume(gain_db) {
    edition.gain_db = gain_db || 0;
    majGain();
  }

  const gainSortie = () => gainNorm * dB(edition.gain_db);
  function majGain() {
    if (lecture && lecture.mode === "traite") lecture.gain.gain.setTargetAtTime(gainSortie(), contexte().currentTime, 0.01);
  }

  // ------------------------------------------------------------ normalisation (BS.1770, cible −18 LUFS)

  function biquad(x, b0, b1, b2, a1, a2) {
    const y = new Float32Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  }

  function sonie(d, r) {
    // pondération K : plateau aigu (+4 dB vers 1,7 kHz) puis passe-haut à 38 Hz
    let G = 3.99984, f0 = 1681.974, Q = 0.7071752;
    let K = Math.tan(Math.PI * f0 / r), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    let x = biquad(d, (Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0,
      2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
    f0 = 38.13547; Q = 0.5003270; K = Math.tan(Math.PI * f0 / r); a0 = 1 + K / Q + K * K;
    x = biquad(x, 1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0);
    const bloc = Math.round(0.4 * r), pas = Math.round(0.1 * r), z = [];
    for (let i = 0; i + bloc <= x.length; i += pas) {
      let s = 0;
      for (let k = i; k < i + bloc; k++) s += x[k] * x[k];
      z.push(s / bloc);
    }
    if (!z.length) return -70;
    const L = (m) => -0.691 + 10 * Math.log10(m || 1e-12);
    let g = z.filter((m) => L(m) > -70);
    if (!g.length) return -70;
    const rel = L(g.reduce((a, b) => a + b, 0) / g.length) - 10;
    g = g.filter((m) => L(m) > rel);
    return L(g.reduce((a, b) => a + b, 0) / (g.length || 1));
  }

  function gainNormalisation(m) {
    if (!m || m.donnees.length < m.taux * 0.4) return 1;
    let crete = 0;
    for (const v of m.donnees) crete = Math.max(crete, Math.abs(v));
    const L = sonie(m.donnees, m.taux);
    if (L <= -69) return 1;
    // −18 LUFS, sans dépasser −1 dBFS en crête
    return Math.min(dB(-18 - L), crete > 0 ? dB(-1) / crete : 1);
  }

  // ------------------------------------------------------------ le graphe (écoute ET export)

  function graphe(c, tampon, gain, eq) {
    const src = c.createBufferSource();
    src.buffer = tampon;
    let noeud = src;
    const filtres = [];
    if (eq && eq.actif) {
      for (const b of eq.bandes) {
        const f = c.createBiquadFilter();
        f.type = b.type;
        f.frequency.value = b.f;
        f.gain.value = b.g || 0;
        f.Q.value = b.q || 0.7;
        noeud.connect(f);
        noeud = f;
        filtres.push(f);
      }
    }
    const g = c.createGain();
    g.gain.value = gain;
    noeud.connect(g);
    return { src, sortie: g, filtres };
  }

  // L'égaliseur change pendant l'écoute : on règle les filtres en place (sans coupure)
  function definirEgaliseur(eq) {
    const avant = edition.egaliseur;
    edition.egaliseur = eq;
    if (!lecture || lecture.mode !== "traite") return;
    const memeForme = !!avant?.actif === !!eq?.actif && lecture.filtres.length === (eq?.actif ? eq.bandes.length : 0);
    if (!memeForme) return relancer();
    const t = contexte().currentTime;
    eq?.bandes?.forEach((b, i) => {
      const f = lecture.filtres[i];
      f.frequency.setTargetAtTime(b.f, t, 0.015);
      f.gain.setTargetAtTime(b.g || 0, t, 0.015);
      f.Q.setTargetAtTime(b.q || 0.7, t, 0.015);
    });
  }

  function tamponDe(c, m) {
    const b = c.createBuffer(1, m.donnees.length, m.taux);
    b.copyToChannel(m.donnees, 0);
    return b;
  }

  // ------------------------------------------------------------ correspondance piste ↔ original (touche W)

  function versOriginal(t) {
    const v = edition.vitesse || 1;
    const tries = edition.clips.filter((c) => !c.src).sort((x, y) => x.t - y.t);
    for (const c of tries) {
      if (t < c.t) return c.de;
      if (t < c.t + longueur(c)) return c.inverse ? c.a - (t - c.t) * v : c.de + (t - c.t) * v;
    }
    const der = tries[tries.length - 1];
    return der ? der.a : t;
  }

  function depuisOriginal(s) {
    const v = edition.vitesse || 1;
    const tries = edition.clips.filter((c) => !c.src).sort((x, y) => x.t - y.t);
    for (const c of tries) if (s >= c.de && s < c.a) return c.t + (c.inverse ? c.a - s : s - c.de) / v;
    const suivant = edition.clips.filter((c) => !c.src && c.de > s).sort((x, y) => x.de - y.de)[0];
    return suivant ? suivant.t : duree();
  }

  // ------------------------------------------------------------ lecture

  const duree = () => (mix ? mix.duree : 0);

  function demarrer(mode, offset, fin, boucle) {
    const c = contexte();
    if (c.state === "suspended") c.resume();
    let m, gain = 1, eq = null;
    if (mode === "original") m = original;
    else if (mode === "sans-effets") m = (mixSansEffets ||= rendreMix("sansEffets", false));
    else { m = mix; gain = gainSortie(); eq = edition.egaliseur; }
    if (!m) return;
    const { src, sortie, filtres } = graphe(c, tamponDe(c, m), gain, eq);
    analyseur ||= Object.assign(c.createAnalyser(), { fftSize: 2048 });
    sortie.connect(analyseur);
    sortie.connect(c.destination);
    offset = Math.max(0, Math.min(offset, m.duree));
    if (boucle && mode !== "original") {
      src.loop = true;
      src.loopStart = boucle.a;
      src.loopEnd = boucle.b;
      if (offset < boucle.a || offset >= boucle.b) offset = boucle.a;
    }
    const l = { noeud: src, gain: sortie, filtres, mode, depart: c.currentTime, offset, fin, boucle };
    src.onended = () => {
      if (lecture === l) {
        lecture = null;
        rappelFin(mode === "original" ? null : Math.min(position(l), duree()));
      }
    };
    src.start(0, offset, fin != null && !boucle ? Math.max(0, fin - offset) : undefined);
    lecture = l;
  }

  function position(l = lecture) {
    if (!l) return null;
    let p = l.offset + (contexte().currentTime - l.depart);
    if (l.boucle) {
      const { a, b } = l.boucle;
      if (p >= b) p = a + ((p - a) % (b - a));
    }
    return p;
  }

  // Position sur la piste (même quand on écoute l'original avec W)
  function positionPiste() {
    if (!lecture) return null;
    const p = position();
    return lecture.mode === "original" ? depuisOriginal(p) : p;
  }

  function arreterNoeud() {
    if (!lecture) return;
    const l = lecture;
    lecture = null;
    try { l.noeud.onended = null; l.noeud.stop(); } catch {}
    l.gain.disconnect();
  }

  function lire(offset, fin = null, boucle = null) {
    arreterNoeud();
    demarrer("traite", offset, fin, boucle);
  }

  function arreter() {
    const p = positionPiste();
    arreterNoeud();
    return p;
  }

  function relancer() {
    if (!lecture) return;
    const { mode, fin, boucle } = lecture;
    const p = position();
    arreterNoeud();
    demarrer(mode, p, fin, boucle);
  }

  // W enfoncé : l'original brut, au même moment de la phrase. W relâché : retour au montage.
  function basculerOriginal(oui, tDepart) {
    if (oui) {
      const enCours = lecture && lecture.mode !== "original";
      const t = enCours ? position() : tDepart;
      const info = enCours ? { fin: lecture.fin, boucle: lecture.boucle } : null;
      arreterNoeud();
      demarrer("original", versOriginal(t), null, null);
      if (lecture) lecture.reprise = info;
      return true;
    }
    if (!lecture || lecture.mode !== "original") return false;
    const reprise = lecture.reprise;
    const t = depuisOriginal(position());
    arreterNoeud();
    if (reprise) {
      // la lecture était en cours avant W : elle continue sur le montage
      const fin = reprise.fin != null && t >= reprise.fin ? null : reprise.fin;
      demarrer("traite", t, fin, reprise.boucle);
      return true;
    }
    return false;
  }

  // Maj+W : mêmes coupes et fondus, mais sans débruitage, gains ni normalisation
  function basculerSansEffets(oui) {
    if (!lecture) return;
    const p = position();
    const { fin, boucle } = lecture;
    if (oui && lecture.mode === "traite") { arreterNoeud(); demarrer("sans-effets", p, fin, boucle); }
    if (!oui && lecture.mode === "sans-effets") { arreterNoeud(); demarrer("traite", p, fin, boucle); }
  }

  // Niveau de crête du moment (vu-mètre), entre 0 et 1+
  const tampAnalyse = new Float32Array(2048);
  function niveau() {
    if (!analyseur || !lecture) return 0;
    analyseur.getFloatTimeDomainData(tampAnalyse);
    let m = 0;
    for (const v of tampAnalyse) m = Math.max(m, Math.abs(v));
    return m;
  }

  // Silences du montage (ce qu'on entend) : instants où couper pour obtenir une phrase par clip.
  // Seuil adaptatif : bruit de fond (20e centile de l'énergie) + 10 dB, entre −55 et −28 dBFS.
  function silences({ dureeMin = 0.35, marge = 0.12 } = {}) {
    if (!mix) return [];
    const d = mix.donnees, r = mix.taux, pas = Math.round(0.02 * r);
    const db = [];
    for (let i = 0; i + pas <= d.length; i += pas) {
      let s = 0;
      for (let k = i; k < i + pas; k++) s += d[k] * d[k];
      db.push(10 * Math.log10(s / pas + 1e-12));
    }
    if (db.length < 10) return [];
    const tries = [...db].sort((a, b) => a - b);
    const seuil = Math.min(-28, Math.max(-55, tries[Math.floor(tries.length * 0.2)] + 10));
    const coupes = [];
    let debut = -1;
    for (let i = 0; i <= db.length; i++) {
      const calme = i < db.length && db[i] < seuil;
      if (calme && debut < 0) debut = i;
      if (!calme && debut >= 0) {
        const a = debut * 0.02, b = i * 0.02;
        // ni au tout début ni à la toute fin : seulement entre deux passages parlés
        if (b - a >= dureeMin && a > marge && b < mix.duree - marge) coupes.push(Math.round(((a + b) / 2) * 1000) / 1000);
        debut = -1;
      }
    }
    return coupes;
  }

  // Spectre de ce qu'on entend (pour l'égaliseur)
  let tampSpectre = null;
  function spectre() {
    if (!analyseur || !lecture) return null;
    tampSpectre ||= new Uint8Array(analyseur.frequencyBinCount);
    analyseur.getByteFrequencyData(tampSpectre);
    return { donnees: tampSpectre, taux: contexte().sampleRate };
  }

  // ------------------------------------------------------------ export : le même graphe, hors ligne

  async function rendreWav() {
    if (!mix) throw new Error("rien à rendre");
    const c = new OfflineAudioContext(1, mix.donnees.length, mix.taux);
    const { src, sortie } = graphe(c, tamponDe(c, mix), gainSortie(), edition.egaliseur);
    sortie.connect(c.destination);
    src.start();
    const pcm = (await c.startRendering()).getChannelData(0);
    return wav(pcm, mix.taux);
  }

  function wav(donnees, frequence) {
    const n = donnees.length;
    const vue = new DataView(new ArrayBuffer(44 + n * 2));
    const ecrire = (pos, txt) => [...txt].forEach((ch, i) => vue.setUint8(pos + i, ch.charCodeAt(0)));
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

  return {
    chargerOriginal, ajouterSource, definirSource, remixer, wav, definirEdition, definirVolume, crete,
    lire, arreter, basculerOriginal, definirEgaliseur, spectre, silences, basculerSansEffets, niveau, rendreWav, versOriginal, depuisOriginal,
    surFin(f) { rappelFin = f; },
    get enLecture() { return !!lecture; },
    get mode() { return lecture?.mode || null; },
    get position() { return positionPiste(); },
    get duree() { return duree(); },
    get dureeOriginal() { return original ? original.duree : 0; },
    dureeSource(cle) { return sources.get(cle || "")?.brut.duree || 0; },
    get cles() { return [...sources.keys()]; },
    get gainAffiche() { return gainSortie(); },
    get pret() { return !!original; },
  };
})();
