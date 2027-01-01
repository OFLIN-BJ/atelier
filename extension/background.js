// background.js — service worker : démarre / arrête la capture, prépare les métadonnées.
import { tailleFile, viderFile, ATELIER } from "./envoi.js";

const DOC_HORS_ECRAN = "offscreen.html";

async function etat() {
  return (await chrome.storage.session.get("capture")).capture || null;
}

async function assurerDocument() {
  const existants = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (existants.length) return;
  await chrome.offscreen.createDocument({
    url: DOC_HORS_ECRAN,
    reasons: ["USER_MEDIA"],
    justification: "Enregistrer le son de l'onglet (jamais l'image) pour l'Atelier.",
  });
}

// Le document hors écran met un instant à charger son script : on réessaie quelques fois.
async function versHorsEcran(msg) {
  for (let i = 0; i < 20; i++) {
    try {
      return await chrome.runtime.sendMessage({ cible: "hors-ecran", ...msg });
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("Document hors écran injoignable");
}

// Position de la vidéo en cours de lecture dans la page (secondes), si on peut la lire.
async function positionVideo(tabId) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const videos = [...document.querySelectorAll("video")];
        const v = videos.find((x) => !x.paused) || videos[0];
        return v ? Math.round(v.currentTime * 10) / 10 : null;
      },
    });
    return res?.result ?? null;
  } catch {
    return null;
  }
}

function infosSource(url, titre) {
  const infos = { url, titre, plateforme: null, compte: null, video_id: null };
  try {
    const u = new URL(url);
    infos.plateforme = u.hostname.replace(/^www\./, "");
    const tiktok = u.pathname.match(/^\/@([^/]+)\/video\/(\d+)/);
    if (tiktok) {
      infos.plateforme = "tiktok";
      infos.compte = tiktok[1];
      infos.video_id = tiktok[2];
    }
  } catch {}
  return infos;
}

async function demarrer(tab) {
  if (await etat()) return;
  const { langue = "gun" } = await chrome.storage.local.get("langue");
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  await assurerDocument();
  const capture = {
    capture_id: crypto.randomUUID(),
    tabId: tab.id,
    debut: Date.now(),
    meta: {
      langue,
      source: infosSource(tab.url, tab.title),
      position_debut: await positionVideo(tab.id),
      capture_le: new Date().toISOString(),
      outil: "atelier-extension " + chrome.runtime.getManifest().version,
    },
  };
  await chrome.storage.session.set({ capture });
  await versHorsEcran({ type: "demarrer", streamId });
  await chrome.action.setIcon({ path: { 16: "icones/icone-rec-16.png", 32: "icones/icone-rec-32.png" } });
  await chrome.action.setBadgeBackgroundColor({ color: "#c81e1e" });
  await chrome.action.setBadgeText({ text: "REC" });
}

async function arreter() {
  const capture = await etat();
  if (!capture) return;
  const meta = {
    ...capture.meta,
    capture_id: capture.capture_id,
    position_fin: await positionVideo(capture.tabId),
    duree_capture: Math.round((Date.now() - capture.debut) / 100) / 10,
  };
  await chrome.storage.session.remove("capture");
  await versHorsEcran({ type: "arreter", meta });
  await chrome.action.setIcon({ path: { 16: "icones/icone-16.png", 32: "icones/icone-32.png" } });
  await chrome.action.setBadgeText({ text: "" });
}

async function basculer(tab) {
  if (await etat()) return arreter();
  return demarrer(tab);
}

async function majBadgeFile() {
  if (await etat()) return;
  const n = await tailleFile();
  await chrome.action.setBadgeBackgroundColor({ color: "#b26b00" });
  await chrome.action.setBadgeText({ text: n ? String(n) : "" });
}

chrome.commands.onCommand.addListener(async (commande, tab) => {
  if (commande === "basculer-capture" && tab) await basculer(tab);
  if (commande === "signaler-gun" && tab) await signaler(tab);
});

