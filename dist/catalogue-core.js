export function normalize(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/[’'`]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const ARTICLES = new Set(['l', 'd', 'le', 'la', 'les', 'un', 'une', 'a', 'au', 'aux', 'et']);
function words(value) { return normalize(value).split(' ').filter(Boolean); }
function queryWords(value) {
  const all = words(value), useful = all.filter(word => !ARTICLES.has(word));
  return useful.length ? useful : all;
}
function searchKey(value) { return queryWords(value).join(''); }

function editDistanceWithin(a, b, limit) {
  if (Math.abs(a.length - b.length) > limit) return Infinity;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i), beforePrevious;
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let lowest = i;
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) current[j] = Math.min(current[j], beforePrevious[j - 2] + 1);
      lowest = Math.min(lowest, current[j]);
    }
    if (lowest > limit) return Infinity;
    beforePrevious = previous; previous = current;
  }
  return previous[b.length] <= limit ? previous[b.length] : Infinity;
}

function createQuery(value, fuzzy = false) {
  const terms = queryWords(value);
  return terms.length ? { tokens: [...new Set(terms)], key: terms.join(''), fuzzy, cache: new Map() } : null;
}

function resolveQuery(books, value, authorOnly = false) {
  const query = createQuery(value);
  // Choisir le mode sur le catalogue entier : un filtre ne doit pas réintroduire des faux positifs.
  if (!query || books.some(book => Number.isFinite(queryScore(book, query, authorOnly)))) return query;
  return createQuery(value, true);
}

function wordCost(token, word, query) {
  const key = `${token}\0${word}`;
  if (query.cache.has(key)) return query.cache.get(key);
  let cost = Infinity;
  if (token === word) cost = 0;
  else if (token.length >= 3 && word.startsWith(token)) cost = 0.2;
  else if (token.length >= 4 && word.includes(token)) cost = 0.45;
  else if (query.fuzzy && token.length >= 4 && token.length <= 48 && !/^\d+$/.test(token)) {
    const distance = editDistanceWithin(token, word, token.length >= 7 ? 2 : 1);
    if (Number.isFinite(distance)) cost = distance + 0.6;
  }
  query.cache.set(key, cost); return cost;
}

function bestWordCost(token, candidates, query) {
  let best = Infinity;
  for (const word of candidates) {
    best = Math.min(best, wordCost(token, word, query));
    if (best === 0) break;
  }
  return best;
}

function queryScore(book, query, authorOnly = false) {
  if (!query) return 0;
  const primaryKey = authorOnly ? book.authorKey : book.titleKey;
  if (primaryKey === query.key) return -4;
  // Une saisie composée peut viser un titre entier, même avec une petite faute ("l home de").
  if ((query.fuzzy || !authorOnly && query.tokens.length > 1) && query.key.length >= 5 && query.key.length <= 64 && primaryKey.length <= 64 && /^\p{L}+$/u.test(query.key)) {
    const distance = editDistanceWithin(query.key, primaryKey, query.key.length >= 9 ? 2 : 1);
    if (Number.isFinite(distance)) return -3 + distance * 0.1;
  }
  if (query.key.length >= 4 && primaryKey.includes(query.key)) return -2;
  let score = 0;
  for (const token of query.tokens) {
    const cost = authorOnly ? bestWordCost(token, book.authorWords, query) : Math.min(
      bestWordCost(token, book.titleWords, query),
      bestWordCost(token, book.authorWords, query) + (query.tokens.length === 1 && book.authorSurnameWords?.includes(token) ? 0.05 : 0.2),
      bestWordCost(token, book.otherWords, query) + 0.7
    );
    if (!Number.isFinite(cost)) return Infinity;
    score += cost;
  }
  return score;
}

export function parseAddedAt(value) {
  const match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) return null;
  const [, y, m, d, h = '0', min = '0', s = '0'] = match;
  const time = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(h), Number(min), Number(s));
  const date = new Date(time);
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d) && date.getUTCHours() === Number(h) && date.getUTCMinutes() === Number(min) && date.getUTCSeconds() === Number(s) ? time : null;
}

