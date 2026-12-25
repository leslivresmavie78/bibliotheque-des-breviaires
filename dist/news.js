import { publicationMatches, externalLinkLabel } from './ui-core.js?v=6';
import { setPermanencesView } from './permanences.js?v=9';
import { setClubView } from './club.js?v=2';

const CATEGORY_LABELS = { theme: 'Thème', coeur: 'Coup de cœur', auteur: 'Focus auteur', alerte: 'Actualité', actualite: 'Actualité littéraire', nouveautes: 'Nouveautés', vie: 'Vie de la bibliothèque' };
const parisWeekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', weekday: 'short' });

export function publicationCategory(publication) {
  return Object.hasOwn(CATEGORY_LABELS, publication.type) ? publication.type : 'theme';
}

// La fin concerne la mise en avant. Elle ne supprime jamais une publication des archives.
export function publishedPublications(publications, now = Date.now()) {
  const seen = new Set();
  return publications.filter(publication => {
    if (!publication || typeof publication.id !== 'string' || !publication.id || typeof publication.title !== 'string' || !publication.title.trim()) return false;
    const start = Date.parse(publication.starts_at), end = Date.parse(publication.ends_at);
    return publication.status !== 'draft' && publication.draft !== true && publication.published !== false && Number.isFinite(start) && Number.isFinite(end) && start < end && start <= now;
  }).sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at)).filter(publication => {
    if (seen.has(publication.id)) return false;
    seen.add(publication.id); return true;
  });
}

export function featuredPublications(publications, now = Date.now()) {
  const published = publishedPublications(publications, now).filter(publication => publication.archive_only !== true);
  const active = published.filter(publication => now < Date.parse(publication.ends_at));
  const alerts = active.filter(publication => publicationCategory(publication) === 'alerte');
  const featured = {
    theme: alerts.find(publication => publication.highlight === true) || active.find(publication => publicationCategory(publication) === 'theme') || alerts[0],
    coeur: published.find(publication => publicationCategory(publication) === 'coeur'),
    auteur: published.find(publication => publicationCategory(publication) === 'auteur'),
  };
  return Object.fromEntries(Object.entries(featured).filter(([, publication]) => publication));
}

export function defaultPublicationCategory(featured, now = Date.now()) {
  const preferred = ['Fri', 'Sat', 'Sun'].includes(parisWeekday.format(now)) ? 'coeur' : 'theme';
  return featured[preferred] ? preferred : ['theme', 'coeur', 'auteur'].find(category => featured[category]);
}

export function currentPublication(publications, now = Date.now()) {
  const featured = featuredPublications(publications, now);
  return featured[defaultPublicationCategory(featured, now)];
}

export function filterPublications(publications, category, now = Date.now(), query = '') {
  return publishedPublications(publications, now).filter(publication =>
    (category === 'all' || publicationCategory(publication) === category || (category === 'theme' && publicationCategory(publication) === 'alerte')) && publicationMatches(publication, query));
}

function node(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}

