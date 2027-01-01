// app.js — l'Atelier : relie la fenêtre, la piste, le moteur audio, la transcription et gunble.
"use strict";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);

const etat = {
  extraits: [],
  courant: null,        // fiche (meta.json) de l'extrait ouvert
  filtre: "tous",
  ffmpeg: { present: false, opus: false },
  minuterie: null,
  preparation: null,    // promesse de la source traitée en cours de calcul
  jeton: 0,
  ecouteW: null,        // "original" | "sans-effets" quand W est maintenu
  wALance: false,       // la lecture a été lancée par W (elle s'arrête quand on lâche)
  faders: {},
};

const LIBELLES = { brouillon: "brouillon", exporte: "exporté", publie: "publié", modifie: "modifié" };
const CARACTERES = ["ɛ", "ɔ", "ẹ", "ọ", "ṣ", "ɖ", "ŋ", "ɣ", "ʋ", "́", "̀", "̂", "̌", "̃", "̣"];
// signes qui se posent sur la lettre juste avant (tons, nasale, point en dessous)
const NOMS_TONS = { "́": "ton haut ´", "̀": "ton bas `", "̂": "ton descendant ^", "̌": "ton montant ˇ", "̃": "nasale ~", "̣": "point en dessous ." };
const CATEGORIES = ["nom", "nom_propre", "verbe", "adjectif", "adverbe", "pronom", "conjonction", "préposition",
  "postposition", "interjection", "numéral", "déterminant", "particule", "idéophone", "locution"];
const LIB_CAT = { nom_propre: "nom propre" };
const optionsCategories = () => `<option value="">catégorie…</option>` +
  CATEGORIES.map((c) => `<option value="${c}">${LIB_CAT[c] || c}</option>`).join("");
const ETATS = {
  mot: ["nouveau mot", "Sera proposé au dictionnaire (fichier goun-….yaml), à valider dans l'appli Gunble"],
  sens: ["nouveau sens", "Le mot existe, mais pas avec ce sens : proposé comme nouvelle entrée, à valider dans l'appli Gunble"],
  connu: ["connu", "Déjà dans le dictionnaire avec ce sens"],
  vide: ["sens à donner", "Écris son sens en français pour le proposer au dictionnaire"],
};
const virgule = (x, d = 1) => Number(x).toFixed(d).replace(".", ",");

// ------------------------------------------------------------------ petits outils

function toast(texte, erreur = false, bouton = null) {
  const t = document.createElement("div");
  t.className = "toast" + (erreur ? " erreur" : "") + (bouton ? " avec-action" : "");
  t.append(Object.assign(document.createElement("span"), { textContent: texte }));
  if (bouton) {
    const b = Object.assign(document.createElement("button"), { textContent: bouton.libelle });
    b.onclick = () => { t.remove(); bouton.action(); };
    t.append(b);
  }
  $("toasts").append(t);
  setTimeout(() => t.remove(), erreur ? 8000 : bouton ? 7000 : 3500);
}

