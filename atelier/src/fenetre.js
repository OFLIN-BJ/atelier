// fenetre.js — la fenêtre elle-même : sans barre de titre, coins arrondis, fond d'écran,
// thème noir pur / blanc, effets de verre, boutons réduire / agrandir / fermer, bords à tirer.
"use strict";

const Fenetre = (() => {
  const T = window.__TAURI__;
  const win = T?.window?.getCurrentWindow?.();
  const memoire = {
    lire(cle, defaut) { try { return localStorage.getItem(cle) ?? defaut; } catch { return defaut; } },
    ecrire(cle, v) { try { localStorage.setItem(cle, v); } catch {} },
  };
  let urlFond = null;
  const abonnes = [];

  // ---------------------------------------------------------------- thème
  // "auto" suit Windows ; "sombre" = noir pur #000 ; "clair" = blanc
  const requete = matchMedia("(prefers-color-scheme: dark)");
  let choix = memoire.lire("theme", "auto");

  function themeEffectif() {
    return choix === "auto" ? (requete.matches ? "sombre" : "clair") : choix;
  }

  function appliquerTheme() {
    document.documentElement.dataset.theme = themeEffectif();
    abonnes.forEach((f) => f());
  }

  function definirTheme(t) {
    choix = t;
    memoire.ecrire("theme", t);
    appliquerTheme();
  }

  function basculerTheme() {
    definirTheme(themeEffectif() === "sombre" ? "clair" : "sombre");
  }

  requete.addEventListener("change", () => choix === "auto" && appliquerTheme());

  // ---------------------------------------------------------------- verre
  function definirVerre(mode) {
    memoire.ecrire("verre", mode);
    document.documentElement.dataset.verre = mode;
  }

  // ---------------------------------------------------------------- fond d'écran
  async function chargerFond() {
    try {
      const octets = await T.core.invoke("lire_fond");
      const b = new Uint8Array(octets);
      afficherFond(b.length ? URL.createObjectURL(new Blob([b], { type: "image/jpeg" })) : null);
    } catch {
      afficherFond(null);
    }
  }

  function afficherFond(url) {
    if (urlFond) URL.revokeObjectURL(urlFond);
    urlFond = url;
    const f = document.getElementById("fond-image");
    f.style.backgroundImage = url ? `url("${url}")` : "";
    document.documentElement.classList.toggle("avec-fond", !!url);
  }

  // L'image est réduite (2560 px de large au plus, JPEG) avant d'être gardée : le logiciel reste léger.
  async function choisirFond(fichier) {
    const img = await createImageBitmap(fichier);
    const echelle = Math.min(1, 2560 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * echelle);
    c.height = Math.round(img.height * echelle);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.88));
    const octets = new Uint8Array(await blob.arrayBuffer());
    await T.core.invoke("ecrire_fond", { octets: Array.from(octets) });
    afficherFond(URL.createObjectURL(blob));
  }

  async function retirerFond() {
    await T.core.invoke("retirer_fond");
    afficherFond(null);
  }

  // ---------------------------------------------------------------- boutons et bords
  async function majAgrandie() {
    if (!win) return;
    try {
      document.documentElement.classList.toggle("agrandie", await win.isMaximized());
    } catch {}
  }

  function brancher() {
    document.getElementById("f-reduire").onclick = () => win?.minimize();
    document.getElementById("f-agrandir").onclick = () => win?.toggleMaximize();
    document.getElementById("f-fermer").onclick = () => win?.close();
    for (const p of document.querySelectorAll("[data-bord]")) {
      p.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || document.documentElement.classList.contains("agrandie")) return;
        e.preventDefault();
        win?.startResizeDragging(p.dataset.bord);
      });
    }
    window.addEventListener("resize", majAgrandie);
    majAgrandie();
  }

  appliquerTheme();
  definirVerre(memoire.lire("verre", "normal"));

  return {
    brancher, chargerFond, choisirFond, retirerFond, definirTheme, basculerTheme, definirVerre, memoire,
    get theme() { return choix; },
    get themeEffectif() { return themeEffectif(); },
    get verre() { return memoire.lire("verre", "normal"); },
    surTheme(f) { abonnes.push(f); },
  };
})();
