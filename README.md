# Shelf — bibliothèque d'anime locale

Une petite app de bureau (Windows/Mac) pour organiser les animes que tu as déjà sur ton disque : elle scanne des dossiers, transforme chaque sous-dossier en fiche de série, liste les épisodes et garde en mémoire ce que tu as vu ou non. Rien n'est téléchargé ni streamé — c'est un gestionnaire pour tes fichiers existants.

## Installer Shelf sur Windows (et le débloquer)

Télécharge `Shelf-Setup-X.Y.Z.exe` (installeur, se met à jour tout seul) ou
`Shelf-X.Y.Z-portable.exe` (sans installation) depuis la page
[Releases](https://github.com/julgaga/anime-library/releases/latest).

Shelf n'est pas signé avec un certificat payant : Windows le bloque donc au premier lancement.

**« Windows a protégé votre ordinateur » (SmartScreen, écran bleu)**
Clique sur **Informations complémentaires**, puis sur **Exécuter quand même**. Il ne le redemande plus ensuite.

**« Contrôle intelligent des applications a bloqué une application » (Smart App Control)**
Ce blocage-là n'a pas de bouton « Exécuter quand même ». Il faut désactiver l'option :
1. Menu Démarrer → **Sécurité Windows** → **Contrôle des applications et du navigateur**.
2. **Paramètres du Contrôle intelligent des applications** → choisis **Désactivé**.
3. Relance l'installeur.

Attention : une fois désactivé, Windows ne permet pas de le réactiver sans réinstaller
Windows. Si tu ne veux pas y toucher, tu peux plutôt lancer Shelf depuis le code
(section « Installation » plus bas).

**Le fichier est supprimé ou bloqué au téléchargement (navigateur ou antivirus)**
Dans le navigateur, garde le fichier (« Conserver » dans Edge/Chrome). Si l'exe a été
téléchargé, clic droit dessus → **Propriétés** → coche **Débloquer** en bas → OK.

**Pare-feu, pour le visionnage synchronisé**
Quand tu ouvres un salon, Windows peut demander d'autoriser Shelf : accepte pour les
réseaux **privés**. Le salon n'accepte que les connexions du réseau local et de Tailscale.

## Installer Shelf sur Linux

Deux fichiers sur la page [Releases](https://github.com/julgaga/anime-library/releases/latest) :

- **`Shelf-X.Y.Z.AppImage`** : marche sur toutes les distributions (Fedora, Ubuntu, Debian, Arch…)
  et **se met à jour toute seule**.
  ```bash
  chmod +x Shelf-*.AppImage
  ./Shelf-*.AppImage
  ```
  S'il manque FUSE : `sudo dnf install fuse-libs` (Fedora) ou `sudo apt install libfuse2t64`
  (Ubuntu 24.04 et plus ; `libfuse2` avant). Sans rien installer, ça marche aussi avec
  `./Shelf-*.AppImage --appimage-extract-and-run`.
  Sur Ubuntu 24.04 et plus, si Shelf se ferme aussitôt en parlant de « sandbox », lance-le avec
  `--no-sandbox`.
- **`shelf_X.Y.Z_amd64.deb`** : pour Debian, Ubuntu et Mint, avec une entrée dans le menu
  des applications. `sudo apt install ./shelf_*_amd64.deb`. Cette version prévient des mises à
  jour mais ne les installe pas : il faut retélécharger le `.deb`.

Les données sont dans `~/.config/Shelf` (`library.json` peut se synchroniser avec Syncthing
comme sous Windows). ffmpeg est fourni, le lecteur intégré lit les .mp4/.webm, et le bouton
« Lire » ouvre les autres formats (.mkv…) avec ton lecteur par défaut (VLC, mpv…).

## Nouveautés de la 2.3.0

- **Recherche dans les sous-titres** (icône loupe en haut) : tape une réplique et Shelf
  ouvre l'épisode à la bonne seconde. Les `.srt`/`.ass`/`.vtt` sont lus tout de suite ;
  le bouton « Indexer les sous-titres intégrés » lit aussi les pistes des `.mkv`/`.mp4`.
- **Calendrier des sorties** (icône calendrier) : les prochains épisodes des séries en
  cours de diffusion, de ta bibliothèque et de ton carnet, d'après AniList.
- **Visionnage synchronisé** (icône deux personnes) : un salon avec un code à 6 chiffres.
  Lecture, pause, position et changement d'épisode sont partagés, et une petite
  discussion est intégrée. Chacun lit son propre fichier.
- **Wrapped** (bouton dans « Ton profil », ou Ctrl K) : le bilan de ton année, avec les
  heures, ta série et ton genre préférés, ton mois le plus chargé, ta plus longue série
  de jours et ton plus gros marathon.
- **Polices intégrées** : l'interface ne dépend plus de Google Fonts et s'affiche pareil
  hors ligne.

## Comment ça marche

- Tu ajoutes un dossier racine (ex: `D:\Animes` ou `~/Animes`).
- Chaque **sous-dossier** à l'intérieur devient une **série** (son nom = le titre, modifiable).
- Chaque vidéo dans ce sous-dossier devient un **épisode** (triés dans l'ordre naturel : 1, 2, 10… pas 1, 10, 2).
- Une vidéo posée directement à la racine (pas dans un sous-dossier) est traitée comme un film à part.
- Si un sous-dossier contient une image (`cover.jpg`, `poster.png`, `folder.jpg`, ou n'importe quelle image), elle sert automatiquement d'affiche. Sinon tu peux en choisir une manuellement dans la fiche détail.
- Cliquer sur "Lire" ouvre la vidéo avec ton lecteur par défaut (VLC, etc.) — l'app n'essaie pas de lire les fichiers elle-même, donc tous les formats (mkv, avi…) fonctionnent.
- Tes coches "vu/non-vu" et tes affiches personnalisées sont sauvegardées automatiquement dans un petit fichier JSON local (pas de cloud, pas de compte).

## Installation (pour lancer en mode développement)

Il te faut [Node.js](https://nodejs.org) (version 18 ou plus) installé sur ta machine.

```bash
cd anime-library
npm install
npm start
```

Ça ouvre directement la fenêtre de l'app.

## Créer un vrai exécutable (.exe / .dmg)

```bash
npm run dist
```

Le fichier installable apparaît dans le dossier `dist/`. Sur Windows ça donne un `.exe` (installeur NSIS), sur Mac un `.dmg`. Tu peux ensuite l'installer comme n'importe quel logiciel.

## Structure du projet

```
anime-library/
├── package.json      → dépendances + config de build
├── main.js            → processus principal Electron (scan des dossiers, sauvegarde)
├── preload.js          → pont sécurisé entre l'app et la fenêtre
├── src/
│   ├── index.html      → structure de l'interface
│   ├── styles.css       → thème visuel
│   └── renderer.js      → logique de l'interface (grille, fiche détail, recherche)
└── README.md
```

## ffmpeg est fourni avec Shelf

Les téléchargements en flux (HLS, `.m3u8`) sont assemblés en vrai `.mp4` par ffmpeg.
Il est livré dans l'app via le paquet `ffmpeg-static` (environ 80 Mo, sorti de l'archive
asar par `asarUnpack` dans `electron-builder.yml`) : personne n'a rien à installer à côté.
Shelf prend, dans l'ordre : le ffmpeg livré, celui du PATH, puis `ffmpeg.exe` dans le
dossier de données de Shelf. Le binaire est celui de Windows quand on construit sous
Windows : `npm install` télécharge celui de la machine qui construit.

## Idées d'améliorations si tu veux aller plus loin

- Extraire une vignette automatiquement depuis la vidéo (avec `ffmpeg`) quand il n'y a pas d'image dans le dossier.
- Mémoriser la position de lecture exacte (nécessiterait un lecteur vidéo intégré plutôt que le lecteur système).
- Tags/genres et tri par genre.
- Raccourci clavier pour marquer le dernier épisode vu comme "vu" en un clic depuis la grille.

Dis-moi si tu veux que je code une de ces améliorations, ou si tu préfères une version différente (par ex. avec lecture vidéo intégrée directement dans l'app).
