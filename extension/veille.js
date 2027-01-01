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
    // hashtags composés aussi : #gungbetiktok, #benintiktok… (les termes très courts doivent être exacts)
    const contient = (t, liste) => liste.some((m) => { const k = norm(m); return t === k || (k.length >= 5 && t.includes(k)); });
    for (const t of tags) {
      if (contient(t, FORTS)) score += 3;
      else if (contient(t, MOYENS)) score += 1.5;
      else if (contient(t, FAIBLES)) score += 0.5;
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

  // Le bloc d'une vignette : on remonte tant que le parent ne contient pas d'autre vidéo,
  // pour ne jamais prendre la légende d'une autre vidéo (celle de la page, par exemple).
  const SELECTEUR_VIDEOS = 'a[href*="/video/"],a[href^="/watch?v="],a[href^="/shorts/"],a[href*="youtube.com/watch"],a[href*="/reel/"],a[href*="/videos/"],a[href*="/watch/?v="]';
  function conteneurDe(a, url) {
    let el = a;
    for (let i = 0; i < 7 && el.parentElement && el.parentElement !== document.body; i++) {
      const p = el.parentElement;
      const autres = [...p.querySelectorAll(SELECTEUR_VIDEOS)].map((x) => video(x.href)?.url).filter((u) => u && u !== url);
      if (autres.length || (p.innerText || "").length > 700) break;
      el = p;
    }
    return el;
  }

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

  // Les commentaires de la vidéo ouverte : on y écrit souvent en gun, même quand la légende est en français
  function commentaires() {
    return [...document.querySelectorAll('[data-e2e="comment-level-1"],[data-e2e="comment-level-2"],ytd-comment-thread-renderer #content-text,[role=article] [dir=auto]')]
      .slice(0, 40).map((x) => x.innerText || "").join(" ").replace(/\s+/g, " ").slice(0, 3000);
  }

  // La vidéo regardée en ce moment : celle de l'adresse, ou, dans le fil TikTok, celle qui est à l'écran
  function videoCourante() {
    const ici = video(location.href);
    const desc = document.querySelector('meta[name="description"]')?.content || "";
    if (ici) {
      const zone = document.querySelector('[data-e2e="browse-video-desc"],[data-e2e="video-desc"],#description,ytd-watch-metadata,[role=main]');
      return { ...ici, ...(ici.plateforme === "youtube" ? compteYoutube(document.querySelector("ytd-watch-metadata,#owner")) : {}),
        titre: document.title, texte: `${desc} ${texteDe(zone)}`.slice(0, 1200) };
    }
    const vids = [...document.querySelectorAll("video")].filter((v) => {
      const r = v.getBoundingClientRect();
      return r.height > 100 && r.top < innerHeight * 0.6 && r.bottom > innerHeight * 0.4;
    });
    const conteneur = vids[0]?.closest(CONTENEURS + ",[data-e2e=recommend-list-item-container],section");
    if (!conteneur) return null;
    const lien = [...conteneur.querySelectorAll("a[href]")].map((a) => video(a.href)).find(Boolean);
    if (lien) return { ...lien, texte: texteDe(conteneur) };
    const auteur = conteneur.querySelector('a[href^="/@"]')?.getAttribute("href")?.match(/^\/@([^/?]+)/)?.[1];
    if (auteur && plateforme() === "tiktok") {
      return { url: `https://www.tiktok.com/@${auteur}`, plateforme: "tiktok", compte: auteur, profil: `https://www.tiktok.com/@${auteur}`, texte: texteDe(conteneur) };
    }
    return null;
  }

  function scoreCourant() {
    const v = videoCourante();
    if (!v) return null;
    return { video: v, ...scorer(`${v.titre || ""} ${v.texte || ""} ${commentaires()}`) };
  }

  // ---------------------------------------------------------------- relevé de la page
  function releverPage() {
    const trouves = [];
    // la vidéo regardée (avec ses commentaires) : seuil un peu plus bas
    const ici = scoreCourant();
    if (ici && ici.score >= SEUIL - 0.5) {
      const cle = "ici|" + ici.video.url + "|" + ici.score;
      if (!vus.has(cle)) {
        vus.add(cle);
        lot.push({ ...ici.video, score: ici.score, mots: ici.mots, texte: (ici.video.texte || "").slice(0, 600) });
      }
    }
    // les vignettes et le fil
    for (const a of document.querySelectorAll(SELECTEUR_VIDEOS)) {
      const v = video(a.href);
      if (!v || v.url === ici?.video?.url) continue;
      const conteneur = conteneurDe(a, v.url);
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
    if (msg?.type === "explorer") {
      explorer(msg.defilements || 8).then((trouvees) => repondre({ trouvees }));
      return true;
    }
    // la popup demande ce que la veille voit de la vidéo ouverte
    if (msg?.type === "score-ici") {
      repondre(scoreCourant());
      return;
    }
    // « Cette vidéo est en gun » (popup ou Alt+Maj+V) : envoyée tout de suite, son compte sera exploré
    if (msg?.type === "signaler") {
      const ici = scoreCourant();
      if (!ici) { repondre({ ok: false }); return; }
      const c = { ...ici.video, score: Math.max(10, ici.score), mots: ici.mots, manuel: true,
        texte: ("[signalé à la main] " + (ici.video.texte || "")).slice(0, 600) };
      chrome.runtime.sendMessage({ cible: "fond", type: "veille-candidats", candidats: [c] }).catch(() => {});
      repondre({ ok: true, compte: c.compte, url: c.url });
      return;
    }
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