function echapper(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function titreExtrait(m) {
  const s = m.source || {};
  if (m.titre) return m.titre;
  if (m.goun) return m.goun;
  if (s.compte) return `@${s.compte}`;
  return s.titre || m.id;
}

const dansUnChamp = () => {
  const a = document.activeElement;
  return a && (["INPUT", "TEXTAREA", "SELECT"].includes(a.tagName) || a.isContentEditable);
};
const dialogueOuvert = () => !!document.querySelector("dialog[open]");

// ------------------------------------------------------------------ barre du haut

async function majPastilles() {
  etat.ffmpeg = await invoke("etat_ffmpeg");
  const pf = $("pastille-ffmpeg");
  pf.textContent = etat.ffmpeg.present ? `ffmpeg ${etat.ffmpeg.version}` : "sans ffmpeg";
  pf.className = "pastille " + (etat.ffmpeg.present ? "ok" : "ko");
  pf.title = etat.ffmpeg.present
    ? "Débruitage et vitesse préparés par ffmpeg, export en .ogg"
    : "Montage, volume et fondus marchent. Installe ffmpeg pour le débruitage, la vitesse et l'export en .ogg.";
  const raison = etat.ffmpeg.present ? "" : "Demande ffmpeg";
  etat.faders.debruitage?.activer(etat.ffmpeg.present, raison);
  etat.faders.vitesse?.activer(etat.ffmpeg.present, raison);
  etat.faders.hauteur?.activer(etat.ffmpeg.present, raison);
  await majPastilleDepot();
  majBoutonPublier();
}

async function majPastilleDepot(texte) {
  const d = await invoke("etat_depot");
  const p = $("pastille-depot");
  if (!d.git) {
    p.textContent = "git manquant";
    p.className = "pastille ko cliquable";
    p.title = "Installe git (git-scm.com) pour synchroniser et publier.";
  } else if (texte) {
    p.textContent = texte;
    p.className = "pastille cliquable";
  } else {
    p.textContent = d.pret ? `gunble · ${d.commit}` : "gunble · pas copié";
    p.className = "pastille cliquable " + (d.pret ? "ok" : "ko");
    p.title = "Copie de l'Atelier, remise sur le dernier main de GitHub. Cliquer pour synchroniser.";
  }
  return d;
}

async function synchroniser() {
  const d = await majPastilleDepot("gunble · synchro…");
  if (!d.git) return;
  try {
    await invoke("synchroniser");
    await chargerDictionnaire();
  } catch (e) {
    toast("Synchronisation impossible (hors ligne ?) : " + e, true);
  }
  await majPastilleDepot();
}

function majBoutonPublier() {
  const n = etat.extraits.filter((m) => m.statut === "exporte").length;
  $("bouton-publier").querySelector("span").textContent = n ? `Publier (${n})` : "Publier";
  $("bouton-publier").disabled = !n;
}

async function chargerDictionnaire() {
  const res = await Dictionnaire.charger(invoke);
  const p = $("pastille-dico");
  p.textContent = res.n ? `dico · ${res.n} mots` : "dico indisponible";
  p.className = "pastille " + (res.n ? "ok" : "ko");
  p.title = res.source ? `Dictionnaire · source : ${res.source}` : "Ni dépôt local, ni connexion";
  // la veille de l'extension se sert de ces formes pour reconnaître le gun
  if (res.n) invoke("veille_definir_lexique", { mots: Dictionnaire.formesVeille() }).catch(() => {});
}

// ------------------------------------------------------------------ liste des extraits

async function chargerListe() {
  etat.extraits = await invoke("lister_extraits");
  afficherListe();
  majBoutonPublier();
}

function afficherListe() {
  const ul = $("liste-extraits");
  const garder = (m) =>
    etat.filtre === "tous" ||
    (etat.filtre === "a-faire" && (m.statut === "brouillon" || m.statut === "modifie")) ||
    (etat.filtre === "exportes" && (m.statut === "exporte" || m.statut === "publie"));
  ul.innerHTML = "";
  const liste = etat.extraits.filter(garder);
  $("compte-extraits").textContent = etat.extraits.length ? String(etat.extraits.length) : "";
  for (const m of liste) {
    const li = document.createElement("li");
    li.dataset.id = m.id;
    if (etat.courant?.id === m.id) li.classList.add("actif");
    const s = m.source || {};
    const date = new Date(m.recu_le).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    li.innerHTML =
      `<span class="titre">${echapper(titreExtrait(m))}</span>` +
      `<span class="infos"><span>${echapper(s.plateforme || "?")}</span><span>${date}</span>` +
      (m.duplique_de ? `<span title="Copie d'un autre extrait">⧉</span>` : "") +
      (m.partie_de ? `<span title="Passage tiré d'un autre extrait">✂</span>` : "") +
      `<span class="badge ${m.statut}">${LIBELLES[m.statut] || m.statut}</span></span>`;
    li.onclick = () => ouvrir(m.id);
    li.oncontextmenu = (e) => {
      e.preventDefault();
      Controles.Menu.ouvrir(e.clientX, e.clientY, [
        { libelle: "Ouvrir", action: () => ouvrir(m.id) },
        { libelle: "Dupliquer (pour une autre partie)", action: () => dupliquer(m.id) },
        "-",
        { libelle: "Supprimer", danger: true, action: () => supprimer(m.id) },
      ]);
    };
    ul.append(li);
  }
  if (!ul.children.length) ul.innerHTML = `<li class="rien">Rien ici pour l'instant.</li>`;
}

// ------------------------------------------------------------------ édition : format 2 (clips)

let idClip = 0;
const nouvelIdClip = () => "c" + Date.now().toString(36) + (idClip++).toString(36);

// Convertit les anciens formats (debut/fin/silences, puis pistes) en clips posés sur la piste.
function versionDeux(ed, dureeSource) {
  ed = { ...(ed || {}) };
  const R = (x) => Math.round(x * 10000) / 10000;
  const vitesse = ed.vitesse > 0 ? ed.vitesse : 1;
  let clips = Array.isArray(ed.clips) && ed.clips.length ? ed.clips.map((c) => ({ ...c, id: c.id || nouvelIdClip() })) : null;
  if (!clips) {
    let morceaux = Array.isArray(ed.pistes) && ed.pistes.length ? ed.pistes : null;
    if (!morceaux) {
      const debut = ed.debut || 0, fin = ed.fin ?? dureeSource;
      const silences = (ed.silences || []).filter((s) => s.t > debut && s.t < fin).sort((x, y) => x.t - y.t);
      morceaux = [];
      let t = debut;
      for (const s of silences) { morceaux.push({ de: t, a: s.t }, { silence: Math.min(3, s.duree) }); t = s.t; }
      morceaux.push({ de: t, a: fin });
    }
    clips = [];
    let t = 0;
    for (const p of morceaux) {
      if (p.silence != null) { t += p.silence; continue; }
      const a = Math.min(p.a ?? dureeSource, dureeSource);
      if (a - p.de < 0.005) continue;
      clips.push({ id: nouvelIdClip(), t: R(t), de: R(p.de), a: R(a), gain_db: 0, fondu_in: 0, fondu_out: 0 });
      t += (a - p.de) / vitesse;
    }
    if (clips.length) {
      clips[0].fondu_in = ed.fondu_entree || 0;
      clips[clips.length - 1].fondu_out = ed.fondu_sortie || 0;
    }
  }
  if (!clips.length) clips = [{ id: nouvelIdClip(), t: 0, de: 0, a: R(dureeSource), gain_db: 0, fondu_in: 0, fondu_out: 0 }];
  const debruitage = typeof ed.debruitage === "number" ? ed.debruitage : ed.debruitage ? 40 : 0;
  const normaliser = ed.normaliser ?? !!ed.volume;
  for (const k of ["pistes", "debut", "fin", "silences", "fondu_entree", "fondu_sortie", "volume"]) delete ed[k];
  return {
    ...ed, version: 2, clips, marqueurs: ed.marqueurs || [], vitesse, gain_db: ed.gain_db || 0,
    normaliser, debruitage, duree_source: R(dureeSource),
  };
}

// ------------------------------------------------------------------ fiche d'un extrait

async function ouvrir(id) {
  if (enreg.actif) return toast("Arrête d'abord l'enregistrement (R).");
  await enregistrerMaintenant();
  const m = etat.extraits.find((x) => x.id === id);
  if (!m) return;
  relacherW();
  Moteur.arreter();
  etat.courant = structuredClone(m);
  if (etat.vue !== "fiche") montrerVue("fiche");
  const jeton = ++etat.jeton;
  $("vide").hidden = true;
  $("fiche").hidden = false;
  $("dock").classList.remove("inactif");
  afficherListe();

  const s = m.source || {};
  $("titre").value = m.titre ?? "";
  $("titre").placeholder = s.compte ? `@${s.compte}` : s.titre || "Titre de l'extrait";
  const temps = m.position_debut != null ? ` · vidéo ${Piste.fmt(m.position_debut, 1)} → ${Piste.fmt(m.position_fin, 1)}` : "";
  $("source-infos").textContent = `${s.plateforme || "source inconnue"}${temps}`;
  $("source-infos").title = s.titre || "";
  majNomFichier();
  $("source-lien").hidden = !s.url;
  remplirFormulaire();
  majApercuYaml();

  try {
    const octets = await invoke("audio_extrait", { id });
    const dureeSource = await Moteur.chargerOriginal(octets);
    if (jeton !== etat.jeton) return;
    const ancienne = etat.courant.edition || {};
    const ed = versionDeux(ancienne, dureeSource);
    // les prises au micro utilisées par les clips
    for (const nom of new Set(ed.clips.map((c) => c.src).filter(Boolean))) {
      try { await Moteur.ajouterSource(nom, await invoke("audio_prise", { id, nom })); }
      catch (e) {
        // ancienne prise en WebM que Windows ne sait pas relire : ffmpeg la convertit en WAV
        try {
          if (!etat.ffmpeg.present) throw e;
          await Moteur.ajouterSource(nom, await invoke("source_traitee", { id, debruitage: 0, vitesse: 1, hauteur: 0, fichier: nom }));
        } catch (e2) { toast(`Prise ${nom} illisible : ${e2}`, true); }
      }
    }
    if (jeton !== etat.jeton) return;
    const aConvertir = ancienne.version !== 2 || Math.abs((ancienne.duree_source || 0) - ed.duree_source) > 0.01;
    etat.courant.edition = ed;
    Piste.charger({ clips: ed.clips, marqueurs: ed.marqueurs }, ed.vitesse);
    Moteur.definirEdition(ed);
    remplirEffets();
    majStats();
    if (aConvertir) { $("enregistre").textContent = "…"; enregistrerMaintenant(); }
    Egaliseur.definir(ed.egaliseur);
    if (ed.debruitage > 0 || ed.vitesse !== 1 || ed.hauteur) preparerSource();
    $("t-enregistrer").disabled = false;
    Piste.definirGainVue(Moteur.gainAffiche);
  } catch (e) {
    toast("Impossible de lire ce son : " + e, true);
  }
}

// Les sources écoutées ET exportées (l'enregistrement capturé et les prises au micro) :
// débruitées / à la bonne vitesse / à la bonne hauteur par ffmpeg (ou telles quelles sans ffmpeg).
function preparerSource() {
  const ed = etat.courant?.edition;
  if (!ed) return;
  const id = etat.courant.id, jeton = etat.jeton;
  const hauteur = ed.hauteur || 0;
  const neutre = !(ed.debruitage > 0) && ed.vitesse === 1 && !hauteur;
  const cles = Moteur.cles;
  if (neutre || !etat.ffmpeg.present) {
    etat.preparation = (async () => {
      for (const k of cles) await Moteur.definirSource(null, null, k, false);
      Moteur.remixer();
      apresSource();
    })();
    return etat.preparation;
  }
  $("calcul").hidden = false;
  $("calcul-texte").textContent = "Préparation du son (débruitage, vitesse, hauteur)…";
  const demande = { d: ed.debruitage, v: ed.vitesse, h: hauteur };
  etat.demande = demande;
  etat.preparation = (async () => {
    try {
      for (const k of cles) {
        const fichier = k || null;
        const traite = await invoke("source_traitee", { id, debruitage: demande.d, vitesse: demande.v, hauteur: demande.h, fichier });
        // Maj+W (sans effets) : seule la vitesse est gardée, pour rester calé sur la piste
        const sansEffets = (demande.d > 0 || demande.h) && demande.v !== 1
          ? await invoke("source_traitee", { id, debruitage: 0, vitesse: demande.v, hauteur: 0, fichier }) : null;
        if (jeton !== etat.jeton || etat.demande !== demande) return;
        await Moteur.definirSource(traite, sansEffets, k, false);
      }
      Moteur.remixer();
      apresSource();
    } catch (e) {
      toast("Préparation du son impossible : " + e, true);
    } finally {
      if (etat.demande === demande) $("calcul").hidden = true;
    }
  })();
  return etat.preparation;
}

function apresSource() {
  Piste.definirGainVue(Moteur.gainAffiche);
  Piste.dessiner();
  majStats();
}

function remplirFormulaire() {
  const m = etat.courant;
  for (const c of ["goun", "fr", "fr_literal", "note"]) $(c).value = m[c] || "";
  $("langue").value = m.langue || "gun";
  $("type").value = m.type || "phrase";
  afficherStatut();
  afficherMots();
  majTypeMot();
}

function afficherStatut() {
  const st = etat.courant.statut;
  $("statut").textContent = LIBELLES[st] || st;
  const exp = etat.courant.export;
  $("exporter").querySelector("span").textContent = exp ? "Réexporter" : "Exporter vers gunble";
  $("exporter").title = exp ? `Déjà exporté : ${exp.yaml}` : "";
}

function majStats() {
  const ed = etat.courant?.edition;
  if (!ed) return;
  const d = Piste.duree;
  $("stat-duree").textContent = `${virgule(d)} s`;
  const morceaux = [`original ${virgule(Moteur.dureeOriginal)} s`, `${Piste.nbClips} clip${Piste.nbClips > 1 ? "s" : ""}`];
  if (ed.vitesse !== 1) morceaux.push(`vitesse ${virgule(ed.vitesse, 2)}×`);
  if (ed.hauteur) morceaux.push(`voix ${ed.hauteur > 0 ? "+" : "−"}${virgule(Math.abs(ed.hauteur))} demi-ton${Math.abs(ed.hauteur) > 1 ? "s" : ""}`);
  $("stat-detail").textContent = morceaux.join(" · ");
  $("t-total").textContent = "/ " + Piste.fmt(d);
  $("t-annuler").disabled = !Piste.peutAnnuler;
  $("t-retablir").disabled = !Piste.peutRetablir;
}

async function majApercuYaml() {
  if (!etat.courant) return;
  const pre = $("yaml-apercu");
  try {
    pre.textContent = await invoke("apercu_yaml", { meta: etat.courant });
    pre.classList.remove("vide");
  } catch (e) {
    pre.textContent = `Pas encore de fichier : ${e}.`;
    pre.classList.add("vide");
  }
}

async function majNomFichier() {
  if (!etat.courant) return;
  try { $("nom-fichier").textContent = (await invoke("nom_export", { meta: etat.courant })) + ".yaml"; } catch {}
}

function lireFormulaire() {
  const m = etat.courant;
  m.titre = $("titre").value;
  for (const c of ["goun", "fr", "fr_literal", "note"]) m[c] = $(c).value;
  m.langue = $("langue").value;
  m.type = $("type").value;
}

// Enregistrement automatique, un instant après la dernière modification.
function modifie() {
  if (!etat.courant) return;
  lireFormulaire();
  $("enregistre").textContent = "…";
  clearTimeout(etat.minuterie);
  etat.minuterie = setTimeout(enregistrerMaintenant, 700);
}

async function enregistrerMaintenant() {
  clearTimeout(etat.minuterie);
  etat.minuterie = null;
  if (!etat.courant || $("enregistre").textContent !== "…") return;
  try {
    const m = await invoke("enregistrer_extrait", { id: etat.courant.id, meta: etat.courant });
    const i = etat.extraits.findIndex((x) => x.id === m.id);
    if (i >= 0) etat.extraits[i] = m;
    if (etat.courant?.id === m.id) {
      etat.courant.statut = m.statut;
      afficherStatut();
    }
    $("enregistre").textContent = "Enregistré ✓";
    afficherListe();
    majBoutonPublier();
    majApercuYaml();
    if (etat.majAuto?.valeur && etat.courant?.id === m.id && m.export && m.statut === "modifie" && (m.goun || "").trim()) {
      exporterFichier(true);
    }
  } catch (e) {
    $("enregistre").textContent = "";
    toast("Enregistrement impossible : " + e, true);
  }
}

// ------------------------------------------------------------------ montage

function surMontage({ clips, marqueurs }) {
  if (!etat.courant?.edition) return;
  Object.assign(etat.courant.edition, { clips, marqueurs });
  Moteur.definirEdition(etat.courant.edition);
  Piste.definirGainVue(Moteur.gainAffiche);
  majStats();
  modifie();
}

// Faders des effets (volume, débruitage, vitesse) + normalisation
function construireEffets() {
  const zone = $("faders-effets");
  const ed = () => etat.courant?.edition;
  etat.faders.gain = Controles.Fader({
    libelle: "Volume", min: -12, max: 12, pas: 0.5, valeur: 0, defaut: 0,
    format: (v) => `${v > 0 ? "+" : ""}${virgule(v)} dB`,
    aide: "Volume général du résultat",
    surChange: (v, fini) => {
      if (!ed()) return;
      ed().gain_db = v;
      Moteur.definirVolume(v);
      Piste.definirGainVue(Moteur.gainAffiche);
      if (fini) modifie();
    },
  });
  etat.faders.debruitage = Controles.Fader({
    libelle: "Débruitage", min: 0, max: 100, pas: 5, valeur: 0, defaut: 0,
    format: (v) => (v ? `${v} %` : "off"),
    aide: "Réduit le souffle et le bruit de fond (ffmpeg). Tu entends le résultat dès que tu lâches.",
    surChange: (v, fini) => {
      if (!ed() || !fini || ed().debruitage === v) return;
      ed().debruitage = v;
      preparerSource();
      modifie();
    },
  });
  etat.faders.vitesse = Controles.Fader({
    libelle: "Vitesse", min: 0.5, max: 1.5, pas: 0.05, valeur: 1, defaut: 1,
    format: (v) => `${virgule(v, 2)}×`,
    aide: "Vitesse du résultat (la voix garde sa hauteur). Écoute et export identiques.",
    surChange: (v, fini) => {
      if (!ed() || !fini || Math.abs(ed().vitesse - v) < 1e-6) return;
      ed().vitesse = v;
      Piste.definirVitesse(v);
      preparerSource();
      modifie();
    },
  });
  etat.faders.hauteur = Controles.Fader({
    libelle: "Hauteur de voix", min: -12, max: 12, pas: 0.5, valeur: 0, defaut: 0,
    format: (v) => (v ? `${v > 0 ? "+" : "−"}${virgule(Math.abs(v))} dt` : "0 dt"),
    aide: "Voix plus grave (vers le bas) ou plus aiguë (vers le haut), en demi-tons. Le débit ne change pas.",
    surChange: (v, fini) => {
      if (!ed() || !fini || (ed().hauteur || 0) === v) return;
      ed().hauteur = v;
      preparerSource();
      majStats();
      modifie();
    },
  });
  etat.normaliser = Controles.Interrupteur({
    libelle: "Volume égalisé",
    aide: "Amène la voix à un niveau standard (−18 LUFS), sans saturer",
    surChange: (v) => {
      if (!ed()) return;
      ed().normaliser = v;
      Moteur.definirEdition(ed());
      Piste.definirGainVue(Moteur.gainAffiche);
      modifie();
    },
  });
  $("place-normaliser").append(etat.normaliser.el);
  zone.append(etat.faders.gain.el, etat.faders.debruitage.el, etat.faders.vitesse.el, etat.faders.hauteur.el);

  // égaliseur graphique
  Egaliseur.init($("eq-toile"), {
    surChange: (eq, fini) => {
      if (!ed()) return;
      ed().egaliseur = eq;
      Moteur.definirEgaliseur(eq);
      etat.eqActif.valeur = eq.actif;
      $("eq-preset").value = "";
      if (fini) modifie();
    },
  });
  const sel = $("eq-preset");
  sel.innerHTML = `<option value="">Préréglages…</option>` +
    Object.entries(Egaliseur.PRESETS).map(([k, p]) => `<option value="${k}">${p.nom}</option>`).join("");
  sel.onchange = () => {
    if (!ed() || !sel.value) return;
    const eq = Egaliseur.preset(sel.value);
    ed().egaliseur = eq;
    Egaliseur.definir(eq);
    Moteur.definirEgaliseur(eq);
    etat.eqActif.valeur = true;
    modifie();
  };
  etat.eqActif = Controles.Interrupteur({
    libelle: "",
    aide: "Allumer / éteindre l'égaliseur (pour comparer)",
    valeur: true,
    surChange: (v) => {
      if (!ed()) return;
      const eq = { ...Egaliseur.valeur, actif: v };
      ed().egaliseur = eq;
      Egaliseur.definir(eq);
      Moteur.definirEgaliseur(eq);
      modifie();
    },
  });
  $("place-eq-actif").append(etat.eqActif.el);
}

function remplirEffets() {
  const ed = etat.courant.edition;
  etat.faders.gain.valeur = ed.gain_db || 0;
  etat.faders.debruitage.valeur = ed.debruitage || 0;
  etat.faders.vitesse.valeur = ed.vitesse || 1;
  etat.faders.hauteur.valeur = ed.hauteur || 0;
  etat.eqActif.valeur = ed.egaliseur ? ed.egaliseur.actif !== false : true;
  $("eq-preset").value = "";
  etat.normaliser.valeur = !!ed.normaliser;
}

// Réglages du clip choisi
function surSelection({ clip, nb }) {
  const zone = $("faders-clip");
  zone.innerHTML = "";
  $("clip-vide").hidden = !!clip;
  $("clip-titre").textContent = clip ? "Clip choisi" : nb > 1 ? `${nb} clips choisis` : "Clip";
  $("clip-sous").textContent = clip ? `${virgule(clip.duree, 2)} s · ${Piste.fmt(clip.de, 2)} → ${Piste.fmt(clip.a, 2)} de l'original` : "";
  if (!clip) { majStats(); return; }
  const f = (libelle, champ, min, max, pas, defaut, format) =>
    Controles.Fader({ libelle, min, max, pas, valeur: clip[champ] || 0, defaut, format, surChange: (v, fini) => Piste.reglerClip(clip.id, champ, v, fini) });
  zone.append(
    f("Gain", "gain_db", -24, 12, 0.5, 0, (v) => `${v > 0 ? "+" : ""}${virgule(v)} dB`).el,
    f("Fondu d'entrée", "fondu_in", 0, Math.max(0.05, clip.duree - (clip.fondu_out || 0)), 0.01, 0, (v) => `${virgule(v, 2)} s`).el,
    f("Fondu de sortie", "fondu_out", 0, Math.max(0.05, clip.duree - (clip.fondu_in || 0)), 0.01, 0, (v) => `${virgule(v, 2)} s`).el,
  );
  majStats();
}

// ------------------------------------------------------------------ écoute

function lecturePause() {
  if (enreg.actif) return arreterEnregistrement();
  if (!Moteur.pret || !etat.courant) return;
  if (Moteur.enLecture) {
    const p = Moteur.arreter();
    if (p != null) Piste.curseur = p;
    majTransport();
    Piste.dessiner();
    return;
  }
  const sel = Piste.selection, c = Piste.curseur;
  if (sel && Piste.boucle) Moteur.lire(c >= sel.a && c < sel.b ? c : sel.a, null, sel);
  else if (sel) Moteur.lire(c >= sel.a && c < sel.b - 0.01 ? c : sel.a, sel.b);
  else Moteur.lire(c >= Piste.duree - 0.01 ? 0 : c);
  animer();
}

function stop() {
  if (enreg.actif) return arreterEnregistrement();
  relacherW();
  Moteur.arreter();
  majTransport();
  Piste.dessiner();
}

function basculerBoucle() {
  Piste.boucle = !Piste.boucle;
  $("t-boucle").classList.toggle("allume", Piste.boucle);
  if (Moteur.enLecture && Moteur.mode === "traite") {
    const sel = Piste.selection;
    const p = Moteur.arreter();
    if (Piste.boucle && sel) Moteur.lire(p >= sel.a && p < sel.b ? p : sel.a, null, sel);
    else Moteur.lire(p, sel && !Piste.boucle ? sel.b : null);
    animer();
  }
  if (Piste.boucle && !Piste.selection) toast("Sélectionne une plage sur la piste : la boucle la rejouera.");
}

let animation = null;
function animer() {
  majTransport();
  if (animation) return;
  const pas = () => {
    const p = Moteur.position;
    if (p != null) {
      Piste.suivre(p);
      $("t-temps").textContent = Piste.fmt(p);
    }
    Piste.dessiner();
    dessinerVumetre(Moteur.niveau());
    if (!document.querySelector('[data-panneau="montage"]').hidden) Egaliseur.dessiner(Moteur.spectre());
    if (Moteur.enLecture) animation = requestAnimationFrame(pas);
    else { animation = null; finLecture(); }
  };
  animation = requestAnimationFrame(pas);
}

function finLecture() {
  majTransport();
  Egaliseur.dessiner();
  dessinerVumetre(0);
  $("t-temps").textContent = Piste.fmt(Piste.curseur);
  Piste.dessiner();
}

function majTransport() {
  const enCours = Moteur.enLecture;
  $("t-lecture").innerHTML = Icones.svg(enCours ? "pause" : "lecture");
  if (!enCours) $("t-temps").textContent = Piste.fmt(Piste.curseur);
}

// W maintenu : original brut ; Maj+W : sans effets
function appuyerW(sansEffets) {
  if (!Moteur.pret || etat.ecouteW || enreg.actif) return;
  if (sansEffets) {
    etat.wALance = !Moteur.enLecture;
    if (etat.wALance) Moteur.lire(Piste.curseur);
    Moteur.basculerSansEffets(true);
    etat.ecouteW = "sans-effets";
    $("badge-ecoute").textContent = "SANS EFFETS";
  } else {
    Moteur.basculerOriginal(true, Piste.curseur);
    etat.ecouteW = "original";
    $("badge-ecoute").textContent = "ORIGINAL";
  }
  $("badge-ecoute").hidden = false;
  $("t-original").classList.add("actif");
  animer();
}

function relacherW() {
  if (!etat.ecouteW) return;
  if (etat.ecouteW === "sans-effets") {
    Moteur.basculerSansEffets(false);
    if (etat.wALance) Moteur.arreter();
  } else {
    Moteur.basculerOriginal(false);
  }
  etat.ecouteW = null;
  etat.wALance = false;
  $("badge-ecoute").hidden = true;
  $("t-original").classList.remove("actif");
  if (Moteur.enLecture) animer();
  else finLecture();
}

function dessinerVumetre(niveau) {
  const c = $("vumetre");
  const dpr = window.devicePixelRatio || 1;
  const l = c.clientWidth, h = c.clientHeight;
  if (c.width !== l * dpr) { c.width = l * dpr; c.height = h * dpr; }
  const g = c.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, l, h);
  const s = getComputedStyle(document.documentElement);
  const n = 28, w = l / n;
  const db = niveau > 0 ? 20 * Math.log10(niveau) : -60;
  const allumes = Math.round(Controles.borne((db + 48) / 48, 0, 1) * n);
  for (let i = 0; i < n; i++) {
    const dbi = -48 + (i / n) * 48;
    g.fillStyle = i < allumes ? (dbi > -2 ? s.getPropertyValue("--rouge") : dbi > -9 ? s.getPropertyValue("--orange") : s.getPropertyValue("--accent")) : s.getPropertyValue("--champ");
    g.beginPath();
    g.roundRect(i * w + 1, 4, w - 2.5, h - 8, 2);
    g.fill();
  }
}

