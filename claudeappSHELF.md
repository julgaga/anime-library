# Shelf — contexte de session pour Claude Code

Ce document résume tout le travail effectué sur **Shelf**, une application de bureau Electron pour gérer une bibliothèque locale d'animes, à l'usage d'une future session Claude Code qui n'aurait aucune mémoire de cette conversation. Il n'y a pas de dépôt Git — le projet n'est pas versionné, donc ce fichier tient lieu d'historique.

**Note** : ce fichier a déjà été écrasé une fois pendant la session par le contenu d'un autre projet de l'utilisateur (« Centre de contrôle », un lanceur qui pilote justement Shelf entre autres apps). Cause probable : une autre session Claude Code tournant en parallèle sur la même machine a écrit dans ce chemin par erreur ou par convention partagée avec l'utilisateur. Si ce fichier semble à nouveau parler d'autre chose que Shelf, ce n'est pas une modification volontaire de l'utilisateur — vérifier avec lui avant de reconstruire quoi que ce soit dessus.

## Ce qu'est Shelf

Une app Electron mono-utilisateur (le propriétaire s'appelle Julien) qui scanne des dossiers de vidéos locaux, les organise en « séries » avec suivi de progression épisode par épisode, et propose un lecteur intégré, des métadonnées AniList, un compagnon mobile, et une présence Discord. Aucun framework front-end — HTML/CSS/JS vanille dans `src/`, backend Node/Electron classique.

**Dossier du projet** : `D:\LOGICIELS\logiciel en général\anime-library\anime-library`
**Bibliothèque vidéo réelle de l'utilisateur** : `D:\VIDEOS\ANIME` (dossier de travail additionnel).

État mesuré dans `%APPDATA%/shelf/library.json` le 5 septembre 2026 — utile pour savoir à quoi ressemblent de vraies données :

- **10 séries, 284 épisodes**, dont seulement 16 cochés « vu » : Chainsmoker Cat, Darling in the FranXX, Don't Toy With Me Miss Nagatoro, DR.STONE, Frieren, One piece (111 ép.), Re Zero, Sparks of Tomorrow, Yokai watch, et un film Youkai Watch posé à la racine (seule fiche sans métadonnées AniList).
- **Historique** : 85 entrées, dont **69 archivées** (fichier supprimé du disque, statistiques conservées), 37,5 h de visionnage enregistrées. Oshi No Ko (35 ép., 15,8 h) et Bocchi the Rock S1 (12 ép.) ont été **intégralement effacés du disque** — le dossier `Oshi No Ko` ne contient plus que sa jaquette et des sous-dossiers S1/S2/S3 vides. La fonctionnalité d'historique persistant fait donc exactement son travail en production.
- **Carnet** : 22 entrées, 14 vues, toutes avec affiche et fiche AniList. Un seul profil (« julien »).
- **Réglages actifs** : présence Discord activée, accès mobile activé (port 8477), clé DeepL renseignée, thème sombre, skip d'intro automatique désactivé, curseur personnalisé désactivé.
- Un dossier `suzume` vide traîne dans la bibliothèque : correctement ignoré par le scan, qui n'invente pas de série sans vidéo.

Ces chiffres datent du 5 septembre. Le développement a repris ensuite (version 1.1.13 au 6 octobre 2026, travail du 13 au 15 septembre non documenté ici — voir la section « Données » ci-dessous pour ce qui a pu être reconstitué en lisant le code).
**Version actuelle** : voir `package.json` (1.1.13 au 6 octobre 2026).
**Installée sur la machine** (via un autre projet, « Centre de contrôle ») : `%LOCALAPPDATA%\Programs\shelf\Shelf.exe`.

## Données : deux fichiers, synchronisés par Syncthing (constaté le 6 octobre 2026)

Entre le 13 et le 15 septembre 2026, le stockage a été refondu sans que ce document soit mis à jour. Ce qui suit a été reconstitué en lisant le code et le dossier `%APPDATA%/shelf` — **à relire dans `main.js` avant toute modification**, ne pas le tenir pour une spécification.

- L'app tourne désormais **sur deux machines, Windows et Linux** (`main.js` active au démarrage des options GPU propres à Linux pour une carte Intel), et le dossier `userData` est **synchronisé par Syncthing** : il contient `.stfolder`, et plusieurs fichiers `library.sync-conflict-*.json` du 13 au 18 septembre.
- `.stignore` contient `!library.json` puis `*` : **seul `library.json` est synchronisé**, tout autre fichier de `userData` reste local à la machine.
- Les données sont coupées en deux par `LOCAL_KEYS = ['watchFolders', 'shows']` :
  - `library.local.json` — `watchFolders` et `shows`, qui contiennent des chemins absolus propres à chaque machine (`D:\…` contre `/home/…`) ;
  - `library.json` (synchronisé) — `settings`, `notebook`, `profiles`, `history`, `resumePoints`.
  Un commentaire de `main.js` mentionne un « incident du 13/09 » où une synchro croisée des chemins avait remis toute la progression à zéro : c'est la raison de cette séparation.
- `loadData()` réconcilie à chaque chargement : `reconcileWatchedFromHistory()` recoche « vu » tout épisode présent dans l'historique (rapprochement par titre + saison + numéro, indépendant du chemin), et `reconcileResumeFromShared()` fusionne les points de reprise dans les deux sens via `data.resumePoints`.
- `rescanAll()` refuse d'écraser `shows` si un scan ne trouve soudain plus rien, ou ferait tomber à zéro un nombre d'épisodes vus jusque-là ≥ 3 (disque pas monté, bug de fusion…).

**Conséquence pour tout nouveau réglage** : une clé ajoutée dans `settings` part dans la synchro. Un secret propre à une machine (comme le token du bot du stockage Discord) doit vivre dans un fichier à part de `userData` : il sera automatiquement exclu par la règle `*`.

## Architecture des fichiers

| Fichier | Rôle |
|---|---|
| `main.js` | Process principal Electron : scan du système de fichiers, tous les handlers IPC, logique métier (métadonnées AniList, traduction, historique, rangement auto, contrôle d'intégrité, skip d'intro, presence Discord) |
| `preload.js` | Pont `contextBridge` exposant `window.api.*` au renderer |
| `src/renderer.js` | Toute la logique du front (~3000 lignes) : rendu de la grille, panneau détail, lecteur vidéo custom, palette de commandes, réglages |
| `src/index.html` | Structure de la page, sprite d'icônes SVG inline (`#i-*`), tous les panneaux/modaux |
| `src/styles.css` | Feuille de style unique (~3300 lignes) — voir section « Évolution du design » |
| `server.js` | Serveur HTTP local pour le compagnon mobile (carnet uniquement) |
| `discord-presence.js` | Client Discord Rich Presence (`@xhayper/discord-rpc`) |
| `discord-storage.js` | Client REST Discord pour le stockage déporté (forums, posts, pièces jointes, téléchargement en flux, réponses aux interactions). Ne sait rien de la bibliothèque. **Doit figurer dans `electron-builder.yml`**, comme tout module requis par `main.js` |
| `discord-gateway.js` | Client minimal de la passerelle Discord (WebSocket via le paquet `ws`, déclaré dans `dependencies` depuis le 7 octobre 2026) : reçoit les clics droits « Télécharger avec Shelf ». Également listé dans `electron-builder.yml` |
| `src/mobile/*` | Page web servie au téléphone (HTML/CSS/JS séparés, pas de build) |
| `electron-builder.yml` | Config de build **volontairement séparée** de `package.json` (voir Piège n°1) |
| `mise-a-jour.bat` | Script de reconstruction en un clic : vérifie Node, la config, incrémente la version, lance `npm run dist` |

Aucun test automatisé n'existe dans le projet lui-même — toute vérification a été faite via des scripts jetables dans le scratchpad de session (jamais commités) et des lancements headless d'Electron.

## Ce qui a été construit, dans l'ordre

1. **Son de démarrage** synthétisé (Web Audio API, pas de fichier audio) — passé d'un simple arpège à une séquence « boot » sci-fi (whoosh, impact sub, arpège désaccordé, queue scintillante).
2. **Trois refontes visuelles successives** — voir section dédiée ci-dessous.
3. **Lecteur vidéo intégré** avec contrôles custom (barre de progression scrubbable, volume, vitesse, plein écran). Remplace `<video controls>` natif — cause du bug historique où Espace mettait en pause puis reprenait instantanément (Chromium gérait Espace en plus du raccourci clavier de l'app).
    **Masquage du curseur (corrigé le 9 septembre 2026)** : `showControls()` posait déjà `.cursor-hidden` sur `.player-shell` en même temps qu'elle effaçait les contrôles, et la règle `.player-shell.cursor-hidden { cursor: none }` existait — mais la souris ne disparaissait jamais. Raison : `cursor` est une propriété héritée, or `.player-video` déclare `cursor: pointer` et la vidéo occupe toute la coque ; l'héritage ne l'atteignait donc pas. Les boutons (`button { cursor: pointer }`) avaient le même problème. Le correctif est une règle en fin de `styles.css` qui vise aussi les descendants, y compris sous `body.custom-cursor` dont les sélecteurs sont plus spécifiques. **Ne pas re-déclarer un `cursor` sur un enfant du lecteur sans le neutraliser dans cette règle**, sinon la souris réapparaîtra sur cet élément.
4. **Icônes SVG** : sprite de ~34 symboles dessinés à la main, remplace tous les emoji de l'interface (desktop + mobile).
5. **Sections de saison** dans le panneau détail : d'abord un accordéon repliable (rejeté par l'utilisateur, bug de rétractation), puis remplacé par des **onglets** (`S1 / S2 / S3`, un seul visible à la fois, celui contenant le prochain épisode s'ouvre par défaut).
6. **Métadonnées en ligne** (recherche, association, affiche téléchargée en local ; AniList d'abord, Kitsu en secours — voir la section dédiée) + **traduction automatique des synopsis** en français (DeepL si clé fournie dans les réglages, sinon MyMemory gratuit sans inscription ; traduction mise en cache, jamais refaite).
7. **Compagnon mobile** (`server.js`) : expose uniquement le carnet (« Mon carnet ») sur le réseau local, protégé par un code PIN à 6 chiffres, filtre d'IP privée strict (refuse tout ce qui n'est pas RFC1918/loopback/lien-local/CGNAT-Tailscale), verrou anti-force-brute. Page mobile responsive avec recherche de fiches intégrée (même chaîne AniList → Kitsu que le bureau).
8. **Profils de carnet** : plusieurs listes indépendantes (ex. « Moi », « À deux ») pour partager un PC à plusieurs, sélecteur en pastilles sur desktop et mobile.
9. **Six fonctionnalités « otaku »** ajoutées en une passe :
    - **Rangement automatique** des fichiers isolés téléchargés (`plan-organise`/`apply-organise` dans `main.js`) — détecte série/saison/épisode depuis le nom de fichier, **apprend la convention de nommage déjà utilisée par chaque série** (ex. `S3/EP1` pour Oshi No Ko vs `Saison 1/EP01` pour Frieren) plutôt que d'en imposer une.
    - **Contrôle d'intégrité** : détecte épisodes tronqués/corrompus par comparaison à la médiane de taille/durée de la série.
    - **Marque-pages horodatés** dans le lecteur (touche B), avec note facultative.
    - **Vignette de reprise** : capture l'image vidéo courante à la pause, remplace l'affiche sur la carte « Reprendre ».
    - **Dose du jour** : compose une séance de visionnage selon le temps disponible (25 min → 3h).
    - **Compte à rebours de fin de série** basé sur un rythme réglable (épisodes/jour).
10. **Skip d'intro** : source primaire = base communautaire **AniSkip** (via `idMal`, récupéré d'AniList ou des `mappings` de Kitsu), avec **marquage manuel en secours** (deux clics : début puis fin) pour les séries non cataloguées — mémorisé par série, pas par épisode.
11. **Historique de visionnage persistant** (`data.history` dans `library.json`) — correction d'un vrai problème : avant, supprimer un fichier vidéo pour libérer de l'espace effaçait aussi ses statistiques (temps regardé, date, etc.) du profil, puisque tout était recalculé depuis le disque à chaque scan. Maintenant un registre séparé conserve l'historique de visionnage indépendamment de l'existence du fichier ; le profil affiche une note « X épisodes archivés » quand c'est le cas.
12. **Présence Discord (Rich Presence)** — voir section dédiée.
13. **Image de fond** (rétablie le 5 septembre 2026) : l'utilisateur choisit une image dans ses dossiers, réglable en flou (0–40 px) et en assombrissement (0–90 %). Seul le **chemin** est stocké dans `settings.backgroundImage` — l'image n'est jamais recopiée dans `userData`. Le calque `.app-backdrop` est posé en `position: fixed; z-index: 0` sous l'interface (`.topbar` et `.layout` sont en `z-index: 1`), et quand une image est active la classe `body.has-bg` rend `.content` légèrement translucide pour qu'on la voie.
    **Historique de ce point** : les réglages `backgroundImage`, `blur` et `dim` existaient déjà dans le `library.json` de l'utilisateur (avec de vraies valeurs : une texture de son dossier Images, flou 10, assombrissement 51) alors qu'**aucune ligne de code ne les lisait plus**. Le CSS orphelin `.bg-preview-row`, `.settings-slider` et `.settings-value` traînait encore dans la feuille de style. La fonctionnalité avait donc bien existé puis disparu des sources — nouvelle illustration du piège n°2. Elle a été reconstruite en réutilisant exactement ces classes CSS survivantes.

14. **Repli sur Kitsu quand AniList est coupé** (8 septembre 2026) — voir la section dédiée ci-dessous.
15. **Stockage Discord** (6 octobre 2026) : l'utilisateur range des animés sur un forum de son serveur Discord pour libérer son disque ; un bouton « Discord » de la barre d'outils les liste et les télécharge à la demande — voir la section dédiée.

## Stockage Discord : télécharger à la demande depuis un forum

**Organisation chez l'utilisateur** (confirmée par lui) : un salon **forum**, **un post par série**, **un fichier vidéo entier par épisode** (Nitro ou serveur boosté — pas de morceaux à recoller). Rien d'autre n'est géré : salons texte, fils hors forum et archives découpées sont ignorés.

**Accès** : uniquement par **un bot** (`Authorization: Bot …`). Jamais par le compte de l'utilisateur, ce que Discord interdit et sanctionne. Le bot doit avoir « Voir les salons » et « Voir l'historique des messages » sur le forum, et l'intent privilégié **Message Content** activé dans le portail développeur — sans lui, l'API renvoie les messages avec `content` et `attachments` vides. L'app le détecte (messages ordinaires entièrement vides, aucune vidéo trouvée) et affiche la marche à suivre.

**Fonctionnement** :
- `discord-storage.js` liste les forums visibles du bot sur tous ses serveurs (types 15 et 16), puis les posts d'un forum : fils **actifs** (`/guilds/{id}/threads/active`) **et archivés** (`/channels/{forum}/threads/archived/public`, paginé). Discord archive un post après quelques jours d'inactivité : sans la seconde requête, les vieilles séries disparaîtraient. Respecte les 429 (`retry_after`), envoie l'User-Agent `DiscordBot (url, version)` exigé par Discord.
- **Les liens de pièces jointes expirent (~24 h)** : le catalogue n'est jamais écrit sur disque, et chaque téléchargement redemande le message juste avant pour obtenir un lien frais.
- Le téléchargement est **en flux vers un fichier `.part`**, renommé à la toute fin, ce qui garantit qu'un épisode coupé ne passe jamais pour complet au scan. Hôte vérifié (`cdn.discordapp.com` / `media.discordapp.net`), **token jamais envoyé au CDN**, taille vérifiée contre `content-length`, espace disque vérifié avant (`fsp.statfs`, marge de 200 Mo).
- **Placement** : le titre du post donne la série, le nom de fichier donne saison/épisode (`parseEpisodeInfo`, le parseur du scan). La destination est calculée par `resolveDestination()`, **la même fonction que « Ranger »** : rattachement au dossier existant (« Re:Zero » → `Re Zero`), convention apprise de la série (`[Oshi_no_Ko]_S02E05.mkv` → `Oshi No Ko\S2\EP05.mkv`). Numéro illisible : nom d'origine conservé, à la racine de la série.
- Un épisode est « déjà sur le disque » si son fichier cible existe, ou si la série locale a le même numéro dans la même saison (une saison absente compte pour la 1). Dans le doute, on propose le téléchargement plutôt que de cacher un épisode manquant.
- File d'attente **un épisode à la fois**, annulable, avec **un seul rescan** à la fin. Les demandes venues de l'interface ne transmettent que des clés `thread:message:attachment` : le chemin de destination est recalculé côté `main.js` et jamais accepté depuis le renderer.

**Le token** : chiffré par `safeStorage` (DPAPI sous Windows, trousseau sous Linux) dans `userData/discord-bot-token.bin`. Il n'est **ni dans `library.json`**, donc ni exporté ni synchronisé (la règle `*` du `.stignore` l'exclut), **ni jamais renvoyé à l'interface**. Le forum choisi (`settings.discordForumId/Name`, `discordGuildId`), lui, est synchronisé : sur l'autre machine, les réglages indiquent qu'il faut juste reconnecter le bot.