export function parseCSV(text) {
  text = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else if (quoted || field === '') quoted = !quoted;
      else field += char;
    } else if (char === ',' && !quoted) {
      row.push(field); field = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.some(cell => cell !== '')) rows.push(row);
      row = []; field = '';
    } else field += char;
  }
  if (quoted) throw new Error('Le fichier CSV contient un champ mal fermé.');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (rows.length < 2) throw new Error('Le catalogue est vide.');
  const headers = rows.shift();
  for (const key of ['_id', 'title', 'author_details', 'genre']) {
    if (!headers.includes(key)) throw new Error('Le format du catalogue est incorrect.');
  }
  return rows.map(cells => Object.fromEntries(headers.map((key, index) => [key, cells[index] ?? ''])));
}

export const FAMILIES = [
  ['romans', 'Romans & nouvelles'],
  ['polars', 'Polars & thrillers'],
  ['imaginaire', 'Fantasy & imaginaire'],
  ['bd', 'BD & mangas'],
  ['albums', 'Albums & contes'],
  ['documentaires', 'Documentaires & récits'],
  ['poesie', 'Poésie & théâtre'],
  ['autres', 'Autres genres'],
];

export function familiesFor(category) {
  const text = normalize(category);
  const families = [];
  if (/roman|nouvelle|saga|conte|fable/.test(text)) families.push('romans');
  if (/polic|polar|thriller|roman noir|suspense|enquete|espionnage/.test(text)) families.push('polars');
  if (/fantasy|fantasti|science fiction|romantasy|imaginaire|dystopi|merveilleux/.test(text)) families.push('imaginaire');
  if (/\bbd\b|bande dessinee|manga|comic|roman graphique/.test(text)) families.push('bd');
  if (/\balbums?\b|\bcontes?\b|\bfables?\b/.test(text)) families.push('albums');
  if (/document|biograph|memoire|temoignage|essai|guide|recit|encycloped|dictionnaire|histoire vraie|livre pratique|cuisine/.test(text)) families.push('documentaires');
  if (/poesie|poeme|theatre/.test(text)) families.push('poesie');
  return families.length ? families : ['autres'];
}

export const AUDIENCES = [['', 'Tous les livres'], ['adultes', 'Adultes'], ['ados', 'Ado'], ['jeunesse', 'Enfants']];
export const AGE_RANGES = [
  ['0-5', '0–5 ans', 0, 5],
  ['6-8', '6–8 ans', 6, 8],
  ['9-11', '9–11 ans', 9, 11],
  ['12-14', '12–14 ans', 12, 14],
  ['15-17', '15–17 ans', 15, 17],
  ['18+', '18 ans et plus', 18, Infinity],
];

export function audienceFor(category, minAge) {
  const text = normalize(category);
  if (minAge !== null && minAge >= 18) return 'adultes';
  if (/\badultes?\b/.test(text) && !/\bjeunes adultes\b/.test(text)) return 'adultes';
  if (/\bados?\b|\badolescent(?:e|es|s)?\b/.test(text)) return 'ados';
  if (minAge !== null && minAge >= 12) return 'ados';
  if (/\bjeunesse\b|\benfants?\b|\beveil\b|\btout petits?\b/.test(text) || minAge !== null && minAge < 12) return 'jeunesse';
  if (/\broman\b|\bromans\b|\bromance\b|\bromantique\b|\bromantasy\b|\bthriller\b|\bpolar\b|\bsaga\b|\bnouvelles?\b|\brecit\b|\btemoignage\b|\bbiographie\b|\bautobiographie\b|\bessai\b|\bdocumentaire\b|\bguide\b|\bpoesie\b|\btheatre\b/.test(text)) return 'adultes';
  return 'nonprecise';
}

export function ageMatches(book, range) {
  if (!range) return true;
  if (range === 'unknown') return book.minAge === null;
  const limits = AGE_RANGES.find(([value]) => value === range);
  return !!limits && book.minAge !== null && book.minAge >= limits[2] && book.minAge <= limits[3];
}

export function displayAuthor(raw) {
  const comma = raw.indexOf(',');
  return comma < 0 ? raw.trim() : `${raw.slice(comma + 1).trim()} ${raw.slice(0, comma).trim()}`.trim();
}