// ------------------------------------------------------------------ enregistrement au micro
// R (ou le bouton ●) : enregistre à partir du curseur ; R, Espace ou ■ : arrête.
// La prise est gardée dans le dossier de l'extrait et devient un clip de la piste.

const enreg = { actif: false };

async function basculerEnregistrement() {
  if (enreg.actif) return arreterEnregistrement();
  if (!etat.courant || !Moteur.pret) return;
  relacherW();
  if (Moteur.enLecture) stop();
  let flux;
  try {
    const micro = Fenetre.memoire.lire("micro", "");
    flux = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: micro ? { exact: micro } : undefined,
        channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      },
    });
  } catch (e) {
    return toast("Micro inaccessible : " + (e.message || e) + ". Vérifie qu'un micro est branché et autorisé (Réglages Windows → Confidentialité → Microphone).", true);
  }
  // Le son brut du micro est capté tel quel et gardé en WAV : aucune compression,
  // donc rien à « décoder » ensuite (le WebM du MediaRecorder ne se relisait pas toujours sous Windows).
  const ctx = new AudioContext();
  if (ctx.state === "suspended") await ctx.resume();
  const entree = ctx.createMediaStreamSource(flux);
  const analyseur = Object.assign(ctx.createAnalyser(), { fftSize: 2048 });
  const capteur = ctx.createScriptProcessor(4096, 1, 1);
  const muet = ctx.createGain();
  muet.gain.value = 0; // le capteur doit être relié à la sortie pour tourner, mais on n'entend rien
  entree.connect(analyseur);
  entree.connect(capteur);
  capteur.connect(muet);
  muet.connect(ctx.destination);
  Object.assign(enreg, {
    actif: true, flux, ctx, analyseur, capteur, morceaux: [], taux: ctx.sampleRate,
    id: etat.courant.id, t: Piste.curseur, debut: performance.now(),
  });
  capteur.onaudioprocess = (e) => {
    if (enreg.actif) enreg.morceaux.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  };
  $("t-enregistrer").classList.add("actif");
  $("badge-ecoute").textContent = "● ENREGISTREMENT";
  $("badge-ecoute").classList.add("rouge");
  $("badge-ecoute").hidden = false;
  const tampon = new Float32Array(2048);
  const pas = () => {
    if (!enreg.actif) return;
    const d = (performance.now() - enreg.debut) / 1000;
    Piste.definirEnregistrement({ t: enreg.t, duree: d });
    $("t-temps").textContent = Piste.fmt(enreg.t + d);
    analyseur.getFloatTimeDomainData(tampon);
    let m = 0;
    for (const v of tampon) m = Math.max(m, Math.abs(v));
    dessinerVumetre(m);
    requestAnimationFrame(pas);
  };
  requestAnimationFrame(pas);
}

