// Shelf 2.3.0 — sous-titres, calendrier, salon de visionnage et Wrapped.
// Script classique chargé après renderer.js : il partage ses globales
// (library, video, playerShowId, playerEpPath, startPlayback, escapeHtml…).

(() => {
  const $ = (id) => document.getElementById(id);
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();

  // ---------- Petits utilitaires d'interface ----------

  function toast(texte, duree = 3500) {
    let zone = $('xToasts');
    if (!zone) {
      zone = document.createElement('div');
      zone.id = 'xToasts';
      zone.className = 'x-toasts';
      document.body.appendChild(zone);
    }
    const el = document.createElement('div');
    el.className = 'x-toast';
    el.textContent = texte;
    zone.appendChild(el);
    setTimeout(() => el.classList.add('out'), duree);
    setTimeout(() => el.remove(), duree + 400);
  }

  function ico(nom) {
    return `<svg class="ico" aria-hidden="true"><use href="#i-${nom}"></use></svg>`;
  }

  // Un panneau latéral, sur le même modèle que « Ton profil ».
  const panneaux = {};
  function creerPanneau(cle, titre, sousTitre) {
    const overlay = document.createElement('div');
    overlay.className = 'overlay hidden';
    const panneau = document.createElement('aside');
    panneau.className = 'stats-panel x-panel hidden';
    panneau.innerHTML = `
      <button class="close-btn" title="Fermer">${ico('close')}</button>
      <h1 class="stats-title-main">${titre}</h1>
      <p class="stats-sub">${sousTitre}</p>
      <div class="x-body"></div>`;
    document.body.append(overlay, panneau);
    const fermer = () => { overlay.classList.add('hidden'); panneau.classList.add('hidden'); };
    overlay.addEventListener('click', fermer);
    panneau.querySelector('.close-btn').addEventListener('click', fermer);
    panneaux[cle] = { overlay, panneau, corps: panneau.querySelector('.x-body'), fermer };
    return panneaux[cle];
  }
  function ouvrirPanneau(cle) {
    Object.entries(panneaux).forEach(([k, p]) => { if (k !== cle) p.fermer(); });
    const p = panneaux[cle];
    p.overlay.classList.remove('hidden');
    p.panneau.classList.remove('hidden');
    if (typeof sfx !== 'undefined') sfx.open();
    return p;
  }

  window.closeExtras = () => {
    Object.values(panneaux).forEach((p) => p.fermer());
    fermerWrapped();
  };

  function lancerA(showId, epPath, t) {
    window.pendingSeek = { path: epPath, t };
    window.closeExtras();
    if (typeof closeDetail === 'function') closeDetail();
    // Déjà sur cet épisode : on saute directement.
    if (playerEpPath === epPath && video.readyState >= 1) {
      window.pendingSeek = null;
      video.currentTime = t;
      video.play().catch(() => {});
      return;
    }
    startPlayback(showId, epPath);
  }

  // ======================================================================
  //  1. Recherche dans les sous-titres
  // ======================================================================

  const subs = creerPanneau('subs', 'Recherche dans les sous-titres',
    'Retrouve la scène où une réplique est dite. Les fichiers .srt/.ass/.vtt sont lus tout de suite ; les sous-titres intégrés aux vidéos doivent être indexés une fois.');
  subs.corps.innerHTML = `
    <div class="x-row">
      <input id="xSubsQ" class="x-input" type="text" placeholder="Une réplique, un nom, un mot…" autocomplete="off" />
      <button id="xSubsGo" class="btn primary">${ico('search')} Chercher</button>
    </div>
    <div class="x-row x-small">
      <button id="xSubsIndex" class="btn ghost small">Indexer les sous-titres intégrés</button>
      <span id="xSubsEtat" class="x-muted"></span>
    </div>
    <div id="xSubsRes" class="x-results"></div>`;

  let rechercheEnCours = 0;
  async function chercherSous() {
    const q = $('xSubsQ').value.trim();
    const res = $('xSubsRes');
    if (q.length < 2) { res.innerHTML = '<p class="x-muted">Tape au moins deux lettres.</p>'; return; }
    const num = ++rechercheEnCours;
    res.innerHTML = '<p class="x-muted">Recherche…</p>';
    let r;
    try { r = await window.api.subsSearch(q); } catch (e) { res.innerHTML = `<p class="x-muted">Erreur : ${escapeHtml(e.message)}</p>`; return; }
    if (num !== rechercheEnCours) return;
    const couverture = `${r.couverts} épisode(s) sur ${r.total} ont des sous-titres indexés.`;
    if (!r.resultats.length) {
      res.innerHTML = `<p class="x-muted">Aucune réplique trouvée. ${couverture}</p>`;
      return;
    }
    const marque = (texte) => {
      const brut = escapeHtml(texte);
      const i = norm(texte).indexOf(norm(q));
      // Surligne seulement si la position correspond (texte sans accents de même longueur).
      if (i < 0 || norm(texte).length !== texte.length) return brut;
      return escapeHtml(texte.slice(0, i)) + '<mark>' + escapeHtml(texte.slice(i, i + q.length)) + '</mark>' + escapeHtml(texte.slice(i + q.length));
    };
    res.innerHTML = `<p class="x-muted">${r.resultats.length}${r.tronque ? '+' : ''} réplique(s). ${couverture}</p>`
      + r.resultats.map((h, i) => {
        const code = h.epNum != null ? (h.season != null ? `S${String(h.season).padStart(2, '0')}·E${String(h.epNum).padStart(2, '0')}` : `E${String(h.epNum).padStart(2, '0')}`) : '';
        return `<button class="x-hit" data-i="${i}">
          <div class="x-hit-head"><b>${escapeHtml(h.showTitle)}</b> <span>${code} · ${escapeHtml(h.epName || '')}</span><span class="x-time">${formatTimecode(h.t)}</span></div>
          ${h.avant ? `<div class="x-ctx">${escapeHtml(h.avant)}</div>` : ''}
          <div class="x-line">${marque(h.texte)}</div>
          ${h.apres ? `<div class="x-ctx">${escapeHtml(h.apres)}</div>` : ''}
        </button>`;
      }).join('');
    res.querySelectorAll('.x-hit').forEach((b) => b.addEventListener('click', () => {
      const h = r.resultats[Number(b.dataset.i)];
      if (!library.shows[h.showId]) { toast('Cette série n’est plus dans la bibliothèque.'); return; }
      lancerA(h.showId, h.epPath, Math.max(0, h.t - 2));
    }));
  }
  $('xSubsGo').addEventListener('click', chercherSous);
  $('xSubsQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') chercherSous(); });
  $('xSubsIndex').addEventListener('click', async () => {
    const b = $('xSubsIndex');
    b.disabled = true;
    $('xSubsEtat').textContent = 'Préparation…';
    try {
      const r = await window.api.subsIndex();
      $('xSubsEtat').textContent = `Terminé : ${r.couverts} épisode(s) sur ${r.total} ont des sous-titres.`;
      if ($('xSubsQ').value.trim()) chercherSous();
    } catch (e) {
      $('xSubsEtat').textContent = `Erreur : ${e.message}`;
    }
    b.disabled = false;
  });
  window.api.onSubsProgress(({ fait, total }) => {
    $('xSubsEtat').textContent = `Indexation… ${fait} / ${total}`;
  });

  function ouvrirSous() {
    ouvrirPanneau('subs');
    setTimeout(() => $('xSubsQ').focus(), 60);
  }

  // ======================================================================
  //  2. Calendrier des sorties
  // ======================================================================

  const cal = creerPanneau('cal', 'Calendrier des sorties',
    'Les prochains épisodes des séries en cours de diffusion de ta bibliothèque et de ton carnet (données AniList).');
  cal.corps.innerHTML = `
    <div class="x-row x-small"><button id="xCalMaj" class="btn ghost small">${ico('refresh')} Actualiser</button><span id="xCalEtat" class="x-muted"></span></div>
    <div id="xCalListe"></div>`;

  const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

  async function chargerCalendrier(force) {
    const liste = $('xCalListe');
    $('xCalEtat').textContent = 'Chargement…';
    let r;
    try { r = await window.api.calendarFetch(!!force); } catch (e) {
      $('xCalEtat').textContent = '';
      liste.innerHTML = `<p class="x-muted">Impossible de joindre AniList : ${escapeHtml(e.message)}</p>`;
      return;
    }
    $('xCalEtat').textContent = `${r.suivies} série(s) reliée(s) à AniList.`;
    if (!r.suivies) {
      liste.innerHTML = '<p class="x-muted">Aucune série n’est reliée à AniList. Ouvre une série et utilise « Récupérer les infos » pour qu’elle apparaisse ici.</p>';
      return;
    }
    const limite = Date.now() + 14 * 86400000;
    const parJour = new Map();
    r.series.forEach((s) => s.diffusions.forEach((d) => {
      if (d.a > limite) return;
      const jour = new Date(d.a); jour.setHours(0, 0, 0, 0);
      const k = jour.getTime();
      if (!parJour.has(k)) parJour.set(k, []);
      parJour.get(k).push({ s, d });
    }));
    const aujourdhui = new Date(); aujourdhui.setHours(0, 0, 0, 0);
    const libelleJour = (k) => {
      const diff = Math.round((k - aujourdhui.getTime()) / 86400000);
      const d = new Date(k);
      const base = `${JOURS[d.getDay()]} ${d.getDate()} ${MOIS[d.getMonth()]}`;
      return diff === 0 ? `Aujourd’hui · ${base}` : diff === 1 ? `Demain · ${base}` : base;
    };
    const jours = [...parJour.keys()].sort((a, b) => a - b);
    let html = '';
    if (!jours.length) html += '<p class="x-muted">Aucun épisode annoncé dans les 14 prochains jours.</p>';
    jours.forEach((k) => {
      html += `<div class="x-day"><div class="x-day-title">${libelleJour(k)}</div>`;
      parJour.get(k).sort((a, b) => a.d.a - b.d.a).forEach(({ s, d }) => {
        const h = new Date(d.a);
        html += `<div class="x-air">
          ${s.affiche ? `<img src="${escapeHtml(s.affiche)}" alt="" />` : '<div class="x-air-ph"></div>'}
          <div class="x-air-txt"><b>${escapeHtml(s.titre)}</b><span>Épisode ${d.episode}${s.totalEpisodes ? ` / ${s.totalEpisodes}` : ''}</span>
          <span class="x-muted">${s.origines.map((o) => (o.type === 'carnet' ? 'carnet' : 'bibliothèque')).filter((v, i, t) => t.indexOf(v) === i).join(' · ')}</span></div>
          <div class="x-time">${String(h.getHours()).padStart(2, '0')}:${String(h.getMinutes()).padStart(2, '0')}</div>
        </div>`;
      });
      html += '</div>';
    });
    const enCours = r.series.filter((s) => s.statut === 'RELEASING');
    const sansDate = enCours.filter((s) => !s.diffusions.length);
    if (sansDate.length) {
      html += `<div class="x-day"><div class="x-day-title">En cours, date du prochain épisode inconnue</div>${sansDate.map((s) => `<div class="x-air small"><div class="x-air-txt"><b>${escapeHtml(s.titre)}</b></div></div>`).join('')}</div>`;
    }
    const bientot = r.series.filter((s) => s.statut === 'NOT_YET_RELEASED');
    if (bientot.length) {
      html += `<div class="x-day"><div class="x-day-title">Pas encore commencées</div>${bientot.map((s) => {
        const premier = s.diffusions[0];
        return `<div class="x-air small"><div class="x-air-txt"><b>${escapeHtml(s.titre)}</b>${premier ? `<span>début le ${new Date(premier.a).toLocaleDateString('fr-FR')}</span>` : ''}</div></div>`;
      }).join('')}</div>`;
    }
    liste.innerHTML = html;
  }
  $('xCalMaj').addEventListener('click', () => chargerCalendrier(true));
  function ouvrirCal() { ouvrirPanneau('cal'); chargerCalendrier(false); }

  // ======================================================================
  //  3. Salon de visionnage synchronisé
  // ======================================================================

  const party = creerPanneau('party', 'Visionnage synchronisé',
    'Regardez le même épisode en même temps, chacun avec son propre fichier. Lecture, pause et position sont partagées. Passez par Tailscale (ou le même réseau).');
  party.corps.innerHTML = `
    <div id="xPartyOff">
      <label class="x-label">Ton nom dans le salon</label>
      <input id="xPartyNom" class="x-input" type="text" maxlength="24" />
      <div class="x-card">
        <h3>Créer un salon</h3>
        <p class="x-muted">Tes amis te rejoignent avec ton adresse et le code affiché.</p>
        <button id="xPartyHost" class="btn primary">${ico('plus')} Créer le salon</button>
      </div>
      <div class="x-card">
        <h3>Rejoindre un salon</h3>
        <input id="xPartyAdr" class="x-input" type="text" placeholder="Adresse de l’hôte (ex. 100.101.102.103)" />
        <input id="xPartyCode" class="x-input" type="text" inputmode="numeric" maxlength="6" placeholder="Code à 6 chiffres" />
        <button id="xPartyJoin" class="btn primary">Rejoindre</button>
      </div>
      <p id="xPartyErr" class="x-err"></p>
    </div>
    <div id="xPartyOn" class="hidden">
      <div class="x-card">
        <div id="xPartyInfo"></div>
        <div class="x-label">Dans le salon</div>
        <div id="xPartyMembres" class="x-chips"></div>
      </div>
      <div class="x-card">
        <div class="x-label">Discussion</div>
        <div id="xPartyChat" class="x-chat"></div>
        <div class="x-row"><input id="xPartyMsg" class="x-input" type="text" maxlength="300" placeholder="Écrire un message…" /><button id="xPartySend" class="btn ghost">Envoyer</button></div>
      </div>
      <p class="x-muted">Lance un épisode : il se lance aussi chez les autres s’ils ont la même série (repérée par AniList, ou par le titre) et le même numéro d’épisode.</p>
      <button id="xPartyQuit" class="btn ghost danger">Quitter le salon</button>
    </div>`;

  let salon = null; // { role, code, adresses, membres, decalage }
  let ignorerJusqua = 0; // on n’émet pas les évènements provoqués par une action reçue
  const ignorer = (ms = 900) => { ignorerJusqua = Date.now() + ms; };

  $('xPartyNom').value = localStorage.getItem('shelf-party-nom') || '';
  const nomSalon = () => {
    const n = $('xPartyNom').value.trim() || 'Moi';
    localStorage.setItem('shelf-party-nom', n);
    return n;
  };

  function rendreSalon() {
    $('xPartyOff').classList.toggle('hidden', !!salon);
    $('xPartyOn').classList.toggle('hidden', !salon);
    document.body.classList.toggle('x-in-party', !!salon);
    const btn = $('xPartyBtn');
    if (btn) btn.classList.toggle('x-live', !!salon);
    if (!salon) return;
    $('xPartyInfo').innerHTML = salon.role === 'hote'
      ? `<div class="x-label">Code du salon</div><div class="x-code">${salon.code}</div>
         <div class="x-label">Adresse à donner</div>
         ${salon.adresses.length ? salon.adresses.map((a) => `<div class="x-addr">${a.adresse}${a.tailscale ? ' <span class="x-tag">Tailscale</span>' : ' <span class="x-muted">réseau local</span>'}</div>`).join('') : '<p class="x-muted">Aucune adresse réseau trouvée.</p>'}
         <p class="x-muted">Si Windows demande l’autorisation du pare-feu pour Shelf, accepte pour les réseaux privés.</p>`
      : `<div class="x-label">Salon de</div><div class="x-code">${escapeHtml(salon.hote || '')}</div>`;
    $('xPartyMembres').innerHTML = (salon.membres || []).map((m) => `<span class="x-chip">${escapeHtml(m)}</span>`).join('');
  }

  function ajouterChat(de, texte, systeme) {
    const chat = $('xPartyChat');
    const el = document.createElement('div');
    el.className = systeme ? 'x-msg sys' : 'x-msg';
    el.innerHTML = systeme ? escapeHtml(texte) : `<b>${escapeHtml(de)}</b> ${escapeHtml(texte)}`;
    chat.appendChild(el);
    chat.scrollTop = chat.scrollHeight;
  }

  function erreurSalon(e) {
    $('xPartyErr').textContent = String(e && e.message ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  $('xPartyHost').addEventListener('click', async () => {
    $('xPartyErr').textContent = '';
    try {
      const r = await window.api.partyHost(nomSalon());
      salon = { role: 'hote', code: r.code, adresses: r.adresses, membres: r.membres, decalage: 0 };
      $('xPartyChat').innerHTML = '';
      ajouterChat('', 'Salon ouvert. Donne le code et ton adresse à tes amis.', true);
      rendreSalon();
    } catch (e) { erreurSalon(e); }
  });

  $('xPartyJoin').addEventListener('click', async () => {
    $('xPartyErr').textContent = '';
    const b = $('xPartyJoin');
    b.disabled = true;
    try {
      localStorage.setItem('shelf-party-adr', $('xPartyAdr').value.trim());
      const evt = await window.api.partyJoin($('xPartyAdr').value, $('xPartyCode').value, nomSalon());
      salon = { role: 'invite', hote: evt.hote, membres: evt.membres, decalage: Date.now() - evt.maintenant };
      $('xPartyChat').innerHTML = '';
      ajouterChat('', `Tu as rejoint le salon de ${evt.hote}.`, true);
      rendreSalon();
      if (evt.etat && evt.etat.episode) appliquerEpisode(evt.etat.episode, evt.etat);
    } catch (e) { erreurSalon(e); }
    b.disabled = false;
  });
  $('xPartyAdr').value = localStorage.getItem('shelf-party-adr') || '';

  $('xPartyQuit').addEventListener('click', async () => {
    await window.api.partyClose();
    salon = null;
    rendreSalon();
  });

  const envoyerMsg = () => {
    const t = $('xPartyMsg').value.trim();
    if (!t || !salon) return;
    window.api.partyAction({ type: 'message', texte: t });
    ajouterChat(nomSalon(), t);
    $('xPartyMsg').value = '';
  };
  $('xPartySend').addEventListener('click', envoyerMsg);
  $('xPartyMsg').addEventListener('keydown', (e) => { if (e.key === 'Enter') envoyerMsg(); });

  // Description portable de l’épisode en cours : chacun a son propre fichier.
  function episodeCourant() {
    const show = library.shows[playerShowId];
    if (!show) return null;
    const ep = show.episodes.find((e) => e.path === playerEpPath);
    if (!ep) return null;
    return {
      titre: show.title,
      aniId: show.meta && show.meta.source !== 'kitsu' ? show.meta.aniId || null : null,
      idMal: show.meta ? show.meta.idMal || null : null,
      saison: ep.season != null ? ep.season : null,
      numero: ep.epNum != null ? ep.epNum : null,
      nom: ep.name,
    };
  }

  function trouverLocal(d) {
    const shows = Object.values(library.shows);
    let show = null;
    if (d.aniId) show = shows.find((s) => s.meta && s.meta.source !== 'kitsu' && s.meta.aniId === d.aniId);
    if (!show && d.idMal) show = shows.find((s) => s.meta && s.meta.idMal === d.idMal);
    if (!show) show = shows.find((s) => norm(s.title) === norm(d.titre));
    if (!show) return null;
    let ep = null;
    if (d.numero != null) {
      ep = show.episodes.find((e) => e.epNum === d.numero && (d.saison == null || e.season == null || e.season === d.saison))
        || show.episodes.find((e) => e.epNum === d.numero);
    }
    if (!ep) ep = show.episodes.find((e) => norm(e.name) === norm(d.nom));
    return ep ? { show, ep } : null;
  }

  const tempsCompense = (etat) => {
    if (!etat || !etat.lecture || !etat.a || !salon) return etat ? etat.t || 0 : 0;
    const ecart = (Date.now() - salon.decalage - etat.a) / 1000;
    return (etat.t || 0) + Math.max(0, Math.min(ecart, 5));
  };

  function appliquerEpisode(d, etat) {
    const local = trouverLocal(d);
    const libelle = `${d.titre}${d.numero != null ? ` · épisode ${d.numero}` : ''}`;
    if (!local) {
      toast(`Épisode introuvable chez toi : ${libelle}`, 6000);
      ajouterChat('', `Introuvable dans ta bibliothèque : ${libelle}`, true);
      return;
    }
    if (playerEpPath === local.ep.path) { if (etat) appliquerEtat(etat); return; }
    ignorer(2500);
    window.pendingSeek = { path: local.ep.path, t: tempsCompense(etat) };
    window.closeExtras();
    startPlayback(local.show.id, local.ep.path).then(() => {
      if (etat) setTimeout(() => { ignorer(); if (etat.lecture) video.play().catch(() => {}); else video.pause(); }, 400);
    });
  }

  function appliquerEtat(etat) {
    if (!playerEpPath) return;
    ignorer();
    const t = tempsCompense(etat);
    if (Math.abs(video.currentTime - t) > 0.8) video.currentTime = t;
    if (etat.lecture && video.paused) video.play().catch(() => {});
    if (!etat.lecture && !video.paused) video.pause();
  }

  window.api.onPartyEvent((evt) => {
    if (!salon) return;
    switch (evt.type) {
      case 'arrivee':
        salon.membres = evt.membres;
        ajouterChat('', `${evt.nom} a rejoint le salon.`, true);
        toast(`${evt.nom} a rejoint le salon`);
        rendreSalon();
        // L’hôte renvoie l’état courant pour que le nouveau venu se cale.
        if (salon.role === 'hote' && playerEpPath) {
          const d = episodeCourant();
          if (d) {
            window.api.partyAction({ type: 'episode', episode: d })
              .then(() => window.api.partyAction({ type: 'etat', lecture: !video.paused, t: video.currentTime }));
          }
        }
        break;
      case 'depart':
        salon.membres = evt.membres;
        ajouterChat('', `${evt.nom} est parti.`, true);
        rendreSalon();
        break;
      case 'message':
        ajouterChat(evt.de, evt.texte || '');
        if (!playerView.classList.contains('hidden') || panneaux.party.panneau.classList.contains('hidden')) toast(`${evt.de} : ${evt.texte}`);
        break;
      case 'episode':
        if (evt.episode) { ajouterChat('', `${evt.de} lance ${evt.episode.titre}${evt.episode.numero != null ? ` · ép. ${evt.episode.numero}` : ''}.`, true); appliquerEpisode(evt.episode, null); }
        break;
      case 'etat':
        appliquerEtat(evt);
        break;
      case 'fin':
        toast('Le salon est fermé.');
        salon = null;
        rendreSalon();
        break;
      default:
        break;
    }
  });

  // Évènements locaux → salon.
  let dernierEnvoiEp = null;
  video.addEventListener('loadedmetadata', () => {
    if (!salon) return;
    const d = episodeCourant();
    if (!d) return;
    const cle = playerEpPath;
    if (Date.now() < ignorerJusqua) { dernierEnvoiEp = cle; return; }
    if (cle === dernierEnvoiEp) return;
    dernierEnvoiEp = cle;
    window.api.partyAction({ type: 'episode', episode: d });
  });
  const envoyerEtat = () => {
    if (!salon || !playerEpPath || Date.now() < ignorerJusqua) return;
    window.api.partyAction({ type: 'etat', lecture: !video.paused, t: video.currentTime });
  };
  video.addEventListener('play', envoyerEtat);
  video.addEventListener('pause', () => { if (!video.ended) envoyerEtat(); });
  video.addEventListener('seeked', envoyerEtat);
  video.addEventListener('emptied', () => { dernierEnvoiEp = null; });

  function ouvrirSalon() { ouvrirPanneau('party'); rendreSalon(); }

  // ======================================================================
  //  4. Wrapped — le bilan de l’année
  // ======================================================================

  const wrap = document.createElement('div');
  wrap.id = 'xWrapped';
  wrap.className = 'x-wrapped hidden';
  document.body.appendChild(wrap);
  let diapo = 0;
  let diapos = [];

  function fermerWrapped() { wrap.classList.add('hidden'); }

  function calculerWrapped(annee) {
    const h = (library.history || []).filter((e) => e.watchedAt && new Date(e.watchedAt).getFullYear() === annee);
    if (!h.length) return null;
    h.sort((a, b) => a.watchedAt - b.watchedAt);
    const sec = h.reduce((s, e) => s + (e.durationSec || 0), 0);
    const avecDuree = h.filter((e) => e.durationSec);
    const moyenne = avecDuree.length ? sec / avecDuree.length : 24 * 60;
    const estimees = sec + (h.length - avecDuree.length) * moyenne;

    const parSerie = new Map();
    h.forEach((e) => {
      const k = e.showId || e.showTitle;
      const r = parSerie.get(k) || { titre: e.showTitle, showId: e.showId, n: 0, sec: 0 };
      r.n++; r.sec += e.durationSec || moyenne; r.titre = e.showTitle || r.titre;
      parSerie.set(k, r);
    });
    const top = [...parSerie.values()].sort((a, b) => b.n - a.n).slice(0, 5);

    const genres = new Map();
    parSerie.forEach((r) => {
      const show = r.showId && library.shows[r.showId];
      ((show && show.meta && show.meta.genres) || []).forEach((g) => genres.set(g, (genres.get(g) || 0) + r.n));
    });
    const topGenres = [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);

    const mois = Array(12).fill(0);
    const jours = Array(7).fill(0);
    const parJour = new Map();
    h.forEach((e) => {
      const d = new Date(e.watchedAt);
      mois[d.getMonth()]++;
      jours[d.getDay()]++;
      const k = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      parJour.set(k, (parJour.get(k) || 0) + 1);
    });
    const meilleurMois = mois.indexOf(Math.max(...mois));
    const meilleurJour = jours.indexOf(Math.max(...jours));

    const joursTries = [...parJour.keys()].sort((a, b) => a - b);
    let serie = 0; let maxSerie = 0; let prec = null;
    joursTries.forEach((k) => {
      const ecart = prec == null ? null : Math.round((k - prec) / 86400000);
      serie = ecart === 1 ? serie + 1 : 1;
      maxSerie = Math.max(maxSerie, serie);
      prec = k;
    });
    let marathon = null;
    parJour.forEach((n, k) => { if (!marathon || n > marathon.n) marathon = { n, k }; });

    // Séries terminées cette année : tous les épisodes vus, le dernier pendant l’année.
    const finies = Object.values(library.shows).filter((s) => {
      if (!s.episodes.length || !s.episodes.every((e) => e.watched)) return false;
      const dernier = Math.max(...s.episodes.map((e) => e.watchedAt || 0));
      return dernier && new Date(dernier).getFullYear() === annee;
    }).map((s) => s.title);

    return {
      annee, episodes: h.length, secondes: estimees, series: parSerie.size, top, topGenres,
      mois, meilleurMois, meilleurJour, joursActifs: parJour.size, maxSerie, marathon,
      premier: h[0], dernier: h[h.length - 1], finies,
    };
  }

  const affiche = (showId) => {
    const s = showId && library.shows[showId];
    return s && s.poster ? fileUrl(s.poster) : null;
  };

  function construireDiapos(w) {
    const heures = Math.round(w.secondes / 3600);
    const jourComplet = (w.secondes / 86400).toFixed(1);
    const nomMois = MOIS[w.meilleurMois];
    const maxMois = Math.max(...w.mois) || 1;
    const t1 = w.top[0];
    const l = [];
    l.push(`<div class="x-w-kicker">Shelf Wrapped</div><div class="x-w-big">${w.annee}</div><p>Ton année en anime, épisode par épisode.</p>`);
    l.push(`<div class="x-w-kicker">Cette année tu as regardé</div><div class="x-w-big">${heures} h</div><p>soit ${jourComplet} jours entiers devant tes séries, sur ${w.episodes} épisodes.</p>`);
    l.push(`<div class="x-w-kicker">Tu as suivi</div><div class="x-w-big">${w.series}</div><p>série${w.series > 1 ? 's' : ''} différente${w.series > 1 ? 's' : ''}${w.finies.length ? `, et tu en as terminé ${w.finies.length} : ${w.finies.slice(0, 4).map(escapeHtml).join(', ')}${w.finies.length > 4 ? '…' : ''}` : ''}.</p>`);
    if (t1) {
      const img = affiche(t1.showId);
      l.push(`<div class="x-w-kicker">Ta série de l’année</div>${img ? `<img class="x-w-poster" src="${img}" alt="" />` : ''}<div class="x-w-title">${escapeHtml(t1.titre)}</div><p>${t1.n} épisodes, environ ${Math.round(t1.sec / 3600)} h.</p>`);
    }
    if (w.top.length > 1) {
      l.push(`<div class="x-w-kicker">Ton top ${w.top.length}</div><ol class="x-w-top">${w.top.map((r) => `<li><span>${escapeHtml(r.titre)}</span><b>${r.n} ép.</b></li>`).join('')}</ol>`);
    }
    if (w.topGenres.length) {
      l.push(`<div class="x-w-kicker">Ton genre préféré</div><div class="x-w-title">${escapeHtml(w.topGenres[0][0])}</div><p>${w.topGenres.slice(1).map((g) => escapeHtml(g[0])).join(' et ') ? `suivi de ${w.topGenres.slice(1).map((g) => escapeHtml(g[0])).join(' et ')}.` : ''}</p>`);
    }
    l.push(`<div class="x-w-kicker">Ton mois le plus chargé</div><div class="x-w-title">${nomMois}</div>
      <div class="x-w-bars">${w.mois.map((n, i) => `<div class="x-w-bar${i === w.meilleurMois ? ' on' : ''}" style="height:${Math.max(4, Math.round((n / maxMois) * 100))}%" title="${n} ép."><span>${MOIS[i].slice(0, 3)}</span></div>`).join('')}</div>
      <p>${w.mois[w.meilleurMois]} épisodes. Et c’est le ${JOURS[w.meilleurJour]} que tu regardes le plus.</p>`);
    l.push(`<div class="x-w-kicker">Ta plus longue série de jours</div><div class="x-w-big">${w.maxSerie} j</div><p>d’affilée avec au moins un épisode. ${w.joursActifs} jours actifs dans l’année.</p>`);
    if (w.marathon) {
      const d = new Date(w.marathon.k);
      l.push(`<div class="x-w-kicker">Ton plus gros marathon</div><div class="x-w-big">${w.marathon.n}</div><p>épisodes le ${d.getDate()} ${MOIS[d.getMonth()]}. Respect.</p>`);
    }
    l.push(`<div class="x-w-kicker">Tout a commencé avec</div><div class="x-w-title">${escapeHtml(w.premier.showTitle || '')}</div><p>${escapeHtml(w.premier.name || '')}, le ${new Date(w.premier.watchedAt).toLocaleDateString('fr-FR')}.</p><p class="x-muted">Et le dernier en date : ${escapeHtml(w.dernier.showTitle || '')}.</p>`);
    l.push(`<div class="x-w-kicker">${w.annee} en résumé</div>
      <div class="x-w-grid"><div><b>${heures} h</b><span>visionnées</span></div><div><b>${w.episodes}</b><span>épisodes</span></div>
      <div><b>${w.series}</b><span>séries</span></div><div><b>${w.maxSerie} j</b><span>série record</span></div></div>
      ${t1 ? `<p>Série de l’année : <b>${escapeHtml(t1.titre)}</b></p>` : ''}`);
    return l;
  }

  function afficherDiapo() {
    wrap.querySelector('.x-w-slide').innerHTML = diapos[diapo];
    wrap.querySelector('.x-w-slide').classList.remove('anim');
    void wrap.offsetWidth;
    wrap.querySelector('.x-w-slide').classList.add('anim');
    wrap.querySelector('.x-w-dots').innerHTML = diapos.map((_, i) => `<span class="${i === diapo ? 'on' : ''}"></span>`).join('');
    wrap.querySelector('.x-w-prev').disabled = diapo === 0;
    wrap.querySelector('.x-w-next').textContent = diapo === diapos.length - 1 ? 'Fermer' : 'Suivant';
  }

  function ouvrirWrapped(anneeVoulue) {
    const annees = [...new Set((library.history || []).filter((e) => e.watchedAt).map((e) => new Date(e.watchedAt).getFullYear()))].sort((a, b) => b - a);
    if (!annees.length) { toast('Pas encore d’historique de visionnage : regarde quelques épisodes d’abord !'); return; }
    const annee = annees.includes(anneeVoulue) ? anneeVoulue : annees[0];
    const w = calculerWrapped(annee);
    diapos = construireDiapos(w);
    diapo = 0;
    wrap.innerHTML = `
      <div class="x-w-card">
        <div class="x-w-top-bar">
          <select class="x-w-year">${annees.map((a) => `<option value="${a}"${a === annee ? ' selected' : ''}>${a}</option>`).join('')}</select>
          <div class="x-w-dots"></div>
          <button class="close-btn x-w-close" title="Fermer">${ico('close')}</button>
        </div>
        <div class="x-w-slide"></div>
        <div class="x-w-nav"><button class="btn ghost x-w-prev">Précédent</button><button class="btn primary x-w-next">Suivant</button></div>
      </div>`;
    wrap.querySelector('.x-w-close').addEventListener('click', fermerWrapped);
    wrap.querySelector('.x-w-prev').addEventListener('click', () => { if (diapo > 0) { diapo--; afficherDiapo(); } });
    wrap.querySelector('.x-w-next').addEventListener('click', () => {
      if (diapo < diapos.length - 1) { diapo++; afficherDiapo(); } else fermerWrapped();
    });
    wrap.querySelector('.x-w-year').addEventListener('change', (e) => ouvrirWrapped(Number(e.target.value)));
    window.closeExtras();
    if (typeof closeStats === 'function') closeStats();
    wrap.classList.remove('hidden');
    afficherDiapo();
  }
  wrap.addEventListener('click', (e) => { if (e.target === wrap) fermerWrapped(); });
  document.addEventListener('keydown', (e) => {
    if (wrap.classList.contains('hidden')) return;
    if (e.key === 'ArrowRight') wrap.querySelector('.x-w-next').click();
    if (e.key === 'ArrowLeft') wrap.querySelector('.x-w-prev').click();
  });

  // ======================================================================
  //  Points d’entrée : barre du haut, profil, palette (Ctrl K)
  // ======================================================================

  const actions = document.querySelector('.topbar .actions');
  const ref = $('profileBtn');
  [
    ['xSubsBtn', 'search', 'Rechercher une réplique dans les sous-titres', ouvrirSous],
    ['xCalBtn', 'calendar', 'Calendrier des sorties', ouvrirCal],
    ['xPartyBtn', 'users', 'Visionnage synchronisé avec des amis', ouvrirSalon],
  ].forEach(([id, icone, titre, fn]) => {
    const b = document.createElement('button');
    b.id = id;
    b.className = 'btn ghost x-icon-btn';
    b.title = titre;
    b.innerHTML = ico(icone);
    b.addEventListener('click', fn);
    actions.insertBefore(b, ref);
  });

  const titreProfil = document.querySelector('#statsPanel .stats-title-main');
  if (titreProfil) {
    const b = document.createElement('button');
    b.className = 'btn primary small x-wrapped-btn';
    b.textContent = `Mon Wrapped ${new Date().getFullYear()}`;
    b.addEventListener('click', () => ouvrirWrapped(new Date().getFullYear()));
    titreProfil.insertAdjacentElement('afterend', b);
  }

  window.extraPaletteCommands = [
    { label: 'Rechercher dans les sous-titres', hint: 'recherche', run: ouvrirSous },
    { label: 'Calendrier des sorties', hint: 'panneau', run: ouvrirCal },
    { label: 'Visionnage synchronisé (salon)', hint: 'amis', run: ouvrirSalon },
    { label: `Mon Wrapped ${new Date().getFullYear()}`, hint: 'bilan', run: () => ouvrirWrapped(new Date().getFullYear()) },
  ];

  window.shelfExtras = { ouvrirSous, ouvrirCal, ouvrirSalon, ouvrirWrapped, calculerWrapped };
})();
