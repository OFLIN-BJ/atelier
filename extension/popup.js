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

async function init() {
  afficherRaccourci();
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