// Les prix principaux restent distincts de leurs variantes (lycéens, étranger, premier roman).
export const LITERARY_AWARDS = [
  ['goncourt', 'Goncourt', /^prix goncourt(?: \d{4}|$)/],
  ['goncourt-lyceens', 'Goncourt des lycéens', /^prix goncourt des lyceens\b/],
  ['goncourt-premier-roman', 'Goncourt du premier roman', /^prix goncourt du premier roman\b/],
  ['renaudot', 'Renaudot', /^prix renaudot(?: \d{4}|$)/],
  ['renaudot-lyceens', 'Renaudot des lycéens', /^prix renaudot des lyceens\b/],
  ['femina', 'Femina', /^prix femina(?: \d{4}|$)/],
  ['femina-etranger', 'Femina étranger', /^prix femina etranger\b/],
  ['femina-lyceens', 'Femina des lycéens', /^prix femina des lyceens\b/],
  ['medicis', 'Médicis', /^prix medicis(?: \d{4}|$)/],
  ['medicis-etranger', 'Médicis étranger', /^prix medicis etranger\b/],
  ['interallie', 'Interallié', /^prix interallie\b/],
  ['academie-francaise', 'Grand Prix du roman de l’Académie française', /^grand prix du roman de l academie francaise\b/],
  ['libraires', 'Prix des libraires', /^prix des libraires(?: \d{4}|$)/],
  ['livre-poche', 'Prix des lecteurs du Livre de Poche', /^(?:grand )?prix des lecteurs du livre de poche\b/],
  ['fnac', 'Prix du roman Fnac', /^prix (?:du roman )?fnac\b/],
  ['maison-presse', 'Prix Maison de la Presse', /^prix (?:maison|des maisons) de la presse\b/],
  ['livre-inter', 'Prix du Livre Inter', /^prix du livre inter(?: \d{4}|$)/],
  ['elle', 'Prix des lectrices de Elle', /^(?:grand )?prix des lectrices de elle\b/],
  ['rtl-lire', 'Prix RTL-Lire', /^(?:grand )?prix rtl lire\b/],
  ['sorcieres', 'Prix Sorcières', /^prix sorcieres\b/],
  ['incorruptibles', 'Prix des Incorruptibles', /^prix des incorruptibles\b/],
  ['pulitzer', 'Prix Pulitzer', /^prix pulitzer\b/],
];

export function awardKeys(awards) {
  return [...new Set(awards.map(award => LITERARY_AWARDS.find(([, , pattern]) => pattern.test(normalize(award)))?.[0] || 'other'))];
}

export function awardOptions(books) {
  const present = new Set(books.flatMap(book => book.awardKeys));
  return [['any', 'Tous les livres primés'], ...LITERARY_AWARDS.filter(([key]) => present.has(key)).map(([key, label]) => [key, label]), ...(present.has('other') ? [['other', 'Autres prix']] : [])];
}

export function publicationFor(row, data) {
  const entry = data?.books?.[row._id] ?? data?.periods?.[row._id];
  if (!entry || entry.isbn !== row.isbn || entry.title !== row.title || entry.author_details !== row.author_details) return null;
  const exact = entry.period_label === undefined && entry.year_range === undefined && Number.isInteger(entry.year) && entry.year >= 1450 && entry.year <= new Date().getFullYear();
  const period = entry.year === undefined && typeof entry.period_label === 'string' && entry.period_label.length > 0 && entry.period_label.length <= 80 && Array.isArray(entry.year_range) && entry.year_range.length === 2 && entry.year_range.every(value => Number.isInteger(value) && value >= -4000 && value <= new Date().getFullYear()) && entry.year_range[0] <= entry.year_range[1];
  if (!exact && !period) return null;
  try { if (new URL(entry.source).protocol !== 'https:') return null; } catch { return null; }
  return entry;
}