**Tests effectués** (scripts jetables, dans le scratchpad) : 21 vérifications du module contre un faux serveur Discord local (pagination des messages et des fils archivés, 429, détection de l'intent manquant, téléchargement tronqué ou annulé sans résidu, token jamais envoyé au CDN) ; 25 vérifications de la section de `main.js`, extraite telle quelle et branchée sur un **miroir de la vraie bibliothèque** ; l'API Discord réelle avec un faux token, qui confirme que le format de requête passe et que le refus 401 remonte bien. **Jamais testé avec le vrai bot de l'utilisateur**, que la session n'avait pas.

### Second mode : clic droit dans Discord (ajouté le 7 octobre 2026)

**Pourquoi** : l'utilisateur stocke aussi des animés sur un serveur **qui n'est pas à lui**, où il ne peut pas inviter de bot (il faut la permission « Gérer le serveur »). Le réglage « Utiliser des applications externes » d'un serveur **ne donne aucun accès au bot** : il ne concerne que les applis installées sur le compte des membres, qui ne rejoignent jamais le serveur.

**Principe** : l'utilisateur ajoute l'appli à **son compte** (« user install »), puis fait clic droit sur un message → Applis → « Télécharger avec Shelf ». Pas de liste possible : le bot ne voit que le message qu'on lui tend.

- **Livraison** : Shelf n'a pas d'adresse web publique, donc pas d'« Interactions Endpoint URL » → Discord livre `INTERACTION_CREATE` sur la passerelle, à laquelle `discord-gateway.js` reste connecté tant que l'app est ouverte (identification **sans aucun intent**, battements de cœur, reprise de session, attente croissante, arrêt définitif sur 4004 et autres codes fatals). **Shelf fermé = Discord affiche « L'application n'a pas répondu ».**
- **Contenu du message** : la doc officielle (vérifiée le 7 octobre 2026) garantit le contenu, pièces jointes comprises, du « message a message context menu command is used on » **même sans l'intent Message Content**. Les liens fournis sont signés à l'instant : pas de `freshAttachment` dans ce mode, de toute façon impossible puisque le bot n'est pas dans le serveur.
- **Commande** : type 3 (MESSAGE), `integration_types: [1]`, `contexts: [0, 1, 2]`, déclarée par `ensureMessageCommand()` en **POST** (remplacement par nom) et jamais en PUT. Un PUT écraserait toutes les commandes de l'application, y compris celles d'un bot réutilisé comme Dark Kun.
- **Réponse sous 3 s** : différée (type 5) et **éphémère** (drapeau 64), visible du seul utilisateur, donc rien n'apparaît dans le salon d'un serveur qui n'est pas à lui. Elle est ensuite modifiée (« Téléchargement lancé… », puis « Prêt dans Shelf… ») via le webhook de l'interaction, dont le jeton expire au bout de 15 minutes. **Ces appels n'envoient pas le token du bot.**
- **Sécurité** : seuls le propriétaire de l'application ou les membres acceptés de son équipe (lus par `GET /applications/@me`) peuvent déclencher un téléchargement. Sinon, si le bot était resté « public », n'importe qui pourrait l'ajouter à son compte et remplir le disque.
- **Placement** : dans un post de forum ou un fil (types 10, 11, 12), le **titre du fil** donne la série ; ailleurs, la série est devinée depuis le nom du fichier (`guessSeriesName`), puis `resolveDestination()` comme partout. Les **messages transférés** (bouton « Transférer ») rangent leurs fichiers dans `message_snapshots` : c'est pris en charge, dans ce mode comme dans le catalogue du forum.
- La file de téléchargement est **la même** que celle du forum (un épisode à la fois, `.part`, contrôle de l'espace). Chaque élément peut porter un rappel `onDone`, et les comptes rendus attendent le rescan de fin de file : quand la **notification système** arrive, l'épisode est déjà visible dans Shelf.
- **Interrupteur propre à chaque machine** (`userData/discord-local.json`, hors synchro) : s'il suivait la synchro, les deux PC allumés recevraient chacun le clic droit et téléchargeraient tous les deux.
- Shelf construit lui-même le lien d'ajout au compte : `https://discord.com/oauth2/authorize?client_id=<app>&integration_type=1&scope=applications.commands`. Côté portail, seule la case **Installation → User Install** est indispensable.

**Tests** : 13 vérifications de la passerelle contre une fausse passerelle (identification, battements, reprise, connexion zombie, session invalidée, token refusé, arrêt), plus la **vraie passerelle Discord** avec un faux token : poignée de main acceptée, refus 4004 bien remonté. 18 vérifications du flux complet dans `main.js` : déclaration de la commande, réponse éphémère, propriétaire seul, message transféré, doublon, notification. **Jamais testé avec une vraie appli installée sur le compte de l'utilisateur.**

**Bug corrigé au passage dans « Ranger »** : un dossier dont le nom ne contient aucune lettre latine (`【推しの子】`) se normalise en chaîne vide, qui est le préfixe de n'importe quel nom — ce dossier **aspirait toutes les séries inconnues**. Reproduit sur un miroir de la bibliothèque (Frieren et une série inventée partaient dans `【推しの子】\`), corrigé dans `matchShowDir()`, et vérifié : seules ces deux destinations ont changé, les autres sont identiques à l'octet près.

## Métadonnées en ligne : deux sources, AniList puis Kitsu

**Le 8 septembre 2026, AniList a désactivé son API publique.** `https://graphql.anilist.co` renvoie un `403` avec un corps JSON explicite : *« The AniList API has been temporarily disabled due to severe stability issues. »* Ce n'est pas un problème d'User-Agent, de Cloudflare, de quota ni de connexion — testé sans UA, avec un UA navigateur et avec un UA applicatif, c'est 403 dans les trois cas. Le site `anilist.co`, le CDN d'affiches `s4.anilist.co` et `api.aniskip.com` continuaient de répondre normalement.

### Ce qui a été mis en place

`searchMetadata(query)` dans `main.js` est le point d'entrée unique (bureau **et** mobile) : elle tente AniList, et bascule sur **Kitsu** si AniList refuse. La valeur de retour est `{ ok, results, source, notice }`, où `notice` n'est renseignée que lors d'un repli, pour que l'interface dise d'où viennent les fiches.

- **Kitsu** (`https://kitsu.app/api/edge/anime`) : pas de clé, pas d'inscription. Une seule requête avec `include=categories,mappings` rapporte tout.
- `kitsuSearch()` **traduit le vocabulaire de Kitsu vers celui d'AniList** (`finished` → `FINISHED`, `movie` → `MOVIE`, `averageRating` arrondi sur 100, `startDate` → année) pour que l'interface affiche la même chose quelle que soit la source. Ne pas casser ce mappage : sans lui une fiche Kitsu afficherait « finished » à côté d'une fiche AniList affichant « FINISHED ».
- **Le point clé** : les `mappings` de Kitsu contiennent `myanimelist/anime` **et** `anilist/anime`. On récupère donc l'`idMal` — dont **AniSkip a besoin pour le skip d'intro** — et l'id AniList au passage. Une fiche identifiée via Kitsu garde donc *toutes* les fonctionnalités. Vérifié en direct : Frieren via Kitsu → `idMal 52991` → AniSkip renvoie bien `op {0 → 96.2}` sur l'épisode 1.
- `meta.source` (`'anilist'` | `'kitsu'`) et `meta.kitsuId` sont enregistrés dans chaque fiche. Le renderer a un helper `sourceName(meta)` : **ne jamais réécrire « AniList » en dur dans un libellé**, sinon un bouton « Voir sur AniList » ouvrirait une page Kitsu.
- `coverKey(candidate)` remplace l'ancien `anilist_${aniId}` comme nom de fichier d'affiche : `kitsu_<id>`, `anilist_<id>`, `mal_<id>`, ou un horodatage en dernier recours. Sans ça, toutes les fiches Kitsu sans id AniList s'écraseraient mutuellement dans un `anilist_null.jpg`. Les affiches AniList déjà téléchargées gardent leur nom : rien à re-télécharger.
- Côté mobile, `server.js` route `/search` par la même fonction, et la validation de `/notebook/anilist` porte désormais sur le **titre** et non sur `aniId` (qu'un candidat Kitsu peut ne pas avoir).

### Autres sources évaluées

- **Jikan** (MyAnimeList non officiel) : **504 sur 5 requêtes sur 5** le 8 septembre — vraisemblablement noyé par le report de charge d'AniList. Écarté.
- **API officielle MyAnimeList** : demande un client ID et une inscription. Écartée pour rester sans compte.

### Quand AniList reviendra

Rien à faire : AniList reprend automatiquement la main puisqu'il est essayé en premier. Les fiches associées pendant la panne restent estampillées `source: 'kitsu'` et continuent de pointer vers Kitsu — elles ne se réassocient pas toutes seules. Il suffit de ré-identifier une série pour repasser sa fiche sur AniList.

## Évolution du design (important pour ne pas repartir en arrière)

Le style visuel a traversé **trois directions successives**. Attention : contrairement à ce que ce document affirmait jusqu'au 5 septembre 2026, elles ne se sont **pas** remplacées — elles sont **empilées dans le même fichier** (voir « Structure réelle de styles.css » plus bas).

1. **HUD holographique** (design initial demandé) : fond avec grille en perspective animée, néons, scanlines, halos partout, police Orbitron pour la marque.
2. **Refonte « radicale »** (sur demande explicite « 10000 fois plus épuré ») : suppression totale des boîtes/bordures/lueurs, surface plate unique, hiérarchie typographique et par le vide uniquement, une seule courbe d'animation (`cubic-bezier(0.16, 1, 0.3, 1)`).
3. **Design actuel — « bleu nuit »** (inspiré d'une capture d'écran fournie par l'utilisateur, style dashboard/carte de musique) : fond indigo profond (`#141a2e`), contenu dans un **panneau arrondi posé en retrait**, cartes en **dégradés satins** (bleu-violet, vert-turquoise, rose, orange — 6 dégradés nommés `--grad-a` à `--grad-f`), coins très arrondis, **aucune lueur néon** (bug corrigé : ~49 sélecteurs `box-shadow: 0 0 …` hérités de la version HUD traînaient encore et créaient des halos rectangulaires disgracieux autour des éléments actifs — tous explicitement neutralisés en fin de fichier CSS).

**Ne pas réintroduire de style holographique/néon sans demande explicite** — la direction actuelle est délibérément sobre et dégradés-plutôt-que-lueurs.

### Structure réelle de `styles.css` (mesurée le 5 septembre 2026)

Le fichier n'est pas une feuille unique cohérente, c'est **un empilement en trois couches** :

| Lignes (approx.) | Couche | Statut |
|---|---|---|
| 1 → ~2480 | Design HUD d'origine (fond holographique, néons, Orbitron, curseur perso) | **Couche de base, encore porteuse** |
| ~2480 → ~3040 | Bloc « DIRECTION BLEU NUIT » | Écrase la précédente sélecteur par sélecteur |
| ~3040 → fin | CSS des fonctionnalités ajoutées après la refonte (dose du jour, rangement, marque-pages, image de fond) | Écrit directement dans le style actuel |

**Ce que ça implique concrètement** : modifier une règle de la couche 1 peut n'avoir aucun effet visible, parce qu'une règle de la couche 2 la réécrit plus bas. Toujours chercher le sélecteur dans **tout** le fichier avant d'éditer, et écrire les nouvelles règles **à la fin**.

**Ce que ça n'implique pas** : la couche 1 n'est *pas* du code mort supprimable en bloc. Mesure faite avec un parseur maison comparant, pour chaque sélecteur, l'ensemble des propriétés déclarées avant et après la frontière :

- 487 règles dans la couche de base ;
- **18 seulement** étaient intégralement recouvertes par la couche 2 (mêmes sélecteur, contexte et propriétés) — supprimées ;
- 128 ne sont que **partiellement** recouvertes : la base fournit encore la géométrie, la refonte ne repeint que les couleurs. Les supprimer casserait la mise en page ;
- le reste n'est jamais réécrit du tout.

Autrement dit : une vraie remise à plat serait une **réécriture manuelle**, pas un ménage automatisable. Ne pas se lancer dedans sans que l'utilisateur le demande.

La marque visuelle : trois barres verticales en dégradé (haute/courte/oblique) suivies du mot **SHELF** en serif — utilisée cohéremment dans l'app, les images de couverture Discord, et le favicon.

## Présence Discord — état détaillé

- **Application ID** : `1540718537692155924`
- Clé d'asset requise sur le portail développeur Discord : **`shelf_cover`** (mise en minuscules), associée à une image **carrée 1024×1024** (Discord exige un minimum de 512×512 ; une première tentative en 512×288 avait été rejetée). L'utilisateur a confirmé avoir renseigné cette clé sur le portail.
- Deux images de couverture existent dans `build/` : `discord-cover.png` (512×288, **obsolète, ne pas utiliser pour Discord**) et `discord-cover-square.png` (1024×1024, celle uploadée). Les deux ont été dessinées à la main via `<canvas>` (dégradés + texte), pas de dépendance à un outil de rasterisation externe (aucun n'était disponible sur la machine : ni ImageMagick, ni Pillow, ni sharp).
- Réglages : `settings.discordPresence` (défaut `false`) et `settings.discordShowTitle` (défaut `true`, permet d'afficher un texte neutre « Anime » au lieu du titre réel).
- L'activité envoyée porte désormais **`type: 3`** (ActivityType `Watching`) dans l'objet passé à `discordPresence.setActivity()` côté `main.js` (handler `update-discord-activity`). Sans ce champ, Discord retombe sur le type par défaut `Playing` (0) et affiche « Joue à Shelf » au lieu de « Regarde » — bug repéré par l'utilisateur via la capture d'aperçu du portail développeur, corrigé et revérifié par un envoi réel à son client Discord (la requête passe sans erreur, donc acceptée par le protocole RPC local).
- **Bug corrigé plus tôt en session** : la fonction `pushDiscordActivity()` et ses trois écouteurs (`playing`/`pause`/`seeked`) avaient disparu de `src/renderer.js` (probablement lors d'une des nombreuses réécritures externes du fichier constatées pendant la session — voir Piège n°2). Résultat : le statut de connexion affichait bien « Connecté à Discord » (ce câblage-là était intact) mais rien n'était jamais poussé vers Discord puisque plus rien n'appelait la fonction pendant la lecture. Remis en place et vérifié.
- **Limite fonctionnelle à connaître** : l'activité ne se met à jour que si l'épisode se lit dans le **lecteur intégré** (formats `.mp4`, `.m4v`, `.webm`, `.mov`). Les formats ouverts en externe (`.mkv`, `.avi`, etc. via le chemin `player-fallback`) ne déclenchent jamais les événements vidéo internes, donc jamais de mise à jour Discord.
- Tests réels effectués en session : Discord tournait sur la machine de l'utilisateur, la connexion IPC a réellement abouti (`ready: true`) à plusieurs reprises. Des activités de test ont été envoyées puis explicitement effacées par précaution, jamais laissées affichées durablement.

## Pièges de l'environnement (à connaître avant de coder)

1. **`package.json` se fait vider spontanément** de ses sections `scripts`/`devDependencies`/`build` à plusieurs reprises pendant la session (cause non identifiée — possiblement un outil externe/formatter). Conséquence : `npm run dist` disparaît, et si `npm install` est lancé pendant que le fichier est vide, **il désinstalle réellement `node_modules`** (comportement normal de npm face à des dépendances non déclarées). Parade mise en place : la config de build a été **déplacée dans `electron-builder.yml`**, qui n'est pas affecté par ce phénomène et est lu automatiquement par electron-builder. Si `npm run dist` échoue avec « Missing script », vérifier d'abord `package.json`.
2. **Des fichiers se réécrivent sur disque hors de mes propres modifications** — des notes système « file changed on disk since you last read it » sont apparues à répétition pour `main.js`, `preload.js`, `renderer.js`, `index.html`, `package.json`, et ce fichier de contexte lui-même a été intégralement remplacé une fois par le contenu d'un autre projet. Cause la plus probable : **une autre session Claude Code tourne en parallèle sur la même machine**, sur un projet voisin (« Centre de contrôle », qui pilote justement Shelf parmi d'autres apps) — pas un formatter/linter comme d'abord supposé. Toujours relire un fichier avant d'y appliquer une édition qui suppose un contenu précis ; ne jamais faire confiance à une version mémorisée en plein milieu de session. C'est très probablement la cause de la disparition de `pushDiscordActivity` (bug Discord ci-dessus).
3. **Node.js a disparu du PATH une fois en pleine session** puis est revenu sans intervention claire. Si `node`/`npm` semblent introuvables, redémarrer un terminal avant de conclure à une désinstallation.
4. **Bash tool = Git Bash**, chemins POSIX (`/c/Users/...`) ; mais l'exécutable `python` sur cette machine est natif Windows et **attend des chemins Windows** (`C:/Users/...`), sinon `FileNotFoundError`. Toujours convertir avant un appel Python direct depuis Bash.
5. **Heredocs bash + apostrophes françaises dans du JS** ont cassé la syntaxe plusieurs fois (ex. `l'application` non échappé dans une chaîne à guillemets simples générée via script Python). Préférer des remplacements Python avec `assert old in s` explicite plutôt que `sed`/heredoc pour tout texte contenant des apostrophes ou accents.
6. **Le Browser pane (`Claude_Browser`) ne rend pas fidèlement les fichiers `file://`**, même à l'intérieur du dossier projet — l'onglet bascule en « aperçu statique » (origine `data:`), sans CSS ni JS. Solution fiable : servir via un mini-serveur HTTP local et naviguer en `http://127.0.0.1:PORT/...`.
7. **`resize_window` ne garantit pas un rendu pixel-parfait à la taille demandée** (des artefacts d'échelle/DPR ont faussé des captures d'écran). Pour produire une image à une taille exacte (ex. les couvertures Discord), dessiner directement via `<canvas>` + `toDataURL()` en JS est bien plus fiable qu'une capture d'écran de page.
8. **Un retour `javascript_tool` trop long est automatiquement sauvegardé dans un fichier `tool-results/*.txt`** (format `[{type, text}]`, le `text` étant lui-même une chaîne JSON à re-parser avec `json.loads`). C'est la méthode utilisée pour extraire les images base64 générées par canvas.
9. **`Claude in Chrome` n'est pas connecté** dans cette session (tentative de connexion a échoué) — impossible de piloter le vrai navigateur de l'utilisateur pour l'assister visuellement sur des pages externes (ex. portail développeur Discord). Le `Claude_Browser` intégré reste utilisable pour du rendu/génération autonome.
10. **Le CSP de l'app bloque les `<script>` inline**, y compris ceux d'un harnais de test injecté dans une copie de `index.html`. Tout script de test doit être un **fichier externe** servi depuis la même origine, sinon il est silencieusement refusé et `init()` échoue en laissant l'écran de bienvenue affiché pour toujours.
11. **`resize_window` du Browser pane ne donne pas un rendu utilisable au-delà de la taille du volet** : une taille supérieure est réduite à l'échelle et le rendu devient illisible. Pour comparer deux versions, capturer les deux **dans le même appel `browser_batch`**, sans changer de taille entre les deux.

## Préférences et style de travail de l'utilisateur

- S'exprime en français, ton direct et familier (« vasy », « stp », typos occasionnelles) — répondre en français.
- Pas de dépôt Git sur ce projet — jamais proposer de commit/push.
- Quand il demande une itération sur un design, il veut du **radical**, pas de l'incrémental (« refais en mode 10000 fois plus épuré » → une refonte complète, pas des ajustements).
- Corrige rapidement quand quelque chose ne va pas visuellement (ex. halos residuels, accordéon vs onglets) — attend une correction précise et vérifiée, pas une nouvelle proposition à l'aveugle.
- Gère lui-même le rangement de ses fichiers vidéo téléchargés (renommage manuel répété avant l'automatisation) — connaît bien la structure de sa bibliothèque.
- Sensible à la vie privée par défaut : accès mobile et présence Discord désactivés par défaut, filtre réseau strict sur le serveur mobile.
- Build/distribution : distribue l'app compilée (`.exe` NSIS) à des amis, pas de signature de code — prévenir systématiquement de l'avertissement SmartScreen Windows.
- Fait tourner **plusieurs projets perso en parallèle** sur la même machine (Shelf, un bot Discord « Dark Kun », un lecteur de musique « Femtofy », un lanceur « Centre de contrôle » qui les pilote tous) — garder à l'esprit qu'une autre session Claude Code peut être active simultanément sur un projet voisin.

## Vérifier une modification sans lancer l'app (méthode qui marche)

L'app est en Electron : elle ne se prévisualise pas directement dans le Browser pane. Recette éprouvée le 5 septembre 2026 :

1. Copier `index.html` en `__preview.html` dans `src/`, en injectant **deux `<script src>` externes** (jamais inline, cf. piège n°10) : un avant `renderer.js` qui remplace `window.api` par un Proxy renvoyant le vrai `library.json` de l'utilisateur (`%APPDATA%/shelf/library.json`) et `null` pour tout le reste ; un après, qui supprime l'écran de bienvenue.
2. Servir `src/` par un mini-serveur Node local, puis naviguer en `http://127.0.0.1:PORT/__preview.html`.
3. Les images en `file://` ne se chargent pas depuis une page `http://` (les affiches apparaissent cassées, c'est normal) : pour tester une image, en copier une dans `src/` et rediriger `window.fileUrl` dessus.
4. Pour prouver qu'une modification CSS ne change rien au rendu, hacher `getComputedStyle` de chaque élément avant/après. **Attention** : le hachage complet inclut les longueurs résolues, donc tout changement de taille du volet fait diverger 100 % des éléments — comparer à taille de fenêtre identique, ou se limiter aux propriétés indépendantes de la mise en page.
5. **Supprimer les fichiers `__preview*` de `src/` en fin de session** : ils seraient embarqués dans le build par le motif `src/**/*` d'`electron-builder.yml`.

Pour comparer à la version que l'utilisateur fait réellement tourner, les sources sont extractibles de `%LOCALAPPDATA%/Programs/shelf/resources/app.asar`. **Attention au calcul de l'offset** : les données commencent à `8 + readUInt32LE(4)`, pas à `16 + readUInt32LE(12)` — une erreur d'un octet donne des fichiers décalés d'un caractère qui *semblent* corrects et font croire à tort que le build a divergé des sources.

## État actuel / reste à faire

- **Clic droit dans Discord : livré en 1.1.15** (build du 7 octobre 2026, vérifié identique aux sources à l'octet près). Le 10 octobre, l'utilisateur avait « Aucune commande n'est disponible » dans Discord. Cause constatée sur le disque : `userData/discord-local.json` absent, donc « Activer sur ce PC » jamais coché, donc la commande jamais déclarée. **Premier réflexe devant ce symptôme : vérifier ce fichier.**
- Depuis le 10 octobre (après la 1.1.15, à recompiler) : Shelf refuse de se dire « connecté » si « User Install » n'est pas coché dans le portail (`integration_types_config` sans clé `"1"`) et explique quoi cocher ; les libellés disent « Applications », comme le menu de Discord en français ; le statut rappelle l'ajout de l'appli au compte et le Ctrl+R de Discord, qui garde en cache la liste des commandes.
- **Bug connu, non corrigé : l'import d'une sauvegarde perd l'historique.** `import-library` reconstruit les données avec seulement `watchFolders`, `shows`, `notebook` et `settings` : `history`, `profiles` et `resumePoints` du fichier importé sont ignorés, alors que la boîte de confirmation promet de remplacer « ton historique de visionnage ». Après un import, les épisodes archivés (fichiers supprimés du disque) disparaissent des statistiques et les profils du carnet repartent sur un profil par défaut.
- **Le build 1.1.8 installé (`%LOCALAPPDATA%/Programs/shelf`) était octet pour octet identique aux sources** au 5 septembre 2026 avant les modifications du jour — vérifié par extraction de l'asar. Depuis, `main.js`, `preload.js`, `src/index.html`, `src/renderer.js` et `src/styles.css` ont changé : **l'app installée n'a pas encore l'image de fond**, il faut relancer `mise-a-jour.bat`.
- **Au 8 septembre 2026, l'API d'AniList est toujours coupée.** Le repli Kitsu est en place et testé, mais il ne sert que si le build est refait : vérifier que l'utilisateur a bien relancé `mise-a-jour.bat` avant de conclure que quelque chose ne marche pas.
- **L'installateur dans `dist/` n'est jamais automatiquement à jour** avec les sources — après toute modification de code, il faut relancer `mise-a-jour.bat` (ou `npm run dist`) avant de redistribuer.
- **Deux handlers sans interface** : `forget-history-entry` et `clear-archived-history` existent dans `main.js`, sont exposés dans `preload.js`, et **rien ne les appelle**. Conséquence visible : le panneau profil annonce « X épisode(s) supprimés du disque mais conservés dans ton historique » (69 entrées chez l'utilisateur) sans aucun moyen de les purger. Il manque juste un bouton.
- **Google Fonts est chargé par le réseau au démarrage** (`src/index.html`, 4 familles dont Orbitron qui ne sert plus qu'à `--font-hud`). Pour une app présentée comme 100 % locale, c'est une requête vers Google à chaque lancement et un rendu en police de secours hors ligne. Les embarquer en local réglerait les deux.
- `dist/` conserve les installeurs 1.1.6 et 1.1.7 (~156 Mo récupérables) et `.tmp_cover/` est un dossier vide oublié.
- Le correctif du type d'activité Discord (`type: 3`, Watching) vient d'être appliqué et vérifié par un envoi réel — **reste à confirmer visuellement par l'utilisateur** que le libellé affiché a bien changé (« Regarde » au lieu de « Joue à »).
- Idées proposées mais non implémentées (l'utilisateur peut les redemander) : recherche plein texte dans les sous-titres, séance de visionnage synchronisée entre amis via Tailscale, filtre épisodes canon/filler pour One Piece, calendrier de diffusion avec détection de trous, récapitulatif annuel façon « Wrapped », lien anime → tome de manga.
