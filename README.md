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
3. **Réglages** (⚙ dans l'Atelier) : choisir son clone local du dépôt `gunble` et son nom de contributeur.

ffmpeg est facultatif. S'il est installé (`ffmpeg -version` répond), l'Atelier passe en **mode avancé** :
débruitage, volume égalisé, export en `.ogg` Opus. Sinon il découpe lui-même et exporte en `.wav`.

## Utiliser

1. Lancer une vidéo, appuyer sur **Alt+Maj+R** (ou cliquer sur l'icône) au début du passage, puis à la fin.
2. L'extrait apparaît dans l'Atelier. Glisser sur la forme d'onde pour garder la bonne partie ;
   **Espace** pour réécouter, vitesse 0,5× pour transcrire un passage rapide.
3. Écrire la transcription (palette ɛ ɔ ẹ ọ ɖ et tons), **Découper la transcription** : chaque mot
   est relié à son entrée du dictionnaire quand elle existe. Ajouter la traduction.
4. **Exporter vers gunble** écrit `data/phrases/<id>.yaml` et `audio/phrases/<id>.ogg` dans le clone.
5. **Publier** pousse les fichiers exportés sur une branche `atelier/…` et ouvre la page de PR.
   La fusion se fait toujours à la main, après relecture : gunble est public.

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
