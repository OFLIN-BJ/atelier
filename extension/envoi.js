// envoi.js — file d'attente des extraits et envoi à l'Atelier (127.0.0.1:47321).
// Utilisé par le service worker et par le document hors écran (même origine, même IndexedDB).

export const ATELIER = "http://127.0.0.1:47321";
const BASE = "atelier-extension";
const MAGASIN = "file";

function ouvrir() {
  return new Promise((resoudre, rejeter) => {
    const req = indexedDB.open(BASE, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(MAGASIN, { keyPath: "cle" });
    req.onsuccess = () => resoudre(req.result);
    req.onerror = () => rejeter(req.error);
  });
}

async function transaction(mode, action) {
  const db = await ouvrir();
  return new Promise((resoudre, rejeter) => {
    const tx = db.transaction(MAGASIN, mode);
    const res = action(tx.objectStore(MAGASIN));
    tx.oncomplete = () => resoudre(res && "result" in res ? res.result : undefined);
    tx.onerror = () => rejeter(tx.error);
  });
}

// L'en-tête HTTP n'accepte que de l'ASCII : les métadonnées voyagent en base64 (UTF-8).
function versBase64(objet) {
  const octets = new TextEncoder().encode(JSON.stringify(objet));
  let binaire = "";
  for (const o of octets) binaire += String.fromCharCode(o);
  return btoa(binaire);
}

export async function atelierEnLigne() {
  try {
    const r = await fetch(`${ATELIER}/etat`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function envoyer(blob, meta) {
  const r = await fetch(`${ATELIER}/extraits`, {
    method: "POST",
    headers: { "Content-Type": blob.type || "audio/webm", "X-Atelier-Meta": versBase64(meta) },
    body: blob,
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`Atelier : HTTP ${r.status}`);
  return r.json();
}

// Envoie tout de suite ; si l'Atelier est fermé, garde l'extrait pour plus tard.
export async function envoyerOuGarder(blob, meta) {
  try {
    return { envoye: true, ...(await envoyer(blob, meta)) };
  } catch {
    await transaction("readwrite", (m) => m.put({ cle: meta.capture_id, blob, meta }));
    return { envoye: false };
  }
}

export async function tailleFile() {
  return (await transaction("readonly", (m) => m.count())) || 0;
}

// Renvoie ce qui attend dans la file. Retourne le nombre d'extraits partis.
export async function viderFile() {
  const elements = (await transaction("readonly", (m) => m.getAll())) || [];
  let partis = 0;
  for (const el of elements) {
    try {
      await envoyer(el.blob, el.meta);
      await transaction("readwrite", (m) => m.delete(el.cle));
      partis++;
    } catch {
      break; // Atelier toujours injoignable : on réessaiera
    }
  }
  return partis;
}
