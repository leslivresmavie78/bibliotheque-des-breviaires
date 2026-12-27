import { createAnalytics } from './analytics-core.js?v=quiz-mensuel-20261225';
import { noel2026Match, parseCSV, prepareBooks, normalize, filterBooks, searchCatalogue, awardOptions, LITERARY_AWARDS, FAMILIES, AUDIENCES, AGE_RANGES } from './catalogue-core.js?v=auteurs-groupes-20261223';
import { activeCriteria, withoutCriterion } from './ui-core.js?v=filtre-instagram-20261222';

const $ = id => document.getElementById(id);
let preferenceStorage;
try { preferenceStorage = window.localStorage; } catch {}
const analytics = createAnalytics({
  endpoint: $('analytics-config')?.content,
  storage: preferenceStorage,
  request: window.fetch?.bind(window),
  navigator: window.navigator
});
function setUpAnalytics() {
  const panel = $('analytics-choice'), footer = $('analytics-settings'), status = $('analytics-status');
  if (!analytics.enabled || !panel || !footer || !status) return;
  const refresh = () => {
    const choice = analytics.pref();
    panel.hidden = Boolean(choice);
    status.textContent = choice === 'yes' ? 'Statistiques autorisées sur cet appareil.'
      : choice === 'no' ? 'Statistiques refusées sur cet appareil.' : 'Statistiques désactivées tant que vous n’avez pas accepté.';
  };
  footer.hidden = false;
  for (const root of [panel, footer]) {
    for (const button of root.querySelectorAll('button[data-analytics-choice]')) {
      button.addEventListener('click', event => {
        if (!event.isTrusted) return;
        analytics.choose(button.dataset.analyticsChoice);
        refresh();
      });
    }
  }
  window.addEventListener('storage', refresh);
  for (const [id, label] of [['catalogue-nav','catalogue'],['publications-nav','actualites'],['club-nav','club'],['permanences-nav','permanences'],['selection-nav','liste']]) {
    $(id)?.addEventListener('click', event => { if (event.isTrusted) analytics.nav(label); });
  }
  document.addEventListener('quiz-metric',event=>analytics.quiz(event.detail?.phase,event.detail?.month));
  refresh();
  analytics.page();
}

const PAGE_SIZE = 24;
const STORAGE_KEY = 'breviaires-selection-v1';
const numberFormat = new Intl.NumberFormat('fr-FR');
const ratingFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
const defaults = () => ({ q: '', author: '', genre: '', audience: '', age: '', rating: '', award: '', year: '', reviews: false, instagram: false, noel2026: false, selection: false, sort: 'recent' });
let state = defaults(), browseState = null, books = [], byId = new Map(), filtered = [], page = 1, ready = false;
let featuredArrivalRank = new Map();
let selected = new Set(), debounce, toastTimer, activeBook = null, loading = false, restoreFocus = null, searchNotice = '';

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function icon(type) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('fill', 'none');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', type === 'bookmark' ? 'M6 4h12v17l-6-4-6 4V4Z' : 'M4 4h16v12H9l-5 4V4Z');
  path.setAttribute('stroke', 'currentColor'); path.setAttribute('stroke-width', '1.6'); path.setAttribute('stroke-linejoin', 'round');
  svg.append(path); return svg;
}

function notify(message) {
  clearTimeout(toastTimer); $('toast').textContent = message; $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3400);
}

function readSelection() {
  try {
    const values = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (Array.isArray(values)) return new Set(values.filter(x => typeof x === 'string'));
  } catch { /* Une sélection reste utilisable si le stockage du navigateur est indisponible. */ }
  return new Set();
}
selected = readSelection();

function writeSelection() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...selected])); }
  catch { notify('Votre sélection est gardée pour cette visite. Copiez votre liste pour la conserver.'); }
}

function stateFromURL() {
  const params = new URLSearchParams(location.search);
  const next = defaults();
  for (const key of ['q', 'author']) next[key] = (params.get(key) || '').slice(0, 250);
  if (FAMILIES.some(([value]) => value === params.get('genre'))) next.genre = params.get('genre');
  if (AUDIENCES.some(([value]) => value === params.get('public'))) next.audience = params.get('public') || '';
  if (params.get('genre') === 'jeunesse' && !next.audience) next.audience = 'jeunesse';
  if (params.get('age') === 'unknown' || AGE_RANGES.some(([value]) => value === params.get('age'))) next.age = params.get('age');
  if (['4', '4.5'].includes(params.get('rating'))) next.rating = params.get('rating');
  if (['any', 'other', ...LITERARY_AWARDS.map(([key]) => key)].includes(params.get('award'))) next.award = params.get('award');
  if (params.get('year') === 'unknown' || /^\d{4}$/.test(params.get('year') || '') && Number(params.get('year')) >= 1450 && Number(params.get('year')) <= new Date().getFullYear()) next.year = params.get('year');
  if (['recent', 'title', 'author', 'rating'].includes(params.get('sort'))) next.sort = params.get('sort');
  next.noel2026 = params.get('noel2026') === '1';
  next.instagram = params.get('instagram') === '1';
  next.reviews = params.get('reviews') === '1'; next.selection = params.get('selection') === '1';
  return next;
}

function syncURL() {
  // Rendering the catalogue in the background must not put stale filters on the home URL.
  if (!$('home-view').hidden && !$('book-dialog').open) return;
  const url = new URL(location.href); url.search = '';
  for (const key of ['q', 'author', 'genre', 'rating', 'award', 'year']) if (state[key]) url.searchParams.set(key, state[key]);
  if (state.audience) url.searchParams.set('public', state.audience);
  if (state.age) url.searchParams.set('age', state.age);
  if (state.noel2026) url.searchParams.set('noel2026', '1');
  if (state.reviews) url.searchParams.set('reviews', '1');
  if (state.instagram) url.searchParams.set('instagram', '1');
  if (state.selection) url.searchParams.set('selection', '1');
  if (state.sort !== 'recent') url.searchParams.set('sort', state.sort);
  history.replaceState(null, '', url);
}

function syncControls() {
  $('search').value = state.q; $('author').value = state.author; $('genre').value = state.genre;
  $('rating').value = state.rating; $('with-reviews').checked = state.reviews; $('sort').value = state.sort;
  $('noel2026-filter').checked = state.noel2026;
  if ($('with-instagram')) $('with-instagram').checked = state.instagram;
  $('age').value = state.age;
  $('award').value = state.award; $('year').value = state.year;
}

function updateSelectionCounter() {
  const count = [...selected].filter(id => byId.has(id)).length;
  $('selection-count').textContent = numberFormat.format(count);
  $('selection-nav').setAttribute('aria-label', `Ma liste, ${count} livre${count > 1 ? 's' : ''}`);
  $('selection-label').textContent = 'Ma liste';
  $('selection-count').hidden = false;
  return count;
}