export function coverFor(row, publicationYear, data) {
  const entry = data?.books?.[row._id];
  if (!entry || entry.isbn !== row.isbn || entry.title !== row.title || entry.author_details !== row.author_details || (entry._id !== undefined && entry._id !== row._id) || (entry.series_details !== undefined && entry.series_details !== row.series_details)) return null;
  if (![entry.width, entry.height].every(value => Number.isInteger(value) && value > 0 && value <= 4096)) return null;
  const localImage = data.schema_version === 2 && /^[a-f0-9]{64}$/.test(entry.sha256) && ['jpg', 'png', 'webp'].some(extension => entry.src === `book-covers/${entry.sha256}.${extension}`);
  const recovered = localImage && entry.source_type === 'bookcatalogue';
  // A photograph of the actual library copy is valid even when it predates ISBNs.
  const physical = localImage && entry.source_type === 'library-photo' && entry.physical_verified === true
    && entry._id === row._id && entry.series_details === row.series_details
    && Math.min(entry.width, entry.height) >= 180 && Math.max(entry.width, entry.height) >= 280
    && entry.source === `https://biblio-breviaires.github.io/${entry.src}` && entry.image_source === entry.source;
  let researched = false;
  const identifiedEdition = /^(?:\d{13}|\d{9}[\dXx])$/.test(row.isbn) || (row.isbn === '' || /^OCLC:\d+$/.test(row.isbn)) && /^\d{13}$/.test(entry.cover_isbn);
  if (localImage && ['publisher', 'bookseller', 'institution', 'reader'].includes(entry.source_type) && entry._id === row._id && entry.series_details === row.series_details && identifiedEdition && Math.min(entry.width, entry.height) >= 180 && Math.max(entry.width, entry.height) >= 280) {
    try { researched = [entry.source, entry.image_source].every(source => new URL(source).protocol === 'https:'); } catch { /* An incomplete source does not provide a cover. */ }
  }
  const trial = (data.schema_version === 2 || data.cohort_year === 2026) && entry.source_type === undefined && publicationYear === 2026 && /^\d{13}$/.test(row.isbn) && entry.src === `book-cover-${row.isbn}.jpg` && entry.height > entry.width;
  if (!recovered && !researched && !trial && !physical) return null;
  return entry;
}

// Localized series for these exact French editions; keep import UUIDs outside the public site.
const FRENCH_SERIES = Object.freeze({
  '9782330057923': 'Joona Linna (5)', // Salomonsson Agency: Stalker (#5), 2014.
  '9782742771905': 'Le Mec de la tombe d’à côté (1)',
  '9782226192073': 'Geronimo Stilton (47)',
});
// Only editions verified against the publisher: no language label by default.
const VERIFIED_ENGLISH = new Set(['9782818704516','9780385335522','9780307566638','9780451215772','0864924054','9781910200803','9780603574221','9780603574191','9781405279642','9781405279635','9781934824795','9781781688953','9781557048400','9782278068616','9781783442010','9780789429186','9780789439901','9780152058104']);

// The catalogue date is separate from the first-publication year. A source
// attached to an edition is evidence for its ISBN, not for each later printing.
export function editionFor(row, data = {}) {
  const entry = data?.books?.[row._id];
  if (!Array.isArray(entry) || entry.length !== 6) return null;
  const [isbn, title, author, year, source, kind] = entry;
  if (isbn !== row.isbn || title !== row.title || author !== row.author_details
      || !Number.isInteger(year) || year < 1900 || year > new Date().getFullYear()) return null;
  if (kind === 'catalogue' && source === '') return { year, source: '', kind };
  if (kind !== 'source' || typeof source !== 'string') return null;
  try { if (new URL(source).protocol !== 'https:') return null; } catch { return null; }
  return { year, source, kind };
}

