# Shelf — bibliothèque d'anime locale

Une petite app de bureau (Windows/Mac) pour organiser les animes que tu as déjà sur ton disque : elle scanne des dossiers, transforme chaque sous-dossier en fiche de série, liste les épisodes et garde en mémoire ce que tu as vu ou non. Rien n'est téléchargé ni streamé — c'est un gestionnaire pour tes fichiers existants.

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
