const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getLibrary: () => ipcRenderer.invoke('get-library'),
  rescan: () => ipcRenderer.invoke('rescan'),
  peekLibrary: () => ipcRenderer.invoke('peek-library'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  addFolder: (folderPath) => ipcRenderer.invoke('add-folder', folderPath),
  removeFolder: (folderPath) => ipcRenderer.invoke('remove-folder', folderPath),
  toggleWatched: (showId, episodePath) => ipcRenderer.invoke('toggle-watched', showId, episodePath),
  setWatched: (showId, episodePath, watched) => ipcRenderer.invoke('set-watched', showId, episodePath, watched),
  markAllWatched: (showId, watched) => ipcRenderer.invoke('mark-all-watched', showId, watched),
  playEpisode: (filePath) => ipcRenderer.invoke('play-episode', filePath),
  setResume: (showId, episodePath, timecode) => ipcRenderer.invoke('set-resume', showId, episodePath, timecode),
  setResumeSec: (showId, episodePath, seconds, timecode) =>
    ipcRenderer.invoke('set-resume-sec', showId, episodePath, seconds, timecode),
  setDuration: (showId, episodePath, durationSec) => ipcRenderer.invoke('set-duration', showId, episodePath, durationSec),
  readSubtitle: (filePath) => ipcRenderer.invoke('read-subtitle', filePath),
  setPoster: (showId) => ipcRenderer.invoke('set-poster', showId),
  setTitle: (showId, title) => ipcRenderer.invoke('set-title', showId, title),
  setShowNotes: (showId, notes) => ipcRenderer.invoke('set-show-notes', showId, notes),
  setShowRating: (showId, rating) => ipcRenderer.invoke('set-show-rating', showId, rating),
  setShowTags: (showId, tags) => ipcRenderer.invoke('set-show-tags', showId, tags),
  searchMetadata: (query) => ipcRenderer.invoke('search-metadata', query),
  applyMetadata: (showId, candidate) => ipcRenderer.invoke('apply-metadata', showId, candidate),
  clearMetadata: (showId) => ipcRenderer.invoke('clear-metadata', showId),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  exportLibrary: () => ipcRenderer.invoke('export-library'),
  importLibrary: () => ipcRenderer.invoke('import-library'),
  deleteShow: (showId) => ipcRenderer.invoke('delete-show', showId),
  deleteWatchedInShow: (showId) => ipcRenderer.invoke('delete-watched-in-show', showId),
  deleteAllWatched: () => ipcRenderer.invoke('delete-all-watched'),
  updateSettings: (partial) => ipcRenderer.invoke('update-settings', partial),
  selectBackground: () => ipcRenderer.invoke('select-background'),
  clearBackground: () => ipcRenderer.invoke('clear-background'),
  getProfiles: () => ipcRenderer.invoke('get-profiles'),
  addProfile: (name) => ipcRenderer.invoke('add-profile', name),
  renameProfile: (id, name) => ipcRenderer.invoke('rename-profile', id, name),
  setActiveProfile: (id) => ipcRenderer.invoke('set-active-profile', id),
  deleteProfile: (id) => ipcRenderer.invoke('delete-profile', id),
  addNotebookEntry: (profileId) => ipcRenderer.invoke('add-notebook-entry', profileId),
  toggleNotebookWatched: (id) => ipcRenderer.invoke('toggle-notebook-watched', id),
  setNotebookTitle: (id, title) => ipcRenderer.invoke('set-notebook-title', id, title),
  setNotebookImage: (id) => ipcRenderer.invoke('set-notebook-image', id),
  applyNotebookMetadata: (id, candidate) => ipcRenderer.invoke('apply-notebook-metadata', id, candidate),
  clearNotebookMetadata: (id) => ipcRenderer.invoke('clear-notebook-metadata', id),
  deleteNotebookEntry: (id) => ipcRenderer.invoke('delete-notebook-entry', id),
  forgetHistoryEntry: (entryPath) => ipcRenderer.invoke('forget-history-entry', entryPath),
  clearArchivedHistory: () => ipcRenderer.invoke('clear-archived-history'),
  setDiscordPresence: (enabled) => ipcRenderer.invoke('set-discord-presence', enabled),
  setDiscordShowTitle: (show) => ipcRenderer.invoke('set-discord-show-title', show),
  getDiscordStatus: () => ipcRenderer.invoke('get-discord-status'),
  updateDiscordActivity: (info) => ipcRenderer.invoke('update-discord-activity', info),
  clearDiscordActivity: () => ipcRenderer.invoke('clear-discord-activity'),
  resolveSkip: (showId, episodePath) => ipcRenderer.invoke('resolve-skip', showId, episodePath),
  setIntroRange: (showId, start, end) => ipcRenderer.invoke('set-intro-range', showId, start, end),
  planOrganise: () => ipcRenderer.invoke('plan-organise'),
  applyOrganise: (plan) => ipcRenderer.invoke('apply-organise', plan),
  discordStorageStatus: () => ipcRenderer.invoke('discord-storage-status'),
  discordStorageConnect: (token) => ipcRenderer.invoke('discord-storage-connect', token),
  discordStorageSelectForum: (forum) => ipcRenderer.invoke('discord-storage-select-forum', forum),
  discordStorageForget: () => ipcRenderer.invoke('discord-storage-forget'),
  discordStorageCatalog: () => ipcRenderer.invoke('discord-storage-catalog'),
  discordStorageDownload: (keys) => ipcRenderer.invoke('discord-storage-download', keys),
  discordStorageCancel: () => ipcRenderer.invoke('discord-storage-cancel'),
  onDiscordDownload: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('discord-download', listener);
    return () => ipcRenderer.removeListener('discord-download', listener);
  },
  discordUserAppStatus: () => ipcRenderer.invoke('discord-user-app-status'),
  discordUserAppEnable: (enabled) => ipcRenderer.invoke('discord-user-app-enable', enabled),
  onDiscordUserAppStatus: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('discord-user-app-status', listener);
    return () => ipcRenderer.removeListener('discord-user-app-status', listener);
  },
  addBookmark: (showId, episodePath, seconds, note) =>
    ipcRenderer.invoke('add-bookmark', showId, episodePath, seconds, note),
  removeBookmark: (showId, episodePath, bookmarkId) =>
    ipcRenderer.invoke('remove-bookmark', showId, episodePath, bookmarkId),
  saveResumeThumb: (showId, episodePath, dataUrl) =>
    ipcRenderer.invoke('save-resume-thumb', showId, episodePath, dataUrl),
  setShowPace: (showId, perDay) => ipcRenderer.invoke('set-show-pace', showId, perDay),
  translateLibrary: () => ipcRenderer.invoke('translate-library'),
  onTranslateProgress: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('translate-progress', listener);
    return () => ipcRenderer.removeListener('translate-progress', listener);
  },
  getMobileStatus: () => ipcRenderer.invoke('get-mobile-status'),
  setMobileAccess: (enabled) => ipcRenderer.invoke('set-mobile-access', enabled),
  setMobilePort: (port) => ipcRenderer.invoke('set-mobile-port', port),
  regenerateMobilePin: () => ipcRenderer.invoke('regenerate-mobile-pin'),
  onNotebookChanged: (callback) => {
    const listener = (event, notebook) => callback(notebook);
    ipcRenderer.on('notebook-changed', listener);
    return () => ipcRenderer.removeListener('notebook-changed', listener);
  },
  onScanProgress: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('scan-progress', listener);
    return () => ipcRenderer.removeListener('scan-progress', listener);
  },
  onWindowFocused: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('window-focused', listener);
    return () => ipcRenderer.removeListener('window-focused', listener);
  },
  updateStatus: () => ipcRenderer.invoke('update-status'),
  updateCheck: () => ipcRenderer.invoke('update-check'),
  updateDownload: () => ipcRenderer.invoke('update-download'),
  updateInstall: () => ipcRenderer.invoke('update-install'),
  onUpdateStatus: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },
  franimeSearch: (query) => ipcRenderer.invoke('franime-search', query),
  franimeAnime: (slug) => ipcRenderer.invoke('franime-anime', slug),
  franimeEpisodes: (slug, saisonPath) => ipcRenderer.invoke('franime-episodes', slug, saisonPath),
  franimeStartDownload: (params) => ipcRenderer.invoke('franime-start-download', params),
  franimeCancelDownloads: () => ipcRenderer.invoke('franime-cancel-downloads'),
  onFranimeEvent: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('franime-event', listener);
    return () => ipcRenderer.removeListener('franime-event', listener);
  },
});