// L'onglet que la veille regarde : l'onglet actif s'il est sur TikTok / YouTube / Facebook,
// sinon l'onglet actif de l'une de ces plateformes dans une autre fenêtre (exploration comprise).
const SITES_VEILLE = ["https://www.tiktok.com/*", "https://www.youtube.com/*", "https://m.youtube.com/*", "https://www.facebook.com/*", "https://web.facebook.com/*"];
const SITE_VEILLE = /^https:\/\/(www\.|m\.|web\.)?(tiktok|youtube|facebook)\.com\//;
async function ongletVeille() {
  const [actif] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (actif && SITE_VEILLE.test(actif.url || "")) return actif;
  const autres = await chrome.tabs.query({ active: true, url: SITES_VEILLE });
  const ex = (await chrome.storage.session.get("exploration")).exploration;
  return autres.find((t) => t.id !== ex?.onglet) || autres[0] || null;
}

// « Cette vidéo est en gun » : le script de la page l'envoie à l'Atelier avec un score maximal
async function signaler(tab) {
  if (!tab || !SITE_VEILLE.test(tab.url || "")) tab = await ongletVeille();
  if (!tab) return { ok: false };
  let r = null;
  try { r = await chrome.tabs.sendMessage(tab.id, { type: "signaler" }); } catch {}
  await chrome.action.setBadgeBackgroundColor({ color: r?.ok ? "#15724f" : "#b26b00" });
  await chrome.action.setBadgeText({ text: r?.ok ? "✓" : "?" });
  setTimeout(() => chrome.action.setBadgeText({ text: "" }), 2500);
  return r;
}

chrome.runtime.onMessage.addListener((msg, _exp, repondre) => {
  if (msg.cible !== "fond" || msg.type?.startsWith("veille")) return;
  (async () => {
    if (msg.type === "basculer") {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await basculer(tab);
    }
    if (msg.type === "extrait-traite") await majBadgeFile();
    if (msg.type === "vider-file") await viderFile().then(majBadgeFile);
    repondre({ capture: await etat(), enAttente: await tailleFile() });
  })();
  return true; // réponse asynchrone
});

// Si l'onglet capturé se ferme, on arrête proprement.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const capture = await etat();
  if (capture && capture.tabId === tabId) await arreter();
});

// Toutes les minutes : renvoie les extraits restés en attente.
chrome.alarms.create("vider-file", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === "vider-file" && (await tailleFile())) {
    await viderFile();
    await majBadgeFile();
  }
});


// ================================================================== veille linguistique
// Les vidéos repérées par veille.js sont envoyées à l'Atelier. Si l'exploration est activée,
// l'extension ouvre de temps en temps le profil d'un compte prometteur dans une petite fenêtre,
// le fait défiler lentement, puis la referme. Quotas et pauses au hasard : comme une personne.

const jour = () => new Date().toISOString().slice(0, 10);

async function stats(ajout) {
  const { veille_stats: s0 } = await chrome.storage.local.get("veille_stats");
  const s = s0 && s0.jour === jour() ? s0 : { jour: jour(), videos: 0, profils: 0 };
  for (const [k, v] of Object.entries(ajout || {})) s[k] = (s[k] || 0) + v;
  await chrome.storage.local.set({ veille_stats: s });
  return s;
}

async function majLexique() {
  try {
    const r = await fetch(`${ATELIER}/veille/lexique`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return;
    const { mots } = await r.json();
    if (Array.isArray(mots) && mots.length) await chrome.storage.local.set({ lexique: mots, lexique_le: Date.now() });
  } catch {}
}

async function envoyerCandidats(candidats) {
  try {
    const r = await fetch(`${ATELIER}/veille/candidats`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidats }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) {
      const { nouveaux } = await r.json();
      if (nouveaux) await stats({ videos: nouveaux });
    }
  } catch {} // Atelier fermé : ces vidéos seront revues la prochaine fois qu'on les croise
}

async function explorationEnCours() {
  return (await chrome.storage.session.get("exploration")).exploration || null;
}