export function prepareBooks(rows, publicationData = {}, coverData = {}, editionData = {}) {
  const ids = new Set();
  return rows.map(row => {
    if (!row._id || !row.title || ids.has(row._id)) throw new Error('Le catalogue contient un identifiant absent ou en double.');
    ids.add(row._id);
    const authorDisplay = row.display_authors || row.author_details;
    const authors = authorDisplay.split('|').map(x => x.trim()).filter(Boolean).map(displayAuthor);
    const genreParts = row.genre.split('|').map(x => x.trim()).filter(Boolean);
    const category = genreParts.shift() || 'Genre non renseigné';
    const age = genreParts.find(x => /^(?:d[eè]s|[aà]\s+partir\s+de)\s+(?:\d|la\s+naissance\b)/i.test(x)) || '';
    const ageNumber = age.match(/^(?:d[eè]s|[aà]\s+partir\s+de)\s+(\d+)(?:\s*[–—-]\s*\d+)?\s*ans?\b/i);
    const ageMonths = age.match(/^(?:d[eè]s|[aà]\s+partir\s+de)\s+(\d+)\s*mois\b/i);
    const minAge = ageNumber ? Number(ageNumber[1]) : ageMonths ? Number(ageMonths[1]) / 12 : /^(?:d[eè]s|[aà]\s+partir\s+de)\s+la\s+naissance\b/i.test(age) ? 0 : null;
    const themes = genreParts.filter(x => x !== age).flatMap(x => x.split('•')).map(x => x.trim()).filter(Boolean);
    // A suggested reading age does not change the audience of an adult book.
    const editorialAge = age.endsWith(' (conseil de lecture)');
    const audience = editorialAge ? audienceFor(category, null) : audienceFor(category, minAge);
    const ratingNumber = Number((row.rating || '').replace(',', '.'));
    const rating = Number.isFinite(ratingNumber) && ratingNumber > 0 && ratingNumber <= 5 ? ratingNumber : null;
    const book = { id: row._id, title: row.display_title || row.title, authors, sortAuthor: authorDisplay.split('|')[0], category, age, minAge, audience, themes, rating, series: row.display_series || FRENCH_SERIES[row.isbn] || row.series_details || '', language: VERIFIED_ENGLISH.has(row.isbn) ? 'en' : '', pages: row.display_pages ?? (/^\d+$/.test(row.pages) && Number(row.pages) > 0 ? Number(row.pages) : null), summary: row.description || '', reviews: row.notes || '', isbn: row.display_isbn ?? row.isbn ?? '', addedAt: parseAddedAt(row.date_added), awards: (row.literary_awards || '').split(/\r?\n/).map(value => value.trim()).filter(Boolean) };
    const noel = noel2026Recommendation(book.isbn);
    if (noel) {
      // Le conseil mis à jour n’altère pas le rayon du livre.
      book.age = noel.label;
      book.minAge = noel.min;
      book.noel2026Age = noel.range;
    }
    book.awardKeys = awardKeys(book.awards);
    const publication = publicationFor(row, publicationData);
    book.publicationYear = publication?.year ?? null;
    book.publicationLabel = publication ? publication.period_label ?? String(publication.year) : '';
    book.publicationSource = publication?.source || '';
    const edition = editionFor(row, editionData);
    book.editionYear = edition?.year ?? null;
    book.editionSource = edition?.source || '';
    book.editionKind = edition?.kind || '';
    book.cover = row.display_cover_hidden ? null : coverFor(row, book.publicationYear, coverData);
    book.families = familiesFor(category);
    book.search = normalize([book.title, row.title, row.author_details, ...authors, row.genre, book.series].join(' '));
    book.titleWords = [...new Set(words([book.title, row.title].join(' ')))]; book.titleKey = searchKey(book.title);
    book.authorWords = [...new Set(words([row.author_details, ...authors].join(' ')))]; book.authorKey = searchKey(authors.join(' '));
    // Les catalogues saisissent les noms sous la forme « Nom, Prénom ».
    // Un nom exact prime sur un prénom ou un simple thème/prix homonyme.
    book.authorSurnameWords = [...new Set(authorDisplay.split('|').flatMap(value => {
      const trimmed = value.trim(), comma = trimmed.indexOf(',');
      return comma >= 0 ? words(trimmed.slice(0, comma)) : words(trimmed).length === 1 ? words(trimmed) : [];
    }))];
    book.otherWords = [...new Set(words([row.genre, book.series, book.isbn, ...book.awards].join(' ')))];
    return book;
  });
}