function editorialSource(entry) {
  if (typeof entry?.site !== 'string' || typeof entry?.url !== 'string') return null;
  try { return new URL(entry.url).protocol === 'https:' ? entry : null; } catch { return null; }
}

function catalogueIdentityMatches(row, entry) {
  return row && row._id === entry._id && row.title === entry.title && row.author_details === entry.author_details && row.isbn === entry.isbn;
}

// Apply only explicitly documented reviews to an unchanged matching public catalogue row.
// Recommendations are independent of press reviews and never replace them.
function applyEditorialAdditions(rows, changes) {
  const byRowId = new Map(rows.map(row => [row._id, row]));
  // Append only an age recommendation sourced from the exact edition; preserve the genre and themes.
  for (const entry of Array.isArray(changes?.age_corrections) ? changes.age_corrections : []) {
    const row = byRowId.get(entry._id);
    if (!catalogueIdentityMatches(row, entry) || row.genre !== entry.previous_genre || !editorialSource(entry.source)
      || typeof entry.age !== 'string' || !/^(?:Dès la naissance|À partir de (?:[1-9]|1[0-8]) ans?)(?: \(conseil de lecture\))?$/.test(entry.age)
      || row.genre.split('|').some(part => /^(?:d[eè]s|[aà] partir de)\s+(?:\d|la naissance)/i.test(part.trim()))) continue;
    const [category, ...themes] = row.genre.split('|');
    row.genre = [category.trim(), entry.age, ...themes.map(x => x.trim())].join(' | ');
  }
  for (const entry of Array.isArray(changes?.summary_corrections) ? changes.summary_corrections : []) {
    const row = byRowId.get(entry._id);
    if (!catalogueIdentityMatches(row, entry) || typeof entry.previous_description !== 'string'
      || row.description !== entry.previous_description || !editorialSource(entry.source)
      || typeof entry.description !== 'string' || !entry.description.trim()) continue;
    row.description = entry.description;
  }
  // Présentation uniquement : l'identité bibliographique originale reste inchangée pour les sources et couvertures.
  for (const entry of Array.isArray(changes?.display_titles) ? changes.display_titles : []) {
    const row = byRowId.get(entry._id);
    if (!catalogueIdentityMatches(row, entry) || !editorialSource(entry.source)
      || typeof entry.display_title !== 'string' || !entry.display_title.trim()) continue;
    row.display_title = entry.display_title.trim();
    if (typeof entry.display_authors === 'string' && entry.display_authors.trim()) row.display_authors = entry.display_authors.trim();
    if (typeof entry.display_isbn === 'string' && /^(?:[0-9]{13}|[0-9]{9}[0-9X]|)$/.test(entry.display_isbn)) row.display_isbn = entry.display_isbn;
    if (Number.isInteger(entry.display_pages) && entry.display_pages>0) row.display_pages = entry.display_pages;
    if (typeof entry.display_series === 'string' && entry.display_series.trim()) row.display_series = entry.display_series.trim();
    if (typeof entry.physical_genre === 'string' && entry.physical_genre.trim()) row.genre = entry.physical_genre;
    if (entry.physical_rating_clear === true) row.rating = '';
    if (entry.display_cover_hidden === true) row.display_cover_hidden = true;
  }
  const reviewSources = new Map(), recommendations = new Map(), reviewCards = new Map();
  for (const entry of Array.isArray(changes?.review_updates) ? changes.review_updates : []) {
    const row = byRowId.get(entry._id);
    const source = editorialSource(entry.source);
    if (!catalogueIdentityMatches(row, entry) || !source || typeof source.kind !== 'string'
        || typeof entry.previous_notes !== 'string' || row.notes !== entry.previous_notes
        || typeof entry.notes !== 'string' || !entry.notes.trim()) continue;
    row.notes = entry.notes;
    reviewSources.set(row._id, source);
  }
  for (const entry of Array.isArray(changes?.review_cards) ? changes.review_cards : []) {
    const row = byRowId.get(entry._id);
    if (!catalogueIdentityMatches(row, entry) || row.notes !== entry.previous_notes || !Array.isArray(entry.cards) || !entry.cards.length) continue;
    const valid = entry.cards.every(item => editorialSource(item.source) && typeof item.source.kind === 'string'
      && typeof item.quote === 'string' && item.quote.trim());
    if (!valid || entry.cards.filter(item => item.source.kind === '💬 Avis lecteur Fnac').length > 1) continue;
    row.notes = entry.cards.map(item => `${item.source.kind} · ${item.source.site}\n« ${item.quote} »`).join('\n\n');
    reviewCards.set(row._id, entry.cards);
  }
  // Suppress explicitly labelled summaries, and unmistakable third-person paraphrases
  // in legacy review paragraphs. Never alter the original catalogue CSV.
  for (const row of rows) {
    if (!row.notes || reviewCards.has(row._id)) continue;
    const before = row.notes;
    row.notes = before.split(/\r?\n[ \t]*\r?\n/).filter(part => {
      const header = part.split(/\r?\n/)[0];
      if (/synth[èe]se/i.test(header)) return false;
      if (/^(?:[💬📰📚📖❤️]+\s*)?(?:Avis|Presse|Critique)/u.test(header)
        && !/[«“"]/.test(part) && /\b(?:[Ll]e lecteur|[Ll]a lectrice|[Uu]n lecteur|[Uu]ne lectrice|[Ll]es lecteurs|[Ll]a critique|[Ll]e critique|(?:[Uu]n parent|[Uu]ne mère|[Uu]n père|[Uu]ne maman|[Uu]n papa)\s+(?:raconte|explique|indique|précise|signale|dit|témoigne|souligne|mentionne))\b/.test(part)) return false;
      return true;
    }).join('\n\n').trim();
    if (row.notes !== before) reviewSources.delete(row._id);
  }
  for (const entry of Array.isArray(changes?.recommendation_updates) ? changes.recommendation_updates : []) {
    const row = byRowId.get(entry._id);
    const source = editorialSource(entry.source);
    if (!catalogueIdentityMatches(row, entry) || !source || typeof entry.quote !== 'string' || !entry.quote.trim()
        || typeof source.kind !== 'string') continue;
    const profile = editorialSource({ site: 'Instagram', url: entry.profile });
    const list = recommendations.get(row._id) ?? [];
    if (!list.some(item => item.source.url === source.url && item.quote === entry.quote)) {
      list.push({ source, quote: entry.quote, profile });
      recommendations.set(row._id, list);
    }
  }
  return { reviewSources, recommendations, reviewCards };
}

function applyRatingCorrections(rows, changes) {
  const sources = new Map(), byId = new Map(rows.map(row => [row._id, row]));
  for (const entry of Array.isArray(changes?.rating_corrections) ? changes.rating_corrections : []) {
    const row = byId.get(entry._id), source = editorialSource(entry.source);
    const value = Number(entry.rating), counts = source?.distribution;
    if (!catalogueIdentityMatches(row, entry) || row.rating !== entry.previous_rating || !source
        || !Array.isArray(counts) || counts.length !== 5 || !counts.every(n => Number.isInteger(n) && n >= 0)
        || counts.reduce((a,b) => a+b, 0) !== source.votes || source.votes < 10
        || !(value > 0 && value <= 5) || Math.abs(value - counts.reduce((a,b,i) => a+b*(i+1), 0)/source.votes) > 0.005001
        || source.original !== entry.rating + '/5') continue;
    row.rating = entry.rating; sources.set(row._id, source);
  }
  return sources;
}

function editorialSourceLink(source, label) {
  const link = element('a', '', label); link.href = source.url;
  link.target = '_blank'; link.rel = 'noopener noreferrer'; return link;
}

function ratingElement(book, detail = false) {
  if (book.rating === null) return element('span', 'no-rating', book.ratingPending ? 'Note à vérifier' : 'Pas encore de note');
  const el = element('span', 'rating-value');
  el.setAttribute('aria-label', `Note : ${ratingFormat.format(book.rating)} sur 5`);
  const star = element('span', 'rating-star', '★'); star.setAttribute('aria-hidden', 'true');
  el.append(star, document.createTextNode(`${ratingFormat.format(book.rating)} / 5`));
  return el;
}

function bookmarkButton(book) {
  const button = element('button', 'bookmark-button'); button.type = 'button';
  const isSelected = selected.has(book.id);
  button.setAttribute('aria-pressed', String(isSelected));
  button.setAttribute('aria-label', `${isSelected ? 'Retirer de' : 'Ajouter à'} ma liste : ${book.title}`);
  button.title = isSelected ? 'Retirer de ma liste' : 'Ajouter à ma liste';
  button.append(icon('bookmark'), element('span', '', isSelected ? 'Retirer de ma liste' : 'Ajouter à ma liste'));
  button.addEventListener('click', event => { event.stopPropagation(); toggleSelection(book.id); });
  return button;
}

function toneFor(book) {
  return ['bd', 'polars', 'imaginaire', 'albums', 'documentaires', 'poesie'].find(x => book.families.includes(x)) || 'romans';
}

function awardBadge() {
  const badge = element('p', 'award-badge');
  const trophy = element('span', '', '🏆'); trophy.setAttribute('aria-hidden', 'true');
  badge.append(trophy, document.createTextNode('Prix littéraire'));
  return badge;
}

function appendBookCover(container, book, detail = false) {
  const image = element('img', detail ? 'detail-cover' : 'book-cover');
  image.alt = `Couverture de ${book.title}`;
  image.width = book.cover.width; image.height = book.cover.height;
  image.loading = detail ? 'eager' : 'lazy'; image.decoding = 'async';
  image.addEventListener('error', () => { image.remove(); container.classList.remove('has-cover'); }, { once: true });
  image.src = book.cover.src; container.append(image);
}

function makeCard(book) {
  const article = element('article', 'book-card'); article.dataset.tone = toneFor(book); article.dataset.bookId = book.id;
  const labels = element('div', 'book-card-labels');
  labels.append(element('p', 'book-category', book.category));
  if (book.awards.length) labels.append(awardBadge());
  article.append(labels, element('h3', '', book.title));
  const body = element('div', 'book-card-body');
  const information = book.cover ? element('div', 'book-info-text') : body;
  information.append(element('p', 'book-author', book.authors.join(' · ')));
  if (book.availability) { const status = element('p', 'book-publication'); status.append(element('strong', '', book.availability)); information.append(status); }
  if (book.publicationLabel) information.append(element('p', 'book-publication', `${book.publicationYear === null ? 'Datation de l’œuvre' : 'Première parution connue'} : ${book.publicationLabel}`));
  else if (book.editionYear !== null) information.append(element('p', 'book-publication', `${book.editionKind === 'source' ? 'Édition référencée' : 'Année au catalogue'} : ${book.editionYear}`));
  if (book.cover) {
    const coverRow = element('div', 'book-card-info has-cover'); coverRow.append(information);
    appendBookCover(coverRow, book); body.append(coverRow);
  }
  body.append(element('p', `book-preview${book.summary ? '' : ' missing'}`, book.summary ? book.summary.replace(/\s+/g, ' ') : 'Résumé à venir dans le catalogue.'));
  article.append(body);
  const themes = element('div', 'book-themes');
  if (book.age) themes.append(element('span', 'theme-tag age-tag', book.age));
  else if (book.audience === 'jeunesse' || book.audience === 'ados') themes.append(element('span', 'theme-tag age-tag age-unknown', 'Âge non précisé'));
  const christmasMatch = noel2026Match(book);
  if (christmasMatch) {
    const badge = element('span', 'theme-tag noel2026-badge', 'Sélection du ministère de l’Éducation nationale');
    themes.append(badge);
    if (christmasMatch === 'coffret') themes.append(element('span', 'noel2026-note', 'Les Deux Tours (tome 2) est inclus dans ce coffret.'));
  }
  article.append(themes);
  const meta = element('div', 'card-meta'); meta.append(ratingElement(book)); article.append(meta);
  const bottom = element('div', 'card-bottom');
  const open = element('button', 'primary-button card-open', 'Voir le livre'); open.type = 'button';
  open.setAttribute('aria-label', `Voir le livre : ${book.title}`);
  open.addEventListener('click', event => { event.stopPropagation(); if (event.isTrusted) analytics.book(book); openBook(book.id); });
  bottom.append(open, bookmarkButton(book)); article.append(bottom);
  article.addEventListener('click', event => { if (!event.target.closest('button, a, input')) { if (event.isTrusted) analytics.book(book); openBook(book.id); } });
  return article;
}

function renderChips() {
  const focusedAudience = document.activeElement?.closest('.audience-button')?.dataset.audience;
  const publicFragment = document.createDocumentFragment();
  for (const [value, label] of AUDIENCES) {
    const button = element('button', `audience-button${state.audience === value ? ' active' : ''}`, label); button.type = 'button';
    button.setAttribute('aria-pressed', String(state.audience === value)); button.dataset.audience = value;
    button.addEventListener('click', () => { clearTimeout(debounce); state = { ...defaults(), q: state.q, audience: value, noel2026: state.noel2026, instagram: state.instagram, selection: state.selection }; searchNotice = ''; page = 1; syncControls(); render(); });
    publicFragment.append(button);
  }
  $('audience-buttons').replaceChildren(publicFragment);
  if (focusedAudience !== undefined) [...$('audience-buttons').children].find(button => button.dataset.audience === focusedAudience)?.focus({ preventScroll: true });
}

function renderActiveCriteria() {
  const criteria = activeCriteria(state);
  $('active-criteria').hidden = !criteria.length;
  const fragment = document.createDocumentFragment();
  for (const { key, label } of criteria) {
    const button = element('button', 'criterion'); button.type = 'button';
    button.dataset.criterion = key;
    button.setAttribute('aria-label', `Retirer le critère : ${label}`);
    const mark = element('span', 'remove-mark', '×'); mark.setAttribute('aria-hidden', 'true');
    button.append(element('span', '', label), mark);
    button.addEventListener('click', () => {
      clearTimeout(debounce); state = withoutCriterion(state, key); searchNotice = ''; page = 1;
      syncControls(); render();
      ($('criteria-list').querySelector('button') || $('search')).focus({ preventScroll: true });
    });
    fragment.append(button);
  }
  $('criteria-list').replaceChildren(fragment);
}

function render(resultBooks) {
  if (!ready) return;
  const count = updateSelectionCounter();
  const filterCount = [state.author, state.genre, state.audience, state.age, state.rating, state.award, state.year, state.reviews, state.instagram].filter(Boolean).length;
  const extraCount = [state.author, state.genre, state.age, state.rating, state.award, state.year, state.reviews, state.instagram, state.sort !== (state.selection ? 'title' : 'recent')].filter(Boolean).length;
  $('active-filter-count').textContent = extraCount ? `(${extraCount})` : '';
  $('reset-filters').hidden = !(state.q || filterCount || state.sort !== (state.selection ? 'title' : 'recent'));
  syncNavigation();
  document.body.classList.toggle('personal-list', state.selection);
  $('page-title').textContent = state.selection ? 'Ma liste' : 'Trouver un livre';
  $('catalogue-stamp').hidden = state.selection;
  $('audience-bar').hidden = state.selection;
  $('filter-toolbar').hidden = state.selection;
  $('filter-fields').hidden = state.selection;
  $('selection-actions').hidden = !count;
  $('catalogue-search').hidden = state.selection && !count;
  $('search-label').textContent = state.selection ? 'Rechercher dans ma liste' : 'Rechercher un titre, un auteur ou un thème';
  $('search').placeholder = state.selection ? 'Un titre ou un auteur de ma liste…' : 'Titre, auteur ou thème…';
  $('selection-tools').hidden = !state.selection; $('copy-selection').disabled = !count; $('print-selection').disabled = !count;
  $('results-heading').textContent = state.selection ? 'Vos livres' : state.q.trim() ? 'Résultats de recherche' : state.audience === 'jeunesse' ? 'Les livres pour enfants' : state.audience === 'ados' ? 'Les livres pour ado' : state.audience === 'adultes' ? 'Les livres pour adultes' : state.sort === 'recent' ? 'Dernières arrivées' : 'Tous les livres';
  $('sort-recent').textContent = state.q.trim() ? 'Les plus proches' : 'Dernières arrivées';
  $('search-notice').hidden = !searchNotice; $('search-notice').textContent = searchNotice;
  $('age-help').hidden = !state.age || state.age === 'unknown';
  if (state.age && state.age !== 'unknown') {
    const ageLabel = AGE_RANGES.find(([value]) => value === state.age)?.[1];
    $('age-help').textContent = `Âge minimum indiqué : ${ageLabel}. Les fiches sans âge précis ne sont pas incluses.`;
  }
  filtered = resultBooks || filterBooks(books, state, selected);
  const featuredMode = featuredArrivalRank.size && !state.selection && !state.q.trim() && state.sort === 'recent';
  if (featuredMode) filtered = [...filtered].sort((a,b) => (featuredArrivalRank.get(a.isbn) ?? Infinity) - (featuredArrivalRank.get(b.isbn) ?? Infinity) || 0);
  const pageSize = featuredMode && !filterCount && !state.noel2026 ? Math.max(PAGE_SIZE, featuredArrivalRank.size) : PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize)); page = Math.min(Math.max(page, 1), pages);
  $('results-count').textContent = `${numberFormat.format(filtered.length)} livre${filtered.length > 1 ? 's' : ''}${state.selection ? ' dans ma liste' : ''}`;
  const fragment = document.createDocumentFragment();
  for (const book of filtered.slice((page - 1) * pageSize, page * pageSize)) fragment.append(makeCard(book));
  $('book-grid').replaceChildren(fragment); $('book-grid').setAttribute('aria-busy', 'false');
  $('empty-state').hidden = filtered.length !== 0;
  const selectionEmpty = state.selection && !count;
  $('empty-title').textContent = selectionEmpty ? 'Votre liste est vide' : 'Aucun livre pour cette recherche';
  $('empty-description').textContent = selectionEmpty ? 'Dans le catalogue, choisissez « Ajouter à ma liste » sur les livres qui vous intéressent.' : 'Essayez avec moins de mots ou choisissez « Effacer les critères ».';
  $('empty-reset').textContent = selectionEmpty ? 'Choisir des livres' : state.selection ? 'Revoir toute ma liste' : 'Revoir tout le catalogue';
  $('pagination').hidden = pages <= 1;
  $('page-count').textContent = `Page ${page} sur ${numberFormat.format(pages)}`;
  $('previous-page').disabled = page <= 1; $('next-page').disabled = page >= pages;
  renderChips(); renderActiveCriteria(); syncURL();
}