async function finirExploration(trouvees = 0) {
  const ex = await explorationEnCours();
  if (!ex) return;
  await chrome.storage.session.remove("exploration");
  try { await chrome.windows.remove(ex.fenetre); } catch {}
  try {
    await fetch(`${ATELIER}/veille/explore-fini`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plateforme: ex.plateforme, compte: ex.compte, trouvees }),
    });
  } catch {}
  // prochaine exploration dans 3 à 8 minutes
  await chrome.storage.local.set({ prochaine_exploration: Date.now() + (3 + Math.random() * 5) * 60000 });
}

async function peutExplorer() {
  const r = await chrome.storage.local.get(["veille_actif", "exploration_actif", "quota_profils", "prochaine_exploration"]);
  if (!r.veille_actif || !r.exploration_actif) return null;
  if (Date.now() < (r.prochaine_exploration || 0)) return null;
  const s = await stats();
  const quota = r.quota_profils || 30;
  if (s.profils >= quota) return null;
  return quota;
}

async function explorer() {
  const ex = await explorationEnCours();
  if (ex) {
    if (Date.now() - ex.debut > 120000) await finirExploration(0); // bloquée : on abandonne
    return;
  }
  const quota = await peutExplorer();
  if (!quota) return;
  let compte;
  try {
    const r = await fetch(`${ATELIER}/veille/a-explorer?quota=${quota}`, { signal: AbortSignal.timeout(4000) });
    compte = (await r.json()).compte;
  } catch { return; }
  if (!compte?.profil) return;
  // petite fenêtre visible mais sans prendre la main : les sites ne chargent pas les onglets cachés
  // assez large pour que le site garde l'affichage « ordinateur » (grille des vidéos du profil)
  const f = await chrome.windows.create({ url: compte.profil, focused: false, type: "popup", width: 1100, height: 800, left: 0, top: 0 });
  await chrome.storage.session.set({
    exploration: { fenetre: f.id, onglet: f.tabs[0].id, compte: compte.compte, plateforme: compte.plateforme, debut: Date.now() },
  });
  await stats({ profils: 1 });
}

chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "complete") return;
  const ex = await explorationEnCours();
  if (!ex || ex.onglet !== tabId || ex.lance) return;
  await chrome.storage.session.set({ exploration: { ...ex, lance: true } });
  try {
    const rep = await chrome.tabs.sendMessage(tabId, { type: "explorer", defilements: 6 + Math.floor(Math.random() * 6) });
    await finirExploration(rep?.trouvees || 0);
  } catch {
    await finirExploration(0);
  }
});

chrome.windows.onRemoved.addListener(async (id) => {
  const ex = await explorationEnCours();
  if (ex && ex.fenetre === id) await finirExploration(0);
});

chrome.runtime.onMessage.addListener((msg, _exp, repondre) => {
  if (msg.cible !== "fond" || !msg.type?.startsWith("veille")) return;
  (async () => {
    if (msg.type === "veille-candidats") await envoyerCandidats(msg.candidats || []);
    if (msg.type === "veille-signaler") {
      repondre(await signaler(await ongletVeille()));
      return;
    }
    if (msg.type === "veille-onglet") {
      const t = await ongletVeille();
      let ici = null;
      if (t) { try { ici = await chrome.tabs.sendMessage(t.id, { type: "score-ici" }); } catch {} }
      const ex = (await chrome.storage.session.get("exploration")).exploration;
      repondre({ onglet: t ? { id: t.id, titre: t.title, url: t.url, exploration: ex?.onglet === t.id } : null, ici });
      return;
    }
    if (msg.type === "veille-etat") {
      const r = await chrome.storage.local.get(["veille_actif", "exploration_actif", "quota_profils", "lexique"]);
      repondre({ ...r, lexique: (r.lexique || []).length, stats: await stats(), exploration: await explorationEnCours() });
      return;
    }
    repondre({ ok: true });
  })();
  return true;
});

chrome.alarms.create("veille", { periodInMinutes: 1 });
chrome.alarms.create("lexique", { periodInMinutes: 360 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === "veille") await explorer();
  if (a.name === "lexique") await majLexique();
});
chrome.runtime.onStartup.addListener(majLexique);
chrome.runtime.onInstalled.addListener(majLexique);
