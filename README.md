# Atelier

Environnement d'édition linguistique pour [Gunble](https://github.com/OFLIN-BJ/gunble) :
on capture un passage parlé dans le navigateur, on le découpe, on le transcrit, on relie les mots
au dictionnaire, et on l'exporte au format du dépôt gunble.

```
Navigateur                          Atelier (logiciel Windows, ~10 Mo)
┌─────────────────────┐ 127.0.0.1  ┌──────────────────────────────────────────────┐
│ Extension           │ ─────────▶ │ forme d'onde · découpe · ralenti             │
│ capture le SON de   │            │ débruitage, volume (si ffmpeg est installé)  │
│ l'onglet, jamais    │            │ transcription · mots ↔ dictionnaire gunble   │
│ l'image             │            │ export YAML (schema/phrase) + son .ogg       │
└─────────────────────┘            │ publication : branche + page de PR           │
                                   └──────────────────────────────────────────────┘
```

## Installer

1. **Le logiciel** : dans [Releases](../../releases) (ou l'onglet *Actions* → dernière fabrication →
   `atelier-windows`), prendre `Atelier_x.y.z_x64-setup.exe`, ou `Atelier-portable.exe` sans installation.
   Windows peut afficher « Windows a protégé votre ordinateur » : *Informations complémentaires* →
   *Exécuter quand même* (le logiciel n'est pas encore signé).
2. **L'extension** : décompresser `atelier-extension.zip`, ouvrir `chrome://extensions`, activer le
   *Mode développeur*, puis *Charger l'extension non empaquetée* et choisir le dossier.
3. **Réglages** (⚙ dans l'Atelier) : son nom de contributeur. Il faut aussi **git** sur le PC.

ffmpeg est facultatif. S'il est installé (`ffmpeg -version` répond), l'Atelier passe en **mode avancé** :
débruitage, volume égalisé, export en `.ogg` Opus. Sinon il découpe lui-même et exporte en `.wav`.

## Utiliser

1. Lancer une vidéo, appuyer sur **Alt+Maj+G** (ou cliquer sur l'icône) au début du passage, puis à la fin.
   Si ce raccourci est déjà pris par une autre extension, Chrome ne l'attribue pas : la fenêtre de
   l'extension le signale, et le lien « En choisir un » ouvre `chrome://extensions/shortcuts`.
2. L'extrait apparaît dans l'Atelier, sur une **piste de montage** façon BandLab. **Ce que tu entends
   est exactement ce qui sort** : l'écoute et l'export passent par le même moteur.
   - **Clips** : `D` divise au curseur, `C` / `X` / `V` copient, coupent, collent, `Suppr` supprime
     (laisse un blanc), `Maj+Suppr` supprime et resserre, `Ctrl+D` duplique. On déplace un clip par son
     en-tête, on le rogne par ses bords, on règle ses fondus avec les poignées rondes. L'aimant colle
     aux bords, au curseur et aux marqueurs (`M`). **Clic droit** partout pour le menu.
   - **Zoom** : `Ctrl`+molette, `+` / `−`, `Z` (sélection), `Maj+Z` (tout). `Alt`+molette : hauteur de l'onde.
   - **Écoute** : `Espace`, `L` pour boucler la sélection. **`W` maintenu = l'original brut** capturé,
     au même moment de la phrase ; `Maj+W` = sans les effets.
   - **Effets** (curseurs) : volume, débruitage, vitesse et **hauteur de voix** (−12 à +12 demi-tons, le débit
     ne change pas ; ffmpeg), volume égalisé ; gain et fondus par clip.
   - **Égaliseur graphique** : six points à glisser sur la courbe (molette = largeur, double-clic = zéro),
     spectre en direct derrière, préréglages pour la voix (claire, chaude, moins de grave, moins de « s »,
     radio, téléphone), interrupteur pour comparer avec / sans.
   - **Nouvelle entrée** (`N`, ou clic droit sur la sélection) : le passage sélectionné devient un
     nouvel extrait à monter, transcrire et exporter à part ; on reste sur l'enregistrement d'origine.
   - **Enregistrer au micro** (`R` ou le bouton ●) : ta voix est enregistrée à partir du curseur et devient
     un clip « Prise » de la piste, avec les mêmes effets ; `R`, `Espace` ou ■ pour arrêter. Le micro se
     choisit dans les Réglages.
   - **Inverser** (`I`) : la sélection ou le clip est lu à l'envers (clic droit → « Remettre à l'endroit »).
   - `?` affiche tous les raccourcis. Annuler / rétablir : `Ctrl+Z` / `Ctrl+Y`.
   - Thème noir pur ou blanc, fond d'écran au choix et cartes en verre dépoli (Réglages).
3. Écrire la transcription (palette ɛ ɔ ẹ ọ ɖ et tons), **Découper la transcription** : chaque mot
   est relié à son entrée du dictionnaire quand elle existe. Ajouter la traduction.
   **Mots proposés au dictionnaire** : dans le tableau « Mots », chaque mot reçoit un état. *Nouveau mot*
   (entrée « aucune » et un sens écrit) et *nouveau sens* (le mot existe, mais pas avec ce sens) deviennent,
   à l'export, des entrées `data/entries/goun-<mot>-<nnn>.yaml` en `status: proposed` (choisir la catégorie),
   que les locuteurs valident ou rejettent dans l'application Gunble. Un nouveau sens est relié à l'entrée
   existante (`related_entries`). Le type **mot** fait de l'extrait entier une entrée, avec son son
   (`audio/entries/<id>.ogg`).
4. **Exporter vers gunble** prépare `data/phrases/<id>.yaml` et `audio/phrases/<id>.ogg`. Le titre de
   l'extrait (en haut, modifiable) donne son nom au fichier. Sous la fiche, l'aperçu montre en direct
   le YAML qui sera exporté ; « Ouvrir dans l'explorateur » montre le vrai fichier. Avec la mise à jour
   automatique cochée, toute correction d'un extrait déjà exporté réécrit le fichier aussitôt
   (le son n'est réencodé que si la découpe ou les filtres changent).
5. **Publier** pousse les fichiers exportés sur une branche `atelier/…` et ouvre la page de PR.
   La fusion se fait toujours à la main, après relecture : gunble est public.

## Le dépôt gunble et les conflits

L'Atelier **ne touche jamais à ton propre clone** de gunble. Il garde sa copie à lui, légère
(dernier commit seulement, et seulement `dist/v1`, `schema`, `data/phrases`, `audio/phrases`),
dans ses données. Au démarrage et avant chaque publication, cette copie est **remise exactement
sur le dernier `main` de GitHub** : le dictionnaire est toujours frais, et chaque branche
`atelier/…` part du `main` du moment. Les fichiers de l'Atelier ont des noms uniques
(`ph-atelier-…`) : ils ne peuvent pas entrer en conflit avec le travail des autres.

Seul cas à surveiller : réexporter un extrait dont la PR précédente n'est pas encore fusionnée.
Ferme l'ancienne PR, ou fusionne-la avant.

## Sécurité

- Le serveur de l'Atelier n'écoute que sur `127.0.0.1:47321`, jamais sur le réseau.
- Il refuse tout envoi qui ne vient pas d'une extension de navigateur (en-tête `Origin`) :
  une page web ouverte dans le navigateur ne peut pas y déposer de fichiers.
- Les extraits restent sur le PC (`%APPDATA%\bj.oflin.atelier\extraits`). Ce dépôt ne contient que du code.

## Développer

```
extension/            extension Chrome (Manifest V3)
atelier/src/          interface (HTML, CSS, JavaScript sans framework)
atelier/src-tauri/    cœur Rust : serveur local, fichiers, ffmpeg, export, git
```

```bash
cd atelier
npm install
npm run dev       # logiciel en mode développement
npm run build     # fabrication locale (le .exe est aussi fabriqué par GitHub Actions)
cd src-tauri && cargo test --lib
```

## Veille linguistique (0.6)

L'extension repère, pendant que tu navigues sur **TikTok, YouTube et Facebook**, les vidéos qui semblent
parler gun, et les envoie dans la **boîte de veille** de l'Atelier (bouton radar, à gauche). Seules les
métadonnées partent (adresse, compte, légende) : jamais le son.

- **Score gun** : mots du dictionnaire gunble trouvés dans le titre ou la légende, hashtags (#gungbe,
  #portonovo…), lettres propres au gun (ɛ ɔ ɖ, tons). Le lexique vient de l'Atelier.
- **Commentaires** : sur la vidéo ouverte, les commentaires comptent aussi (on y écrit souvent en gun).
- **Signaler à la main** : bouton « Cette vidéo est en gun » dans la popup, ou `Alt+Maj+V` : la vidéo part
  dans la boîte de veille et son compte est exploré. La popup affiche aussi le score de la vidéo ouverte.
- **Exploration des comptes** (à activer dans la popup, **avec un compte dédié à la veille**) : un compte
  dont une vidéo a un bon score, ou dont tu acceptes une vidéo, est exploré : l'extension ouvre son profil
  dans une petite fenêtre, le fait défiler lentement et relève ses vidéos. Plafond quotidien réglable,
  pauses de 3 à 8 minutes entre deux profils.
- **Accepter** une vidéo : avec [yt-dlp](https://github.com/yt-dlp/yt-dlp) installé, l'Atelier récupère
  son son et en fait un extrait ; sinon, la vidéo s'ouvre et tu captures le passage (Alt+Maj+G).
- **Accord du créateur** : noté par compte (onglet Comptes). À l'export, un extrait venu de la veille sans
  accord noté demande confirmation.
- **Découper en phrases** (`Maj+D`) : coupe le montage au milieu de chaque silence ; chaque clip est une
  phrase, et `N` en fait une entrée.
- **Carte mentale 3D** (bouton réseau) : comptes → vidéos → extraits → mots, colorés selon l'accord,
  l'état et les mots proposés.
