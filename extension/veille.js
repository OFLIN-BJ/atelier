// veille.js — repère, dans les pages TikTok / YouTube / Facebook que tu regardes, les vidéos qui
// semblent parler gun, et les signale à l'Atelier (titre, légende, compte : jamais le son).
//
// Score gun d'une vidéo = mots du dictionnaire gunble trouvés dans son texte
//                        + hashtags gun (#gungbe, #portonovo…)
//                        + lettres propres au gun (ɛ ɔ ɖ ẹ ọ ṣ, tons).
// Une vidéo dont le score atteint SEUIL part dans la boîte de veille de l'Atelier.
(() => {
  if (window.__veilleAtelier) return;
  window.__veilleAtelier = true;

  const SEUIL = 2;
  const FORTS = ["gun", "gungbe", "gungbé", "goun", "gounnou", "gunnu", "gungbeonline", "alogungbe", "egun", "ogu"];
  const MOYENS = ["portonovo", "porto-novo", "xɔgbonu", "hogbonou", "adjarra", "avrankou", "akpro-misserete",
    "misserete", "sakete", "ifangni", "seme", "adjohoun", "bonou", "dangbo", "ouémé", "oueme", "badagry"];
  const FAIBLES = ["benin", "bénin", "fongbe", "fon", "vodun", "vodoun", "229"];
  // mots français / anglais fréquents qui ressemblent à des mots gun : ignorés
  const EXCLUS = new Set(("les des une que qui pas est avec pour dans sur mais tout plus bien moi toi vous nous elle ils " +
    "son ses mon ton the and you for are not this that with was what all can love video tiktok fyp foryou pourtoi " +
    "viral trend like follow share comment abonne abonnez live lol mdr ici aussi dire fait faire très tres").split(" "));

  let actif = false, lexique = new Set();
  const vus = new Set();
  let lot = [];

  const norm = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/ɛ/g, "e").replace(/ɔ/g, "o").replace(/ɖ/g, "d").replace(/ŋ/g, "n").replace(/ɣ/g, "g").replace(/ʋ/g, "v");

  function plateforme() {
    const h = location.hostname;
    if (h.endsWith("tiktok.com")) return "tiktok";
    if (h.endsWith("youtube.com")) return "youtube";
    if (h.endsWith("facebook.com")) return "facebook";
    return null;
  }

  // ---------------------------------------------------------------- score
  function scorer(texte) {
    const brut = texte || "";
    const n = norm(brut);
    const mots = new Set();
    for (const t of n.split(/[^a-z0-9'-]+/)) {
      const m = t.replace(/^['-]+|['-]+$/g, "");
      if (m.length >= 3 && !EXCLUS.has(m) && lexique.has(m)) mots.add(m);
    }
    let score = mots.size;
    const tags = [...n.matchAll(/#([a-z0-9_-]+)/g)].map((x) => x[1]);
    for (const t of tags) {
      if (FORTS.includes(t)) score += 3;
      else if (MOYENS.includes(norm(t))) score += 1.5;
      else if (FAIBLES.includes(norm(t))) score += 0.5;
    }
    // lettres et tons propres au gun (ɛ ɔ ɖ, points dessous, tons sur les voyelles)
    const speciales = (brut.match(/[ɛɔɖƐƆƉẹọṣ]|[aeiouɛɔ][\u0300\u0301\u030C\u0302]/gi) || []).length;
    score += Math.min(3, speciales * 0.5);
    return { score: Math.round(score * 10) / 10, mots: [...mots].slice(0, 15), tags };
  }

  // ---------------------------------------------------------------- adresses
  function video(href) {
    let u;
    try { u = new URL(href, location.href); } catch { return null; }
    const p = u.pathname;
    let m;
    if ((m = p.match(/^\/@([^/]+)\/video\/(\d+)/))) {
      return { url: `https://www.tiktok.com/@${m[1]}/video/${m[2]}`, plateforme: "tiktok", compte: m[1],
        video_id: m[2], profil: `https://www.tiktok.com/@${m[1]}` };
    }
    if (u.hostname.endsWith("youtube.com")) {
      const id = p === "/watch" ? u.searchParams.get("v") : (p.match(/^\/shorts\/([\w-]+)/) || [])[1];
      if (id) return { url: `https://www.youtube.com/watch?v=${id}`, plateforme: "youtube", video_id: id };
    }
    if (u.hostname.endsWith("facebook.com")) {
      if ((m = p.match(/^\/reel\/(\d+)/))) return { url: `https://www.facebook.com/reel/${m[1]}`, plateforme: "facebook", video_id: m[1] };
      if (p === "/watch/" || p === "/watch") {
        const v = u.searchParams.get("v");
        if (v) return { url: `https://www.facebook.com/watch/?v=${v}`, plateforme: "facebook", video_id: v };
      }
      if ((m = p.match(/^\/([^/]+)\/videos\/(?:[^/]+\/)?(\d+)/))) {
        return { url: `https://www.facebook.com/${m[1]}/videos/${m[2]}`, plateforme: "facebook", video_id: m[2],
          compte: m[1], profil: `https://www.facebook.com/${m[1]}/videos` };
      }
    }
    return null;
  }

  const CONTENEURS = "article,[role=article],ytd-rich-item-renderer,ytd-video-renderer,ytd-reel-item-renderer," +
    "ytd-compact-video-renderer,ytd-grid-video-renderer,[data-e2e=user-post-item],[data-e2e=recommend-list-item-container],li";

  function texteDe(el) {
    if (!el) return "";
    const alts = [...el.querySelectorAll("img[alt],[aria-label],[title]")].slice(0, 6)
      .map((x) => x.getAttribute("alt") || x.getAttribute("aria-label") || x.getAttribute("title")).join(" ");
    return ((el.innerText || "") + " " + alts).replace(/\s+/g, " ").slice(0, 900);
  }

  function compteYoutube(el) {
    const a = el?.querySelector('a[href^="/@"]');
    const m = a?.getAttribute("href")?.match(/^\/@([^/?]+)/);
    return m ? { compte: m[1], profil: `https://www.youtube.com/@${m[1]}/videos` } : {};
  }

  // ---------------------------------------------------------------- relevé de la page
  function releverPage() {
    const trouves = [];
    // la vidéo de la page elle-même
    const ici = video(location.href);
    if (ici) {
      const desc = document.querySelector('meta[name="description"]')?.content || "";
      const zone = document.querySelector('[data-e2e="browse-video-desc"],[data-e2e="video-desc"],#description,ytd-watch-metadata,[role=main]');
      const texte = `${document.title} ${desc} ${texteDe(zone)}`.slice(0, 1200);
      trouves.push({ ...ici, ...(ici.plateforme === "youtube" ? compteYoutube(document.querySelector("ytd-watch-metadata,#owner")) : {}),
        titre: document.title, texte });
    }
    // les vignettes et le fil
    for (const a of document.querySelectorAll('a[href*="/video/"],a[href^="/watch?v="],a[href^="/shorts/"],a[href*="youtube.com/watch"],a[href*="/reel/"],a[href*="/videos/"],a[href*="/watch/?v="]')) {
      const v = video(a.href);
      if (!v) continue;
      const conteneur = a.closest(CONTENEURS) || a.parentElement?.parentElement || a;
      trouves.push({ ...v, ...(v.plateforme === "youtube" ? compteYoutube(conteneur) : {}), texte: texteDe(conteneur) });
    }
    let nouveaux = 0;
    for (const c of trouves) {
      const cle = c.url + "|" + (c.texte || "").length;
      if (vus.has(cle)) continue;
      vus.add(cle);
      const s = scorer(`${c.titre || ""} ${c.texte || ""}`);
      if (s.score < SEUIL) continue;
      lot.push({ ...c, score: s.score, mots: s.mots, texte: (c.texte || "").slice(0, 600) });
      nouveaux++;
    }
    return nouveaux;
  }

  function envoyer() {
    if (!lot.length) return;
    const candidats = lot.splice(0, 200);
    chrome.runtime.sendMessage({ cible: "fond", type: "veille-candidats", candidats }).catch(() => {});
  }

  // ---------------------------------------------------------------- exploration d'un profil
  // Demandée par le service de fond : on fait défiler la page lentement, comme une personne.
  async function explorer(nbDefilements) {
    let trouvees = 0;
    const pause = (a, b) => new Promise((r) => setTimeout(r, a + Math.random() * (b - a)));
    await pause(2500, 4000);
    for (let i = 0; i < nbDefilements; i++) {
      window.scrollBy({ top: window.innerHeight * (0.7 + Math.random() * 0.6), behavior: "smooth" });
      await pause(1800, 4200);
      trouvees += releverPage();
      envoyer();
    }
    return trouvees;
  }

  chrome.runtime.onMessage.addListener((msg, _e, repondre) => {
    if (msg?.type !== "explorer") return;
    explorer(msg.defilements || 8).then((trouvees) => repondre({ trouvees }));
    return true;
  });

  // ---------------------------------------------------------------- marche / arrêt
  async function charger() {
    const r = await chrome.storage.local.get(["veille_actif", "lexique"]);
    actif = !!r.veille_actif;
    lexique = new Set(r.lexique || []);
  }
  chrome.storage.onChanged.addListener((ch) => {
    if (ch.veille_actif) actif = !!ch.veille_actif.newValue;
    if (ch.lexique) lexique = new Set(ch.lexique.newValue || []);
  });

  if (!plateforme()) return;
  charger().then(() => {
    setInterval(() => {
      if (!actif || document.hidden) return;
      releverPage();
      envoyer();
    }, 3000);
  });
})();
