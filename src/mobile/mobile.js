// Mobile companion for "Mon carnet". Talks to the desktop app over the LAN;
// every request carries the PIN, which is kept in localStorage once accepted.

const PIN_KEY = 'shelf.pin';
const PROFILE_KEY = 'shelf.profile';

let pin = localStorage.getItem(PIN_KEY) || '';
let entries = [];
let profiles = [];
let activeProfileId = localStorage.getItem(PROFILE_KEY) || null;
let activeTab = 'all';
let searchResults = [];
let searchNotice = null;

const el = (id) => document.getElementById(id);

// Inline reference to a symbol from the sprite in index.html.
function icon(name, extra) {
  return `<svg class="ico${extra ? ' ' + extra : ''}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : str;
  return div.innerHTML;
}

let toastTimer = null;
function toast(message) {
  const node = el('toast');
  node.textContent = message;
  node.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('hidden'), 2600);
}

async function api(pathname, options = {}) {
  const response = await fetch(`/api${pathname}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Shelf-Pin': pin,
      ...(options.headers || {}),
    },
  });
  if (response.status === 401) {
    signOut('Code refusé. Ressaisis-le.');
    throw new Error('unauthorised');
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Erreur ${response.status}`);
  return payload;
}

// ---------- Auth ----------

function showApp() {
  el('authView').classList.add('hidden');
  el('appView').classList.remove('hidden');
}

function signOut(message) {
  pin = '';
  localStorage.removeItem(PIN_KEY);
  el('appView').classList.add('hidden');
  el('authView').classList.remove('hidden');
  el('authError').textContent = message || '';
  el('pinInput').value = '';
}

async function tryPin(candidate) {
  const previous = pin;
  pin = candidate;
  try {
    await api('/auth', { method: 'POST', body: '{}' });
    localStorage.setItem(PIN_KEY, candidate);
    el('authError').textContent = '';
    showApp();
    await refresh();
    return true;
  } catch (e) {
    pin = previous;
    if (e.message !== 'unauthorised') el('authError').textContent = e.message;
    return false;
  }
}

el('pinSubmit').addEventListener('click', async () => {
  const value = el('pinInput').value.trim();
  if (value.length !== 6) {
    el('authError').textContent = 'Le code fait 6 chiffres.';
    return;
  }
  el('authError').textContent = '';
  await tryPin(value);
});

el('pinInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') el('pinSubmit').click();
});

el('logoutBtn').addEventListener('click', () => signOut(''));

// ---------- Notebook ----------

function profileEntries() {
  return entries.filter((e) => e.profileId === activeProfileId);
}

function visibleEntries() {
  const scoped = profileEntries();
  if (activeTab === 'todo') return scoped.filter((e) => !e.watched);
  if (activeTab === 'done') return scoped.filter((e) => e.watched);
  return scoped;
}

function renderProfileBar() {
  const bar = el('profileBar');
  bar.innerHTML = '';
  // A single notebook needs no selector.
  if (profiles.length < 2) return;

  profiles.forEach((profile) => {
    const count = entries.filter((e) => e.profileId === profile.id).length;
    const chip = document.createElement('button');
    chip.className = 'm-profile' + (profile.id === activeProfileId ? ' active' : '');
    chip.style.setProperty('--profile-color', profile.color || '#4fd1c5');
    chip.innerHTML = `
      <span class="m-profile-dot"></span>
      ${escapeHtml(profile.name)}
      <span class="m-profile-count">${count}</span>
    `;
    chip.addEventListener('click', () => {
      activeProfileId = profile.id;
      localStorage.setItem(PROFILE_KEY, profile.id);
      renderProfileBar();
      renderEntries();
    });
    bar.appendChild(chip);
  });
}

function renderEntries() {
  const list = el('entryList');
  const shown = visibleEntries();
  const scoped = profileEntries();
  const done = scoped.filter((e) => e.watched).length;
  const current = profiles.find((p) => p.id === activeProfileId);

  el('summary').textContent =
    `${current && profiles.length > 1 ? current.name + ' — ' : ''}${done} / ${scoped.length} regardés`;
  el('listEmpty').classList.toggle('hidden', shown.length > 0);

  list.innerHTML = '';
  shown.forEach((entry, i) => {
    const row = document.createElement('div');
    row.className = 'entry' + (entry.watched ? ' done' : '');
    row.style.animationDelay = `${Math.min(i * 0.03, 0.3)}s`;

    const facts = entry.meta ? [
      entry.meta.averageScore ? `${icon('star', 'solid')} ${entry.meta.averageScore}` : null,
      entry.meta.seasonYear,
      entry.meta.format ? escapeHtml(entry.meta.format) : null,
      entry.meta.totalEpisodes ? `${entry.meta.totalEpisodes} ép.` : null,
    ].filter(Boolean) : [];

    row.innerHTML = `
      ${entry.hasImage
        ? `<img class="entry-cover" src="/api/image?id=${encodeURIComponent(entry.id)}&t=${Date.now()}" alt="" />`
        : `<div class="entry-cover placeholder">${icon('image')}</div>`}
      <div class="entry-info">
        <div class="entry-title">${escapeHtml(entry.title)}</div>
        ${facts.length
          ? `<div class="entry-facts">${facts.map((f) => `<span class="entry-fact">${f}</span>`).join('')}</div>`
          : ''}
      </div>
      <div class="entry-actions">
        <button class="check-btn ${entry.watched ? 'on' : ''}" title="Marquer comme vu">${icon('check')}</button>
        <button class="del-btn" title="Supprimer">${icon('close')}</button>
      </div>
    `;

    row.querySelector('.check-btn').addEventListener('click', async () => {
      try {
        const payload = await api(`/notebook/${encodeURIComponent(entry.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ watched: !entry.watched }),
        });
        absorb(payload);
      } catch (e) { toast(e.message); }
    });

    row.querySelector('.del-btn').addEventListener('click', async () => {
      if (!confirm(`Supprimer "${entry.title}" du carnet ?`)) return;
      try {
        absorb(await api(`/notebook/${encodeURIComponent(entry.id)}`, { method: 'DELETE' }));
        toast('Supprimé');
      } catch (e) { toast(e.message); }
    });

    list.appendChild(row);
  });
}

