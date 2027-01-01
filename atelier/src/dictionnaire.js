// dictionnaire.js — le dictionnaire gunble : chargement, recherche, suggestions.
// Source : le clone local du dépôt (si réglé), sinon jsDelivr comme dans l'appli Android.
"use strict";

const Dictionnaire = (() => {
  const URL_CDN = "https://cdn.jsdelivr.net/gh/OFLIN-BJ/gunble@main/dist/v1/dictionnaire.json";
  let entrees = [];
  let parForme = new Map();
  let parIdent = new Map();

  // Comparaison sans tons ni points souscrits : « akuɛ́ », « akuẹ » et « akue » se retrouvent.
  function normaliser(s) {
    return (s || "")
      .toLowerCase()
      .replace(/ɛ/g, "e").replace(/ɔ/g, "o").replace(/ɖ/g, "d").replace(/ŋ/g, "n").replace(/ɣ/g, "g")
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[’']/g, "'").trim();
  }

  function indexer(donnees) {
    entrees = (donnees.entrees || []).filter((e) => e && e.mot);
    parForme = new Map();
    parIdent = new Map(entrees.map((e) => [e.id, e]));
    for (const e of entrees) {
      for (const f of [e.mot, ...(e.variantes || [])]) {
        const n = normaliser(f);
        if (!parForme.has(n)) parForme.set(n, []);
        parForme.get(n).push(e);
      }
    }
  }

  async function charger(invoke) {
    try {
      const local = await invoke("dictionnaire_local");
      if (local) {
        indexer(JSON.parse(local));
        return { source: "dépôt local", n: entrees.length };
      }
    } catch {}
    try {
      const r = await fetch(URL_CDN, { cache: "no-cache" });
      const texte = await r.text();
      indexer(JSON.parse(texte));
      try { localStorage.setItem("dictionnaire", texte); } catch {}
      return { source: "en ligne", n: entrees.length };
    } catch {}
    try {
      const copie = localStorage.getItem("dictionnaire");
      if (copie) {
        indexer(JSON.parse(copie));
        return { source: "copie hors ligne", n: entrees.length };
      }
    } catch {}
    return { source: null, n: 0 };
  }

  function sensFr(e) {
    return (e.sens || []).map((s) => s.fr).filter(Boolean).join(" ; ");
  }

  // Entrées dont une forme correspond exactement au mot (sans tons).
  function pourForme(forme) {
    return parForme.get(normaliser(forme)) || [];
  }

  // Recherche libre : forme gun (début de mot d'abord) ou sens français.
  function chercher(requete, max = 40) {
    const q = normaliser(requete);
    if (!q) return [];
    const scores = [];
    for (const e of entrees) {
      const m = normaliser(e.mot);
      let s = 0;
      if (m === q) s = 100;
      else if (m.startsWith(q)) s = 60;
      else if (m.includes(q)) s = 30;
      else if (normaliser(sensFr(e)).includes(q)) s = 20;
      if (s) scores.push([s + Math.min(10, Math.log10((e.frequence || 0) + 1) * 3), e]);
    }
    return scores.sort((a, b) => b[0] - a[0]).slice(0, max).map((x) => x[1]);
  }

  // Le sens proposé est-il déjà connu pour cette entrée ? (comparaison sans accents ni ponctuation)
  function sensConnu(e, sens) {
    const n = (x) => (x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    const g = n(sens);
    if (!g) return true;
    return (e.sens || []).some((s) => (s.fr || "").split(/[;,/()]/).map(n).filter(Boolean)
      .some((p) => p === g || ` ${p} `.includes(` ${g} `) || ` ${g} `.includes(` ${p} `)));
  }

  // Formes utiles au score de la veille : sans tons, 3 lettres et plus, hors noms propres
  function formesVeille() {
    const f = new Set();
    for (const e of entrees) {
      if (e.categorie === "nom_propre") continue;
      for (const m of [e.mot, ...(e.variantes || [])]) {
        const n = normaliser(m).replace(/ʋ/g, "v");
        if (n.length >= 3 && /^[a-z0-9'-]+$/.test(n)) f.add(n);
      }
    }
    return [...f];
  }

  return { charger, chercher, pourForme, sensFr, normaliser, sensConnu, formesVeille, parId: (id) => parIdent.get(id), get taille() { return entrees.length; } };
})();
