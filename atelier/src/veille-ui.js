// veille-ui.js — la boîte de veille (vidéos repérées, comptes, accords) et la carte mentale 3D.
// S'appuie sur les outils de app.js (invoke, $, toast, echapper, etat, ouvrir…).
"use strict";

const PLATEFORMES = { tiktok: "TikTok", youtube: "YouTube", facebook: "Facebook" };
const STATUTS_COMPTE = { repere: "repéré", a_explorer: "à explorer", en_cours: "en cours", explore: "exploré", ignore: "ignoré" };
const ACCORDS = { inconnu: "accord ?", oui: "accord ✓", non: "pas d'accord" };

const Veille = (() => {
  let donnees = { candidats: {}, comptes: {} };
  let filtre = "nouveau";
  let ytdlp = { present: false };
  let segFiltre = null;

  async function charger() {
    donnees = await invoke("veille_etat");
    return donnees;
  }

  function nbNouveaux(d = donnees) {
    return Object.values(d.candidats || {}).filter((c) => c.statut === "nouveau").length;
  }

  async function majBadge() {
    try { await charger(); } catch { return; }
    const n = nbNouveaux();
    const b = $("r-veille");
    b.dataset.badge = n > 99 ? "99+" : n ? String(n) : "";
  }

  function dateCourte(s) {
    if (!s) return "";
    return new Date(s).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  async function afficher() {
    if (!segFiltre) {
      segFiltre = Controles.Segment($("filtre-veille"), (v) => { filtre = v; liste(); });
      segFiltre.valeur = filtre;
      ytdlp = await invoke("veille_ytdlp");
    }
    await charger();
    const cs = Object.values(donnees.candidats || {});
    const comptes = Object.values(donnees.comptes || {});
    $("vs-nouveaux").textContent = String(nbNouveaux());
    $("vs-total").textContent = `${cs.length} vidéo${cs.length > 1 ? "s" : ""} repérée${cs.length > 1 ? "s" : ""} · ${cs.filter((c) => c.statut === "accepte").length} acceptée(s)`;
    $("vs-comptes").textContent = String(comptes.length);
    $("vs-explores").textContent = `${comptes.filter((c) => c.statut === "a_explorer").length} à explorer · ${donnees.aujourdhui || 0} exploré(s) aujourd'hui`;
    $("veille-sous").textContent = ytdlp.present
      ? `yt-dlp ${ytdlp.version} : « Accepter » récupère le son tout seul`
      : "yt-dlp absent : « Accepter » ouvre la vidéo, capture le passage avec Alt+Maj+G";
    liste();
    listeComptes();
    majBadge();
  }

  function liste() {
    const ul = $("veille-liste");
    const cs = Object.values(donnees.candidats || {})
      .filter((c) => c.statut === filtre)
      .sort((a, b) => (b.score || 0) - (a.score || 0) || String(b.vu_le).localeCompare(String(a.vu_le)))
      .slice(0, 300);
    ul.innerHTML = "";
    if (!cs.length) {
      ul.innerHTML = `<li class="rien">${filtre === "nouveau"
        ? "Rien à revoir. Active la veille dans l'extension et navigue sur TikTok, YouTube ou Facebook."
        : "Rien ici pour l'instant."}</li>`;
      return;
    }
    const max = Math.max(8, ...cs.map((c) => c.score || 0));
    for (const c of cs) {
      const li = document.createElement("li");
      li.className = "candidat";
      li.innerHTML =
        `<div class="candidat-haut"><span class="puce-pf ${c.plateforme}">${PLATEFORMES[c.plateforme] || c.plateforme}</span>` +
        `<strong>${c.compte ? "@" + echapper(c.compte) : "compte inconnu"}</strong><span class="discret">${dateCourte(c.vu_le)}</span>` +
        `<span class="score" title="Score gun : mots du dictionnaire, hashtags, lettres du gun"><span style="width:${Math.min(100, ((c.score || 0) / max) * 100)}%"></span></span>` +
        `<span class="score-nb">${String(c.score ?? 0).replace(".", ",")}</span></div>` +
        `<p class="candidat-texte">${echapper(c.texte || c.titre || c.url)}</p>` +
        `<div class="candidat-bas"><div class="puces-mots">${(c.mots || []).slice(0, 10).map((m) => `<span>${echapper(m)}</span>`).join("")}</div>` +
        `<div class="candidat-actions"></div></div>`;
      const actions = li.querySelector(".candidat-actions");
      const bouton = (texte, classe, f, titre = "") => {
        const b = document.createElement("button");
        b.className = "bouton petit " + classe;
        b.textContent = texte;
        b.title = titre;
        b.onclick = async () => { b.disabled = true; try { await f(); } finally { b.disabled = false; } };
        actions.append(b);
      };
      bouton("↗", "verre", () => invoke("ouvrir_lien", { url: c.url }), "Ouvrir la vidéo dans le navigateur");
      if (c.extrait) bouton("Ouvrir l'extrait", "verre", () => ouvrirExtrait(c.extrait));
      if (c.statut !== "rejete") bouton("Rejeter", "verre", () => decider(c, "rejete"));
      if (c.statut !== "nouveau") bouton("Remettre à revoir", "verre", () => decider(c, "nouveau"));
      if (c.statut !== "accepte" || !c.extrait) bouton(ytdlp.present ? "Accepter et récupérer" : "Accepter", "accent", () => accepter(c));
      ul.append(li);
    }
  }

  async function ouvrirExtrait(id) {
    await chargerListe();
    montrerVue("fiche");
    ouvrir(id);
  }

  async function decider(c, decision) {
    try {
      await invoke("veille_decider", { url: c.url, decision });
      await afficher();
    } catch (e) { toast(String(e), true); }
  }

  async function accepter(c) {
    if (!ytdlp.present) {
      await invoke("veille_decider", { url: c.url, decision: "accepte" });
      await invoke("ouvrir_lien", { url: c.url });
      toast("Vidéo ouverte : capture le passage en gun avec Alt+Maj+G, il arrivera dans tes extraits.");
      return afficher();
    }
    toast("Récupération du son…");
    try {
      const meta = await invoke("veille_recuperer", { url: c.url });
      toast("Extrait créé depuis la veille.", false, { libelle: "Ouvrir", action: () => ouvrirExtrait(meta.id) });
    } catch (e) {
      toast(String(e), true);
    }
    afficher();
  }

  function listeComptes() {
    const ul = $("veille-comptes");
    const comptes = Object.entries(donnees.comptes || {})
      .sort(([, a], [, b]) => (b.score_max || 0) - (a.score_max || 0))
      .slice(0, 300);
    ul.innerHTML = comptes.length ? "" : `<li class="rien">Les comptes des vidéos repérées apparaîtront ici.</li>`;
    for (const [cle, c] of comptes) {
      const li = document.createElement("li");
      li.className = "compte";
      const opts = (dico, v) => Object.entries(dico).map(([k, t]) => `<option value="${k}"${k === v ? " selected" : ""}>${t}</option>`).join("");
      li.innerHTML =
        `<div class="compte-haut"><span class="puce-pf ${c.plateforme}">${PLATEFORMES[c.plateforme] || c.plateforme}</span>` +
        `<strong>@${echapper(c.compte)}</strong>` +
        (c.profil ? `<button class="lien" title="Ouvrir le profil">↗</button>` : "") + `</div>` +
        `<div class="compte-bas"><span class="discret">${c.nb_videos || 0} vidéo(s) · score max ${String(c.score_max ?? 0).replace(".", ",")}</span>` +
        `<select data-champ="statut" title="Exploration du profil">${opts(STATUTS_COMPTE, c.statut)}</select>` +
        `<select data-champ="accord" class="accord ${c.accord}" title="Accord du créateur pour publier sa voix">${opts(ACCORDS, c.accord)}</select></div>`;
      li.querySelector(".lien")?.addEventListener("click", () => invoke("ouvrir_lien", { url: c.profil }));
      for (const s of li.querySelectorAll("select")) {
        s.onchange = async () => {
          try {
            await invoke("veille_compte", { cle, champ: s.dataset.champ, valeur: s.value });
            if (s.dataset.champ === "accord") s.className = "accord " + s.value;
            donnees.comptes[cle][s.dataset.champ] = s.value;
          } catch (e) { toast(String(e), true); }
        };
      }
      ul.append(li);
    }
  }

  // Accord du créateur d'un extrait venu de la veille (pour l'avertissement à l'export)
  async function accordPour(meta) {
    const s = meta.source || {};
    if (!s.compte) return "inconnu";
    await charger();
    return donnees.comptes?.[`${s.plateforme}:${String(s.compte).toLowerCase()}`]?.accord || "inconnu";
  }

  return { afficher, majBadge, charger, accordPour, get donnees() { return donnees; } };
})();

// ================================================================== carte mentale 3D

const Carte = (() => {
  let graphe = null;
  let caches = new Set();
  let recherche = "";
  const COULEURS = { compte: "#f0a040", video: "#7cc4ff", extrait: "#f4f4f2", mot: "#b48cff" };
  const COULEURS_CLAIR = { compte: "#c77400", video: "#2f7fd6", extrait: "#111312", mot: "#6b3fd1" };

  const normaliser = (s) => Dictionnaire.normaliser ? Dictionnaire.normaliser(s) : (s || "").toLowerCase();

  function donnees() {
    const noeuds = new Map(), liens = [];
    const ajouter = (id, n) => { if (!noeuds.has(id)) noeuds.set(id, { id, ...n, degre: 0 }); return noeuds.get(id); };
    const lier = (a, b) => { if (noeuds.has(a) && noeuds.has(b)) { liens.push({ source: a, target: b }); noeuds.get(a).degre++; noeuds.get(b).degre++; } };
    const v = Veille.donnees || {};
    for (const [cle, c] of Object.entries(v.comptes || {})) {
      ajouter("c:" + cle, { type: "compte", nom: "@" + c.compte, info: c, etat: c.accord });
    }
    for (const c of Object.values(v.candidats || {})) {
      if (c.statut === "rejete") continue;
      ajouter("v:" + c.url, { type: "video", nom: (c.texte || c.titre || c.url).slice(0, 70), info: c, etat: c.statut });
      if (c.compte) lier(`c:${c.plateforme}:${c.compte}`, "v:" + c.url);
      for (const m of c.mots || []) { ajouter("m:" + m, { type: "mot", nom: m, etat: "connu" }); lier("v:" + c.url, "m:" + m); }
    }
    for (const x of etat.extraits || []) {
      const s = x.source || {};
      ajouter("e:" + x.id, { type: "extrait", nom: titreExtrait(x), info: x, etat: x.statut });
      if (s.compte) {
        const ck = `c:${s.plateforme}:${String(s.compte).toLowerCase()}`;
        ajouter(ck, { type: "compte", nom: "@" + s.compte, info: { compte: s.compte, plateforme: s.plateforme }, etat: "inconnu" });
        if (s.url && noeuds.has("v:" + s.url)) lier("v:" + s.url, "e:" + x.id);
        else lier(ck, "e:" + x.id);
      }
      for (const seg of x.segmentation || []) {
        const k = "m:" + normaliser(seg.form);
        const n = ajouter(k, { type: "mot", nom: seg.form, etat: seg.proposer || "connu" });
        if (seg.proposer === "mot" || seg.proposer === "sens") n.etat = seg.proposer;
        lier("e:" + x.id, k);
      }
    }
    const garder = [...noeuds.values()].filter((n) => !caches.has(n.type) && (!recherche || normaliser(n.nom).includes(recherche)));
    const ids = new Set(garder.map((n) => n.id));
    return { nodes: garder, links: liens.filter((l) => ids.has(l.source) && ids.has(l.target)) };
  }

  function couleur(n) {
    const clair = Fenetre.themeEffectif === "clair";
    const base = (clair ? COULEURS_CLAIR : COULEURS)[n.type];
    if (n.type === "compte") return n.etat === "oui" ? "#3ccf96" : n.etat === "non" ? "#ff5d5d" : base;
    if (n.type === "video" && n.etat === "accepte") return clair ? "#15724f" : "#3ccf96";
    if (n.type === "mot" && (n.etat === "mot" || n.etat === "sens")) return n.etat === "mot" ? "#3ccf96" : "#f0a040";
    return base;
  }

  function info(n) {
    const el = $("carte-info");
    if (!n) { el.hidden = true; return; }
    const t = { compte: "Compte", video: "Vidéo", extrait: "Extrait", mot: "Mot" }[n.type];
    let detail = "";
    if (n.type === "compte") detail = `${PLATEFORMES[n.info?.plateforme] || ""} · ${n.info?.nb_videos || 0} vidéo(s) · ${ACCORDS[n.etat] || ""}`;
    if (n.type === "video") detail = `${PLATEFORMES[n.info?.plateforme] || ""} · score ${n.info?.score ?? "?"} · ${n.etat}`;
    if (n.type === "extrait") detail = `${LIBELLES[n.etat] || n.etat}`;
    if (n.type === "mot") detail = { mot: "nouveau mot proposé", sens: "nouveau sens proposé" }[n.etat] || "connu";
    el.innerHTML = `<span class="etiquette">${t} · ${n.degre} lien(s)</span><strong>${echapper(n.nom)}</strong><span class="discret">${echapper(detail)}</span><div class="carte-info-actions"></div>`;
    const actions = el.querySelector(".carte-info-actions");
    const b = (texte, f) => { const x = document.createElement("button"); x.className = "bouton petit verre"; x.textContent = texte; x.onclick = f; actions.append(x); };
    if (n.type === "extrait") b("Ouvrir l'extrait", () => { montrerVue("fiche"); ouvrir(n.info.id); });
    if (n.type === "video") b("Voir la vidéo ↗", () => invoke("ouvrir_lien", { url: n.info.url }));
    if (n.type === "compte" && n.info?.profil) b("Voir le profil ↗", () => invoke("ouvrir_lien", { url: n.info.profil }));
    if (n.type === "mot") b("Chercher dans le dictionnaire", () => { $("recherche").value = n.nom; rechercher(); $("recherche").focus(); });
    el.hidden = false;
  }

  function creer() {
    const el = $("graphe");
    graphe = ForceGraph3D({ rendererConfig: { alpha: true, antialias: true } })(el)
      .backgroundColor("rgba(0,0,0,0)")
      .showNavInfo(false)
      .nodeLabel((n) => `<div class="bulle-3d">${echapper(n.nom)}</div>`)
      .nodeColor(couleur)
      .nodeVal((n) => (n.type === "compte" ? 6 : n.type === "extrait" ? 4 : n.type === "video" ? 2.5 : 1.2) + Math.min(10, n.degre * 0.6))
      .nodeOpacity(0.95)
      .nodeResolution(14)
      .linkOpacity(0.28)
      .linkWidth(0.4)
      .linkColor(() => (Fenetre.themeEffectif === "clair" ? "#8a8f8c" : "#c8ccc9"))
      .onNodeClick((n) => {
        info(n);
        const d = 70, r = 1 + d / Math.hypot(n.x || 1, n.y || 1, n.z || 1);
        graphe.cameraPosition({ x: (n.x || 0) * r, y: (n.y || 0) * r, z: (n.z || 0) * r }, n, 900);
      })
      .onBackgroundClick(() => info(null));
    new ResizeObserver(() => graphe.width(el.clientWidth).height(el.clientHeight)).observe(el);
    graphe.width(el.clientWidth).height(el.clientHeight);
    for (const b of document.querySelectorAll("#carte-legende button")) {
      b.onclick = () => {
        b.classList.toggle("eteint");
        b.classList.contains("eteint") ? caches.add(b.dataset.type) : caches.delete(b.dataset.type);
        rafraichir();
      };
    }
    $("carte-recherche").addEventListener("input", (e) => { recherche = normaliser(e.target.value); rafraichir(); });
    $("carte-recentrer").onclick = () => graphe.zoomToFit(700, 90);
  }

  function rafraichir() {
    const d = donnees();
    graphe.graphData(d);
    $("carte-compte").textContent = `${d.nodes.length} nœuds · ${d.links.length} liens`;
  }

  async function afficher() {
    await Veille.charger().catch(() => {});
    if (typeof ForceGraph3D === "undefined") return toast("La carte 3D n'a pas pu se charger.", true);
    if (!graphe) creer();
    graphe.resumeAnimation();
    rafraichir();
    setTimeout(() => graphe.zoomToFit(700, 90), 1500);
  }

  return {
    afficher,
    pause() { graphe?.pauseAnimation(); },
    couleurs() { if (graphe) graphe.nodeColor(couleur).linkColor(graphe.linkColor()); },
  };
})();
