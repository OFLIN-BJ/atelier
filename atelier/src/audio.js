// audio.js — forme d'onde, sélection, lecture (ralentie sans changer la voix), rendu WAV.
"use strict";

const Son = (() => {
  let element = null;      // <audio> pour la lecture
  let tampon = null;       // AudioBuffer décodé (forme d'onde, rendu WAV)
  let pics = [];
  let canvas, ctx, zoneTemps;
  let selection = { debut: 0, fin: null };
  let finLecture = null;
  let auChangement = () => {};
  let glisse = null;

  const fmt = (s) => {
    if (s == null || isNaN(s)) return "–";
    const m = Math.floor(s / 60);
    return `${m}:${(s % 60).toFixed(1).padStart(4, "0")}`;
  };
  const duree = () => (tampon ? tampon.duration : 0);
  const finEffective = () => (selection.fin == null ? duree() : selection.fin);

  function init(c, t, rappel) {
    canvas = c;
    ctx = c.getContext("2d");
    zoneTemps = t;
    auChangement = rappel;
    new ResizeObserver(() => { calculerPics(); dessiner(); }).observe(canvas);
    canvas.addEventListener("mousedown", appui);
    window.addEventListener("mousemove", deplacement);
    window.addEventListener("mouseup", relache);
  }

  async function charger(octets, typeMime, edition) {
    arreter();
    if (element) URL.revokeObjectURL(element.src);
    element = new window.Audio(URL.createObjectURL(new Blob([octets], { type: typeMime || "audio/webm" })));
    element.preservesPitch = true;
    const contexte = new AudioContext();
    try {
      tampon = await contexte.decodeAudioData(octets.slice(0));
    } finally {
      contexte.close();
    }
    selection = { debut: edition?.debut || 0, fin: edition?.fin ?? null };
    calculerPics();
    dessiner();
  }

  function calculerPics() {
    if (!tampon || !canvas) return;
    const largeur = Math.max(1, Math.floor(canvas.clientWidth));
    const donnees = tampon.getChannelData(0);
    const pas = Math.max(1, Math.floor(donnees.length / largeur));
    pics = new Array(largeur);
    for (let x = 0; x < largeur; x++) {
      let max = 0;
      const debut = x * pas;
      for (let i = debut; i < debut + pas && i < donnees.length; i += 4) {
        const v = Math.abs(donnees[i]);
        if (v > max) max = v;
      }
      pics[x] = max;
    }
    const plafond = Math.max(0.05, ...pics);
    pics = pics.map((p) => p / plafond);
  }

  const xVersTemps = (x) => (x / canvas.clientWidth) * duree();
  const tempsVersX = (t) => (t / (duree() || 1)) * canvas.clientWidth;

  function dessiner() {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const l = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = l * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, l, h);
    if (!tampon) return;
    const style = getComputedStyle(document.documentElement);
    const xa = tempsVersX(selection.debut), xb = tempsVersX(finEffective());
    ctx.fillStyle = style.getPropertyValue("--selection");
    ctx.fillRect(xa, 0, xb - xa, h);
    for (let x = 0; x < pics.length; x++) {
      const hauteur = Math.max(1, pics[x] * (h - 10));
      ctx.fillStyle = x >= xa && x <= xb ? style.getPropertyValue("--onde-sel") : style.getPropertyValue("--onde");
      ctx.fillRect(x, (h - hauteur) / 2, 1, hauteur);
    }
    ctx.fillStyle = style.getPropertyValue("--onde-sel");
    ctx.fillRect(xa - 1, 0, 2, h);
    ctx.fillRect(xb - 1, 0, 2, h);
    if (element && !element.paused) {
      ctx.fillStyle = "#c0392b";
      ctx.fillRect(tempsVersX(element.currentTime), 0, 2, h);
    }
    zoneTemps.innerHTML =
      `<span>0:00.0</span><span>sélection ${fmt(selection.debut)} → ${fmt(finEffective())} ` +
      `(${(finEffective() - selection.debut).toFixed(1)} s)</span><span>${fmt(duree())}</span>`;
  }

  // Glisser pour sélectionner ; attraper un bord pour l'ajuster ; clic simple = se placer.
  function appui(e) {
    if (!tampon) return;
    const x = e.offsetX;
    const xa = tempsVersX(selection.debut), xb = tempsVersX(finEffective());
    if (Math.abs(x - xa) < 7) glisse = { bord: "debut" };
    else if (Math.abs(x - xb) < 7) glisse = { bord: "fin" };
    else glisse = { depart: x, bouge: false };
  }
  function deplacement(e) {
    if (!glisse) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.min(Math.max(0, e.clientX - rect.left), rect.width);
    const t = xVersTemps(x);
    if (glisse.bord === "debut") selection.debut = Math.min(t, finEffective() - 0.05);
    else if (glisse.bord === "fin") selection.fin = Math.max(t, selection.debut + 0.05);
    else if (Math.abs(x - glisse.depart) > 3) {
      glisse.bouge = true;
      const a = xVersTemps(glisse.depart);
      selection = { debut: Math.min(a, t), fin: Math.max(a, t) };
    }
    dessiner();
  }
  function relache(e) {
    if (!glisse) return;
    if (!glisse.bord && !glisse.bouge && element) {
      element.currentTime = xVersTemps(glisse.depart);
    } else {
      if (selection.fin != null && selection.fin >= duree() - 0.02) selection.fin = null;
      selection.debut = Math.max(0, Math.round(selection.debut * 100) / 100);
      if (selection.fin != null) selection.fin = Math.round(selection.fin * 100) / 100;
      auChangement({ ...selection });
    }
    glisse = null;
    dessiner();
  }

  function boucle() {
    if (!element || element.paused) return dessiner();
    if (finLecture != null && element.currentTime >= finLecture) {
      element.pause();
      return dessiner();
    }
    dessiner();
    requestAnimationFrame(boucle);
  }

  function lire(debut, fin, vitesse) {
    if (!element) return;
    element.playbackRate = vitesse || 1;
    element.currentTime = debut;
    finLecture = fin;
    element.play();
    requestAnimationFrame(boucle);
  }
  const lireSelection = (v) => lire(selection.debut, finEffective(), v);
  const lireTout = (v) => lire(0, null, v);
  function arreter() {
    if (element) element.pause();
    dessiner();
  }

  function toutGarder() {
    selection = { debut: 0, fin: null };
    auChangement({ ...selection });
    dessiner();
  }

  // Rendu de la sélection en WAV 16 kHz mono (quand ffmpeg n'est pas là).
  async function rendreWav() {
    const debut = selection.debut, fin = finEffective();
    const taux = 16000;
    const n = Math.max(1, Math.ceil((fin - debut) * taux));
    const hors = new OfflineAudioContext(1, n, taux);
    const src = hors.createBufferSource();
    src.buffer = tampon;
    src.connect(hors.destination);
    src.start(0, debut, fin - debut);
    const rendu = (await hors.startRendering()).getChannelData(0);
    const vue = new DataView(new ArrayBuffer(44 + n * 2));
    const ecrire = (pos, txt) => [...txt].forEach((c, i) => vue.setUint8(pos + i, c.charCodeAt(0)));
    ecrire(0, "RIFF"); vue.setUint32(4, 36 + n * 2, true); ecrire(8, "WAVE");
    ecrire(12, "fmt "); vue.setUint32(16, 16, true); vue.setUint16(20, 1, true); vue.setUint16(22, 1, true);
    vue.setUint32(24, taux, true); vue.setUint32(28, taux * 2, true); vue.setUint16(32, 2, true); vue.setUint16(34, 16, true);
    ecrire(36, "data"); vue.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const v = Math.max(-1, Math.min(1, rendu[i]));
      vue.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
    return new Uint8Array(vue.buffer);
  }

  function lireBlob(octets, type, vitesse) {
    const a = new window.Audio(URL.createObjectURL(new Blob([octets], { type })));
    a.preservesPitch = true;
    a.playbackRate = vitesse || 1;
    a.onended = () => URL.revokeObjectURL(a.src);
    a.play();
    return a;
  }

  return { init, charger, lireSelection, lireTout, arreter, toutGarder, rendreWav, lireBlob, fmt,
    get selection() { return { ...selection }; } };
})();
