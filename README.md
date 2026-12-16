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
2. L'extrait apparaît dans l'Atelier, sur une **piste** : la forme d'onde montre directement le
   résultat. Glisser pour sélectionner, clic pour placer le curseur, **clic droit** pour agir :
   insérer un blanc (0,25 / 0,5 / 1 s), supprimer la sélection (**Suppr**), garder seulement la sélection,
   annuler / rétablir (**Ctrl+Z / Ctrl+Y**), revenir à l'original. Un blanc ajouté se voit sur la piste,
   une partie supprimée disparaît. L'enregistrement d'origine n'est jamais modifié.
   Les réglages sont rangés en onglets :
   - **Lecture** : écouter (**Espace**), vitesse d'écoute 0,5× / 0,75× (écoute seulement), dupliquer ;
   - **Édition** : montage, blancs, fondus, volume (dB), **vitesse du fichier exporté** (0,5× à 1,5×,
     la voix garde sa hauteur) ;
   - **Nettoyage** : débruitage, volume égalisé (ffmpeg) ;
   - **Sortie** : forme d'onde et écoute du son final, lecteur de Windows, son exporté.
3. Écrire la transcription (palette ɛ ɔ ẹ ọ ɖ et tons), **Découper la transcription** : chaque mot
   est relié à son entrée du dictionnaire quand elle existe. Ajouter la traduction.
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