function syncNavigation() {
  const visible = !$('catalogue-view').hidden;
  for (const [id, active] of [['catalogue-nav', visible && !state.selection], ['selection-nav', visible && state.selection]]) {
    $(id).classList.toggle('active', active); $(id).setAttribute('aria-pressed', String(active));
  }
}

function toggleSelection(id) {
  const focusedButton = document.activeElement?.closest('.bookmark-button');
  const wasSelected = selected.has(id);
  if (wasSelected) selected.delete(id); else selected.add(id);
  writeSelection(); render();
  if (activeBook) updateDetailSelection();
  else if (focusedButton) {
    const replacement = [...document.querySelectorAll('.book-card')].find(card => card.dataset.bookId === id)?.querySelector('.bookmark-button');
    (replacement || $('selection-nav')).focus({ preventScroll: true });
  }
  notify(wasSelected ? 'Livre retiré de votre liste.' : 'Livre ajouté à votre liste.');
}

function updateDetailSelection() {
  const button = $('detail-selection');
  if (!button || !activeBook) return;
  const saved = selected.has(activeBook.id); button.setAttribute('aria-pressed', String(saved));
  button.replaceChildren(icon('bookmark'), document.createTextNode(saved ? 'Retirer de ma liste' : 'Ajouter à ma liste'));
}