async function initNews() {
  const $ = id => document.getElementById(id);
  const dialog = $('news-dialog'), content = $('news-content');
  if (!dialog || !content) return;
  let publications = [], returnFocus = null, returnHash = '', archiveCategory = 'all', loaded = false;
  let homeBooks = new Map(), latestId = '', openedId = null, archiveSignature = '', unavailable = false, archiveQuery = '', archiveDebounce;
  const returnOrigins = new Map();

  function setView(archives, focus = false) {
    const club = location.hash === '#club-lecture';
    const params = new URLSearchParams(location.search);
    const catalogueParams = ['q','author','genre','public','age','rating','award','year'].some(key => (params.get(key) || '').trim()) ||
      ['reviews','instagram','noel2026','selection'].some(key => params.get(key) === '1') ||
      ['title','author','rating'].includes(params.get('sort'));
    const home = ['#accueil','#home-title'].includes(location.hash) || (!location.hash && !catalogueParams);
    const permanences = location.hash === '#permanences';
    $('home-view').hidden = !home;
    $('home-nav').classList.toggle('active', home);
    $('home-nav').setAttribute('aria-pressed', String(home));
    $('catalogue-view').hidden = home || archives || club || permanences; $('publications-view').hidden = !archives || club || permanences;
    $('publications-nav').classList.toggle('active', archives && !club);
    $('publications-nav').setAttribute('aria-pressed', String(archives && !club));
    setClubView(club);
    setPermanencesView(permanences);
    document.dispatchEvent(new Event('catalogue-view-change'));
    const title = home ? 'home-title' : permanences ? 'permanences-title' : club ? 'club-title' : 'publications-title';
    document.querySelector('.skip-link').href = home ? '#home-title' : permanences ? '#permanences' : club ? '#club-title' : archives ? '#publications-title' : '#results';
    if (focus) $(title).focus({ preventScroll: true });
  }

  function setHash(hash, push = false) {
    const url = new URL(location.href); url.hash = hash;
    history[push ? 'pushState' : 'replaceState'](null, '', url);
  }

  function paragraph(target, className, value) {
    if (value) target.append(node('p', className, value));
  }

  function archiveText(target, text) {
    for (const value of text.split(/\n\s*\n/)) {
      const paragraph = node('p', 'news-archive-paragraph');
      let start = 0;
      for (const match of value.matchAll(/https:\/\/[^\s<>]+/g)) {
        const url = match[0].replace(/[),.;!?]+$/, '');
        paragraph.append(document.createTextNode(value.slice(start, match.index)));
        const internal = new URL(url).hostname === 'biblio-breviaires.github.io';
        const destination = new URL(url);
        const label = internal ? (destination.hash.startsWith('#livre=') ? 'Voir la fiche du livre' : 'Voir les livres dans notre catalogue') : externalLinkLabel(url);
        const link = node('a', '', label);
        if (internal) {
          link.href = destination.search ? './'+destination.search+destination.hash : destination.hash || '#catalogue';
          if (destination.hash.startsWith('#livre=')) link.addEventListener('click', () => { if(dialog.open) {setView(false);dialog.close();} });
        } else {
          link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.setAttribute('aria-label', label+' (nouvel onglet)');
        }
        paragraph.append(link); start = match.index + url.length;
      }
      paragraph.append(document.createTextNode(value.slice(start))); target.append(paragraph);
    }
  }

  function showPublication(publication, rememberLocation = true) {
    if (openedId === publication.id && dialog.open) return;
    if (!dialog.open) {
      returnFocus = document.activeElement;
      returnHash = !rememberLocation && returnOrigins.has(publication.id) ? returnOrigins.get(publication.id) : !$('home-view').hidden ? '#accueil' : $('catalogue-view').hidden ? '#selections' : '#catalogue';
      returnOrigins.set(publication.id, returnHash);
    }
    openedId = publication.id;
    const header = node('header', 'news-dialog-header');
    const title = node('h2', '', publication.title); title.id = 'news-detail-title';
    paragraph(header, 'news-kicker', publication.period); header.append(title); paragraph(header, '', publication.lead);
    const body = node('div', 'news-dialog-body');
    const linkedBooks = (Array.isArray(publication.books) ? publication.books : []).filter(book => book.id);
    if (linkedBooks.length) {
      const quickBooks = node('div', 'news-quick-books');
      const quickLink = (book, label, className = '') => {
        const link = node('a', className, label); link.href = `#livre=${encodeURIComponent(book.id)}`;
        link.setAttribute('aria-label', `Voir le livre au catalogue : ${book.title}`);
        link.addEventListener('click', () => { setView(false); dialog.close(); });
        return link;
      };
      if (linkedBooks.length === 1) quickBooks.append(quickLink(linkedBooks[0], 'Voir le livre au catalogue', 'primary-button'));
      else {
        const details = node('details'), summary = node('summary', '', `Voir les ${linkedBooks.length} livres au catalogue`), list = node('ul');
        for (const book of linkedBooks) { const item = node('li'); item.append(quickLink(book, book.title)); list.append(item); }
        details.append(summary, list); quickBooks.append(details);
      }
      body.append(quickBooks);
    }
    if (publication.archive_only === true) {
      paragraph(body, 'news-archive-note', 'Archive : les rendez-vous, horaires et annonces de ce message se rapportent à sa date de publication.');
      paragraph(body, 'news-editorial-note', publication.editorial_note);
    }
    paragraph(body, 'news-intro', publication.intro);
    if (typeof publication.body === 'string') archiveText(body, publication.body);
    if (Array.isArray(publication.images) && publication.images.length) {
      const gallery = node('div', 'news-archive-images');
      for (const visual of publication.images) {
        if (!/^\.\/archive-wa-[a-zA-Z0-9-]+\.jpg$/.test(visual.src) || !visual.alt) continue;
        const link = node('a', 'news-archive-image'); link.href = visual.src;
        link.target = '_blank'; link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label', `Agrandir : ${visual.alt} (nouvel onglet)`);
        const image = document.createElement('img'); image.src = visual.src;
        image.alt = visual.alt; image.loading = 'lazy'; image.decoding = 'async';
        if (visual.width > 0 && visual.height > 0) { image.width = visual.width; image.height = visual.height; }
        link.append(image); gallery.append(link);
      }
      body.append(gallery);
    }
    if (publication.body && publication.books?.length) body.append(node('h3', 'news-related-title', 'Retrouver les livres dans le catalogue'));
    for (const book of Array.isArray(publication.books) ? publication.books : []) {
      const section = node('section', 'news-book');
      section.append(node('h3', '', book.title)); paragraph(section, 'news-book-author', book.author); paragraph(section, 'news-book-text', book.text);
      paragraph(section, 'news-book-notice', book.notice);
      const actions = node('div', 'news-book-actions');
      if (book.id) {
        const link = node('a', 'primary-button', 'Voir la fiche du livre');
        link.href = `#livre=${encodeURIComponent(book.id)}`;
        link.setAttribute('aria-label', `Voir la fiche : ${book.title}`);
        link.addEventListener('click', () => { setView(false); dialog.close(); });
        actions.append(link);
      }
      section.append(actions); body.append(section);
    }
    paragraph(body, 'news-outro', publication.outro); paragraph(body, 'news-signoff', publication.venue); paragraph(body, 'news-signoff', publication.signoff);
    content.replaceChildren(header, body);
    if (rememberLocation) setHash(`actualite=${encodeURIComponent(publication.id)}`, true);
    document.body.classList.add('news-open');
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0; $('close-news').focus({ preventScroll: true });
  }

  function showFromHash() {
    if (location.hash.startsWith('#actualite=')) {
      if (!loaded) return;
      let id; try { id = decodeURIComponent(location.hash.slice('#actualite='.length)); } catch { id = ''; }
      const publication = publishedPublications(publications).find(item => item.id === id);
      if (publication) { setView(true); showPublication(publication, false); }
      else {
        if (dialog.open) dialog.close();
        setView(true); $('publications-empty').hidden = false;
        $('publications-empty').textContent = 'Cette communication n’est pas disponible pour le moment.';
      }
      return;
    }
    if (dialog.open) dialog.close();
    setView(['#selections', '#a-la-une', '#publications-title', '#club-lecture', '#bienfaits-lecture'].includes(location.hash));
    if (location.hash === '#bienfaits-lecture') {
      $('bienfaits-panel').open = true;
      requestAnimationFrame(() => $('bienfaits-lecture').scrollIntoView({block:'start'}));
    }
  }

  function renderArchives() {
    const visible = filterPublications(publications, archiveCategory, Date.now(), archiveQuery).filter(publication => publication.id !== latestId || archiveQuery.trim() || archiveCategory !== 'all'), fragment = document.createDocumentFragment();
    for (const publication of visible) {
      const article = node('article', 'publication-row'), copy = node('div', 'publication-copy');
      const category = publicationCategory(publication);
      copy.append(node('p', 'publication-category', category === 'alerte' && publication.label ? publication.label : CATEGORY_LABELS[category]), node('h2', '', publication.title));
      paragraph(copy, 'publication-period', publication.period);
      const link = node('a', 'publication-read', 'Lire'); link.href = `#actualite=${encodeURIComponent(publication.id)}`;
      link.setAttribute('aria-label', `Lire la communication : ${publication.title}`);
      link.addEventListener('click', event => { event.preventDefault(); showPublication(publication); });
      article.append(copy, link); fragment.append(article);
    }
    $('publications-list').replaceChildren(fragment);
    $('publications-count').textContent = `${visible.length} communication${visible.length > 1 ? 's' : ''}`;
    $('publications-empty').hidden = !!visible.length;
    $('publications-empty').textContent = unavailable ? 'Les communications n’ont pas pu être chargées. Réessayez en actualisant la page.' : archiveQuery.trim() ? 'Aucun message ne correspond. Essayez un autre mot ou choisissez la rubrique « Toutes ».' : 'Aucune communication dans cette rubrique pour le moment.';
    $('clear-publication-search').hidden = !archiveQuery;
    const searchLabel = $('publication-search-label');
    if (searchLabel) searchLabel.textContent = archiveQuery.trim() ? `Recherche : ${archiveQuery.trim()}` : 'Rechercher';
    for (const button of $('publication-filters').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.category === archiveCategory));
  }

  function renderFeatured() {
    // Select the latest published communication, using the existing editorial visibility rules.
    const published = publishedPublications(publications);
    const newest = published[0];
    const latest = published.find(p => Array.isArray(p.books) && p.books.some(book => book.id));
    if (!latest) return;
    latestId = latest.id;
    for(const id of ['home-news-latest','news-latest-notice']){
      const notice = $(id); notice.hidden = !newest || newest.id === latest.id;
      notice.replaceChildren();
      if(!notice.hidden){
        notice.append(node('p','home-eyebrow','Dernière actualité'),node('h2','',newest.title),node('p','home-feature-date',new Intl.DateTimeFormat('fr-FR',{dateStyle:'long',timeZone:'Europe/Paris'}).format(new Date(newest.starts_at))));
        paragraph(notice,'home-feature-summary',newest.summary || newest.intro || newest.lead);
        const link=node('a','home-text-link','Lire la communication');link.href='#actualite='+encodeURIComponent(newest.id);notice.append(link);
      }
    }
    function populate(target, expanded) {
      target.replaceChildren();
      const kicker = node('p', 'home-eyebrow', expanded ? 'Dernière sélection de livres' : (CATEGORY_LABELS[publicationCategory(latest)] || 'Sélection'));
      const heading = node(expanded ? 'h2' : 'h3', 'home-feature-title', latest.title.replace(/^[^\p{L}\p{N}]+/u,''));
      const date = node('p', 'home-feature-date', new Intl.DateTimeFormat('fr-FR',{dateStyle:'long',timeZone:'Europe/Paris'}).format(new Date(latest.starts_at)));
      target.append(kicker, heading, date);
      if (latest.intro) target.append(node('p','home-feature-intro',latest.intro));
      else if (latest.summary || latest.lead) target.append(node('p','home-feature-summary',latest.summary || latest.lead));
      const row = node('div','home-book-row');
      for (const reference of latest.books.filter(book=>book.id)) {
        const book = homeBooks.get(String(reference.id));
        const card = node('article','home-book');
        const cover = node('div','home-cover');
        if (book?.cover?.src) {
          const image=node('img'); image.src=book.cover.src; image.alt='Couverture de '+reference.title; image.loading='lazy'; image.decoding='async';
          image.addEventListener('error',()=>{image.remove(); cover.hidden=true; card.classList.add('home-no-cover')},{once:true}); cover.append(image);
        } else {cover.hidden=true;card.classList.add('home-no-cover')}
        const copy=node('div','home-book-copy');copy.append(node('h3','',reference.title),node('p','home-book-author',reference.author || book?.authors?.join(' · ') || ''));
        if (expanded && reference.text) copy.append(node('p','home-book-text',reference.text));
        const link=node('a',expanded?'primary-button':'home-text-link','Voir la fiche');link.href='#livre='+encodeURIComponent(reference.id);
        link.setAttribute('aria-label','Voir la fiche : '+reference.title);copy.append(link);card.append(cover,copy);row.append(card);
      }
      target.append(row);
      if(expanded){const details=node('details','home-full-com'), summary=node('summary','','Lire la communication complète');details.append(summary);if(latest.archive_only)details.append(node('p','news-archive-note','Archive : les rendez-vous et horaires de ce message se rapportent à sa date de publication.'));if(typeof latest.body==='string')archiveText(details,latest.body);else{if(latest.intro)paragraph(details,'',latest.intro);for(const book of latest.books){details.append(node('h3','',book.title));paragraph(details,'',book.text);}paragraph(details,'',latest.outro);paragraph(details,'',latest.signoff);}const link=node('a','home-text-link','Voir la communication et ses illustrations');link.href='#actualite='+encodeURIComponent(latest.id);details.append(link);target.append(details);}
    }
    populate($('home-featured'),false);populate($('news-featured'),true);$('news-featured').hidden=false;
  }
  document.addEventListener('home-books-ready',event=>{homeBooks = new Map(event.detail.map(book=>[String(book.id),book])); if(loaded)renderFeatured();});
  async function renderNextOpening(){
    try {
      const r=await fetch(new URL('./permanences.json',import.meta.url),{cache:'no-cache'});if(!r.ok)throw Error();
      const data=await r.json(), today=new Intl.DateTimeFormat('fr-CA',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      const slot=(data.slots||[]).filter(s=>s.status==='open'&&s.date>=today).sort((a,b)=>a.date.localeCompare(b.date))[0];if(!slot)throw Error();
      const d=new Intl.DateTimeFormat('fr-FR',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'}).format(new Date(slot.date+'T12:00:00Z'));
      const fmt=t=>{const [h,m]=t.split(':');return Number(h)+' h'+(m==='00'?'':' '+m)};
      $('home-opening-date').textContent=d.charAt(0).toUpperCase()+d.slice(1);
      $('home-opening-time').textContent=fmt(slot.start)+' – '+fmt(slot.end);
      $('home-opening-hosts').textContent=slot.volunteers?.length?'Venez rencontrer '+new Intl.ListFormat('fr-FR').format(slot.volunteers)+'.':'';
    } catch { $('home-opening-date').textContent='Consultez le calendrier des ouvertures.'; }
  }
  renderNextOpening();
  function refreshPublications() {
    const nextArchive = publishedPublications(publications).map(publication => publication.id).join('|');
    if (nextArchive !== archiveSignature) { archiveSignature = nextArchive; renderFeatured(); renderArchives(); }
  }

  $('home-nav').addEventListener('click', () => {
    // The home link must remain the canonical entry point, free of old search filters.
    const url = new URL(location.href); url.search = ''; url.hash = '';
    if (url.href !== location.href) history.pushState(null, '', url);
    setView(false, true); window.scrollTo({top: 0, behavior: 'instant'});
  });
  $('publications-nav').addEventListener('click', () => { if (location.hash !== '#selections') setHash('selections', true); setView(true, true); });
  const showPermanences = () => { if (location.hash !== '#permanences') setHash('permanences', true); setView(false, true); };
  $('permanences-nav').addEventListener('click', showPermanences);
  $('footer-permanences').addEventListener('click', event => { if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return; event.preventDefault(); showPermanences(); $('permanences').scrollIntoView(); });
  $('club-nav').addEventListener('click', () => { if (location.hash !== '#club-lecture') setHash('club-lecture', true); setView(false, true); });
  document.addEventListener('show-catalogue', () => { setHash('catalogue'); setView(false); });
  $('publication-filters').addEventListener('click', event => {
    const button = event.target.closest('button[data-category]'); if (!button) return;
    archiveCategory = button.dataset.category; renderArchives();
  });
  const searchArchives = () => { clearTimeout(archiveDebounce); archiveQuery = $('publication-search').value.slice(0, 250); renderArchives(); };
  $('publication-search').addEventListener('input', () => { clearTimeout(archiveDebounce); archiveDebounce = setTimeout(searchArchives, 220); });
  $('publication-search-form').addEventListener('submit', event => { event.preventDefault(); searchArchives(); });
  $('clear-publication-search').addEventListener('click', () => { $('publication-search').value = ''; searchArchives(); $('publication-search').focus(); });
  $('close-news').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    document.body.classList.remove('news-open'); openedId = null;
    if (location.hash.startsWith('#actualite=')) { setHash(returnHash); setView(returnHash === '#selections'); }
    if (!document.querySelector('dialog[open]') && returnFocus?.isConnected && returnFocus.getClientRects().length) returnFocus.focus({ preventScroll: true });
  });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  window.addEventListener('hashchange', showFromHash); window.addEventListener('popstate', showFromHash);
  document.addEventListener('visibilitychange', () => { if (loaded && !document.hidden) refreshPublications(); });
  showFromHash();
  try {
    const response = await fetch(new URL('./actualites.json', import.meta.url), { cache: 'no-cache' });
    if (!response.ok) throw new Error('Communications indisponibles');
    const data = await response.json(); if (!Array.isArray(data.publications)) throw new Error('Format des communications incorrect');
    publications = data.publications;
  } catch { unavailable = true; /* Le catalogue reste consultable. */ }
  loaded = true; refreshPublications(); renderArchives(); showFromHash();
  // Les publications déjà commencées restent accessibles après leur période.
  setInterval(refreshPublications, 60000);
}

if (typeof document !== 'undefined') initNews();