// Tranches officielles de la sélection de Noël 2026 (« En vacances, je lis aussi »).
const NOEL_2026_AGES = new Map([
  ['9782278064762', [2, 4]],
  ['9782075187541', [8, 11]], ['9782070577095', [8, 11]], ['9782070334346', [8, 11]],
  ['9798457834002', [8, 11]], ['9782081423770', [8, 11]], ['9782013225465', [8, 11]],
  ['9782266125352', [15, null]], ['9782075220651', [15, null]],
  ['9782266117807', [15, null, 'coffret']],
]);
export function noel2026Recommendation(isbn) {
  const match = NOEL_2026_AGES.get(String(isbn || '').replace(/[\s-]/g, ''));
  if (!match) return null;
  const [min, max, scope = 'title'] = match;
  const range = max === null ? `${min} ans et plus` : `${min}–${max} ans`;
  return { min, range, scope, label: `À partir de ${min} ans${scope === 'coffret' ? ' (tome 2)' : ''}` };
}
export function noel2026Match(book) {
  return noel2026Recommendation(book.isbn)?.scope || '';
}
// Seuls les conseils éditoriaux déjà associés à la fiche sont éligibles.
export function hasInstagramRecommendation(book) {
  return (book.recommendations || []).some(({ source }) => {
    try {
      const url = new URL(source.url);
      return url.protocol === 'https:' && ['instagram.com', 'www.instagram.com'].includes(url.hostname)
        && /^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname);
    } catch { return false; }
  });
}
export function filterBooks(books, state, selected) {
  const query = resolveQuery(books, state.q), authorQuery = resolveQuery(books, state.author, true), filtered = [];
  for (const book of books) {
    if (state.noel2026 && !noel2026Match(book) || state.genre && !book.families.includes(state.genre) || state.audience && book.audience !== state.audience || !ageMatches(book, state.age) || state.rating && (book.rating === null || book.rating < Number(state.rating)) || state.reviews && !book.reviews || state.selection && !selected.has(book.id)) continue;
    if (state.instagram && !hasInstagramRecommendation(book)) continue;
    if (state.award && (state.award === 'any' ? !book.awards.length : !book.awardKeys.includes(state.award))) continue;
    if (state.year && (state.year === 'unknown' ? book.publicationYear !== null || Boolean(book.publicationLabel) : book.publicationYear !== Number(state.year))) continue;
    if (!Number.isFinite(queryScore(book, authorQuery, true))) continue;
    const score = queryScore(book, query);
    if (Number.isFinite(score)) filtered.push({ book, score });
  }
  const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });
  filtered.sort((left, right) => {
    const a = left.book, b = right.book;
    if (state.sort === 'rating') return (b.rating ?? -1) - (a.rating ?? -1) || collator.compare(a.title, b.title);
    if (state.sort === 'author') return collator.compare(a.sortAuthor || '', b.sortAuthor || '') || collator.compare(a.title, b.title);
    if (state.sort !== 'title') {
      if (query && left.score !== right.score) return left.score - right.score;
      if (query?.tokens.length === 1) {
        const token = query.tokens[0], exactAuthorA = a.authorWords.includes(token), exactAuthorB = b.authorWords.includes(token);
        if (exactAuthorA !== exactAuthorB) return exactAuthorA ? -1 : 1;
        if (exactAuthorA && exactAuthorB) {
          const grouped = collator.compare(a.sortAuthor || '', b.sortAuthor || '');
          if (grouped) return grouped;
        }
      }
      const dateDifference = (b.addedAt ?? -Infinity) - (a.addedAt ?? -Infinity);
      if (dateDifference && Number.isFinite(dateDifference)) return dateDifference;
      if (a.addedAt === null && b.addedAt !== null) return 1;
      if (b.addedAt === null && a.addedAt !== null) return -1;
    }
    return collator.compare(a.title, b.title) || collator.compare(a.id, b.id);
  });
  return filtered.map(entry => entry.book);
}

export function searchCatalogue(books, state, selected, { relaxFilters = false } = {}) {
  const found = filterBooks(books, state, selected);
  if (!relaxFilters || state.noel2026 || state.instagram || state.selection || searchKey(state.q).length < 4 || ![state.author, state.genre, state.audience, state.age, state.rating, state.reviews].some(Boolean)) return { books: found, state, broadened: false };
  const widerState = { ...state, author: '', genre: '', audience: '', age: '', rating: '', award: '', year: '', reviews: false };
  const widerBooks = filterBooks(books, widerState, selected), key = searchKey(state.q);
  const exactTitleIsHidden = widerBooks.some(book => book.titleKey === key) && !found.some(book => book.titleKey === key);
  return widerBooks.length && (!found.length || exactTitleIsHidden) ? { books: widerBooks, state: widerState, broadened: true } : { books: found, state, broadened: false };
}
