// offscreen.js — document hors écran : enregistre le flux audio de l'onglet.
// Seule la piste audio est demandée : aucune image n'est capturée.
import { envoyerOuGarder } from "./envoi.js";

let enregistreur = null;
let flux = null;
let contexte = null;
let morceaux = [];

async function demarrer(streamId) {
  flux = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
    video: false,
  });
  // Capturer un onglet coupe son son : on le renvoie vers les haut-parleurs pour continuer d'entendre.
  contexte = new AudioContext();
  contexte.createMediaStreamSource(flux).connect(contexte.destination);

  const type = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
  enregistreur = new MediaRecorder(flux, { mimeType: type, audioBitsPerSecond: 128000 });
  morceaux = [];
  enregistreur.ondataavailable = (e) => e.data.size && morceaux.push(e.data);
  enregistreur.start(1000);
}

function arreter(meta) {
  if (!enregistreur) return;
  enregistreur.onstop = async () => {
    const blob = new Blob(morceaux, { type: enregistreur.mimeType });
    flux.getTracks().forEach((t) => t.stop());
    await contexte.close();
    enregistreur = null;
    const res = await envoyerOuGarder(blob, meta);
    await chrome.runtime.sendMessage({ cible: "fond", type: "extrait-traite", ...res });
  };
  enregistreur.stop();
}

chrome.runtime.onMessage.addListener((msg, _exp, repondre) => {
  if (msg.cible !== "hors-ecran") return;
  if (msg.type === "demarrer") demarrer(msg.streamId).then(() => repondre({ ok: true }), (e) => repondre({ ok: false, erreur: String(e) }));
  if (msg.type === "arreter") { arreter(msg.meta); repondre({ ok: true }); }
  return true;
});
