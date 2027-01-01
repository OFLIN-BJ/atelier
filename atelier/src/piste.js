// piste.js — la piste de montage, façon BandLab : règle, zoom, clips qu'on coupe, déplace,
// rogne et fond, sélection de plage, aimant, marqueurs, presse-papiers, annuler / rétablir.
//
// Un clip peut être « inversé » (inverse: true) : son morceau d'original est lu à l'envers.
//
// Souris :
//   en-tête du clip        glisser = déplacer (avec les autres clips choisis)
//   bords du clip          glisser = rogner
//   poignées rondes        glisser = fondu d'entrée / de sortie
//   corps, vide, règle     glisser = sélectionner une plage ; clic = curseur (+ choisir le clip)
//   molette                défiler    Ctrl+molette = zoom    Alt+molette = hauteur de l'onde
//   Alt pendant un glissement : sans aimant
"use strict";

const Piste = (() => {
  const RH = 30;     // hauteur de la règle
  const HH = 20;     // en-tête des clips
  const MARGE = 10;
  const PAS_REGLE = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];

  let canvas, g2d, barre, pouce;
  let clips = [], marqueurs = [], vitesse = 1, gainVue = 1;
  let pps = 100, debut = 0, ampli = 1;
  let curseur = 0, selection = null, choisis = new Set();
  let aimant = true, boucle = false;
  let historique = [], refaire = [];
  let pressePapiers = null;
  let geste = null, modifEnCours = false;
  let couleurs = {};
  let compteur = 0;
  let enregistrement = null;      // { t, duree } pendant une prise au micro
  let rappels = { surEdition() {}, surSelection() {}, surCurseur() {}, ecouter() {}, info() {} };

  const R = (x) => Math.round(x * 10000) / 10000;
  const borne = (v, a, b) => Math.min(b, Math.max(a, v));
  const len = (c) => (c.a - c.de) / vitesse;
  const fin = (c) => c.t + len(c);
  const nouvelId = () => "c" + Date.now().toString(36) + (compteur++).toString(36);
  const largeur = () => canvas.clientWidth;
  const hauteur = () => canvas.clientHeight;
  const X = (t) => (t - debut) * pps;
  const T = (x) => debut + x / pps;
  const haut = () => RH + MARGE;
  const bas = () => hauteur() - MARGE;
  const dureeTotale = () => clips.reduce((m, c) => Math.max(m, fin(c)), 0);
  const etendue = () => Math.max(dureeTotale() + 1, curseur + 1, largeur() / pps);
  const dB = (x) => Math.pow(10, (x || 0) / 20);

  function fmt(s, dec = 3) {
    if (s == null || isNaN(s)) return "–";
    const neg = s < 0;
    s = Math.abs(s);
    const m = Math.floor(s / 60);
    const sec = (s - m * 60).toFixed(dec).padStart(dec ? dec + 3 : 2, "0");
    return `${neg ? "−" : ""}${m}:${sec}`;
  }

  // ------------------------------------------------------------ état, historique

  const instantane = () => JSON.stringify({ clips, marqueurs });
  function memoriser() {
    historique.push(instantane());
    if (historique.length > 300) historique.shift();
    refaire = [];
  }

  function signaler() {
    nettoyer();
    rappels.surEdition({ clips: clips.map((c) => ({ ...c })), marqueurs: [...marqueurs] });
    signalerSelection();
    dessiner();
  }

  function signalerSelection() {
    const un = choisis.size === 1 ? clips.find((c) => choisis.has(c.id)) : null;
    rappels.surSelection({ clip: un ? { ...un, duree: len(un) } : null, nb: choisis.size, selection });
    infos();
  }

  function action(f) {
    memoriser();
    const r = f();
    signaler();
    return r;
  }

  function annuler() {
    if (!historique.length) return;
    refaire.push(instantane());
    ({ clips, marqueurs } = JSON.parse(historique.pop()));
    choisis = new Set([...choisis].filter((id) => clips.some((c) => c.id === id)));
    signaler();
  }
  function retablir() {
    if (!refaire.length) return;
    historique.push(instantane());
    ({ clips, marqueurs } = JSON.parse(refaire.pop()));
    choisis = new Set([...choisis].filter((id) => clips.some((c) => c.id === id)));
    signaler();
  }

  function nettoyer() {
    clips = clips.filter((c) => len(c) > 0.005);
    for (const c of clips) {
      c.t = R(Math.max(0, c.t));
      const l = len(c);
      c.fondu_in = borne(c.fondu_in || 0, 0, l);
      c.fondu_out = borne(c.fondu_out || 0, 0, l - c.fondu_in);
      c.gain_db = c.gain_db || 0;
    }
    clips.sort((a, b) => a.t - b.t);
    marqueurs = [...new Set(marqueurs.map(R))].filter((m) => m >= 0).sort((a, b) => a - b);
  }

  // ------------------------------------------------------------ opérations sur les clips

  // Coupe un clip à l'instant t (strictement à l'intérieur) : [gauche, droite]
  function trancher(c, t) {
    const k = (t - c.t) * vitesse;
    if (c.inverse) {
      // lu à l'envers : la partie de gauche est la FIN du morceau d'original
      const coupe = R(c.a - k);
      return [{ ...c, de: coupe, fondu_out: 0 }, { ...c, id: nouvelId(), t: R(t), a: coupe, fondu_in: 0 }];
    }
    const coupe = R(c.de + k);
    const g = { ...c, a: coupe, fondu_out: 0 };
    const d = { ...c, id: nouvelId(), t: R(t), de: coupe, fondu_in: 0 };
    return [g, d];
  }

  function portion(c, a, b) {
    const [de, fin_] = c.inverse
      ? [c.a - (b - c.t) * vitesse, c.a - (a - c.t) * vitesse]
      : [c.de + (a - c.t) * vitesse, c.de + (b - c.t) * vitesse];
    return {
      ...c, t: R(a),
      de: R(de), a: R(fin_),
      fondu_in: a > c.t + 1e-4 ? 0 : c.fondu_in, fondu_out: b < fin(c) - 1e-4 ? 0 : c.fondu_out,
    };
  }

  function couperA(t, filtre = () => true) {
    const res = [];
    let n = 0;
    for (const c of clips) {
      if (filtre(c) && t > c.t + 1e-4 && t < fin(c) - 1e-4) { res.push(...trancher(c, t)); n++; }
      else res.push(c);
    }
    clips = res;
    return n;
  }

  // Ce qu'on pose recouvre ce qui est dessous (comme dans BandLab)
  function ecraser(ids) {
    const poses = clips.filter((c) => ids.has(c.id));
    let autres = clips.filter((c) => !ids.has(c.id));
    for (const p of poses) {
      const a = p.t, b = fin(p), res = [];
      for (const o of autres) {
        const oa = o.t, ob = fin(o);
        if (ob <= a + 1e-4 || oa >= b - 1e-4) { res.push(o); continue; }
        if (oa < a - 1e-4) res.push(trancher(o, a)[0]);
        if (ob > b + 1e-4) res.push(trancher(o, b)[1]);
      }
      autres = res;
    }
    clips = [...autres, ...poses];
  }

  function effacerPlage(a, b) {
    couperA(a);
    couperA(b);
    clips = clips.filter((c) => !(c.t >= a - 1e-4 && fin(c) <= b + 1e-4));
  }

  function decaler(apres, d) {
    for (const c of clips) if (c.t >= apres - 1e-4) c.t = R(c.t + d);
    marqueurs = marqueurs.map((m) => (m >= apres - 1e-4 ? R(m + d) : m));
  }

  const clipsChoisis = () => clips.filter((c) => choisis.has(c.id));

  function diviser(t = curseur) {
    const cible = choisis.size ? (c) => choisis.has(c.id) : () => true;
    if (!clips.some((c) => cible(c) && t > c.t + 1e-4 && t < fin(c) - 1e-4)) return false;
    action(() => couperA(t, cible));
    return true;
  }

  function copier() {
    if (selection) {
      const { a, b } = selection;
      const parts = clips
        .filter((c) => Math.min(fin(c), b) - Math.max(c.t, a) > 0.005)
        .map((c) => { const p = portion(c, Math.max(c.t, a), Math.min(fin(c), b)); p.t = R(p.t - a); return p; });
      pressePapiers = { clips: parts, duree: b - a };
    } else if (choisis.size) {
      const sel = clipsChoisis();
      const m = Math.min(...sel.map((c) => c.t));
      pressePapiers = { clips: sel.map((c) => ({ ...c, t: R(c.t - m) })), duree: Math.max(...sel.map(fin)) - m };
    } else return false;
    return pressePapiers.clips.length > 0;
  }

  // La portion à sortir en nouvelle entrée : la plage sélectionnée, sinon les clips choisis.
  // Les clips sont ramenés au début ; de / a = bornes dans l'enregistrement d'origine.
  function portionPourEntree() {
    let parts, a, b;
    if (selection) {
      ({ a, b } = selection);
      parts = clips
        .filter((c) => Math.min(fin(c), b) - Math.max(c.t, a) > 0.005)
        .map((c) => portion(c, Math.max(c.t, a), Math.min(fin(c), b)));
    } else if (choisis.size) {
      parts = clipsChoisis().map((c) => ({ ...c }));
      a = Math.min(...parts.map((c) => c.t));
      b = Math.max(...parts.map(fin));
    } else return null;
    if (!parts.length) return null;
    const depart = Math.min(...parts.map((c) => c.t));
    return {
      clips: parts.map((c) => ({ ...c, id: nouvelId(), t: R(c.t - depart) })),
      marqueurs: marqueurs.filter((m) => m >= depart && m <= b).map((m) => R(m - depart)),
      de: Math.min(...parts.map((c) => c.de)),
      a: Math.max(...parts.map((c) => c.a)),
      duree: b - depart,
    };
  }

  function supprimer() {
    if (selection) {
      const { a, b } = selection;
      selection = null;
      action(() => effacerPlage(a, b));
      return true;
    }
    if (!choisis.size) return false;
    action(() => { clips = clips.filter((c) => !choisis.has(c.id)); choisis.clear(); });
    return true;
  }

  function couper() {
    return copier() && supprimer();
  }

  function coller(t = curseur) {
    if (!pressePapiers?.clips.length) return false;
    action(() => {
      const nouveaux = pressePapiers.clips.map((c) => ({ ...c, id: nouvelId(), t: R(t + c.t) }));
      clips.push(...nouveaux);
      choisis = new Set(nouveaux.map((c) => c.id));
      ecraser(choisis);
      selection = null;
      curseur = R(t + pressePapiers.duree);
    });
    rappels.surCurseur(curseur, false);
    return true;
  }

  function supprimerResserrer() {
    if (selection) {
      const { a, b } = selection;
      selection = null;
      action(() => {
        effacerPlage(a, b);
        marqueurs = marqueurs.filter((m) => m < a || m > b);
        decaler(b, -(b - a));
        curseur = a;
      });
      return true;
    }
    if (!choisis.size) return false;
    action(() => {
      for (const c of clipsChoisis().sort((x, y) => y.t - x.t)) {
        const [debutC, l] = [c.t, len(c)];
        clips = clips.filter((x) => x.id !== c.id);
        decaler(debutC + l, -l);
      }
      choisis.clear();
    });
    return true;
  }

  function garderSelection() {
    if (!selection) return false;
    const { a, b } = selection;
    selection = null;
    action(() => {
      effacerPlage(0, a);
      effacerPlage(b, Infinity);
      clips = clips.filter((c) => c.t >= a - 1e-4);
      for (const c of clips) c.t = R(c.t - a);
      marqueurs = marqueurs.filter((m) => m >= a && m <= b).map((m) => R(m - a));
      curseur = 0;
    });
    ajuster();
    return true;
  }

  function dupliquer() {
    if (!choisis.size) return false;
    action(() => {
      const sel = clipsChoisis();
      const m = Math.min(...sel.map((c) => c.t)), M = Math.max(...sel.map(fin));
      const copies = sel.map((c) => ({ ...c, id: nouvelId(), t: R(c.t + (M - m)) }));
      clips.push(...copies);
      choisis = new Set(copies.map((c) => c.id));
      ecraser(choisis);
    });
    return true;
  }

  // Inverser : la plage (ou les clips choisis) est lue à l'envers, et ses clips en miroir
  function inverser() {
    let a, b;
    if (selection) ({ a, b } = selection);
    else if (choisis.size) { const s = clipsChoisis(); a = Math.min(...s.map((c) => c.t)); b = Math.max(...s.map(fin)); }
    else return false;
    if (!clips.some((c) => Math.min(fin(c), b) - Math.max(c.t, a) > 0.005)) return false;
    action(() => {
      couperA(a);
      couperA(b);
      for (const c of clips) {
        if (c.t < a - 1e-4 || fin(c) > b + 1e-4) continue;
        c.t = R(a + (b - fin(c)));
        c.inverse = !c.inverse;
        [c.fondu_in, c.fondu_out] = [c.fondu_out, c.fondu_in];
      }
      marqueurs = marqueurs.map((m) => (m > a && m < b ? R(a + b - m) : m));
    });
    return true;
  }

  // Coupe tous les clips aux instants donnés (découpage automatique en phrases)
  function decouperAux(instants) {
    if (!instants.length) return 0;
    let n = 0;
    action(() => { for (const t of instants) n += couperA(t); });
    return n;
  }

  function insererSilence(t, d) {
    action(() => { couperA(t); decaler(t, d); });
  }

  function marqueur(t = curseur) {
    action(() => {
      const i = marqueurs.findIndex((m) => Math.abs(m - t) < 2 / pps);
      if (i >= 0) marqueurs.splice(i, 1);
      else marqueurs.push(R(t));
    });
  }

  function toutSelectionner() {
    choisis = new Set(clips.map((c) => c.id));
    signalerSelection();
    dessiner();
  }

  function deselectionner() {
    choisis.clear();
    selection = null;
    signalerSelection();
    dessiner();
  }

  // Réglages du clip choisi (gain, fondus) : fini = le geste est terminé → une seule étape d'annulation
  function reglerClip(id, champ, valeur, fini) {
    const c = clips.find((x) => x.id === id);
    if (!c) return;
    if (!modifEnCours) { memoriser(); modifEnCours = true; }
    c[champ] = valeur;
    if (fini) { modifEnCours = false; signaler(); }
    else dessiner();
  }

  // ------------------------------------------------------------ vue

  function borner() {
    pps = borne(pps, Math.max(2, largeur() / (Math.max(dureeTotale(), 0.5) * 1.6)), 40000);
    debut = borne(debut, 0, Math.max(0, etendue() - largeur() / pps));
  }

  function zoomer(f, ancre = curseur) {
    const xa = X(ancre);
    const ancreVisible = xa >= 0 && xa <= largeur();
    const point = ancreVisible ? ancre : T(largeur() / 2);
    const xp = X(point);
    pps *= f;
    borner();
    debut = point - xp / pps;
    borner();
    dessiner();
  }

  function ajuster() {
    pps = largeur() / (Math.max(dureeTotale(), 0.5) * 1.04);
    debut = 0;
    borner();
    dessiner();
  }

  function zoomSelection() {
    let a, b;
    if (selection) ({ a, b } = selection);
    else if (choisis.size) { const s = clipsChoisis(); a = Math.min(...s.map((c) => c.t)); b = Math.max(...s.map(fin)); }
    else return false;
    pps = largeur() / ((b - a) * 1.1);
    borner();
    debut = a - (b - a) * 0.05;
    borner();
    dessiner();
    return true;
  }

  // Suit la tête de lecture pendant l'écoute
  function suivre(p) {
    const vue = largeur() / pps;
    if (p > debut + vue * 0.9 || p < debut) { debut = p - vue * 0.1; borner(); }
  }

  // ------------------------------------------------------------ aimant

  function cibles(exclus = new Set()) {
    const s = [0, curseur, ...marqueurs];
    for (const c of clips) if (!exclus.has(c.id)) s.push(c.t, fin(c));
    if (selection) s.push(selection.a, selection.b);
    return s;
  }
  function aimanter(t, liste, sans) {
    if (!aimant || sans) return { t, colle: false };
    let meilleur = t, d = 8 / pps, colle = false;
    for (const v of liste) if (Math.abs(v - t) < d) { d = Math.abs(v - t); meilleur = v; colle = true; }
    return { t: meilleur, colle };
  }

  // ------------------------------------------------------------ souris

  function zone(x, y) {
    if (y < RH) {
      for (let i = 0; i < marqueurs.length; i++) if (Math.abs(X(marqueurs[i]) - x) < 6) return { type: "marqueur", i };
      return { type: "regle" };
    }
    for (let i = clips.length - 1; i >= 0; i--) {
      const c = clips[i];
      const x0 = X(c.t), x1 = X(fin(c));
      if (x < x0 - 4 || x > x1 + 4 || y < haut() || y > bas()) continue;
      if (y < haut() + HH) {
        const xi = x0 + Math.max(c.fondu_in * pps, 7), xo = x1 - Math.max(c.fondu_out * pps, 7);
        if (Math.abs(x - xi) < 7 && x1 - x0 > 30) return { type: "fondu-in", c };
        if (Math.abs(x - xo) < 7 && x1 - x0 > 30) return { type: "fondu-out", c };
      }
      if (y >= haut() + HH) {
        if (x - x0 < 6) return { type: "bord-g", c };
        if (x1 - x < 6) return { type: "bord-d", c };
      }
      if (x < x0 || x > x1) continue;
      return { type: y < haut() + HH ? "deplacer" : "corps", c };
    }
    return { type: "vide" };
  }

  const CURSEURS = {
    "fondu-in": "ew-resize", "fondu-out": "ew-resize", "bord-g": "w-resize", "bord-d": "e-resize",
    deplacer: "grab", corps: "text", vide: "text", regle: "pointer", marqueur: "ew-resize",
  };

  function pos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function appui(e) {
    if (!Moteur.pret) return;
    canvas.focus();
    if (e.button !== 0) return;
    const { x, y } = pos(e);
    const z = zone(x, y);
    const ctrl = e.ctrlKey || e.metaKey;
    canvas.setPointerCapture(e.pointerId);
    if (z.type === "marqueur") {
      geste = { type: "marqueur", i: z.i, avant: instantane(), bouge: false };
    } else if (z.type === "deplacer") {
      if (ctrl) { choisis.has(z.c.id) ? choisis.delete(z.c.id) : choisis.add(z.c.id); }
      else if (!choisis.has(z.c.id)) choisis = new Set([z.c.id]);
      selection = null;
      const ids = new Set(choisis);
      geste = { type: "deplacer", x0: x, avant: instantane(), ids, t0: new Map(clipsChoisis().map((c) => [c.id, c.t])), bouge: false, c: z.c };
      canvas.style.cursor = "grabbing";
      signalerSelection();
    } else if (z.type === "bord-g" || z.type === "bord-d" || z.type === "fondu-in" || z.type === "fondu-out") {
      if (!choisis.has(z.c.id)) choisis = new Set([z.c.id]);
      geste = { type: z.type, c: z.c, origine: { ...z.c }, avant: instantane(), bouge: false };
      signalerSelection();
    } else {
      const t = borne(T(x), 0, etendue());
      geste = { type: "plage", x0: x, t0: aimanter(t, cibles(), e.altKey).t, c: z.c || null, ctrl, bouge: false };
    }
    dessiner();
  }

  function deplacement(e) {
    const { x, y } = pos(e);
    if (!geste) {
      canvas.style.cursor = Moteur.pret ? CURSEURS[zone(x, y).type] : "default";
      return;
    }
    if (Math.abs(x - (geste.x0 ?? x)) > 3) geste.bouge = true;
    const sans = e.altKey;
    const t = T(x);
    switch (geste.type) {
      case "plage": {
        if (!geste.bouge) return;
        const b = aimanter(borne(t, 0, etendue()), cibles(), sans).t;
        selection = { a: R(Math.min(geste.t0, b)), b: R(Math.max(geste.t0, b)) };
        if (selection.b - selection.a < 0.001) selection = null;
        infos();
        break;
      }
      case "deplacer": {
        if (!geste.bouge) return;
        const dt = (x - geste.x0) / pps;
        const sel = clipsChoisis();
        const m0 = Math.min(...sel.map((c) => geste.t0.get(c.id)));
        const lg = Math.max(...sel.map((c) => geste.t0.get(c.id) + len(c))) - m0;
        let nd = Math.max(-m0, dt);
        const liste = cibles(geste.ids);
        const a1 = aimanter(m0 + nd, liste, sans), a2 = aimanter(m0 + nd + lg, liste, sans);
        if (a1.colle && (!a2.colle || Math.abs(a1.t - (m0 + nd)) <= Math.abs(a2.t - (m0 + nd + lg)))) nd = a1.t - m0;
        else if (a2.colle) nd = a2.t - lg - m0;
        nd = Math.max(-m0, nd);
        for (const c of sel) c.t = R(geste.t0.get(c.id) + nd);
        break;
      }
      case "bord-g": {
        geste.bouge = true;
        const o = geste.origine, c = geste.c;
        let nt = aimanter(t, cibles(new Set([c.id])), sans).t;
        const marge = o.inverse ? (Moteur.dureeSource(o.src) - o.a) / vitesse : o.de / vitesse;
        nt = Math.max(0, borne(nt, o.t - marge, fin(o) - 0.02));
        c.t = R(nt);
        if (o.inverse) c.a = R(o.a - (nt - o.t) * vitesse);
        else c.de = R(o.de + (nt - o.t) * vitesse);
        break;
      }
      case "bord-d": {
        geste.bouge = true;
        const o = geste.origine, c = geste.c;
        let nf = aimanter(t, cibles(new Set([c.id])), sans).t;
        if (o.inverse) {
          nf = borne(nf, o.t + 0.02, o.t + o.a / vitesse);
          c.de = R(o.a - (nf - o.t) * vitesse);
        } else {
          nf = borne(nf, o.t + 0.02, o.t + (Moteur.dureeSource(o.src) - o.de) / vitesse);
          c.a = R(o.de + (nf - o.t) * vitesse);
        }
        break;
      }
      case "fondu-in": {
        geste.bouge = true;
        const c = geste.c;
        c.fondu_in = R(borne(t - c.t, 0, len(c) - c.fondu_out));
        break;
      }
      case "fondu-out": {
        geste.bouge = true;
        const c = geste.c;
        c.fondu_out = R(borne(fin(c) - t, 0, len(c) - c.fondu_in));
        break;
      }
      case "marqueur": {
        geste.bouge = true;
        marqueurs[geste.i] = R(Math.max(0, aimanter(t, [0, curseur, ...clips.flatMap((c) => [c.t, fin(c)])], sans).t));
        break;
      }
    }
    // défilement automatique au bord pendant un glissement
    if (x > largeur() - 20) { debut += 6 / pps; borner(); }
    if (x < 20 && debut > 0) { debut -= 6 / pps; borner(); }
    dessiner();
  }

  function relache(e) {
    if (!geste) return;
    const g = geste;
    geste = null;
    canvas.style.cursor = "";
    if (g.type === "plage") {
      if (!g.bouge) {
        selection = null;
        curseur = R(Math.max(0, g.t0));
        if (g.c) {
          if (g.ctrl) choisis.has(g.c.id) ? choisis.delete(g.c.id) : choisis.add(g.c.id);
          else choisis = new Set([g.c.id]);
        } else if (!g.ctrl) choisis.clear();
        rappels.surCurseur(curseur, true);
      }
      signalerSelection();
      dessiner();
      return;
    }
    if (!g.bouge) {
      if (g.type === "deplacer") {
        // simple clic sur l'en-tête : curseur à cet endroit
        curseur = R(T(g.x0));
        rappels.surCurseur(curseur, true);
      }
      signalerSelection();
      dessiner();
      return;
    }
    historique.push(g.avant);
    if (historique.length > 300) historique.shift();
    refaire = [];
    if (g.type === "deplacer") ecraser(g.ids);
    if (g.type === "bord-g" || g.type === "bord-d") ecraser(new Set([g.c.id]));
    signaler();
  }

  function molette(e) {
    if (!Moteur.pret) return;
    e.preventDefault();
    const { x } = pos(e);
    if (e.ctrlKey || e.metaKey) {
      zoomer(e.deltaY < 0 ? 1.25 : 0.8, T(x));
    } else if (e.altKey) {
      ampli = borne(ampli * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 0.25, 16);
      dessiner();
    } else {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      debut += d / pps;
      borner();
      dessiner();
    }
  }

  // ------------------------------------------------------------ menu clic droit

  function menu(e) {
    e.preventDefault();
    if (!Moteur.pret) return;
    const { x, y } = pos(e);
    const z = zone(x, y);
    const t = borne(T(x), 0, etendue());
    const M = Controles.Menu;
    const dansSel = selection && t >= selection.a && t <= selection.b;
    if (z.type === "marqueur") {
      return M.ouvrir(e.clientX, e.clientY, [
        { libelle: "Aller au marqueur", action: () => { curseur = marqueurs[z.i]; rappels.surCurseur(curseur, true); dessiner(); } },
        { libelle: "Supprimer le marqueur", danger: true, action: () => action(() => marqueurs.splice(z.i, 1)) },
      ]);
    }
    if (z.c && !dansSel) {
      if (!choisis.has(z.c.id)) choisis = new Set([z.c.id]);
      selection = null;
      curseur = R(t);
      rappels.surCurseur(curseur, false);
      signalerSelection();
      dessiner();
      const c = z.c;
      const fader = Controles.Fader({
        libelle: "Gain du clip", min: -24, max: 12, pas: 0.5, valeur: c.gain_db || 0, defaut: 0, orientation: "h",
        format: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1).replace(".", ",")} dB`,
        surChange: (v, f) => reglerClip(c.id, "gain_db", v, f),
      });
      return M.ouvrir(e.clientX, e.clientY, [
        { titre: choisis.size > 1 ? `${choisis.size} clips` : `Clip · ${len(c).toFixed(2).replace(".", ",")} s` },
        { libelle: choisis.size > 1 ? "Nouvelle entrée avec ces clips" : "Nouvelle entrée avec ce clip", raccourci: "N", action: () => rappels.nouvelleEntree() },
        "-",
        { libelle: "Diviser ici", raccourci: "D", action: () => diviser(t) },
        { libelle: "Copier", raccourci: "C", action: copier },
        { libelle: "Couper", raccourci: "X", action: couper },
        { libelle: "Coller ici", raccourci: "V", desactive: !pressePapiers, action: () => coller(t) },
        { libelle: "Dupliquer", raccourci: "Ctrl+D", action: dupliquer },
        "-",
        { libelle: c.inverse ? "Remettre à l'endroit" : "Inverser (lire à l'envers)", raccourci: "I", action: inverser },
        { element: fader.el },
        { libelle: "Retirer les fondus", desactive: !(c.fondu_in || c.fondu_out), action: () => action(() => { for (const k of clipsChoisis()) k.fondu_in = k.fondu_out = 0; }) },
        "-",
        { libelle: "Supprimer", raccourci: "Suppr", danger: true, action: supprimer },
        { libelle: "Supprimer et resserrer", raccourci: "Maj+Suppr", danger: true, action: supprimerResserrer },
      ]);
    }
    if (dansSel) {
      return M.ouvrir(e.clientX, e.clientY, [
        { titre: `Sélection · ${(selection.b - selection.a).toFixed(2).replace(".", ",")} s` },
        { libelle: "Nouvelle entrée avec la sélection", raccourci: "N", action: () => rappels.nouvelleEntree() },
        "-",
        { libelle: "Écouter la sélection", raccourci: "Espace", action: () => rappels.ecouter() },
        { libelle: boucle ? "Arrêter la boucle" : "Écouter en boucle", raccourci: "L", action: () => rappels.basculerBoucle() },
        { libelle: "Zoomer sur la sélection", raccourci: "Z", action: zoomSelection },
        "-",
        { libelle: "Copier", raccourci: "C", action: copier },
        { libelle: "Couper", raccourci: "X", action: couper },
        { libelle: "Inverser (lire à l'envers)", raccourci: "I", action: inverser },
        { libelle: "Diviser aux deux bords", action: () => action(() => { couperA(selection.a); couperA(selection.b); }) },
        { libelle: "Garder seulement la sélection", action: garderSelection },
        "-",
        { libelle: "Rendre silencieux (laisser un blanc)", raccourci: "Suppr", action: supprimer },
        { libelle: "Supprimer et resserrer", raccourci: "Maj+Suppr", danger: true, action: supprimerResserrer },
      ]);
    }
    curseur = R(t);
    selection = null;
    choisis.clear();
    rappels.surCurseur(curseur, false);
    signalerSelection();
    dessiner();
    let dureeBlanc = 0.5;
    const faderBlanc = Controles.Fader({
      libelle: "Durée du blanc", min: 0.05, max: 3, pas: 0.05, valeur: dureeBlanc, defaut: 0.5, orientation: "h",
      format: (v) => `${v.toFixed(2).replace(".", ",")} s`, surChange: (v) => (dureeBlanc = v),
    });
    M.ouvrir(e.clientX, e.clientY, [
      { titre: `Ici · ${fmt(t, 2)}` },
      { libelle: "Coller ici", raccourci: "V", desactive: !pressePapiers, action: () => coller(t) },
      { libelle: "Poser un marqueur", raccourci: "M", action: () => marqueur(t) },
      { libelle: "Découper en phrases (sur les silences)", raccourci: "Maj+D", action: () => rappels.decouperSilences() },
      "-",
      { element: faderBlanc.el },
      { libelle: "Insérer ce blanc ici", action: () => insererSilence(t, dureeBlanc) },
      "-",
      { libelle: "Tout sélectionner", raccourci: "Ctrl+A", action: toutSelectionner },
      { libelle: "Tout afficher", raccourci: "Maj+Z", action: ajuster },
      { libelle: "Annuler", raccourci: "Ctrl+Z", desactive: !historique.length, action: annuler },
      { libelle: "Rétablir", raccourci: "Ctrl+Y", desactive: !refaire.length, action: retablir },
    ]);
  }

  // ------------------------------------------------------------ dessin

  function lireCouleurs() {
    const s = getComputedStyle(document.documentElement);
    const v = (n) => s.getPropertyValue(n).trim();
    couleurs = {
      onde: v("--piste-onde"), ondeSel: v("--piste-onde-sel"), clip: v("--piste-clip"), clipSel: v("--piste-clip-sel"),
      tete: v("--piste-clip-tete"), teteSel: v("--piste-clip-tete-sel"), bord: v("--piste-clip-bord"), accent: v("--accent"),
      texte: v("--texte"), discret: v("--discret"), grille: v("--piste-grille"), selection: v("--piste-selection"),
      curseur: v("--piste-curseur"), lecture: v("--piste-lecture"), original: v("--orange"), marqueur: v("--piste-marqueur"),
      fondu: v("--piste-fondu"), couloir: v("--piste-couloir"), police: getComputedStyle(document.body).fontFamily,
    };
    dessiner();
  }

  function rectArrondi(x, y, l, h, r) {
    r = Math.min(r, l / 2, h / 2);
    g2d.beginPath();
    g2d.moveTo(x + r, y);
    g2d.arcTo(x + l, y, x + l, y + h, r);
    g2d.arcTo(x + l, y + h, x, y + h, r);
    g2d.arcTo(x, y + h, x, y, r);
    g2d.arcTo(x, y, x + l, y, r);
    g2d.closePath();
  }

  function enveloppe(c, local) {
    const l = len(c);
    let w = 1;
    if (c.fondu_in > 0 && local < c.fondu_in) w *= Math.sin((local / c.fondu_in) * Math.PI / 2);
    if (c.fondu_out > 0 && local > l - c.fondu_out) w *= Math.sin(((l - local) / c.fondu_out) * Math.PI / 2);
    return Math.max(0, w);
  }

  function dessinerClip(c, indice) {
    const x0 = X(c.t), x1 = X(fin(c));
    if (x1 < -2 || x0 > largeur() + 2) return;
    const y0 = haut(), y1 = bas(), choisi = choisis.has(c.id);
    const lc = Math.max(1, x1 - x0);
    g2d.save();
    rectArrondi(x0, y0, lc, y1 - y0, 9);
    g2d.fillStyle = choisi ? couleurs.clipSel : couleurs.clip;
    g2d.fill();
    g2d.clip();
    // en-tête
    g2d.fillStyle = choisi ? couleurs.teteSel : couleurs.tete;
    g2d.fillRect(x0, y0, lc, HH);
    if (lc > 46) {
      g2d.fillStyle = couleurs.texte;
      g2d.globalAlpha = 0.85;
      g2d.font = `600 11px ${couleurs.police}`;
      const g = c.gain_db ? ` · ${c.gain_db > 0 ? "+" : ""}${c.gain_db.toFixed(1).replace(".", ",")} dB` : "";
      const inv = c.inverse ? " · ⇄ inversé" : "";
      g2d.fillText(`${c.src ? "🎙 Prise" : "Clip"} ${indice + 1} · ${len(c).toFixed(2).replace(".", ",")} s${g}${inv}`, Math.max(x0 + Math.max(18, c.fondu_in * pps + 14), 8), y0 + 14);
      g2d.globalAlpha = 1;
    }
    // forme d'onde (ce qu'on entend : gain du clip, fondus, volume général)
    const yo = y0 + HH, hc = y1 - yo, milieu = yo + hc / 2;
    const echelle = (hc / 2 - 3) * ampli * gainVue * dB(c.gain_db);
    g2d.fillStyle = choisi ? couleurs.ondeSel : couleurs.onde;
    const xa = Math.max(0, Math.floor(x0)), xb = Math.min(largeur(), Math.ceil(x1));
    const v = vitesse;
    for (let px = xa; px < xb; px++) {
      const t0 = T(px) - c.t, t1 = T(px + 1) - c.t;
      if (t1 <= 0 || t0 >= len(c)) continue;
      const l0 = Math.max(0, t0), l1 = Math.min(len(c), t1);
      const [mn, mx] = c.inverse ? Moteur.crete(c.a / v - l1, c.a / v - l0, c.src) : Moteur.crete(c.de / v + l0, c.de / v + l1, c.src);
      const w = echelle * enveloppe(c, (t0 + t1) / 2);
      const haut1 = Math.min(hc / 2, mx * w), bas1 = Math.max(-hc / 2, mn * w);
      g2d.fillRect(px, milieu - haut1, 1, Math.max(1, haut1 - bas1));
    }
    // fondus : zone assombrie + courbe
    for (const [d, gauche] of [[c.fondu_in, true], [c.fondu_out, false]]) {
      if (!(d > 0)) continue;
      const xf = gauche ? x0 + d * pps : x1 - d * pps;
      g2d.beginPath();
      g2d.moveTo(gauche ? x0 : x1, y1);
      for (let k = 0; k <= 24; k++) {
        const f = k / 24;
        const xx = gauche ? x0 + f * (xf - x0) : x1 - f * (x1 - xf);
        g2d.lineTo(xx, y1 - Math.sin(f * Math.PI / 2) * (y1 - yo));
      }
      g2d.lineTo(gauche ? x0 : x1, yo);
      g2d.closePath();
      g2d.fillStyle = couleurs.fondu;
      g2d.fill();
    }
    g2d.restore();
    // contour
    rectArrondi(x0 + 0.5, y0 + 0.5, lc - 1, y1 - y0 - 1, 9);
    g2d.strokeStyle = choisi ? couleurs.accent : couleurs.bord;
    g2d.lineWidth = choisi ? 1.5 : 1;
    g2d.stroke();
    // poignées de fondu
    if (lc > 30) {
      for (const xf of [x0 + Math.max(c.fondu_in * pps, 7), x1 - Math.max(c.fondu_out * pps, 7)]) {
        g2d.beginPath();
        g2d.arc(xf, y0 + HH / 2, 4.5, 0, Math.PI * 2);
        g2d.fillStyle = couleurs.texte;
        g2d.globalAlpha = choisi ? 0.95 : 0.55;
        g2d.fill();
        g2d.globalAlpha = 1;
      }
    }
  }

  function dessiner() {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const l = largeur(), h = hauteur();
    if (canvas.width !== Math.round(l * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(l * dpr);
      canvas.height = Math.round(h * dpr);
    }
    g2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    g2d.clearRect(0, 0, l, h);
    if (!Moteur.pret) { majDefilement(); return; }
    borner();

    // couloir de la piste
    rectArrondi(0, haut() - 4, l, bas() - haut() + 8, 12);
    g2d.fillStyle = couleurs.couloir;
    g2d.fill();

    // règle et grille
    const pas = PAS_REGLE.find((p) => p * pps >= 90) || 300;
    const sous = pas * pps >= 200 ? pas / 10 : pas / 5;
    const dec = pas >= 1 ? 0 : pas >= 0.1 ? 1 : pas >= 0.01 ? 2 : 3;
    g2d.font = `11px ${couleurs.police}`;
    const t0 = Math.floor(debut / sous) * sous;
    for (let t = t0; t <= T(l) + sous; t += sous) {
      const x = Math.round(X(t)) + 0.5;
      const majeur = Math.abs(t / pas - Math.round(t / pas)) < 1e-6;
      g2d.fillStyle = couleurs.discret;
      g2d.globalAlpha = majeur ? 0.9 : 0.4;
      g2d.fillRect(x, majeur ? RH - 12 : RH - 6, 1, majeur ? 12 : 6);
      if (majeur) {
        g2d.fillText(fmt(Math.max(0, t), dec), x + 4, RH - 15);
        g2d.fillStyle = couleurs.grille;
        g2d.globalAlpha = 1;
        g2d.fillRect(x, haut() - 4, 1, bas() - haut() + 8);
      }
      g2d.globalAlpha = 1;
    }

    // boucle sur la règle
    if (boucle && selection) {
      const xa = X(selection.a), xb = X(selection.b);
      rectArrondi(xa, 2, xb - xa, 7, 3.5);
      g2d.fillStyle = couleurs.accent;
      g2d.fill();
    }

    clips.forEach((c, i) => dessinerClip(c, i));

    // sélection de plage
    if (selection) {
      const xa = X(selection.a), xb = X(selection.b);
      g2d.fillStyle = couleurs.selection;
      g2d.fillRect(xa, RH - 2, xb - xa, h - RH + 2);
      g2d.fillStyle = couleurs.accent;
      g2d.fillRect(xa, RH - 2, 1, h - RH + 2);
      g2d.fillRect(xb - 1, RH - 2, 1, h - RH + 2);
    }

    // marqueurs
    marqueurs.forEach((m, i) => {
      const x = X(m);
      if (x < -20 || x > l + 20) return;
      g2d.fillStyle = couleurs.marqueur;
      g2d.globalAlpha = 0.6;
      for (let y = RH; y < h; y += 6) g2d.fillRect(Math.round(x), y, 1, 3);
      g2d.globalAlpha = 1;
      rectArrondi(x - 1, 2, 22, 14, 4);
      g2d.fill();
      g2d.fillStyle = "#000";
      g2d.font = `700 10px ${couleurs.police}`;
      g2d.fillText(`M${i + 1}`, x + 3, 13);
    });

    // curseur
    const xc = Math.round(X(curseur)) + 0.5;
    g2d.fillStyle = couleurs.curseur;
    g2d.fillRect(xc - 0.5, RH - 2, 1.5, h - RH + 2);
    g2d.beginPath();
    g2d.moveTo(xc - 5, RH - 8); g2d.lineTo(xc + 5, RH - 8); g2d.lineTo(xc, RH - 2); g2d.closePath();
    g2d.fill();

    // prise au micro en cours
    if (enregistrement) {
      const xa = X(enregistrement.t), xb = X(enregistrement.t + enregistrement.duree);
      rectArrondi(xa, haut(), Math.max(3, xb - xa), bas() - haut(), 9);
      g2d.fillStyle = "rgba(255, 70, 70, .22)";
      g2d.fill();
      g2d.strokeStyle = "#ff4d4d";
      g2d.lineWidth = 1.5;
      g2d.stroke();
      g2d.fillStyle = "#ff4d4d";
      g2d.fillRect(xb - 1, 0, 2, h);
      if (xb - xa > 60) {
        g2d.font = `700 11px ${couleurs.police}`;
        g2d.fillText(`● ${enregistrement.duree.toFixed(1).replace(".", ",")} s`, xa + 10, haut() + 14);
      }
    }

    // tête de lecture
    const p = Moteur.position;
    if (p != null) {
      const xp = Math.round(X(p)) + 0.5;
      g2d.fillStyle = Moteur.mode === "original" ? couleurs.original : couleurs.lecture;
      g2d.fillRect(xp - 1, 0, 2, h);
      g2d.beginPath();
      g2d.moveTo(xp - 6, 0); g2d.lineTo(xp + 6, 0); g2d.lineTo(xp, 9); g2d.closePath();
      g2d.fill();
    }
    majDefilement();
  }

  // ------------------------------------------------------------ barre de défilement

  function majDefilement() {
    if (!barre) return;
    const e = etendue(), vue = largeur() / pps;
    const plein = !Moteur.pret || vue >= e - 1e-6;
    barre.classList.toggle("inutile", plein);
    const L = barre.clientWidth;
    const lp = Math.max(28, (vue / e) * L);
    pouce.style.width = lp + "px";
    pouce.style.transform = `translateX(${(debut / Math.max(1e-6, e - vue)) * (L - lp) || 0}px)`;
  }

  function brancherDefilement() {
    pouce.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      pouce.setPointerCapture(e.pointerId);
      const x0 = e.clientX, d0 = debut;
      const bouger = (ev) => {
        const e2 = etendue(), vue = largeur() / pps;
        const L = barre.clientWidth, lp = pouce.offsetWidth;
        debut = d0 + ((ev.clientX - x0) / Math.max(1, L - lp)) * (e2 - vue);
        borner();
        dessiner();
      };
      const lacher = () => { pouce.removeEventListener("pointermove", bouger); pouce.removeEventListener("pointerup", lacher); };
      pouce.addEventListener("pointermove", bouger);
      pouce.addEventListener("pointerup", lacher);
    });
    barre.addEventListener("pointerdown", (e) => {
      if (e.target !== barre) return;
      const vue = largeur() / pps;
      debut += (e.offsetX < pouce.offsetLeft + pouce.offsetWidth / 2 ? -1 : 1) * vue * 0.9;
      borner();
      dessiner();
    });
  }

  // ------------------------------------------------------------ infos sous la piste

  function infos() {
    let gauche;
    if (selection) gauche = `Sélection ${fmt(selection.a)} → ${fmt(selection.b)} · ${(selection.b - selection.a).toFixed(3).replace(".", ",")} s`;
    else if (choisis.size > 1) gauche = `${choisis.size} clips choisis`;
    else gauche = `Curseur ${fmt(curseur)}`;
    rappels.info(gauche, `${clips.length} clip${clips.length > 1 ? "s" : ""} · ${Math.round(pps)} px/s${aimant ? " · aimant" : ""}`);
  }

  // ------------------------------------------------------------ public

  function init(c, b, p, r) {
    canvas = c;
    g2d = c.getContext("2d");
    barre = b;
    pouce = p;
    rappels = { ...rappels, ...r };
    canvas.tabIndex = 0;
    canvas.addEventListener("pointerdown", appui);
    canvas.addEventListener("pointermove", deplacement);
    canvas.addEventListener("pointerup", relache);
    canvas.addEventListener("pointercancel", relache);
    canvas.addEventListener("wheel", molette, { passive: false });
    canvas.addEventListener("contextmenu", menu);
    canvas.addEventListener("dblclick", (e) => {
      const z = zone(pos(e).x, pos(e).y);
      if (z.type === "deplacer" || z.type === "corps") { choisis = new Set([z.c.id]); zoomSelection(); signalerSelection(); }
    });
    new ResizeObserver(() => dessiner()).observe(canvas);
    brancherDefilement();
    lireCouleurs();
  }

  // data : { clips, marqueurs }
  function charger(data, v) {
    vitesse = v || 1;
    clips = (data.clips || []).map((c) => ({ ...c }));
    marqueurs = [...(data.marqueurs || [])];
    historique = [];
    refaire = [];
    choisis.clear();
    selection = null;
    curseur = 0;
    boucle = false;
    nettoyer();
    ajuster();
    signalerSelection();
  }

  // La vitesse change la durée des clips : on garde la structure en mettant tout à l'échelle
  function definirVitesse(v) {
    const f = vitesse / v;
    if (Math.abs(f - 1) < 1e-6) return;
    memoriser();
    for (const c of clips) c.t = R(c.t * f);
    marqueurs = marqueurs.map((m) => R(m * f));
    curseur = R(curseur * f);
    if (selection) selection = { a: R(selection.a * f), b: R(selection.b * f) };
    vitesse = v;
    pps /= f;
    debut *= f;
    signaler();
  }

  return {
    init, charger, definirVitesse, dessiner, suivre, lireCouleurs, fmt, portionPourEntree,
    diviser, copier, couper, coller, inverser, decouperAux, supprimer, supprimerResserrer, garderSelection, dupliquer, insererSilence,
    toutSelectionner, deselectionner, marqueur, annuler, retablir, reglerClip,
    zoomer, ajuster, zoomSelection,
    definirGainVue(g) { gainVue = g; dessiner(); },
    definirEnregistrement(e) { enregistrement = e; if (e) suivre(e.t + e.duree); dessiner(); },
    // Pose un clip (une prise au micro) : il recouvre ce qui est dessous, et devient le clip choisi
    ajouterClip(c) {
      action(() => {
        const n = { gain_db: 0, fondu_in: 0, fondu_out: 0, ...c, id: nouvelId(), t: R(c.t), de: R(c.de), a: R(c.a) };
        clips.push(n);
        choisis = new Set([n.id]);
        ecraser(choisis);
        selection = null;
      });
    },
    basculerAimant() { aimant = !aimant; infos(); return aimant; },
    get aimant() { return aimant; },
    get boucle() { return boucle; },
    set boucle(b) { boucle = b; dessiner(); },
    get curseur() { return curseur; },
    set curseur(t) { curseur = R(borne(t, 0, etendue())); infos(); dessiner(); },
    get selection() { return selection ? { ...selection } : null; },
    get peutAnnuler() { return historique.length > 0; },
    get peutRetablir() { return refaire.length > 0; },
    get duree() { return dureeTotale(); },
    get nbClips() { return clips.length; },
  };
})();
