// app.js — l'interface de l'Atelier.
"use strict";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);

const etat = {
  extraits: [],
  courant: null,       // fiche (meta.json) de l'extrait ouvert
  filtre: "tous",
  ffmpeg: { present: false, opus: false },
  minuterie: null,
};

const LIBELLES = { brouillon: "brouillon", exporte: "exporté", publie: "publié", modifie: "modifié" };
const CARACTERES = ["ɛ", "ɔ", "ẹ", "ọ", "ɖ", "ŋ", "ɣ", "ʋ", "́", "̀", "̂", "̌", "̃"];
const NOMS_TONS = { "́": "ton haut ´", "̀": "ton bas `", "̂": "ton descendant ^", "̌": "ton montant ˇ", "̃": "nasale ~" };

// ------------------------------------------------------------------ petits outils

function toast(texte, erreur = false) {
  const t = document.createElement("div");
  t.className = "toast" + (erreur ? " erreur" : "");
  t.textContent = texte;
  $("toasts").append(t);
  setTimeout(() => t.remove(), erreur ? 8000 : 4000);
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

// ------------------------------------------------------------------ barre du haut

async function majPastilles() {
  etat.ffmpeg = await invoke("etat_ffmpeg");
  const pf = $("pastille-ffmpeg");
  pf.textContent = etat.ffmpeg.present ? `ffmpeg ${etat.ffmpeg.version} · mode avancé` : "sans ffmpeg · mode simple";
  pf.className = "pastille " + (etat.ffmpeg.present ? "ok" : "ko");
  pf.title = etat.ffmpeg.present
    ? "Découpe, débruitage et volume faits par ffmpeg, export en .ogg"
    : "Découpe dans la fenêtre, export en .wav. Installe ffmpeg pour le débruitage et l'.ogg.";
  $("debruitage").disabled = $("volume").disabled = !etat.ffmpeg.present;

  await majPastilleDepot();
  majBoutonPublier();
}

async function majPastilleDepot(texte) {
  const d = await invoke("etat_depot");
  const p = $("pastille-depot");
  if (!d.git) {
    p.textContent = "git manquant";
    p.className = "pastille ko";
    p.title = "Installe git (git-scm.com) pour synchroniser et publier.";
  } else if (texte) {
    p.textContent = texte;
    p.className = "pastille";
  } else {
    p.textContent = d.pret ? `gunble · ${d.commit}` : "gunble · pas encore copié";
    p.className = "pastille " + (d.pret ? "ok" : "ko");
    p.title = "Copie de l'Atelier, remise sur le dernier main de GitHub. Cliquer pour synchroniser.";
  }
  return d;
}

// Récupère le dernier main de gunble (clone léger la première fois), puis recharge le dictionnaire.
async function synchroniser() {
  const d = await majPastilleDepot("gunble · synchronisation…");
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
  $("bouton-publier").textContent = n ? `Publier (${n})` : "Publier";
  $("bouton-publier").disabled = !n;
}

async function chargerDictionnaire() {
  const res = await Dictionnaire.charger(invoke);
  const p = $("pastille-dico");
  p.textContent = res.n ? `dictionnaire · ${res.n} mots` : "dictionnaire indisponible";
  p.className = "pastille " + (res.n ? "ok" : "ko");
  p.title = res.source ? `Source : ${res.source}` : "Ni dépôt local, ni connexion";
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
  for (const m of etat.extraits.filter(garder)) {
    const li = document.createElement("li");
    li.dataset.id = m.id;
    if (etat.courant?.id === m.id) li.classList.add("actif");
    const s = m.source || {};
    const date = new Date(m.recu_le).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    li.innerHTML =
      `<span class="titre">${echapper(titreExtrait(m))}</span>` +
      `<span class="infos"><span>${echapper(s.plateforme || "?")}</span><span>${date}</span>` +
      `<span>${m.duree_capture ? m.duree_capture + " s" : ""}</span>` +
      (m.duplique_de ? `<span class="copie" title="Copie d'un autre extrait">⧉</span>` : "") +
      `<span class="badge ${m.statut}">${LIBELLES[m.statut] || m.statut}</span></span>`;
    li.onclick = () => ouvrir(m.id);
    li.oncontextmenu = (e) => ouvrirMenu(e, m.id);
    ul.append(li);
  }
  if (!ul.children.length) ul.innerHTML = `<li class="discret">Rien ici pour l'instant.</li>`;
}

// ------------------------------------------------------------------ fiche d'un extrait

async function ouvrir(id) {
  await enregistrerMaintenant();
  const m = etat.extraits.find((x) => x.id === id);
  if (!m) return;
  etat.courant = structuredClone(m);
  $("vide").hidden = true;
  $("fiche").hidden = false;
  afficherListe();

  const s = m.source || {};
  $("titre").value = m.titre ?? "";
  $("titre").placeholder = s.compte ? `@${s.compte}` : s.titre || "Titre de l'extrait (sert à nommer le fichier)";
  const temps = m.position_debut != null ? ` · vidéo ${Son.fmt(m.position_debut)} → ${Son.fmt(m.position_fin)}` : "";
  $("source-infos").textContent = ` ${s.plateforme || ""}${temps}`;
  $("source-infos").title = s.titre || "";
  majNomFichier();
  $("source-lien").hidden = !s.url;

  remplirFormulaire();
  majApercuYaml();
  try {
    const octets = await invoke("audio_extrait", { id });
    const pistes = await Son.charger(octets, m.type_mime, m.edition);
    // fiche ancienne (sans montage) ou durée inconnue : on complète et on enregistre
    if (etat.courant?.id === id) {
      const ed = etat.courant.edition || {};
      const ds = Math.round(Son.dureeSource * 1000) / 1000;
      if (!Array.isArray(ed.pistes) || !ed.pistes.length || Math.abs((ed.duree_source || 0) - ds) > 0.01) {
        etat.courant.edition = { ...ed, pistes, duree_source: ds };
        $("enregistre").textContent = "…";
        enregistrerMaintenant();
      }
    }
    afficherEdition();
  } catch (e) {
    toast("Impossible de lire ce son : " + e, true);
  }
}

function remplirFormulaire() {
  const m = etat.courant;
  for (const c of ["goun", "fr", "fr_literal", "note"]) $(c).value = m[c] || "";
  $("langue").value = m.langue || "gun";
  $("type").value = m.type || "phrase";
  $("debruitage").checked = !!m.edition?.debruitage;
  $("volume").checked = !!m.edition?.volume;
  $("fondu-entree").value = m.edition?.fondu_entree || 0;
  $("fondu-sortie").value = m.edition?.fondu_sortie || 0;
  $("gain").value = m.edition?.gain_db || 0;
  $("vitesse-fichier").value = m.edition?.vitesse || 1;
  afficherEdition();
  afficherStatut();
  afficherMots();
}

function afficherStatut() {
  const st = etat.courant.statut;
  $("statut").textContent = LIBELLES[st] || st;
  $("statut").className = "statut " + st;
  const exp = etat.courant.export;
  $("exporter").textContent = exp ? "Réexporter vers gunble" : "Exporter vers gunble";
  $("exporter").title = exp ? `Déjà exporté : ${exp.yaml}` : "";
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
  const exp = etat.courant.export;
  $("ouvrir-export").title = exp ? `Ouvre ${exp.yaml}` : "Ouvre le dossier des exports";
}

async function majNomFichier() {
  if (!etat.courant) return;
  try {
    $("nom-fichier").textContent = (await invoke("nom_export", { meta: etat.courant })) + ".yaml";
  } catch {}
}

function lireFormulaire() {
  const m = etat.courant;
  m.titre = $("titre").value;
  for (const c of ["goun", "fr", "fr_literal", "note"]) m[c] = $(c).value;
  m.langue = $("langue").value;
  m.type = $("type").value;
  m.edition = {
    ...m.edition,
    debruitage: $("debruitage").checked,
    volume: $("volume").checked,
    fondu_entree: Math.max(0, parseFloat($("fondu-entree").value) || 0),
    fondu_sortie: Math.max(0, parseFloat($("fondu-sortie").value) || 0),
    gain_db: parseFloat($("gain").value) || 0,
    vitesse: parseFloat($("vitesse-fichier").value) || 1,
  };
  afficherEdition();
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
    $("enregistre").textContent = "enregistré ✓";
    afficherListe();
    majBoutonPublier();
    majApercuYaml();
    // Déjà exporté et modifié depuis : on réécrit le fichier tout de suite
    if ($("maj-auto").checked && etat.courant?.id === m.id && m.export && m.statut === "modifie" && (m.goun || "").trim()) {
      exporterFichier(true);
    }
  } catch (e) {
    $("enregistre").textContent = "";
    toast("Enregistrement impossible : " + e, true);
  }
}

