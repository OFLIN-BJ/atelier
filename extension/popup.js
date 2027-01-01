import { atelierEnLigne } from "./envoi.js";

const $ = (id) => document.getElementById(id);
let minuterie = null;

function afficher({ capture, enAttente }) {
  const enCours = Boolean(capture);
  $("bouton").textContent = enCours ? "■ Arrêter et envoyer" : "● Capturer le son";
  $("bouton").classList.toggle("rec", enCours);
  clearInterval(minuterie);
  $("chrono").textContent = "";
  if (enCours) {
    const tic = () => {
      const s = Math.floor((Date.now() - capture.debut) / 1000);
      $("chrono").textContent = `● ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    };
    tic();
    minuterie = setInterval(tic, 500);
  }
  $("file").textContent = enAttente
    ? `${enAttente} extrait(s) en attente : ils partiront dès que l'Atelier sera ouvert.`
    : "";
}

const message = (type) => chrome.runtime.sendMessage({ cible: "fond", type });

// Le raccourci peut être déjà pris par une autre extension : Chrome ne l'attribue alors pas.
async function afficherRaccourci() {
  const commande = (await chrome.commands.getAll()).find((c) => c.name === "basculer-capture");
  const touche = commande?.shortcut;
  const zone = $("raccourci");
  zone.innerHTML = touche
    ? `Raccourci : <kbd>${touche.split("+").join("</kbd>+<kbd>")}</kbd> · <button class="lien" id="changer">changer</button>`
    : `<span class="alerte">Aucun raccourci : il est déjà pris par une autre extension.</span> <button class="lien" id="changer">En choisir un</button>`;
  $("changer").onclick = () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
}

// ---------------------------------------------------------------- veille
async function initVeille() {
  const e = await chrome.runtime.sendMessage({ cible: "fond", type: "veille-etat" });
  $("veille-actif").checked = !!e.veille_actif;
  $("exploration-actif").checked = !!e.exploration_actif;
  $("quota").value = e.quota_profils || 30;
  const s = e.stats || {};
  $("veille-stats").textContent =
    `Aujourd'hui : ${s.videos || 0} vidéo(s) repérée(s), ${s.profils || 0} profil(s) exploré(s).` +
    (e.lexique ? ` Lexique : ${e.lexique} mots.` : " Lexique pas encore reçu : ouvre l'Atelier.") +
    (e.exploration ? ` Exploration en cours : @${e.exploration.compte}.` : "");
  // ce que la veille voit : le dernier onglet TikTok / YouTube / Facebook, même dans une autre fenêtre
  const { onglet, ici } = await chrome.runtime.sendMessage({ cible: "fond", type: "veille-onglet" });
  const echap = (t) => String(t || "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const ou = onglet ? `<span class="ou">${onglet.exploration ? "Fenêtre d'exploration" : "Onglet suivi"} : ${echap(onglet.titre).slice(0, 70)}</span>` : "";
  $("veille-ici").innerHTML = ou + (ici
    ? `Score <b>${String(ici.score).replace(".", ",")}</b> (repérée à partir de 1,5)` +
      (ici.mots?.length ? ` · mots gun : ${echap(ici.mots.slice(0, 8).join(", "))}` : " · aucun mot du dictionnaire") +
      (ici.video?.compte ? ` · @${echap(ici.video.compte)}` : "")
    : onglet ? "Pas de vidéo lisible dans cet onglet (recharge la page si l'extension vient d'être mise à jour)."
      : "Ouvre une vidéo TikTok, YouTube ou Facebook pour voir son score.");
  $("signaler").disabled = !ici;
  $("signaler").onclick = async () => {
    const r = await chrome.runtime.sendMessage({ cible: "fond", type: "veille-signaler" });
    $("signaler").textContent = r?.ok ? `✓ Signalée${r.compte ? " · @" + r.compte + " sera exploré" : ""}` : "Vidéo introuvable dans la page";
  };
  $("veille-actif").onchange = () => chrome.storage.local.set({ veille_actif: $("veille-actif").checked });
  $("exploration-actif").onchange = () => chrome.storage.local.set({ exploration_actif: $("exploration-actif").checked });
  $("quota").onchange = () => chrome.storage.local.set({ quota_profils: Math.max(1, Math.min(200, +$("quota").value || 30)) });
}

async function init() {
  afficherRaccourci();
  initVeille();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  $("onglet").textContent = tab?.title || "—";
  $("onglet").title = tab?.url || "";

  const { langue = "gun" } = await chrome.storage.local.get("langue");
  $("langue").value = langue;
  $("langue").onchange = () => chrome.storage.local.set({ langue: $("langue").value });

  afficher(await message("etat"));

  const atelier = await atelierEnLigne();
  $("atelier").textContent = atelier ? `Atelier ${atelier.version}` : "Atelier fermé";
  $("atelier").className = "pastille " + (atelier ? "ok" : "ko");
  if (atelier) afficher(await message("vider-file"));

  $("bouton").onclick = async () => {
    afficher(await message("basculer"));
    setTimeout(async () => afficher(await message("etat")), 1500);
  };
}

init();
