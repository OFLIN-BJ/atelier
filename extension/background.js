// background.js — service worker : démarre / arrête la capture, prépare les métadonnées.
import { tailleFile, viderFile } from "./envoi.js";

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
});

chrome.runtime.onMessage.addListener((msg, _exp, repondre) => {
  if (msg.cible !== "fond") return;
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