// ------------------------------------------------------------------ édition audio

function afficherEdition() {
  const ed = etat.courant?.edition || {};
  const g = parseFloat(ed.gain_db) || 0;
  $("gain-valeur").textContent = `${g > 0 ? "+" : ""}${g} dB`;
  const v = parseFloat(ed.vitesse) || 1;
  $("vitesse-fichier-valeur").textContent = `${String(v).replace(".", ",")}×`;
  const total = Son.duree / v;
  $("duree-finale").textContent = Son.duree
    ? `durée finale ${total.toFixed(1)} s${v !== 1 ? ` (vitesse ${String(v).replace(".", ",")}×)` : ""}`
    : "";
  Son.definirDecor(ed);
  resultatSiVisible();
}

// Le montage a changé sur la piste
function surMontage(pistes) {
  if (!etat.courant) return;
  etat.courant.edition = { ...etat.courant.edition, pistes, debut: 0, fin: null, silences: [] };
  modifie();
}

function ajouterSilence(duree) {
  if (!etat.courant) return;
  const d = Math.min(3, Math.max(0.05, parseFloat(duree ?? $("silence-duree").value) || 0.5));
  $("silence-duree").value = d;
  Son.insererSilence(Son.curseur, d);
}

function ouvrirMenuOnde(e, infos) {
  const menu = $("menu-onde");
  menu.querySelectorAll("[data-sel]").forEach((b) => (b.disabled = !infos.selection));
  menu.querySelector('[data-action="annuler"]').disabled = !infos.annuler;
  menu.querySelector('[data-action="retablir"]').disabled = !infos.retablir;
  menu.hidden = false;
  menu.style.left = Math.min(e.clientX, innerWidth - menu.offsetWidth - 8) + "px";
  menu.style.top = Math.min(e.clientY, innerHeight - menu.offsetHeight - 8) + "px";
}