function addTextSection(target, heading, value, missing, review = false) {
  const section = element('section', 'detail-section'); section.append(element('h3', '', heading));
  if (!value) section.append(element('p', 'missing', missing));
  else for (const paragraph of value.split(/\n\s*\n/).filter(x => x.trim())) section.append(element('p', review ? 'review-paragraph' : '', paragraph.trim()));
  target.append(section);
  return section;
}


function legacyReviewHeading(value) {
  const clean = value.trim().replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, '');
  return /^(?:Avis\b|Presse\b|Critique\b|Chronique\b|Lecteu(?:r|se)s?\b|Libraire\b|Bibliothécaires\b|Conseil libraire\b|Note critique\b|Bibliothèque des Bréviaires\b|Note du catalogue\b|Sélection\b|Revue\b|[\p{L}][\p{L}\p{M} .’'-]{0,80},\s*(?:libraire|écrivain|écrivaine)\b)/iu.test(clean);
}
function legacyReviewCards(value) {
  if (!value) return [];
  const lines = String(value).replace(/<br\s*\/?>/gi, '\n').replace(/\r\n?/g, '\n').split('\n');
  const sections = []; let current = [];
  const flush = () => { if (current.some(s => s.trim())) sections.push(current.join('\n').trim()); current = []; };
  for (const line of lines) {
    if (!line.trim()) {
      if (!(current.length === 1 && legacyReviewHeading(current[0]) && !/[:«“"]/.test(current[0]))) flush();
      continue;
    }
    if (current.length && legacyReviewHeading(line)) flush();
    current.push(line);
  }
  flush();
  return sections.map(section => {
    const firstBreak = section.indexOf('\n');
    const firstLine = firstBreak < 0 ? section : section.slice(0, firstBreak);
    const rest = firstBreak < 0 ? '' : section.slice(firstBreak + 1).trim();
    if (legacyReviewHeading(firstLine)) {
      const colon = firstLine.indexOf(':');
      const quoteStart = firstLine.search(/[«“"]/);
      if (colon >= 0 && (quoteStart < 0 || colon < quoteStart) && firstLine.slice(colon + 1).trim()) {
        return { label: firstLine.slice(0, colon).trim().replace(/\s+·\s*$/, ''), text: [firstLine.slice(colon + 1).trim(), rest].filter(Boolean).join('\n') };
      }
      if (rest) return { label: firstLine.replace(/:\s*$/, '').trim(), text: rest };
      if (quoteStart > 0) return { label: firstLine.slice(0,quoteStart).trim().replace(/:\s*$/, ''), text: firstLine.slice(quoteStart).trim() };
    }
    return { label: 'Avis du catalogue · source non vérifiée', text: section };
  });
}
function appendReviewCard(section, { label, source, text, isQuote = false }) {
  if (!text?.trim()) return;
  const card = element('div', 'review-paragraph');
  const credit = element('strong', 'review-credit', source ? (source.kind ? source.kind + ' · ' : '') : label);
  if (source) credit.append(editorialSourceLink(source, source.site));
  const content = text.trim();
  const body = isQuote && !/^[«“"]/.test(content) ? '« ' + content + ' »' : content;
  card.append(credit, element('br'), document.createTextNode(body));
  section.append(card);
}
function appendBookReviews(body, book) {
  const section = element('section', 'detail-section');
  section.append(element('h3', '', 'Les avis'));
  if (book.reviewCards?.length) {
    for (const {source, quote} of book.reviewCards) appendReviewCard(section, {source, text: quote, isQuote:true});
  } else if (book.reviewSource) {
    const source = book.reviewSource;
    const prefix = source.kind + ' · ' + source.site + '\n';
    const raw = book.reviews.startsWith(prefix) ? book.reviews.slice(prefix.length) : book.reviews;
    appendReviewCard(section, {source, text:raw});
  } else {
    for (const card of legacyReviewCards(book.reviews)) appendReviewCard(section, card);
  }
  if (section.childElementCount === 1) section.append(element('p', 'missing', 'Aucun avis renseigné pour le moment.'));
  body.append(section);
}

function openBook(id) {
  const book = byId.get(id); if (!book) return;
  restoreFocus = document.activeElement; activeBook = book;
  const header = element('div', 'detail-header');
  header.append(element('p', 'detail-category', [book.category, book.age].filter(Boolean).join(' · ')));
  if (book.noel2026Age) {
    const scope = noel2026Match(book) === 'coffret' ? ' pour Les Deux Tours (tome 2)' : '';
    header.append(element('p', 'detail-age-note', `Tranche conseillée par le ministère de l’Éducation nationale : ${book.noel2026Age}${scope}.`));
  }
  if (!book.age && (book.audience === 'jeunesse' || book.audience === 'ados')) header.append(element('p', 'detail-age-note', 'Âge conseillé non renseigné dans le catalogue.'));
  const title = element('h2', '', book.title); title.id = 'detail-title'; header.append(title);
  const information = book.cover ? element('div', 'book-info-text') : header;
  information.append(element('p', 'detail-authors', book.authors.join(' · ')));
  if (book.availability) { const status = element('p', 'detail-age-note'); status.append(element('strong', '', book.availability)); information.append(status); }
  if (book.publicationLabel) {
    const publication = element('p', 'detail-publication', book.publicationYear === null ? 'Datation de l’œuvre : ' : 'Première parution connue : ');
    const year = element('a', '', book.publicationLabel); year.href = book.publicationSource;
    year.target = '_blank'; year.rel = 'noopener noreferrer'; year.setAttribute('aria-label', `Source de la première parution ${book.publicationLabel} (nouvel onglet)`);
    publication.append(year); information.append(publication);
  }
  if (book.editionYear !== null && (book.editionKind === 'source' || book.publicationYear !== book.editionYear)) {
    const edition = element('p', 'detail-publication', book.editionKind === 'source' ? 'Édition référencée : ' : 'Année au catalogue : ');
    if (book.editionSource) {
      const link = element('a', '', String(book.editionYear)); link.href = book.editionSource;
      link.target = '_blank'; link.rel = 'noopener noreferrer'; link.setAttribute('aria-label', `Source de l’édition ${book.editionYear} (nouvel onglet)`);
      edition.append(link);
    } else edition.append(document.createTextNode(String(book.editionYear)));
    information.append(edition);
  }
  if (book.awards.length) information.append(awardBadge());
  const meta = element('div', 'detail-meta'); meta.append(ratingElement(book, true));
  information.append(meta);
  if (book.cover) {
    const coverRow = element('div', 'detail-book-info has-cover'); coverRow.append(information);
    appendBookCover(coverRow, book, true); header.append(coverRow);
  }
  const body = element('div', 'detail-body');
  const actions = element('div', 'detail-actions');
  const save = element('button', 'primary-button'); save.type = 'button'; save.id = 'detail-selection';
  save.addEventListener('click', () => toggleSelection(book.id));
  const share = element('button', 'secondary-button', 'Copier le lien du livre'); share.type = 'button';
  share.addEventListener('click', () => copyText(bookURL(book), 'Lien du livre copié.'));
  actions.append(save, share); body.append(actions);
  if (book.language === 'en') body.append(element('p', 'detail-series', 'Langue : anglais'));
  if (book.series && !/^french\s+[ée]dition$/i.test(book.series.trim())) body.append(element('p', 'detail-series', `Série : ${book.series.replace(/\s*\(?french\s+[ée]dition\)?\s*/ig, ' ').trim()}`));
  if (book.themes.length) {
    const themes = element('div', 'book-themes');
    for (const theme of book.themes) themes.append(element('span', 'theme-tag', theme));
    body.append(themes);
  }
  if (book.awards.length) {
    const section = element('section', 'detail-section award-section'); section.append(element('h3', '', 'Prix littéraires'));
    const list = element('ul', 'award-list');
    for (const award of book.awards) list.append(element('li', '', award));
    section.append(list); body.append(section);
  }
  addTextSection(body, 'Le résumé', book.summary, 'Le résumé de ce livre n’est pas encore renseigné.');
  appendBookReviews(body, book);
  if (book.recommendations?.length) {
    const section = element('section', 'detail-section');
    section.append(element('h3', '', 'Conseils de lecture'));
    for (const { source, quote } of book.recommendations) {
      const card = element('div', 'review-paragraph');
      const credit = element('strong', '', `${source.kind} · ${source.site}`);
      card.append(credit, element('br'), document.createTextNode(quote));
      const isInstagram = /^(?:www\.)?instagram\.com$/i.test(new URL(source.url).hostname);
      const label = isInstagram ? "Voir la com' sur Instagram" : source.kind === 'Avis vidéo' ? 'Voir son avis en vidéo' : 'Lire son avis';
      const link = editorialSourceLink(source, label);
      link.style.color = '#25664b';
      link.style.fontWeight = '600';
      card.append(element('br'), link);
      section.append(card);
    }
    body.append(section);
  }
  if (!book.availability) body.append(element('p', 'detail-source', 'Pour connaître la disponibilité du livre, renseignez-vous à la bibliothèque.'));
  $('detail-content').replaceChildren(header, body); updateDetailSelection();
  const url = new URL(location.href); url.hash = `livre=${encodeURIComponent(id)}`; history.replaceState(null, '', url);
  document.body.classList.add('dialog-open');
  if (!$('book-dialog').open) $('book-dialog').showModal();
  $('book-dialog').scrollTop = 0; $('close-dialog').focus({ preventScroll: true });
}

function bookURL(book) {
  const url = new URL(location.href); url.search = ''; url.hash = `livre=${encodeURIComponent(book.id)}`; return url.href;
}

function finishClose() {
  document.body.classList.remove('dialog-open'); activeBook = null;
  if (location.hash.startsWith('#livre=')) { const url = new URL(location.href); url.hash = $('catalogue-view').hidden ? '#selections' : '#catalogue'; history.replaceState(null, '', url); }
  const nextFocus = restoreFocus?.isConnected && restoreFocus.getClientRects().length ? restoreFocus : $('catalogue-view').hidden ? $('publications-title') : $('search');
  if (!document.querySelector('dialog[open]')) nextFocus?.focus({ preventScroll: true });
}

async function copyText(text, message) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard');
    await navigator.clipboard.writeText(text); notify(message);
  } catch {
    const field = element('textarea'); field.value = text; field.setAttribute('aria-label', 'Texte à copier');
    field.style.cssText = 'position:fixed;left:10px;top:10px;width:1px;height:1px;opacity:0';
    const host = $('book-dialog').open ? $('book-dialog') : document.body; host.append(field); field.focus(); field.select();
    const copied = document.execCommand('copy'); field.remove();
    if (copied) notify(message);
    else {
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' }); const url = URL.createObjectURL(blob);
      const link = element('a'); link.href = url; link.download = 'ma-selection-breviaires.txt'; document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000); notify('Le texte a été téléchargé pour que vous puissiez le conserver.');
    }
  }
}

function selectedBooks() { return filterBooks(books, { ...defaults(), selection: true, sort: 'title' }, selected); }

function resetCatalogue() {
  clearTimeout(debounce); state = defaults(); browseState = null; searchNotice = ''; page = 1; syncControls(); render();
}

function setMode(selection) {
  clearTimeout(debounce);
  if (selection === state.selection) { if (selection && !selected.size) return; }
  searchNotice = '';
  if (selection && !state.selection) { browseState = { ...state }; state = { ...defaults(), selection: true, sort: 'title' }; }
  else if (!selection && state.selection) { state = browseState ? { ...browseState } : defaults(); browseState = null; }
  else if (!selection) { resetCatalogue(); return; }
  page = 1; syncControls(); render();
}

function refreshFromInputs(expand = false) {
  clearTimeout(debounce);
  if (expand !== true || state.q !== $('search').value) searchNotice = '';
  state.q = $('search').value; state.author = $('author').value; state.genre = $('genre').value;
  state.rating = $('rating').value; state.reviews = $('with-reviews').checked; state.sort = $('sort').value;
  state.noel2026 = $('noel2026-filter').checked;
  if ($('with-instagram')) state.instagram = $('with-instagram').checked;
  state.age = $('age').value;
  state.award = $('award').value; state.year = $('year').value;
  if (!ready) return;
  const result = searchCatalogue(books, state, selected, { relaxFilters: expand === true });
  if (result.broadened) { state = result.state; syncControls(); searchNotice = 'Recherche élargie à tous les livres.'; }
  page = 1; render(result.books);
}

async function loadCatalogue() {
  if (loading) return; loading = true; ready = false;
  $('load-error').hidden = true; $('book-grid').setAttribute('aria-busy', 'true'); $('results-count').textContent = 'Le catalogue se prépare…';
  try {
    const response = await fetch(new URL('./catalogue.csv', import.meta.url), { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Catalogue : ${response.status}`);
    const [publicationData, coverData, editionData, withdrawalsData] = await Promise.all(['./publication-years.json', './book-covers.json', './edition-years.json', './withdrawals.json'].map(path => fetch(new URL(path, import.meta.url), { cache: 'no-cache' }).then(response => response.ok ? response.json() : {}).catch(() => ({}))));
    const rows = parseCSV(await response.text());
    // Avoid a stale edge-cache response after an editorial deployment.
    const manifestURL = new URL('./catalogue-ajouts.json', import.meta.url);
    manifestURL.searchParams.set('v', Math.floor(Date.now() / 300000).toString());
    const changes = await fetch(manifestURL, { cache: 'no-cache' })
      .then(reply => reply.ok ? reply.json() : null).catch(() => null);
    if (changes && Array.isArray(changes.updates) && Array.isArray(changes.additions)) {
      const byRowId = new Map(rows.map(row => [row._id, row]));
      for (const update of changes.updates) {
        const row = byRowId.get(update._id);
        if (row && typeof update.series_details === 'string') row.series_details = update.series_details;
        // A public arrival-date override is allowed only for a fully identified edition.
        if (row && row.isbn === update.isbn && row.title === update.title && row.author_details === update.author_details
          && typeof update.date_added === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(update.date_added)) row.date_added = update.date_added;
      }
      for (const entry of Array.isArray(changes.rating_updates) ? changes.rating_updates : []) {
        const row = byRowId.get(entry._id);
        if (!row || row.title !== entry.title || row.author_details !== entry.author_details || row.isbn !== entry.isbn) continue;
        const current = Number(row.rating?.replace(',', '.'));
        const incoming = typeof entry.rating === 'string' ? Number(entry.rating) : NaN;
        if (!(current > 0 && current <= 5) && Number.isFinite(incoming) && incoming > 0 && incoming <= 5) row.rating = entry.rating;
      }
      const followingISBN = new Set(rows.map(row => row.isbn).filter(Boolean));
      for (const row of changes.additions) {
        if (!row._id || !row.title || byRowId.has(row._id)) continue;
        // Website-only placeholders are superseded by a future catalogued copy.
        if (row._id === `public-${row.isbn}` && followingISBN.has(row.isbn)) continue;
        rows.push(row); byRowId.set(row._id, row);
        if (row.isbn) followingISBN.add(row.isbn);
      }
    }
    // Retraits physiques confirmés par la bibliothèque, sans effacer l'historique de la notice.
    const withdrawals = new Map([...(changes?.withdrawals ?? []), ...(withdrawalsData?.books ?? [])].map(entry => [String(entry._id), entry]));
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i], retired = withdrawals.get(String(row._id));
      if (retired && row.isbn === retired.isbn && row.title === retired.title && row.author_details === retired.author_details) rows.splice(i, 1);
    }
    const correctedRatings = applyRatingCorrections(rows, changes);
    const editorial = applyEditorialAdditions(rows, changes);
    const yearsWithAdditions = { ...publicationData, books: { ...publicationData.books, ...changes?.years } };
    const coversWithAdditions = { ...coverData, books: { ...coverData.books, ...changes?.covers } };
    books = prepareBooks(rows, yearsWithAdditions, coversWithAdditions, editionData);
    for (const book of books) {
      const rate = correctedRatings.get(book.id) ?? editorialSource(changes?.rating_sources?.[book.id]);
      const rawSourceRating = typeof rate?.original === 'string' ? rate.original.match(/^([\d.]+)\/(5|10|20)$/) : null;
      if (book.rating && rawSourceRating && Math.abs(book.rating - Number(rawSourceRating[1]) * 5 / Number(rawSourceRating[2])) < 0.00001
          && Number.isInteger(rate.votes) && rate.votes > 0) book.ratingSource = rate;
      if (book.rating === 5 && (!book.ratingSource || book.ratingSource.votes < 10 || !book.ratingSource.distribution)) {
        book.rating = null; book.ratingPending = true;
      }
      if (editorial.reviewCards.has(book.id)) book.reviewCards = editorial.reviewCards.get(book.id);
      const review = editorial.reviewSources.get(book.id) ?? editorialSource(changes?.review_sources?.[book.id]);
      if (book.reviews && review) book.reviewSource = review;
      if (editorial.recommendations.has(book.id)) book.recommendations = editorial.recommendations.get(book.id);
    }
    byId = new Map(books.map(book => [book.id, book]));
    for (const [isbn, notice] of Object.entries(changes?.availability ?? {})) {
      if (!/^97[89]\d{10}$/.test(isbn) || notice?.id !== `public-${isbn}` || !/^\d{4}-\d{2}-\d{2}$/.test(notice?.date)) continue;
      const date = new Date(notice.date + 'T12:00:00Z');
      if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== notice.date) continue;
      const copies = books.filter(book => book.isbn === isbn);
      if (!copies.length) continue;
      const label = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'Europe/Paris' }).format(date);
      for (const book of copies) book.availability = `Disponible à partir du ${label} à la Bibliothèque des Bréviaires`;
      if (!byId.has(notice.id)) byId.set(notice.id, copies[0]);
    }
    // Priorité éditoriale de la rentrée, distincte de la date réelle d'arrivée.
    const featured = changes?.featured_arrivals;
    const todayParis = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Paris', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
    featuredArrivalRank = new Map();
    if (featured && Array.isArray(featured.isbns) && /^\d{4}-\d{2}-\d{2}$/.test(featured.until) && todayParis <= featured.until) {
      const available = new Set(books.map(b=>b.isbn));
      for (const isbn of featured.isbns) if (available.has(isbn) && !featuredArrivalRank.has(isbn)) featuredArrivalRank.set(isbn,featuredArrivalRank.size);
    }
    const homeRentree = $('home-rentree');
    if (homeRentree) {
      homeRentree.hidden = !featuredArrivalRank.size;
      const preview = $('home-rentree-books'); preview.replaceChildren();
      for (const isbn of [...featuredArrivalRank.keys()].slice(0,4)) {
        const book=books.find(b=>b.isbn===isbn); if (!book) continue;
        const link=element('a','rentree-preview-book'); link.href='#livre='+encodeURIComponent(book.id);
        if(book.cover) {const image=element('img'); image.src=book.cover.src; image.alt='Couverture de '+book.title; image.width=book.cover.width; image.height=book.cover.height; image.loading='lazy'; link.append(image);}
        link.append(element('strong','',book.title),element('span','',book.authors.join(' · '))); preview.append(link);
      }
      $('home-rentree-link').textContent='Voir les '+featuredArrivalRank.size+' nouveautés de la rentrée';
      $('home-rentree-link').addEventListener('click',()=>{if(ready) resetCatalogue();});
    }
    selected = new Set([...selected].filter(id => byId.has(id)));
    const authors = [...new Set(books.flatMap(book => book.authors))].sort(new Intl.Collator('fr', { sensitivity: 'base' }).compare);
    const authorOptions = document.createDocumentFragment(); for (const author of authors) { const option = element('option'); option.value = author; authorOptions.append(option); }
    $('authors').replaceChildren(authorOptions);
    const genreOptions = document.createDocumentFragment(); const all = element('option', '', 'Tous les genres'); all.value = ''; genreOptions.append(all);
    for (const [value, label] of FAMILIES) { const option = element('option', '', label); option.value = value; genreOptions.append(option); }
    $('genre').replaceChildren(genreOptions); $('total-books').textContent = numberFormat.format(books.length);
    const ageOptions = document.createDocumentFragment(); const anyAge = element('option', '', 'Tous les âges'); anyAge.value = ''; ageOptions.append(anyAge);
    for (const [value, label] of [...AGE_RANGES, ['unknown', 'Âge non renseigné']]) { const option = element('option', '', label); option.value = value; ageOptions.append(option); }
    $('age').replaceChildren(ageOptions);
    const prizeOptions = document.createDocumentFragment(); const anyPrize = element('option', '', 'Tous les livres'); anyPrize.value = ''; prizeOptions.append(anyPrize);
    for (const [value, label] of awardOptions(books)) { const option = element('option', '', label); option.value = value; prizeOptions.append(option); }
    $('award').replaceChildren(prizeOptions);
    const yearOptions = document.createDocumentFragment(); const anyYear = element('option', '', 'Toutes les années'); anyYear.value = ''; yearOptions.append(anyYear);
    for (const value of [...new Set(books.map(book => book.publicationYear).filter(year => year !== null))].sort((a, b) => b - a)) { const option = element('option', '', String(value)); option.value = String(value); yearOptions.append(option); }
    const unknownYear = element('option', '', 'Année non renseignée'); unknownYear.value = 'unknown'; yearOptions.append(unknownYear); $('year').replaceChildren(yearOptions);
    state = stateFromURL(); syncControls(); ready = true; render();
    $('home-explore').textContent = 'Explorer les ' + numberFormat.format(books.length) + ' livres du catalogue';
    // Share only the public catalogue data necessary for the highlighted books.
    document.dispatchEvent(new CustomEvent('home-books-ready', {detail: books.map(({id,title,authors,cover,summary}) => ({id,title,authors,cover,summary}))}));
    if (location.hash.startsWith('#livre=')) { const id = decodeURIComponent(location.hash.slice(7)); if (byId.has(id)) openBook(id); else notify('Ce livre ne figure plus dans le catalogue.'); }
    fetch(new URL('./catalogue-meta.json', import.meta.url), { cache: 'no-cache' }).then(response => response.ok ? response.json() : null).then(metadata => {
      const publicationDate = changes?.updated_on || metadata?.imported_on;
      if (publicationDate && /^\d{4}-\d{2}-\d{2}$/.test(publicationDate)) {
        const [year, month, day] = publicationDate.split('-'); $('catalogue-date').textContent = `Catalogue mis en ligne le ${day}-${month}-${year}.`;
      }
    }).catch(() => {});
  } catch (error) {
    console.error(error); $('book-grid').replaceChildren(); $('book-grid').setAttribute('aria-busy', 'false');
    $('load-error').hidden = false; $('empty-state').hidden = true; $('pagination').hidden = true;
    $('results-count').textContent = 'Catalogue momentanément indisponible';
  } finally { loading = false; }
}

$('search-form').addEventListener('submit', event => { event.preventDefault(); if (event.isTrusted && ready) analytics.search($('search').value, books); refreshFromInputs(true); });
for (const id of ['search', 'author']) $(id).addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(() => refreshFromInputs(id === 'search'), 220); });
for (const id of ['genre', 'age', 'rating', 'award', 'year', 'with-reviews', 'sort', 'noel2026-filter', 'with-instagram']) $(id)?.addEventListener('change', refreshFromInputs);
$('reset-filters').addEventListener('click', () => { const selection = state.selection; state = { ...defaults(), selection, sort: selection ? 'title' : 'recent' }; searchNotice = ''; page = 1; syncControls(); render(); });
$('empty-reset').addEventListener('click', () => {
  if (state.selection && updateSelectionCounter()) {
    state = { ...defaults(), selection: true, sort: 'title' }; searchNotice = ''; page = 1; syncControls(); render();
  } else resetCatalogue();
});
$('catalogue-nav').addEventListener('click', () => {
  const fromPublications = $('catalogue-view').hidden;
  document.dispatchEvent(new Event('show-catalogue'));
  if (fromPublications && !state.selection) render(); else setMode(false);
});
$('selection-nav').addEventListener('click', () => {
  document.dispatchEvent(new Event('show-catalogue')); setMode(true);
});
document.addEventListener('catalogue-view-change', syncNavigation);
$('toggle-filters').addEventListener('click', () => { const open = $('search-form').classList.toggle('filters-open'); $('toggle-filters').setAttribute('aria-expanded', String(open)); });
for (const [id, delta] of [['previous-page', -1], ['next-page', 1]]) $(id).addEventListener('click', () => { page += delta; render(); $('results').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' }); $('results').focus({ preventScroll: true }); });
$('close-dialog').addEventListener('click', () => $('book-dialog').close());
$('book-dialog').addEventListener('close', finishClose);
$('book-dialog').addEventListener('click', event => { if (event.target === $('book-dialog')) { const r = $('book-dialog').getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) $('book-dialog').close(); } });
$('copy-selection').addEventListener('click', () => { const list = selectedBooks(); copyText(`Ma liste · Bibliothèque des Bréviaires\n\n${list.map(book => `• ${book.title} — ${book.authors.join(', ')}`).join('\n')}\n\nCette liste ne réserve pas les livres.`, 'Votre liste a été copiée.'); });
$('print-selection').addEventListener('click', () => {
  const title = element('h1', '', 'Ma liste de livres');
  const list = element('ol'); for (const book of selectedBooks()) { const li = element('li', '', book.title); li.append(element('span', '', book.authors.join(' · '))); list.append(li); }
  $('print-content').replaceChildren(title, element('p', '', 'Bibliothèque des Bréviaires · ASLB'), list, element('p', '', 'Présentez cette liste lors de votre visite. Elle ne constitue pas une réservation.')); window.print();
});
$('reload').addEventListener('click', loadCatalogue);
window.addEventListener('storage', event => { if (event.key === STORAGE_KEY) { selected = readSelection(); render(); if (activeBook) updateDetailSelection(); } });
window.addEventListener('popstate', () => { clearTimeout(debounce); state = stateFromURL(); searchNotice = ''; page = 1; syncControls(); render(); });
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#livre=')) { const book = byId.get(decodeURIComponent(location.hash.slice(7))); if (book) openBook(book.id); } else if ($('book-dialog').open) $('book-dialog').close(); });
loadCatalogue();
setUpAnalytics();