function absorb(payload) {
  entries = payload.entries || [];
  profiles = payload.profiles || [];
  const known = profiles.map((p) => p.id);
  // Follow the desktop's selection until the phone picks its own.
  if (!activeProfileId || !known.includes(activeProfileId)) {
    activeProfileId = known.includes(payload.activeProfileId) ? payload.activeProfileId : known[0] || null;
    if (activeProfileId) localStorage.setItem(PROFILE_KEY, activeProfileId);
  }
  renderProfileBar();
  renderEntries();
}

async function refresh() {
  try {
    absorb(await api('/notebook'));
  } catch (e) {
    if (e.message !== 'unauthorised') toast(e.message);
  }
}

document.querySelectorAll('.m-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    activeTab = tab.dataset.tab;
    document.querySelectorAll('.m-tab').forEach((t) => t.classList.toggle('active', t === tab));
    renderEntries();
  });
});

// ---------- AniList search ----------

function renderSearchState(text, isError) {
  el('searchResults').innerHTML =
    `<div class="search-state${isError ? ' error' : ''}">${escapeHtml(text)}</div>`;
}

async function runSearch() {
  const query = el('searchInput').value.trim();
  if (!query) return;

  el('searchPanel').classList.remove('hidden');
  el('searchPanelTitle').textContent = `Résultats — ${query}`;
  renderSearchState('Recherche en ligne…');

  try {
    const payload = await api(`/search?q=${encodeURIComponent(query)}`);
    searchResults = payload.results || [];
    searchNotice = payload.notice || null;
  } catch (e) {
    if (e.message !== 'unauthorised') renderSearchState(e.message, true);
    return;
  }

  if (searchResults.length === 0) {
    renderSearchState('Aucun résultat.', false);
    return;
  }

  const container = el('searchResults');
  container.innerHTML = '';
  if (searchNotice) {
    const note = document.createElement('div');
    note.className = 'search-state notice';
    note.textContent = searchNotice;
    container.appendChild(note);
  }
  searchResults.forEach((candidate, i) => {
    const card = document.createElement('div');
    card.className = 'result-card';
    card.style.animationDelay = `${Math.min(i * 0.04, 0.3)}s`;
    const bits = [
      candidate.seasonYear,
      candidate.format ? escapeHtml(candidate.format) : null,
      candidate.episodes ? `${candidate.episodes} ép.` : null,
      candidate.averageScore ? `${icon('star', 'solid')} ${candidate.averageScore}` : null,
    ].filter(Boolean).join(' · ');

    card.innerHTML = `
      ${candidate.coverUrl
        ? `<img class="result-cover" src="${escapeHtml(candidate.coverUrl)}" alt="" loading="lazy" />`
        : '<div class="result-cover"></div>'}
      <div class="result-info">
        <div class="result-title">${escapeHtml(candidate.title)}</div>
        <div class="result-sub">${bits}</div>
      </div>
      <span class="result-add">+</span>
    `;

    card.addEventListener('click', async () => {
      card.style.pointerEvents = 'none';
      try {
        absorb(await api('/notebook/anilist', {
          method: 'POST',
          body: JSON.stringify({ candidate, profileId: activeProfileId }),
        }));
        closeSearch();
        const target = profiles.find((p) => p.id === activeProfileId);
        toast(`« ${candidate.title} » ajouté${target && profiles.length > 1 ? ' à ' + target.name : ''}`);
      } catch (e) {
        toast(e.message);
        card.style.pointerEvents = '';
      }
    });

    container.appendChild(card);
  });
}

function closeSearch() {
  el('searchPanel').classList.add('hidden');
  el('searchInput').value = '';
  searchResults = [];
}

el('searchBtn').addEventListener('click', runSearch);
el('closeSearch').addEventListener('click', closeSearch);
el('searchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); runSearch(); }
});

el('manualAddBtn').addEventListener('click', async () => {
  const title = el('searchInput').value.trim() || prompt('Titre de l\'anime ?');
  if (!title) return;
  try {
    absorb(await api('/notebook', {
      method: 'POST',
      body: JSON.stringify({ title, profileId: activeProfileId }),
    }));
    closeSearch();
    toast(`« ${title} » ajouté`);
  } catch (e) { toast(e.message); }
});

// ---------- Boot ----------

(async function init() {
  if (pin) {
    const ok = await tryPin(pin);
    if (ok) return;
  }
  el('authView').classList.remove('hidden');
  el('pinInput').focus();
})();

// Pick up changes made on the PC while the phone stays open.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && pin && !el('appView').classList.contains('hidden')) refresh();
});