// Rendu du son final (ffmpeg s'il est là, sinon dans la fenêtre) + sa forme d'onde dans l'onglet Sortie.
async function rendreResultat() {
  if (!etat.courant) return null;
  lireFormulaire();
  try {
    const r = etat.ffmpeg.opus
      ? { octets: await invoke("apercu_traite", { id: etat.courant.id, meta: etat.courant }), type: "audio/ogg" }
      : { octets: (await Son.rendreWav(etat.courant.edition)).buffer, type: "audio/wav" };
    const duree = await Son.dessinerResultat($("onde-resultat"), r.octets);
    $("resultat-info").innerHTML = `<span>résultat final : ${duree.toFixed(2)} s</span><span>c'est ce son-là qui sera exporté</span>`;
    return r;
  } catch (e) {
    toast("Rendu impossible : " + e, true);
    return null;
  }
}

// Onglet Sortie ouvert : le résultat se redessine après chaque modification
let minuterieResultat = null;
function resultatSiVisible() {
  if (document.querySelector('[data-panneau="sortie"]').hidden) return;
  clearTimeout(minuterieResultat);
  minuterieResultat = setTimeout(rendreResultat, 600);
}

// Le rendu WAV fait dans la fenêtre (sans ffmpeg) suit les mêmes réglages
const wavSiBesoin = async () => {
  if (etat.ffmpeg.opus) return null;
  if ((etat.courant.edition?.vitesse || 1) !== 1) toast("Sans ffmpeg, la vitesse du fichier n'est pas appliquée.", true);
  return Array.from(await Son.rendreWav(etat.courant.edition));
};

// ------------------------------------------------------------------ mots et dictionnaire