function arreterEnregistrement() {
  if (!enreg.actif) return;
  enreg.actif = false;
  enreg.capteur.onaudioprocess = null;
  enreg.capteur.disconnect();
  enreg.flux.getTracks().forEach((t) => t.stop());
  enreg.ctx.close();
  $("t-enregistrer").classList.remove("actif");
  $("badge-ecoute").hidden = true;
  $("badge-ecoute").classList.remove("rouge");
  dessinerVumetre(0);
  finirEnregistrement();
}

async function finirEnregistrement() {
  Piste.definirEnregistrement(null);
  majTransport();
  const n = enreg.morceaux.reduce((s, m) => s + m.length, 0);
  if (n < enreg.taux * 0.2 || etat.courant?.id !== enreg.id) return toast("Prise trop courte : rien n'a été gardé.");
  const pcm = new Float32Array(n);
  let pos = 0;
  for (const m of enreg.morceaux) { pcm.set(m, pos); pos += m.length; }
  enreg.morceaux = [];
  try {
    const octets = Moteur.wav(pcm, enreg.taux);
    const nom = await invoke("enregistrer_prise", { id: enreg.id, octets: Array.from(octets), extension: "wav" });
    const duree = await Moteur.ajouterSource(nom, octets.buffer);
    Piste.ajouterClip({ src: nom, t: enreg.t, de: 0, a: Math.round(duree * 10000) / 10000 });
    const ed = etat.courant.edition;
    if (ed.debruitage > 0 || ed.vitesse !== 1 || ed.hauteur) preparerSource();
    toast(`Prise ajoutée sur la piste (${virgule(duree)} s).`);
  } catch (e) {
    toast("Prise non gardée : " + e, true);
  }
}

