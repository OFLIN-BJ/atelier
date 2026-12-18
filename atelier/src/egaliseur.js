// egaliseur.js — l'égaliseur graphique, façon BandLab : une courbe, six points à glisser,
// le spectre de ce qu'on entend derrière. Les mêmes filtres servent à l'écoute et à l'export
// (voir Moteur.graphe), donc la courbe dit exactement ce qui sortira.
//
//   glisser un point     fréquence (gauche / droite) et gain (haut / bas)
//   molette sur un point largeur de la bande (Q)
//   double-clic          remettre la bande à zéro
"use strict";

const Egaliseur = (() => {
  const FMIN = 20, FMAX = 20000, GMAX = 18;
  const DEFAUT = [
    { type: "highpass", f: 20, g: 0, q: 0.7 },
    { type: "lowshelf", f: 150, g: 0, q: 0.7 },
    { type: "peaking", f: 450, g: 0, q: 1 },
    { type: "peaking", f: 1500, g: 0, q: 1 },
    { type: "peaking", f: 4000, g: 0, q: 1 },
    { type: "highshelf", f: 9000, g: 0, q: 0.7 },
  ];
  const NOMS = ["Coupe-bas", "Graves", "Bas-médiums", "Médiums", "Présence", "Aigus"];
  // Préréglages pensés pour la voix parlée
  const PRESETS = {
    plat: { nom: "Plat", g: [0, 0, 0, 0, 0, 0] },
    claire: { nom: "Voix claire", hp: 90, g: [0, -2, -2.5, 0, 3, 2] },
    chaude: { nom: "Voix chaude", hp: 60, g: [0, 3, 1, 0, -1, -2] },
    grave: { nom: "Moins de grave / vent", hp: 140, g: [0, -4, 0, 0, 1, 0] },
    sifflante: { nom: "Moins de « s » sifflants", g: [0, 0, 0, 0, 0, 0], f: { 4: 6500 }, q: { 4: 2.5 }, g4: -6 },
    radio: { nom: "Radio", hp: 120, g: [0, 2, -2, 3, 2, -3], f: { 3: 2500, 4: 5000, 5: 10000 } },
    telephone: { nom: "Téléphone", hp: 400, g: [0, 0, 0, 5, 0, -24], f: { 5: 3400 } },
  };

  let canvas, g2d, rappels = { surChange() {} };
  let eq = neuf();
  let couleurs = {};
  let geste = null, survol = -1;
  const hors = new OfflineAudioContext(1, 128, 48000);
  const N = 256;
  const freqs = new Float32Array(N), mag = new Float32Array(N), phase = new Float32Array(N);
  for (let i = 0; i < N; i++) freqs[i] = FMIN * Math.pow(FMAX / FMIN, i / (N - 1));

  function neuf() {
    return { actif: true, bandes: DEFAUT.map((b) => ({ ...b })) };
  }

  function preset(cle) {
    const p = PRESETS[cle];
    const e = neuf();
    e.bandes.forEach((b, i) => {
      b.g = p.g[i] || 0;
      if (p.f?.[i]) b.f = p.f[i];
      if (p.q?.[i]) b.q = p.q[i];
    });
    if (p.hp) e.bandes[0].f = p.hp;
    if (p.g4) e.bandes[4].g = p.g4;
    return e;
  }

  // ---------------------------------------------------------------- géométrie
  const l = () => canvas.clientWidth, h = () => canvas.clientHeight;
  const xDe = (f) => (Math.log(f / FMIN) / Math.log(FMAX / FMIN)) * l();
  const fDe = (x) => FMIN * Math.pow(FMAX / FMIN, Math.min(1, Math.max(0, x / l())));
  const yDe = (g) => h() / 2 - (g / GMAX) * (h() / 2 - 12);
  const gDe = (y) => Math.max(-GMAX, Math.min(GMAX, ((h() / 2 - y) / (h() / 2 - 12)) * GMAX));
  const point = (b) => ({ x: xDe(b.f), y: b.type === "highpass" ? yDe(0) : yDe(b.g) });

  function reponse() {
    const total = new Float32Array(N).fill(0);
    for (const b of eq.bandes) {
      const f = hors.createBiquadFilter();
      f.type = b.type;
      f.frequency.value = b.f;
      f.gain.value = b.g || 0;
      f.Q.value = b.q || 0.7;
      f.getFrequencyResponse(freqs, mag, phase);
      for (let i = 0; i < N; i++) total[i] += 20 * Math.log10(Math.max(1e-6, mag[i]));
    }
    return total;
  }

  // ---------------------------------------------------------------- dessin
  function lireCouleurs() {
    const s = getComputedStyle(document.documentElement);
    const v = (n) => s.getPropertyValue(n).trim();
    couleurs = { accent: v("--accent"), texte: v("--texte"), discret: v("--discret"), grille: v("--piste-grille"),
      doux: v("--accent-doux"), spectre: v("--piste-onde"), police: getComputedStyle(document.body).fontFamily };
    dessiner();
  }

  function dessiner(spectre) {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const L = l(), H = h();
    if (canvas.width !== Math.round(L * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(L * dpr);
      canvas.height = Math.round(H * dpr);
    }
    g2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    g2d.clearRect(0, 0, L, H);
    g2d.font = `10.5px ${couleurs.police}`;

    // grille : fréquences et gains
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(xDe(f)) + 0.5;
      g2d.fillStyle = couleurs.grille;
      g2d.fillRect(x, 0, 1, H);
      g2d.fillStyle = couleurs.discret;
      g2d.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x + 3, H - 4);
    }
    for (const g of [-12, -6, 0, 6, 12]) {
      const y = Math.round(yDe(g)) + 0.5;
      g2d.fillStyle = couleurs.grille;
      g2d.fillRect(0, y, L, g === 0 ? 1.5 : 1);
      g2d.fillStyle = couleurs.discret;
      g2d.fillText(`${g > 0 ? "+" : ""}${g}`, 3, y - 3);
    }

    // spectre de ce qu'on entend
    if (spectre && spectre.donnees) {
      const { donnees, taux } = spectre;
      g2d.beginPath();
      g2d.moveTo(0, H);
      for (let x = 0; x < L; x += 2) {
        const f = fDe(x);
        const i = Math.min(donnees.length - 1, Math.round((f / (taux / 2)) * donnees.length));
        g2d.lineTo(x, H - (donnees[i] / 255) * H * 0.85);
      }
      g2d.lineTo(L, H);
      g2d.closePath();
      g2d.fillStyle = couleurs.spectre;
      g2d.globalAlpha = 0.12;
      g2d.fill();
      g2d.globalAlpha = 1;
    }

    // courbe
    const r = reponse();
    g2d.beginPath();
    for (let i = 0; i < N; i++) {
      const x = xDe(freqs[i]), y = yDe(Math.max(-GMAX - 6, Math.min(GMAX + 6, r[i])));
      i ? g2d.lineTo(x, y) : g2d.moveTo(x, y);
    }
    g2d.strokeStyle = eq.actif ? couleurs.accent : couleurs.discret;
    g2d.lineWidth = 2.2;
    g2d.stroke();
    g2d.lineTo(L, yDe(0));
    g2d.lineTo(0, yDe(0));
    g2d.closePath();
    g2d.fillStyle = eq.actif ? couleurs.doux : "transparent";
    g2d.fill();

    // points
    eq.bandes.forEach((b, i) => {
      const p = point(b);
      const actif = i === survol || geste?.i === i;
      g2d.beginPath();
      g2d.arc(p.x, p.y, actif ? 10 : 8.5, 0, Math.PI * 2);
      g2d.fillStyle = eq.actif ? couleurs.accent : couleurs.discret;
      g2d.fill();
      g2d.fillStyle = "#fff";
      g2d.font = `700 10px ${couleurs.police}`;
      g2d.textAlign = "center";
      g2d.fillText(String(i + 1), p.x, p.y + 3.5);
      g2d.textAlign = "left";
    });

    // bulle d'info
    const k = geste?.i ?? survol;
    if (k >= 0) {
      const b = eq.bandes[k], p = point(b);
      const txt = `${NOMS[k]} · ${b.f >= 1000 ? (b.f / 1000).toFixed(2).replace(".", ",") + " kHz" : Math.round(b.f) + " Hz"}` +
        (b.type === "highpass" ? "" : ` · ${b.g > 0 ? "+" : ""}${b.g.toFixed(1).replace(".", ",")} dB`);
      g2d.font = `600 11px ${couleurs.police}`;
      const lt = g2d.measureText(txt).width + 16;
      const bx = Math.min(L - lt - 4, Math.max(4, p.x - lt / 2)), by = p.y > 40 ? p.y - 34 : p.y + 16;
      g2d.fillStyle = couleurs.texte;
      g2d.beginPath();
      g2d.roundRect(bx, by, lt, 20, 7);
      g2d.fill();
      g2d.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--fond");
      g2d.fillText(txt, bx + 8, by + 14);
    }
  }

  // ---------------------------------------------------------------- souris
  function pos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function touche(x, y) {
    let meilleur = -1, d = 16;
    eq.bandes.forEach((b, i) => {
      const p = point(b);
      const dd = Math.hypot(p.x - x, p.y - y);
      if (dd < d) { d = dd; meilleur = i; }
    });
    return meilleur;
  }
  const signaler = (fini) => rappels.surChange(copie(), fini);
  const copie = () => ({ actif: eq.actif, bandes: eq.bandes.map((b) => ({ ...b })) });

  function brancher() {
    canvas.addEventListener("pointerdown", (e) => {
      const { x, y } = pos(e);
      const i = touche(x, y);
      if (i < 0 || e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      geste = { i };
      dessiner();
    });
    canvas.addEventListener("pointermove", (e) => {
      const { x, y } = pos(e);
      if (!geste) {
        const s = touche(x, y);
        if (s !== survol) { survol = s; canvas.style.cursor = s >= 0 ? "grab" : "default"; dessiner(); }
        return;
      }
      const b = eq.bandes[geste.i];
      b.f = Math.round(Math.max(FMIN, Math.min(FMAX, fDe(x))));
      if (b.type !== "highpass") b.g = Math.round(gDe(y) * 2) / 2;
      if (!eq.actif) eq.actif = true;
      dessiner();
      signaler(false);
    });
    const finir = () => {
      if (!geste) return;
      geste = null;
      dessiner();
      signaler(true);
    };
    canvas.addEventListener("pointerup", finir);
    canvas.addEventListener("pointercancel", finir);
    canvas.addEventListener("pointerleave", () => { if (!geste && survol >= 0) { survol = -1; dessiner(); } });
    canvas.addEventListener("dblclick", (e) => {
      const i = touche(pos(e).x, pos(e).y);
      if (i < 0) return;
      eq.bandes[i] = { ...DEFAUT[i] };
      dessiner();
      signaler(true);
    });
    let minuterie = null;
    canvas.addEventListener("wheel", (e) => {
      const i = touche(pos(e).x, pos(e).y);
      if (i < 0) return;
      e.preventDefault();
      const b = eq.bandes[i];
      b.q = Math.round(Math.max(0.3, Math.min(8, b.q * (e.deltaY < 0 ? 1.15 : 1 / 1.15))) * 100) / 100;
      dessiner();
      signaler(false);
      clearTimeout(minuterie);
      minuterie = setTimeout(() => signaler(true), 350);
    }, { passive: false });
  }

  function init(c, r) {
    canvas = c;
    g2d = c.getContext("2d");
    rappels = { ...rappels, ...r };
    brancher();
    new ResizeObserver(() => dessiner()).observe(canvas);
    lireCouleurs();
  }

  return {
    init, dessiner, lireCouleurs, neuf, preset, PRESETS,
    definir(e) { eq = e && Array.isArray(e.bandes) && e.bandes.length === DEFAUT.length ? { actif: e.actif !== false, bandes: e.bandes.map((b) => ({ ...b })) } : neuf(); dessiner(); },
    get valeur() { return copie(); },
  };
})();