function decouper() {
  const formes = $("goun").value.split(/[\s,.;:!?«»"“”()…]+/).filter(Boolean);
  const anciens = etat.courant.segmentation || [];
  etat.courant.segmentation = formes.map((form, i) => {
    const ancien = anciens[i]?.form === form ? anciens[i] : null;
    if (ancien) return ancien;
    const trouve = Dictionnaire.pourForme(form);
    return trouve.length === 1
      ? { form, entry: trouve[0].id, gloss_fr: (trouve[0].sens?.[0]?.fr || "").split(/[;,(]/)[0].trim() }
      : { form, entry: "", gloss_fr: "" };
  });
  afficherMots();
  modifie();
}

function afficherMots() {
  const tb = $("mots");
  tb.innerHTML = "";
  (etat.courant.segmentation || []).forEach((seg, i) => {
    const tr = document.createElement("tr");
    const candidats = Dictionnaire.pourForme(seg.form);
    const options = [`<option value="">— aucune —</option>`]
      .concat(candidats.map((e) => `<option value="${echapper(e.id)}">${echapper(e.mot)} · ${echapper(Dictionnaire.sensFr(e).slice(0, 60))}</option>`));
    if (seg.entry && !candidats.some((e) => e.id === seg.entry)) {
      options.push(`<option value="${echapper(seg.entry)}">${echapper(seg.entry)}</option>`);
    }
    tr.innerHTML =
      `<td><input data-champ="form" value="${echapper(seg.form)}"></td>` +
      `<td><select data-champ="entry" style="width:100%">${options.join("")}</select></td>` +
      `<td><input data-champ="gloss_fr" value="${echapper(seg.gloss_fr || "")}" placeholder="sens ici"></td>` +
      `<td><button title="Retirer">×</button></td>`;
    tr.querySelector("select").value = seg.entry || "";
    tr.querySelectorAll("[data-champ]").forEach((el) => {
      el.oninput = el.onchange = () => {
        seg[el.dataset.champ] = el.value;
        if (el.dataset.champ === "entry" && el.value && !seg.gloss_fr) {
          const e = candidats.find((x) => x.id === el.value);
          seg.gloss_fr = (e?.sens?.[0]?.fr || "").split(/[;,(]/)[0].trim();
          tr.querySelector('[data-champ="gloss_fr"]').value = seg.gloss_fr;
        }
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
}

function rechercher() {
  const ul = $("resultats");
  const q = $("recherche").value;
  ul.innerHTML = "";
  if (!q.trim()) return;
  const res = Dictionnaire.chercher(q);
  if (!res.length) {
    ul.innerHTML = `<li class="discret">Aucun mot trouvé. S'il manque, c'est peut-être une entrée à ajouter au dictionnaire.</li>`;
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
    li.querySelector("button").onclick = () => {
      if (!etat.courant) return;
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

async function exporter() {
  if (!etat.courant) return;
  lireFormulaire();
  $("enregistre").textContent = "…";
  await enregistrerMaintenant();
  if (!etat.courant.goun.trim()) return toast("Écris d'abord la transcription.", true);
  await exporterFichier(false);
}

// silencieux = mise à jour auto : pas de message si tout va bien
async function exporterFichier(silencieux) {
  if (etat.exportEnCours) return;
  etat.exportEnCours = true;
  $("exporter").disabled = true;
  try {
    const audioWav = await wavSiBesoin();
    const m = await invoke("exporter_extrait", { id: etat.courant.id, audioWav });
    if (etat.courant?.id === m.id) Object.assign(etat.courant, { statut: m.statut, export: m.export });
    const i = etat.extraits.findIndex((x) => x.id === m.id);
    if (i >= 0) etat.extraits[i] = m;
    afficherStatut();
    afficherListe();
    majBoutonPublier();
    majApercuYaml();
    if (silencieux) $("enregistre").textContent = "enregistré ✓ · fichier mis à jour";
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
    toast(`Branche ${r.branche} poussée depuis le dernier main (${r.fichiers} fichiers). La page de PR s'ouvre : relis, puis fusionne sur GitHub.`);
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
      Son.arreter();
      etat.courant = null;
      $("fiche").hidden = true;
      $("vide").hidden = false;
    }
    await chargerListe();
  } catch (e) {
    toast("Suppression impossible : " + e, true);
  }
}

// Copie de l'enregistrement complet, pour en transcrire une autre partie.
async function dupliquer(id = etat.courant?.id) {
  if (!id) return;
  await enregistrerMaintenant();
  try {
    const copie = await invoke("dupliquer_extrait", { id });
    await chargerListe();
    await ouvrir(copie.id);
    toast("Copie créée : sélectionne une autre partie sur la forme d'onde.");
  } catch (e) {
    toast("Duplication impossible : " + e, true);
  }
}

function ouvrirMenu(e, id) {
  e.preventDefault();
  const menu = $("menu");
  menu.dataset.id = id;
  menu.hidden = false;
  const l = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.min(e.clientX, innerWidth - l - 8) + "px";
  menu.style.top = Math.min(e.clientY, innerHeight - h - 8) + "px";
}

// ------------------------------------------------------------------ réglages

async function ouvrirReglages() {
  const r = await invoke("lire_reglages");
  $("r-depot").value = r.depot_url || "";
  $("r-contributeur").value = r.contributeur || "";
  $("r-ffmpeg").value = r.ffmpeg || "";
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

// ------------------------------------------------------------------ démarrage

function brancher() {
  Son.init($("onde"), $("onde-temps"), {
    surEdition: surMontage,
    surCurseur: (t) => { $("curseur").textContent = Son.fmt(t); },
    surMenu: ouvrirMenuOnde,
  });
  const vitesse = () => parseFloat($("vitesse").value);
  $("lire-selection").onclick = () => Son.lireSelection(vitesse());
  $("lire-tout").onclick = () => Son.lireTout(vitesse());
  $("stop").onclick = () => Son.arreter();
  $("supprimer-selection").onclick = () => Son.supprimerSelection();
  $("garder-selection").onclick = () => Son.garderSelection();
  $("annuler").onclick = () => Son.annuler();
  $("retablir").onclick = () => Son.retablir();
  $("reinitialiser").onclick = () => Son.reinitialiser();
  $("vitesse-zero").onclick = () => { $("vitesse-fichier").value = 1; modifie(); };
  $("vitesse-fichier").addEventListener("input", modifie);
  for (const b of $("menu-onde").querySelectorAll("button")) {
    b.onclick = () => {
      $("menu-onde").hidden = true;
      if (b.dataset.blanc) return ajouterSilence(b.dataset.blanc);
      ({
        ecouter: () => Son.lireSelection(vitesse()),
        supprimer: () => Son.supprimerSelection(),
        garder: () => Son.garderSelection(),
        annuler: () => Son.annuler(),
        retablir: () => Son.retablir(),
        original: () => Son.reinitialiser(),
      })[b.dataset.action]?.();
    };
  }
  $("ecouter-traite").onclick = async () => {
    const r = await rendreResultat();
    if (r) Son.lireBlob(r.octets, r.type, vitesse());
  };
  $("ouvrir-lecteur").onclick = async () => {
    lireFormulaire();
    try {
      await invoke("ouvrir_dans_lecteur", { id: etat.courant.id, meta: etat.courant, audioWav: await wavSiBesoin() });
    } catch (e) {
      toast("Impossible d'ouvrir le lecteur : " + e, true);
    }
  };
  $("ouvrir-son-exporte").onclick = () =>
    invoke("ouvrir_son_exporte", { id: etat.courant.id }).catch((e) => toast(String(e), true));
  $("ajouter-silence").onclick = () => ajouterSilence();
  $("gain-zero").onclick = () => { $("gain").value = 0; modifie(); };
  for (const c of ["fondu-entree", "fondu-sortie", "gain"]) $(c).addEventListener("input", modifie);
  for (const o of document.querySelectorAll(".onglet")) {
    o.onclick = () => {
      document.querySelectorAll(".onglet").forEach((x) => x.classList.toggle("actif", x === o));
      document.querySelectorAll(".panneau-onglet").forEach((p) => (p.hidden = p.dataset.panneau !== o.dataset.onglet));
      if (o.dataset.onglet === "sortie") rendreResultat();
    };
  }

  $("titre").addEventListener("input", () => { modifie(); majNomFichier(); });
  for (const c of ["goun", "fr", "fr_literal", "note", "langue", "type", "debruitage", "volume"]) {
    $(c).addEventListener("input", modifie);
    $(c).addEventListener("change", modifie);
  }
  $("decouper").onclick = decouper;
  $("dupliquer").onclick = () => dupliquer();
  for (const b of $("menu").querySelectorAll("button")) {
    b.onclick = () => {
      const id = $("menu").dataset.id;
      $("menu").hidden = true;
      if (b.dataset.action === "dupliquer") dupliquer(id);
      if (b.dataset.action === "supprimer") supprimer(id);
    };
  }
  const fermerMenu = () => { $("menu").hidden = true; $("menu-onde").hidden = true; };
  document.addEventListener("mousedown", (e) => {
    if (!$("menu").contains(e.target)) $("menu").hidden = true;
    if (!$("menu-onde").contains(e.target)) $("menu-onde").hidden = true;
  });
  window.addEventListener("blur", fermerMenu);
  window.addEventListener("resize", fermerMenu);
  document.addEventListener("scroll", fermerMenu, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") fermerMenu(); });
  // Pas de menu « Retour / Actualiser » du navigateur, sauf dans les champs (copier-coller)
  document.addEventListener("contextmenu", (e) => {
    if (!["INPUT", "TEXTAREA"].includes(e.target.tagName)) e.preventDefault();
  });
  try { $("maj-auto").checked = localStorage.getItem("maj-auto") !== "non"; } catch { $("maj-auto").checked = true; }
  $("maj-auto").onchange = () => { try { localStorage.setItem("maj-auto", $("maj-auto").checked ? "oui" : "non"); } catch {} };
  $("ouvrir-export").onclick = () =>
    invoke("ouvrir_export", { chemin: etat.courant?.export?.yaml ?? null }).catch((e) => toast("Impossible d'ouvrir : " + e, true));
  $("exporter").onclick = exporter;
  $("supprimer").onclick = () => supprimer();
  $("source-lien").onclick = () => etat.courant?.source?.url && invoke("ouvrir_lien", { url: etat.courant.source.url });
  $("bouton-publier").onclick = publier;
  $("bouton-reglages").onclick = ouvrirReglages;
  $("pastille-depot").onclick = synchroniser;
  $("r-enregistrer").onclick = enregistrerReglages;
  $("recherche").addEventListener("input", rechercher);

  for (const b of document.querySelectorAll(".filtres button")) {
    b.onclick = () => {
      document.querySelectorAll(".filtres button").forEach((x) => x.classList.toggle("actif", x === b));
      etat.filtre = b.dataset.filtre;
      afficherListe();
    };
  }

  const palette = $("palette");
  for (const c of CARACTERES) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = NOMS_TONS[c] ? "◌" + c : c;
    b.title = NOMS_TONS[c] ? `${NOMS_TONS[c]} (sur la lettre juste avant)` : c;
    b.onclick = () => inserer($("goun"), c);
    palette.append(b);
  }

  // Espace = écouter la sélection (hors des champs de saisie)
  document.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName) || !etat.courant) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.code === "Space") { e.preventDefault(); Son.lireSelection(vitesse()); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); Son.supprimerSelection(); }
    else if (ctrl && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); Son.annuler(); }
    else if (ctrl && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) { e.preventDefault(); Son.retablir(); }
  });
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
        await invoke("installer_maj"); // l'Atelier se relance tout seul
      } catch (e) {
        toast("Mise à jour impossible : " + e, true);
        b.disabled = false;
        b.textContent = `Mettre à jour (${maj.version})`;
      }
    };
  } catch {
    // hors ligne : on réessaiera au prochain démarrage
  }
}

async function demarrer() {
  brancher();
  await listen("extrait-recu", async (ev) => {
    const m = ev.payload;
    etat.extraits.unshift(m);
    afficherListe();
    toast(`Nouvel extrait reçu${m.source?.compte ? " de @" + m.source.compte : ""}.`);
    if (!etat.courant) ouvrir(m.id);
  });
  await listen("serveur-erreur", (ev) => {
    $("bandeau").textContent = ev.payload;
    $("bandeau").hidden = false;
  });
  await Promise.all([chargerListe(), majPastilles(), chargerDictionnaire()]);
  synchroniser(); // en arrière-plan : la fenêtre reste utilisable pendant ce temps
  verifierMaj();
}

demarrer();