async function remplirMicros() {
  const sel = $("r-micro");
  const choix = Fenetre.memoire.lire("micro", "");
  let micros = [];
  try { micros = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput" && d.deviceId !== "default"); } catch {}
  sel.innerHTML = `<option value="">Micro par défaut de Windows</option>` +
    micros.map((d, i) => `<option value="${echapper(d.deviceId)}">${echapper(d.label || `Micro ${i + 1}`)}</option>`).join("");
  sel.value = micros.some((d) => d.deviceId === choix) ? choix : "";
}

// ------------------------------------------------------------------ mots et dictionnaire

// Nouveau mot, nouveau sens d'un mot connu, ou déjà connu ?
function etatMot(forme, entree, sens) {
  if (!entree) return (sens || "").trim() ? "mot" : "vide";
  const e = Dictionnaire.parId(entree);
  if (!e) return "connu";
  return Dictionnaire.sensConnu(e, sens) ? "connu" : "sens";
}

function majEtatSegment(seg) {
  const etat = etatMot(seg.form, seg.entry, seg.gloss_fr);
  seg.proposer = etat === "vide" ? "" : etat;
  const e = seg.entry ? Dictionnaire.parId(seg.entry) : null;
  seg.lie_mot = e?.mot || "";
  if (etat === "sens" && !seg.pos && CATEGORIES.includes(e?.categorie)) seg.pos = e.categorie;
  return etat;
}

function badgeEtat(el, etat) {
  el.className = "etat-mot " + etat;
  el.textContent = ETATS[etat][0];
  el.title = ETATS[etat][1];
}

function bilanMots() {
  const segs = etat.courant?.segmentation || [];
  const n = segs.filter((x) => x.proposer === "mot" || x.proposer === "sens").length;
  $("mots-bilan").textContent = n ? `${n} à proposer au dictionnaire` : "";
}

// Fiche de type « mot » : le mot lui-même devient une entrée du dictionnaire
function majTypeMot() {
  const m = etat.courant;
  if (!m) return;
  const estMot = $("type").value === "mot";
  $("ligne-mot").hidden = !estMot;
  $("libelle-fr").textContent = estMot ? "Sens en français" : "Traduction";
  $("goun").placeholder = estMot ? "Le mot, en gun" : "Ce qui est dit, en gun";
  if (!estMot) return;
  const forme = $("goun").value.trim();
  const candidats = forme ? Dictionnaire.pourForme(forme) : [];
  const sens = $("fr").value.trim();
  // déjà connu avec ce sens ? sinon nouveau sens du premier homonyme, ou nouveau mot
  const connu = candidats.find((e) => Dictionnaire.sensConnu(e, sens) && sens);
  const lie = connu || candidats[0];
  const proposer = !forme || !sens ? "vide" : connu ? "connu" : lie ? "sens" : "mot";
  m.mot = { ...(m.mot || {}), proposer: proposer === "vide" ? "mot" : proposer, lie: lie?.id || "", lie_mot: lie?.mot || "" };
  if (!m.mot.pos && CATEGORIES.includes(lie?.categorie)) m.mot.pos = lie.categorie;
  $("categorie").value = m.mot.pos || "";
  badgeEtat($("mot-etat"), proposer);
  if (proposer === "sens") $("mot-etat").title += ` (lié à ${lie.id})`;
}

function decouper() {
  const formes = $("goun").value.split(/[\s,.;:!?«»"“”()…]+/).filter(Boolean);
  const anciens = etat.courant.segmentation || [];
  etat.courant.segmentation = formes.map((form, i) => {
    const ancien = anciens[i]?.form === form ? anciens[i] : null;
    if (ancien) return ancien;
    const trouve = Dictionnaire.pourForme(form);
    return trouve.length === 1
      ? { form, entry: trouve[0].id, gloss_fr: (trouve[0].sens?.[0]?.fr || "").split(/[;,(]/)[0].trim(), pos: trouve[0].categorie || "" }
      : { form, entry: "", gloss_fr: "", pos: "" };
  });
  etat.courant.segmentation.forEach(majEtatSegment);
  afficherMots();
  modifie();
}

function afficherMots() {
  const tb = $("mots");
  tb.innerHTML = "";
  (etat.courant.segmentation || []).forEach((seg, i) => {
    const tr = document.createElement("tr");
    const candidats = Dictionnaire.pourForme(seg.form);
    const options = [`<option value="">— aucune : nouveau mot —</option>`]
      .concat(candidats.map((e) => `<option value="${echapper(e.id)}">${echapper(e.mot)} · ${echapper(Dictionnaire.sensFr(e).slice(0, 60))}</option>`));
    if (seg.entry && !candidats.some((e) => e.id === seg.entry)) options.push(`<option value="${echapper(seg.entry)}">${echapper(seg.entry)}</option>`);
    tr.innerHTML =
      `<td><input data-champ="form" value="${echapper(seg.form)}"></td>` +
      `<td><select data-champ="entry">${options.join("")}</select></td>` +
      `<td><input data-champ="gloss_fr" value="${echapper(seg.gloss_fr || "")}" placeholder="sens ici"></td>` +
      `<td><select data-champ="pos">${optionsCategories()}</select></td>` +
      `<td><span class="etat-mot"></span></td>` +
      `<td><button title="Retirer">${Icones.svg("fermer")}</button></td>`;
    tr.querySelector('[data-champ="entry"]').value = seg.entry || "";
    const pos = tr.querySelector('[data-champ="pos"]');
    const badge = tr.querySelector(".etat-mot");
    const rafraichir = () => {
      const et = majEtatSegment(seg);
      pos.value = seg.pos || "";
      pos.disabled = !(et === "mot" || et === "sens");
      badgeEtat(badge, et);
      bilanMots();
    };
    rafraichir();
    tr.querySelectorAll("[data-champ]").forEach((el) => {
      el.oninput = el.onchange = () => {
        seg[el.dataset.champ] = el.value;
        if (el.dataset.champ === "entry" && el.value && !seg.gloss_fr) {
          const e = candidats.find((x) => x.id === el.value);
          seg.gloss_fr = (e?.sens?.[0]?.fr || "").split(/[;,(]/)[0].trim();
          tr.querySelector('[data-champ="gloss_fr"]').value = seg.gloss_fr;
        }
        if (el.dataset.champ === "entry") seg.pos = Dictionnaire.parId(el.value)?.categorie || seg.pos || "";
        rafraichir();
        modifie();
      };
    });
    tr.querySelector("button").onclick = () => {
      etat.courant.segmentation.splice(i, 1);
      afficherMots();
      modifie();
    };
    tb.append(tr);
  });
  bilanMots();
}

function rechercher() {
  const ul = $("resultats");
  const q = $("recherche").value;
  ul.innerHTML = "";
  $("resultats-pop").hidden = !q.trim();
  if (!q.trim()) return;
  const res = Dictionnaire.chercher(q);
  if (!res.length) {
    ul.innerHTML = `<li class="vide">Aucun mot trouvé. S'il manque, c'est peut-être une entrée à ajouter au dictionnaire.</li>`;
    return;
  }
  for (const e of res) {
    const li = document.createElement("li");
    const exemple = e.sens?.flatMap((s) => s.exemples || [])[0];
    li.innerHTML =
      `<button title="Ajouter à la transcription">+</button>` +
      `<span class="mot">${echapper(e.mot)}</span><span class="cat">${echapper(e.categorie || "")}</span>` +
      `<div class="sens">${echapper(Dictionnaire.sensFr(e))}</div>` +
      (exemple ? `<div class="exemple">${echapper(exemple.gun)}</div>` : "");
    li.querySelector("button").onmousedown = (ev) => {
      ev.preventDefault();
      if (!etat.courant) return toast("Ouvre d'abord un extrait.");
      changerDock("transcription");
      inserer($("goun"), ($("goun").value && !/\s$/.test($("goun").value) ? " " : "") + e.mot);
    };
    ul.append(li);
  }
}

function inserer(champ, texte) {
  const a = champ.selectionStart ?? champ.value.length, b = champ.selectionEnd ?? a;
  champ.value = champ.value.slice(0, a) + texte + champ.value.slice(b);
  champ.selectionStart = champ.selectionEnd = a + texte.length;
  champ.focus();
  champ.dispatchEvent(new Event("input"));
}

// ------------------------------------------------------------------ export et publication

// Le son exporté = le rendu du moteur, exactement ce qu'on entend.
async function sonRendu() {
  if (etat.preparation) await etat.preparation;
  return Array.from(await Moteur.rendreWav());
}

async function exporter() {
  if (!etat.courant) return;
  lireFormulaire();
  $("enregistre").textContent = "…";
  await enregistrerMaintenant();
  if (!etat.courant.goun.trim()) {
    changerDock("transcription");
    $("goun").focus();
    return toast("Écris d'abord la transcription.", true);
  }
  await exporterFichier(false);
}

async function exporterFichier(silencieux) {
  if (etat.exportEnCours) return;
  // extrait venu de la veille : la voix d'une personne ne part qu'avec son accord
  if (etat.courant.veille || etat.courant.source?.compte) {
    const accord = await Veille.accordPour(etat.courant).catch(() => "inconnu");
    if (etat.courant.veille && accord !== "oui") {
      if (silencieux) return;
      if (!confirm(`Le compte @${etat.courant.source?.compte || "?"} n'a pas d'accord noté pour publier sa voix.\n` +
        `Note l'accord dans la veille (onglet Comptes) quand tu l'as.\n\nExporter quand même ?`)) return;
    }
  }
  etat.exportEnCours = true;
  $("exporter").disabled = true;
  try {
    const audioWav = await sonRendu();
    const m = await invoke("exporter_extrait", { id: etat.courant.id, audioWav });
    if (etat.courant?.id === m.id) Object.assign(etat.courant, { statut: m.statut, export: m.export });
    const i = etat.extraits.findIndex((x) => x.id === m.id);
    if (i >= 0) etat.extraits[i] = m;
    afficherStatut();
    afficherListe();
    majBoutonPublier();
    majApercuYaml();
    if (silencieux) $("enregistre").textContent = "Enregistré ✓ · fichier exporté mis à jour";
    else toast(`Exporté : ${m.export.yaml}`);
  } catch (e) {
    toast("Export impossible : " + e, true);
  } finally {
    etat.exportEnCours = false;
    $("exporter").disabled = false;
  }
}

async function publier() {
  await enregistrerMaintenant();
  $("bouton-publier").disabled = true;
  toast("Publication en cours…");
  try {
    const r = await invoke("publier");
    toast(`Branche ${r.branche} poussée (${r.fichiers} fichiers). La page de PR s'ouvre : relis, puis fusionne sur GitHub.`);
    await chargerListe();
    if (etat.courant) {
      const m = etat.extraits.find((x) => x.id === etat.courant.id);
      if (m) Object.assign(etat.courant, { statut: m.statut });
      afficherStatut();
    }
  } catch (e) {
    toast("Publication impossible : " + e, true);
  } finally {
    majBoutonPublier();
    majPastilles();
  }
}

async function supprimer(id = etat.courant?.id) {
  if (!id) return;
  if (!confirm("Supprimer cet extrait de l'Atelier ? (Ce qui est déjà publié sur gunble reste.)")) return;
  try {
    await invoke("supprimer_extrait", { id });
    if (etat.courant?.id === id) {
      Moteur.arreter();
      etat.courant = null;
      etat.jeton++;
      $("fiche").hidden = true;
      $("vide").hidden = false;
      $("dock").classList.add("inactif");
    }
    await chargerListe();
  } catch (e) {
    toast("Suppression impossible : " + e, true);
  }
}

// Nouvelle entrée : le passage sélectionné (ou les clips choisis) devient un extrait à part,
// avec les mêmes effets. On reste sur l'enregistrement d'origine pour en découper d'autres.
async function nouvelleEntree() {
  if (!etat.courant?.edition || !Moteur.pret) return;
  const p = Piste.portionPourEntree();
  if (!p) return toast("Sélectionne d'abord un passage sur la piste (ou clique sur un clip).");
  lireFormulaire();
  $("enregistre").textContent = "…";
  await enregistrerMaintenant();
  const m = etat.courant;
  const base = (m.titre || $("titre").placeholder || "Extrait").trim();
  const n = etat.extraits.filter((x) => x.partie_de?.id === m.id).length + 1;
  const titre = `${base} · partie ${n}`;
  try {
    const nouvelle = await invoke("nouvelle_entree", {
      id: m.id, titre, de: p.de, a: p.a,
      edition: { ...m.edition, clips: p.clips, marqueurs: p.marqueurs },
    });
    etat.extraits.unshift(nouvelle);
    afficherListe();
    toast(`« ${titre} » créée (${virgule(p.duree, 2)} s)`, false, { libelle: "Ouvrir", action: () => ouvrir(nouvelle.id) });
  } catch (e) {
    toast("Nouvelle entrée impossible : " + e, true);
  }
}

async function dupliquer(id = etat.courant?.id) {
  if (!id) return;
  await enregistrerMaintenant();
  try {
    const copie = await invoke("dupliquer_extrait", { id });
    await chargerListe();
    await ouvrir(copie.id);
    toast("Copie créée : monte une autre partie de l'enregistrement.");
  } catch (e) {
    toast("Duplication impossible : " + e, true);
  }
}

// ------------------------------------------------------------------ réglages

let segTheme, segVerre;
async function ouvrirReglages() {
  const r = await invoke("lire_reglages");
  $("r-depot").value = r.depot_url || "";
  $("r-contributeur").value = r.contributeur || "";
  $("r-ffmpeg").value = r.ffmpeg || "";
  segTheme.valeur = Fenetre.theme;
  segVerre.valeur = Fenetre.verre;
  remplirMicros();
  $("reglages").showModal();
}

async function enregistrerReglages(e) {
  e.preventDefault();
  try {
    await invoke("ecrire_reglages", {
      reglages: { depot_url: $("r-depot").value.trim(), contributeur: $("r-contributeur").value.trim(), ffmpeg: $("r-ffmpeg").value.trim() },
    });
    $("reglages").close();
    toast("Réglages enregistrés.");
    await majPastilles();
    synchroniser();
  } catch (err) {
    toast("Réglages non enregistrés : " + err, true);
  }
}

function majIconeTheme() {
  $("r-theme").innerHTML = Icones.svg(Fenetre.themeEffectif === "sombre" ? "soleil" : "lune");
}

// ------------------------------------------------------------------ vues : fiche, veille, carte

function montrerVue(nom) {
  etat.vue = nom;
  $("vue-veille").hidden = nom !== "veille";
  $("vue-carte").hidden = nom !== "carte";
  const fiche = nom === "fiche";
  $("fiche").hidden = !fiche || !etat.courant;
  $("vide").hidden = !fiche || !!etat.courant;
  $("dock").style.visibility = fiche ? "" : "hidden";
  $("r-veille").classList.toggle("actif", nom === "veille");
  $("r-carte").classList.toggle("actif", nom === "carte");
  if (nom !== "carte") Carte.pause();
  if (nom === "veille") Veille.afficher().catch((e) => toast(String(e), true));
  if (nom === "carte") Carte.afficher();
  if (fiche) Piste.dessiner();
}

// Découpage automatique : une phrase par clip, coupée au milieu de chaque silence
function decouperSilences() {
  if (!Moteur.pret) return;
  const instants = Moteur.silences();
  const n = Piste.decouperAux(instants);
  toast(n ? `${n} coupure${n > 1 ? "s" : ""} : une phrase par clip. Choisis-en une et appuie sur N pour en faire une entrée.`
    : "Aucun silence net trouvé entre deux phrases.");
}

// ------------------------------------------------------------------ dock

function changerDock(nom) {
  document.querySelectorAll(".dock button").forEach((b) => b.classList.toggle("actif", b.dataset.dock === nom));
  document.querySelectorAll("[data-panneau]").forEach((p) => (p.hidden = p.dataset.panneau !== nom));
  Fenetre.memoire.ecrire("dock", nom);
}

// ------------------------------------------------------------------ clavier

function clavier(e) {
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  // valables partout, même dans un champ
  if (ctrl && k === "k") { e.preventDefault(); $("recherche").focus(); $("recherche").select(); return; }
  if (ctrl && k === "t") { e.preventDefault(); Fenetre.basculerTheme(); return; }
  if (dialogueOuvert() || dansUnChamp()) return;
  if (e.key === "?") { e.preventDefault(); $("aide").showModal(); return; }
  if (etat.vue && etat.vue !== "fiche") return;
  if (!etat.courant || !Moteur.pret) return;

  if (enreg.actif) {
    if (!e.repeat && (k === "r" || k === "escape" || e.code === "Space")) { e.preventDefault(); arreterEnregistrement(); }
    return;
  }
  if (k === "r" && !ctrl) { e.preventDefault(); if (!e.repeat) basculerEnregistrement(); return; }
  if (k === "w" && !ctrl) { e.preventDefault(); if (!e.repeat) appuyerW(e.shiftKey); return; }
  if (e.code === "Space") { e.preventDefault(); if (!e.repeat) lecturePause(); return; }
  if (e.repeat && !["arrowleft", "arrowright", "+", "-", "=", "z", "y"].includes(k)) return;

  const fait = (() => {
    if (ctrl) {
      if (k === "z" && !e.shiftKey) return Piste.annuler(), true;
      if (k === "y" || (k === "z" && e.shiftKey)) return Piste.retablir(), true;
      if (k === "a") return Piste.toutSelectionner(), true;
      if (k === "d") return Piste.dupliquer() || toast("Choisis d'abord un clip."), true;
      if (k === "c") return Piste.copier() ? toast("Copié.") : toast("Choisis un clip ou une plage."), true;
      if (k === "x") return Piste.couper() || toast("Choisis un clip ou une plage."), true;
      if (k === "v") return Piste.coller() || toast("Rien à coller."), true;
      return false;
    }
    switch (k) {
      case "d": case "s":
        if (e.shiftKey) return decouperSilences(), true;
        return Piste.diviser() || toast("Place le curseur sur un clip pour le diviser."), true;
      case "c": return Piste.copier() ? toast("Copié.") : toast("Choisis un clip ou une plage."), true;
      case "x": return Piste.couper() || toast("Choisis un clip ou une plage."), true;
      case "v": return Piste.coller() || toast("Rien à coller."), true;
      case "delete": case "backspace": return (e.shiftKey ? Piste.supprimerResserrer() : Piste.supprimer()), true;
      case "m": return Piste.marqueur(), true;
      case "n": return nouvelleEntree(), true;
      case "i": return Piste.inverser() || toast("Sélectionne un passage ou un clip à inverser."), true;
      case "l": return basculerBoucle(), true;
      case "z": return e.shiftKey ? Piste.ajuster() : Piste.zoomSelection() || Piste.zoomer(2), true;
      case "+": case "=": return Piste.zoomer(1.5), true;
      case "-": case "_": return Piste.zoomer(1 / 1.5), true;
      case "escape": return Piste.deselectionner(), true;
      case "home": return allerA(0), true;
      case "end": return allerA(Piste.duree), true;
      case "arrowleft": return allerA(Piste.curseur - (e.shiftKey ? 1 : 0.1)), true;
      case "arrowright": return allerA(Piste.curseur + (e.shiftKey ? 1 : 0.1)), true;
    }
    return false;
  })();
  if (fait) e.preventDefault();
}

function allerA(t) {
  Piste.curseur = Math.max(0, t);
  Piste.suivre(Piste.curseur);
  if (Moteur.enLecture && Moteur.mode === "traite") { Moteur.lire(Piste.curseur); animer(); }
  majTransport();
  Piste.dessiner();
}

// ------------------------------------------------------------------ démarrage

function brancher() {
  Icones.remplacer();
  Fenetre.brancher();
  Fenetre.surTheme(() => { Piste.lireCouleurs(); Egaliseur.lireCouleurs(); Carte.couleurs(); majIconeTheme(); dessinerVumetre(0); });
  majIconeTheme();

  Piste.init($("piste"), $("defilement"), $("defil-pouce"), {
    surEdition: surMontage,
    surSelection,
    surCurseur: (t, chercher) => {
      if (chercher && Moteur.enLecture && Moteur.mode === "traite") { Moteur.lire(t); animer(); }
      majTransport();
    },
    ecouter: () => { if (Moteur.enLecture) Moteur.arreter(); lecturePause(); },
    basculerBoucle,
    nouvelleEntree,
    decouperSilences,
    info: (g, d) => { $("piste-info-g").textContent = g; $("piste-info-d").textContent = d; },
  });
  Moteur.surFin(() => majTransport());
  construireEffets();

  // transport
  $("t-lecture").onclick = lecturePause;
  $("t-stop").onclick = stop;
  $("t-debut").onclick = () => allerA(0);
  $("t-boucle").onclick = basculerBoucle;
  $("t-aimant").onclick = () => $("t-aimant").classList.toggle("allume", Piste.basculerAimant());
  $("t-zoom-plus").onclick = () => Piste.zoomer(1.5);
  $("t-zoom-moins").onclick = () => Piste.zoomer(1 / 1.5);
  $("t-ajuster").onclick = () => Piste.ajuster();
  $("t-annuler").onclick = () => Piste.annuler();
  $("t-retablir").onclick = () => Piste.retablir();
  $("t-entree").onclick = nouvelleEntree;
  $("t-enregistrer").onclick = basculerEnregistrement;
  $("r-micro").onchange = () => Fenetre.memoire.ecrire("micro", $("r-micro").value);
  $("t-inverser").onclick = () => Piste.inverser() || toast("Sélectionne un passage ou un clip à inverser.");
  $("t-diviser").onclick = () => Piste.diviser() || toast("Place le curseur sur un clip pour le diviser.");
  const w = $("t-original");
  w.addEventListener("pointerdown", (e) => { e.preventDefault(); appuyerW(e.shiftKey); });
  w.addEventListener("pointerup", relacherW);
  w.addEventListener("pointerleave", relacherW);

  document.addEventListener("keydown", clavier);
  document.addEventListener("keyup", (e) => { if (e.key.toLowerCase() === "w" || e.key === "Shift" && etat.ecouteW === "sans-effets") relacherW(); });
  window.addEventListener("blur", relacherW);

  // sortie
  $("ouvrir-lecteur").onclick = async () => {
    if (!etat.courant) return;
    lireFormulaire();
    try { await invoke("ouvrir_dans_lecteur", { meta: etat.courant, audioWav: await sonRendu() }); }
    catch (e) { toast("Impossible d'ouvrir le lecteur : " + e, true); }
  };
  $("ouvrir-son-exporte").onclick = () => etat.courant && invoke("ouvrir_son_exporte", { id: etat.courant.id }).catch((e) => toast(String(e), true));

  // formulaire
  $("titre").addEventListener("input", () => { modifie(); majNomFichier(); });
  for (const c of ["goun", "fr", "fr_literal", "note", "langue", "type"]) {
    $(c).addEventListener("input", modifie);
    $(c).addEventListener("change", modifie);
  }
  $("titre").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });
  $("decouper").onclick = decouper;
  $("categorie").innerHTML = optionsCategories();
  for (const c of ["goun", "fr", "type"]) $(c).addEventListener("input", majTypeMot);
  $("type").addEventListener("change", () => { majTypeMot(); majNomFichier(); });
  $("categorie").onchange = () => {
    if (!etat.courant) return;
    etat.courant.mot = { ...(etat.courant.mot || {}), pos: $("categorie").value };
    modifie();
  };
  $("dupliquer").onclick = () => dupliquer();
  $("supprimer").onclick = () => supprimer();
  $("exporter").onclick = exporter;
  $("source-lien").onclick = () => etat.courant?.source?.url && invoke("ouvrir_lien", { url: etat.courant.source.url });
  $("ouvrir-export").onclick = () =>
    invoke("ouvrir_export", { chemin: etat.courant?.export?.yaml ?? null }).catch((e) => toast("Impossible d'ouvrir : " + e, true));
  etat.majAuto = Controles.Interrupteur({
    libelle: "Mettre à jour le fichier exporté tout seul",
    valeur: Fenetre.memoire.lire("maj-auto", "oui") !== "non",
    aide: "Quand l'extrait a déjà été exporté, chaque modification réécrit le fichier.",
    surChange: (v) => Fenetre.memoire.ecrire("maj-auto", v ? "oui" : "non"),
  });
  $("maj-auto-place").append(etat.majAuto.el);

  const palette = $("palette");
  for (const c of CARACTERES) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = NOMS_TONS[c] ? "◌" + c : c;
    b.title = NOMS_TONS[c] ? `${NOMS_TONS[c]} (sur la lettre juste avant)` : c;
    b.onmousedown = (e) => { e.preventDefault(); inserer($("goun"), c); };
    palette.append(b);
  }

  // haut, rail, dock
  $("bouton-publier").onclick = publier;
  $("pastille-depot").onclick = synchroniser;
  $("recherche").addEventListener("input", rechercher);
  $("recherche").addEventListener("focus", () => { if ($("recherche").value.trim()) $("resultats-pop").hidden = false; });
  $("recherche").addEventListener("blur", () => setTimeout(() => ($("resultats-pop").hidden = true), 150));
  $("recherche").addEventListener("keydown", (e) => { if (e.key === "Escape") { $("recherche").value = ""; rechercher(); e.target.blur(); } });
  $("r-extraits").onclick = () => {
    const cache = $("r-extraits").classList.toggle("actif");
    document.querySelector(".travail").classList.toggle("sans-liste", !cache);
    Fenetre.memoire.ecrire("liste", cache ? "oui" : "non");
  };
  if (Fenetre.memoire.lire("liste", "oui") === "non") $("r-extraits").click();
  $("r-dico").onclick = () => $("recherche").focus();
  $("r-veille").onclick = () => montrerVue(etat.vue === "veille" ? "fiche" : "veille");
  $("r-carte").onclick = () => montrerVue(etat.vue === "carte" ? "fiche" : "carte");
  $("t-silences").onclick = decouperSilences;
  $("r-raccourcis").onclick = $("pied-raccourcis").onclick = () => $("aide").showModal();
  $("r-theme").onclick = () => Fenetre.basculerTheme();
  $("r-fond").onclick = () => $("fichier-fond").click();
  $("r-reglages").onclick = ouvrirReglages;
  $("r-enregistrer").onclick = enregistrerReglages;
  $("choisir-fond").onclick = () => $("fichier-fond").click();
  $("retirer-fond").onclick = () => Fenetre.retirerFond().then(() => toast("Fond d'écran retiré."), (e) => toast(String(e), true));
  $("fichier-fond").onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try { await Fenetre.choisirFond(f); toast("Fond d'écran appliqué."); }
    catch (err) { toast("Image impossible à utiliser : " + err, true); }
  };
  segTheme = Controles.Segment($("choix-theme"), (v) => Fenetre.definirTheme(v));
  segVerre = Controles.Segment($("choix-verre"), (v) => Fenetre.definirVerre(v));
  for (const b of document.querySelectorAll(".dock button")) b.onclick = () => changerDock(b.dataset.dock);
  changerDock(Fenetre.memoire.lire("dock", "montage"));
  $("dock").classList.add("inactif");

  const filtres = Controles.Segment($("filtres"), (v) => { etat.filtre = v; afficherListe(); });
  filtres.valeur = "tous";

  // pas de menu « Retour / Actualiser » du navigateur, sauf dans les champs (copier-coller)
  document.addEventListener("contextmenu", (e) => {
    if (!["INPUT", "TEXTAREA"].includes(e.target.tagName)) e.preventDefault();
  });
  dessinerVumetre(0);
}

// Nouvelle version publiée sur GitHub ? (vérifiée au démarrage, signature contrôlée à l'installation)
async function verifierMaj() {
  try {
    const maj = await invoke("verifier_maj");
    if (!maj) return;
    const b = $("bouton-maj");
    b.textContent = `Mettre à jour (${maj.version})`;
    b.title = `Version actuelle : ${maj.actuelle}`;
    b.hidden = false;
    b.onclick = async () => {
      await enregistrerMaintenant();
      b.disabled = true;
      b.textContent = "Téléchargement…";
      try {
        await invoke("installer_maj");
      } catch (e) {
        toast("Mise à jour impossible : " + e, true);
        b.disabled = false;
        b.textContent = `Mettre à jour (${maj.version})`;
      }
    };
  } catch {}
}

async function demarrer() {
  brancher();
  Fenetre.chargerFond();
  await listen("extrait-recu", async (ev) => {
    const m = ev.payload;
    etat.extraits.unshift(m);
    afficherListe();
    toast(`Nouvel extrait reçu${m.source?.compte ? " de @" + m.source.compte : ""}.`);
    if (!etat.courant) ouvrir(m.id);
  });
  await listen("veille-maj", () => {
    if (etat.vue === "veille") Veille.afficher().catch(() => {});
    else Veille.majBadge();
  });
  await listen("serveur-erreur", (ev) => {
    $("bandeau").textContent = ev.payload;
    $("bandeau").hidden = false;
  });
  await Promise.all([chargerListe(), majPastilles(), chargerDictionnaire()]);
  synchroniser();
  verifierMaj();
  etat.vue = "fiche";
  Veille.majBadge();
}

demarrer();
