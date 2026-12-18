// controles.js — les commandes « matérielles » de l'Atelier : curseurs (faders), interrupteurs,
// boutons segmentés et menus contextuels. Aucun champ de chiffres : tout se règle à la main.
//
// Fader :
//   glisser            régler            Alt + glisser   réglage fin
//   molette            pas à pas         double-clic     valeur par défaut
//   Ctrl + clic        taper une valeur  flèches         pas à pas (quand il a le focus)
"use strict";

const Controles = (() => {
  const borne = (v, a, b) => Math.min(b, Math.max(a, v));

  function Fader({ libelle, min, max, pas = 0.01, valeur, defaut = valeur, format = (v) => v, orientation = "v",
    surChange = () => {}, aide = "" }) {
    const el = document.createElement("div");
    el.className = `fader fader-${orientation}`;
    el.tabIndex = 0;
    el.title = (aide ? aide + "\n" : "") + "Double-clic : valeur par défaut · Ctrl+clic : taper une valeur · Alt : réglage fin";
    el.innerHTML =
      `<span class="fader-valeur"></span>` +
      `<div class="fader-rail"><div class="fader-remplissage"></div><div class="fader-zero"></div><div class="fader-poignee"></div></div>` +
      `<span class="fader-libelle"></span>`;
    el.querySelector(".fader-libelle").textContent = libelle;
    const rail = el.querySelector(".fader-rail");
    const remplissage = el.querySelector(".fader-remplissage");
    const poignee = el.querySelector(".fader-poignee");
    const zero = el.querySelector(".fader-zero");
    const texte = el.querySelector(".fader-valeur");
    let v = valeur, actif = true, bornes = { min, max };

    const arrondir = (x) => Math.round(borne(x, bornes.min, bornes.max) / pas) * pas;
    const frac = (x) => (x - bornes.min) / (bornes.max - bornes.min || 1);

    function afficher() {
      const f = borne(frac(v), 0, 1);
      const z = borne(frac(borne(defaut, bornes.min, bornes.max)), 0, 1);
      const [a, b] = [Math.min(f, z), Math.max(f, z)];
      if (orientation === "v") {
        poignee.style.bottom = `calc(${f * 100}% - 9px)`;
        remplissage.style.bottom = `${a * 100}%`;
        remplissage.style.height = `${(b - a) * 100}%`;
        zero.style.bottom = `${z * 100}%`;
      } else {
        poignee.style.left = `calc(${f * 100}% - 9px)`;
        remplissage.style.left = `${a * 100}%`;
        remplissage.style.width = `${(b - a) * 100}%`;
        zero.style.left = `${z * 100}%`;
      }
      texte.textContent = format(v);
    }

    function changer(x, fini) {
      const n = arrondir(x);
      if (n === v && !fini) return;
      v = n;
      afficher();
      surChange(v, fini);
    }

    let glisse = null;
    rail.addEventListener("pointerdown", (e) => {
      if (!actif || e.button !== 0) return;
      e.preventDefault();
      el.focus();
      if (e.ctrlKey || e.metaKey) return saisir();
      rail.setPointerCapture(e.pointerId);
      const r = rail.getBoundingClientRect();
      const pos = (ev) => (orientation === "v" ? (r.bottom - ev.clientY) / r.height : (ev.clientX - r.left) / r.width);
      // clic sur la poignée : on la prend sans la faire sauter ; ailleurs : elle vient sous la souris
      const surPoignee = e.target === poignee;
      if (!surPoignee) changer(bornes.min + borne(pos(e), 0, 1) * (bornes.max - bornes.min), false);
      glisse = { depart: pos(e), v0: v };
      const bouger = (ev) => {
        const fin = ev.altKey ? 0.15 : 1;
        changer(glisse.v0 + (pos(ev) - glisse.depart) * fin * (bornes.max - bornes.min), false);
      };
      const lacher = () => {
        rail.removeEventListener("pointermove", bouger);
        rail.removeEventListener("pointerup", lacher);
        rail.removeEventListener("pointercancel", lacher);
        glisse = null;
        surChange(v, true);
      };
      rail.addEventListener("pointermove", bouger);
      rail.addEventListener("pointerup", lacher);
      rail.addEventListener("pointercancel", lacher);
    });
    el.addEventListener("dblclick", (e) => {
      if (!actif || e.target === texte) return;
      changer(defaut, true);
    });
    texte.addEventListener("dblclick", () => actif && saisir());
    let minuterieMolette = null;
    el.addEventListener("wheel", (e) => {
      if (!actif) return;
      e.preventDefault();
      const n = e.deltaY < 0 ? 1 : -1;
      changer(v + n * pas * (e.altKey ? 1 : Math.max(1, Math.round((bornes.max - bornes.min) / pas / 60))), false);
      clearTimeout(minuterieMolette);
      minuterieMolette = setTimeout(() => surChange(v, true), 350);
    }, { passive: false });
    el.addEventListener("keydown", (e) => {
      if (!actif) return;
      const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
      if (d) {
        e.preventDefault();
        e.stopPropagation();
        changer(v + d * pas, true);
      }
    });

    function saisir() {
      const champ = document.createElement("input");
      champ.className = "fader-saisie";
      champ.value = String(Math.round(v * 1000) / 1000).replace(".", ",");
      texte.replaceWith(champ);
      champ.focus();
      champ.select();
      let fait = false;
      const finir = (garder) => {
        if (fait) return;
        fait = true;
        champ.replaceWith(texte);
        if (garder) {
          const x = parseFloat(champ.value.replace(",", "."));
          if (!isNaN(x)) changer(x, true);
        }
      };
      champ.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") finir(true);
        if (e.key === "Escape") finir(false);
      });
      champ.addEventListener("blur", () => finir(true));
    }

    afficher();
    return {
      el,
      get valeur() { return v; },
      set valeur(x) { v = arrondir(x); afficher(); },
      bornes(a, b) { bornes = { min: a, max: Math.max(a + pas, b) }; v = arrondir(v); afficher(); },
      activer(oui, pourquoi = "") {
        actif = oui;
        el.classList.toggle("inactif", !oui);
        if (pourquoi) el.dataset.pourquoi = pourquoi;
        else delete el.dataset.pourquoi;
      },
    };
  }

  function Interrupteur({ libelle, valeur = false, surChange = () => {}, aide = "" }) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "interrupteur";
    el.title = aide;
    el.innerHTML = `<span class="interrupteur-piste"><span class="interrupteur-bille"></span></span><span></span>`;
    el.lastChild.textContent = libelle;
    let v = valeur;
    const afficher = () => el.classList.toggle("allume", v);
    el.onclick = () => { v = !v; afficher(); surChange(v); };
    afficher();
    return {
      el,
      get valeur() { return v; },
      set valeur(x) { v = !!x; afficher(); },
      activer(oui) { el.disabled = !oui; },
    };
  }

  // Bouton segmenté (comme « 7 jours | 30 jours | 90 jours »)
  function Segment(conteneur, surChange) {
    const boutons = [...conteneur.querySelectorAll("button")];
    const choisir = (b, signaler = true) => {
      boutons.forEach((x) => x.classList.toggle("actif", x === b));
      if (signaler) surChange(b.dataset.valeur);
    };
    boutons.forEach((b) => (b.onclick = () => choisir(b)));
    return {
      set valeur(v) {
        const b = boutons.find((x) => x.dataset.valeur === v);
        if (b) choisir(b, false);
      },
    };
  }

  // ---------------------------------------------------------------- menu contextuel
  //   items : [{ libelle, raccourci, action, desactive, danger }, "-", { element }]
  const Menu = (() => {
    let el = null;
    function fermer() {
      if (el) el.remove();
      el = null;
    }
    function ouvrir(x, y, items) {
      fermer();
      el = document.createElement("div");
      el.className = "menu verre";
      for (const it of items) {
        if (it === "-") {
          el.append(Object.assign(document.createElement("div"), { className: "menu-separateur" }));
        } else if (it.titre) {
          el.append(Object.assign(document.createElement("div"), { className: "menu-titre", textContent: it.titre }));
        } else if (it.element) {
          const d = document.createElement("div");
          d.className = "menu-element";
          d.append(it.element);
          el.append(d);
        } else {
          const b = document.createElement("button");
          b.className = "menu-item" + (it.danger ? " danger" : "");
          b.disabled = !!it.desactive;
          b.innerHTML = `<span></span><kbd></kbd>`;
          b.firstChild.textContent = it.libelle;
          b.lastChild.textContent = it.raccourci || "";
          b.onclick = () => { fermer(); it.action?.(); };
          el.append(b);
        }
      }
      document.body.append(el);
      const l = el.offsetWidth, h = el.offsetHeight;
      el.style.left = Math.max(8, Math.min(x, innerWidth - l - 8)) + "px";
      el.style.top = Math.max(8, Math.min(y, innerHeight - h - 8)) + "px";
    }
    document.addEventListener("pointerdown", (e) => { if (el && !el.contains(e.target)) fermer(); }, true);
    window.addEventListener("blur", fermer);
    window.addEventListener("resize", fermer);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") fermer(); });
    return { ouvrir, fermer, get ouvert() { return !!el; } };
  })();

  return { Fader, Interrupteur, Segment, Menu, borne };
})();
