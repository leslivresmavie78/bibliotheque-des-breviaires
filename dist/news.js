import { publicationMatches, externalLinkLabel } from './ui-core.js?v=6';
import { setPermanencesView } from './permanences.js?v=10';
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
    const quiz = location.hash === '#quiz-litteraire';
    const params = new URLSearchParams(location.search);
    const catalogueParams = ['q','author','genre','public','age','rating','award','year'].some(key => (params.get(key) || '').trim()) ||
      ['reviews','instagram','noel2026','selection'].some(key => params.get(key) === '1') ||
      ['title','author','rating'].includes(params.get('sort'));
    const home = ['#accueil','#home-title'].includes(location.hash) || (!location.hash && !catalogueParams);
    const permanences = location.hash === '#permanences';
    $('home-view').hidden = !home;
    $('home-nav').classList.toggle('active', home);
    $('home-nav').setAttribute('aria-pressed', String(home));
    $('catalogue-view').hidden = home || archives || club || permanences || quiz; $('publications-view').hidden = !archives || club || permanences || quiz;
    $('quiz-litteraire').hidden = !quiz; $('quiz-nav').classList.toggle('active',quiz); $('quiz-nav').setAttribute('aria-pressed',String(quiz));
    $('publications-nav').classList.toggle('active', archives && !club && !quiz);
    $('publications-nav').setAttribute('aria-pressed', String(archives && !club && !quiz));
    setClubView(club);
    setPermanencesView(permanences);
    document.dispatchEvent(new Event('catalogue-view-change'));
    const title = home ? 'home-title' : permanences ? 'permanences-title' : club ? 'club-title' : quiz ? 'quiz-title' : 'publications-title';
    document.querySelector('.skip-link').href = home ? '#home-title' : permanences ? '#permanences' : club ? '#club-title' : quiz ? '#quiz-title' : archives ? '#publications-title' : '#results';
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
        const label = internal ? (destination.hash.startsWith('#livre=') ? 'Voir la fiche du livre' : destination.hash === '#quiz-litteraire' ? 'Jouer au quiz sur la lecture' : 'Voir les livres dans notre catalogue') : externalLinkLabel(url);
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
        if (!/^\.\/archive-wa-[a-zA-Z0-9-]+\.(?:jpg|webp)$/.test(visual.src) || !visual.alt) continue;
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
    if(location.hash === "#quiz-litteraire"){ $("quiz-panel").open=true;requestAnimationFrame(()=>$("quiz-litteraire").scrollIntoView({block:"start"})); }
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
      const data=await r.json();
      const parts=Object.fromEntries(new Intl.DateTimeFormat('fr-CA',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(p=>[p.type,p.value]));
      const today=parts.year+'-'+parts.month+'-'+parts.day, time=parts.hour+':'+parts.minute;
      const slot=(data.slots||[]).filter(s=>s.status==='open'&&(s.date>today||(s.date===today&&s.end>time))).sort((a,b)=>a.date.localeCompare(b.date)||(a.start||'').localeCompare(b.start||''))[0];if(!slot)throw Error();
      const d=new Intl.DateTimeFormat('fr-FR',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'}).format(new Date(slot.date+'T12:00:00Z'));
      const fmt=t=>{const [h,m]=t.split(':');return Number(h)+' h'+(m==='00'?'':' '+m)};
      $('home-opening-date').textContent=d.charAt(0).toUpperCase()+d.slice(1);
      $('home-opening-time').textContent=fmt(slot.start)+' – '+fmt(slot.end);
      $('home-opening-hosts').textContent=slot.volunteers?.length?'De permanence : '+new Intl.ListFormat('fr-FR').format(slot.volunteers)+'.':'';
    } catch { $('home-opening-date').textContent='Consultez le calendrier des ouvertures.';$('home-opening-time').textContent='';$('home-opening-hosts').textContent=''; }
  }
  renderNextOpening();
  // Refresh while the home remains open, including after the closing hour.
  window.setInterval(()=>{if(!document.hidden && !$('home-view').hidden)renderNextOpening();},60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)renderNextOpening();});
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
  $('quiz-nav').addEventListener('click', () => { if (location.hash !== '#quiz-litteraire') setHash('quiz-litteraire',true); setView(false,true); });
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

const QUIZ_QUESTIONS = [
  {id:'2523',cover:"book-covers/5995757a1b1a1566a11d2e7a34444390c4603f56ea022517c287abcc4a384838.jpg",title:'Jane Eyre',answers:['Emily Brontë','Charlotte Brontë','Mary Shelley'],correct:1},
  {id:'3530',cover:"book-covers/690255f4f02a548915b5bebd4309d8b310d0761dfb64c8792a77023f68daba62.jpg",title:'Le Petit Prince',answers:['Jules Verne','Marcel Pagnol','Antoine de Saint-Exupéry'],correct:2},
  {id:'1475',cover:"book-covers/45a9891a5afbdfbe52fc2c7e2005b23bac6d6501ec2a73e6c698f26eebbe7845.jpg",title:'L’Amant',answers:['Marguerite Duras','Françoise Sagan','Annie Ernaux'],correct:0},
  {id:'1580',cover:"book-covers/8fbe71627cccbe0671392157437f44dce67b562f88b381a6ecb2ca4b60fc7c25.jpg",title:'Le Nom de la rose',answers:['Italo Calvino','Umberto Eco','Dino Buzzati'],correct:1},
  {id:'3293',cover:"book-covers/f0371b881c7058361311c0e3cccc04da92b1ddbfc743c1a59645d30d1e6041a8.jpg",title:'Le Grand Meaulnes',answers:['Alain-Fournier','Louis Aragon','Marcel Proust'],correct:0},
  {id:'2565',cover:"book-covers/98f1b1671966a3d6cb193730b237a924164e58b63bc56e147d73b256d283489b.jpg",title:'Charlie et la chocolaterie',answers:['Michael Morpurgo','David Walliams','Roald Dahl'],correct:2},
  {id:'1713',cover:"book-covers/7d3a3d6104b07d084cba2cdd020acd87bf47039799c7fd495ac27df0d7ab1dfb.jpg",title:'Veiller sur elle',answers:['Pierre Lemaitre','Jean-Baptiste Andrea','David Foenkinos'],correct:1},
  {id:'1887',cover:"book-covers/d73bc6f9327098d8ddb72f52649c8845af3278b09a8d73108d44e142a79c4235.jpg",title:'Ce que je sais de toi',answers:['Éric Chacour','Gaël Faye','Laurent Gounelle'],correct:0},
  {id:'1735',cover:"book-covers/1ac4ee5c6bfa95fcb35f3351342272b28febd801cdb09309978d6fea97d0e67a.jpg",title:'La Nuit au cœur',answers:['Leïla Slimani','Maylis de Kerangal','Nathacha Appanah'],correct:2},
  {id:'355',cover:"book-covers/e0b6ed8067f3581e078ae95ae22834d74a6c4f6dd44eaa8f068a2a451b393ff2.jpg",title:'L’Art de perdre',answers:['Alice Zeniter','Delphine de Vigan','Marie Vareille'],correct:0},
  {id:'3523',cover:"book-cover-9782080510655.jpg",title:'D’autres printemps',answers:['Agnès Martin-Lugand','Virginie Grimaldi','Mélissa Da Costa'],correct:1},
  {id:'2894',cover:"book-covers/7433cf3c22a1b8a1139350c2e745d31618f1a0d5be3f4ddbb580894fb237171d.jpg",title:'Fantastique Maître Renard',answers:['René Goscinny','Lewis Carroll','Roald Dahl'],correct:2}
];

// Editions by calendar month, Paris timezone. Extend with verified catalogue IDs only.
const QUIZ_MONTHS = {
  "2027-01": {
  "theme": "Et si on parlait lecture ?",
  "questionCount": 10,
  "questions": [
    {
      "key": "books",
      "question": "En moyenne, combien de livres un Français de 15 ans et plus a-t-il lu en un an, selon le baromètre 2025 ?",
      "answers": [
        "6 livres",
        "18 livres",
        "35 livres"
      ],
      "correct": 1,
      "explanation": "18 livres (contre 22 en 2023), papier et numérique, y compris les BD et mangas. 26 % des répondants ont lu 20 livres ou plus ; les grands lecteurs tirent donc la moyenne vers le haut. Les lectures professionnelles et celles faites aux enfants sont exclues.",
      "source": "https://centrenationaldulivre.fr/sites/default/files/2025-04/Barom%C3%A8tre%20Les%20Fran%C3%A7ais%20et%20la%20lecture%20Rapport%20complet%202025-04-08%20OK.pdf#page=13",
      "sourceName": "CNL / Ipsos, 2025, p. 13"
    },
    {
      "key": "minutes",
      "question": "Combien de temps les Français consacrent-ils en moyenne à la lecture de livres chaque jour ?",
      "answers": [
        "31 minutes",
        "1 heure",
        "10 minutes"
      ],
      "correct": 0,
      "explanation": "31 minutes par jour en 2025, soit 3 h 40 par semaine. C’est 10 minutes de moins qu’en 2023.",
      "source": "https://centrenationaldulivre.fr/donnees-cles/les-francais-et-la-lecture-en-2025",
      "sourceName": "CNL / Ipsos, 2025, p. 32"
    },
    {
      "key": "genre",
      "question": "Quel est le genre de livres le plus lu en France ?",
      "answers": [
        "La bande dessinée",
        "Les livres pratiques",
        "Le roman"
      ],
      "correct": 2,
      "explanation": "Le roman arrive en tête : sept Français interrogés sur dix disent en avoir lu dans l’année.",
      "source": "https://centrenationaldulivre.fr/donnees-cles/les-francais-et-la-lecture-en-2025",
      "sourceName": "CNL / Ipsos, 2025"
    },
    {
      "key": "audio",
      "question": "Quelle proportion des Français dit avoir déjà écouté un livre audio ?",
      "answers": [
        "12 %",
        "32 %",
        "70 %"
      ],
      "correct": 1,
      "explanation": "32 % en 2025, contre 18 % en 2017. On peut entrer dans une histoire de différentes façons !",
      "source": "https://centrenationaldulivre.fr/donnees-cles/les-francais-et-la-lecture-en-2025",
      "sourceName": "CNL / Ipsos, 2025"
    },
    {
      "key": "quarter",
      "question": "Combien de minutes de lecture quotidienne le Centre national du livre encourage-t-il avec son rendez-vous national ?",
      "answers": [
        "5 minutes",
        "15 minutes",
        "1 heure"
      ],
      "correct": 1,
      "explanation": "15 minutes, ou davantage si l’envie est là. Le prochain Quart d’heure de lecture national est fixé au 9 mars 2027.",
      "source": "https://centrenationaldulivre.fr/actualites/prenons-le-temps-de-lire-la-6e-edition-du-quart-d-heure-de-lecture-national-aura-lieu-le",
      "sourceName": "CNL, Quart d’heure de lecture 2027"
    },
    {
      "key": "stress",
      "question": "Dans une étude de 2009 sur des étudiants en santé, combien de temps a duré la séance de lecture testée pour réduire des signes physiques de stress ?",
      "answers": [
        "2 minutes",
        "3 heures",
        "30 minutes"
      ],
      "correct": 2,
      "explanation": "30 minutes. Chez les 22 étudiants volontaires, la pression artérielle et le rythme cardiaque ont baissé après la séance. C’est un petit essai, pas une durée minimale garantie pour tout le monde.",
      "source": "https://shu.elsevierpure.com/en/publications/stress-management-strategies-for-students-the-immediate-effects-o/",
      "sourceName": "Rizzolo et coll., 2009, Seton Hall University"
    },
    {
      "key": "brain",
      "question": "La lecture peut notamment exercer quelle capacité ?",
      "answers": [
        "L’empathie",
        "L’équilibre sur un pied",
        "La vision nocturne"
      ],
      "correct": 0,
      "explanation": "L’empathie : se plonger dans les expériences des personnages peut aider à comprendre le point de vue d’autrui. C’est l’un des bienfaits présentés par la neuropsychologue Sylvie Chokron.",
      "source": "https://centrenationaldulivre.fr/reveillez-votre-cerveau-lisez-le-depliant-propose-par-le-cnl-et-fleurus",
      "sourceName": "CNL / Fleurus, Sylvie Chokron, 2026"
    },
    {
      "key": "readers",
      "question": "En 2025, quelle part des Français de 15 ans et plus déclare avoir lu au moins un livre en un an ?",
      "answers": [
        "87 %",
        "45 %",
        "60 %"
      ],
      "correct": 0,
      "explanation": "87 %. Les livres papier et numériques sont pris en compte, pas les lectures professionnelles ou les livres lus aux enfants.",
      "source": "https://centrenationaldulivre.fr/donnees-cles/les-francais-et-la-lecture-en-2025",
      "sourceName": "CNL / Ipsos, 2025, p. 13"
    },
    {
      "key": "screens",
      "question": "En moyenne, combien de temps par semaine les Français passent-ils devant des écrans hors lecture numérique, études et travail ?",
      "answers": [
        "8 h",
        "12 h",
        "23 h 27"
      ],
      "correct": 2,
      "explanation": "23 h 27 par semaine, contre 3 h 40 passées à lire des livres, selon l’enquête de 2025.",
      "source": "https://centrenationaldulivre.fr/donnees-cles/les-francais-et-la-lecture-en-2025",
      "sourceName": "CNL / Ipsos, 2025"
    },
    {
      "key": "distraction",
      "question": "Quelle proportion des lecteurs dit faire autre chose en même temps qu’elle lit ?",
      "answers": [
        "5 %",
        "27 %",
        "80 %"
      ],
      "correct": 1,
      "explanation": "27 %, notamment envoyer des messages ou consulter les réseaux sociaux. Une petite pause sans notifications peut être une belle façon de retrouver le fil d’une histoire.",
      "source": "https://centrenationaldulivre.fr/donnees-cles/les-francais-et-la-lecture-en-2025",
      "sourceName": "CNL / Ipsos, 2025"
    }
  ]
},
  "2027-02": {
  "theme": "Romance · On se laisse charmer",
  "questionCount": 10,
  "questions": [
    {
      "id": "1827",
      "title": "Orgueil et Préjugé",
      "author": "Jane Austen",
      "question": "Quel est le nom du héros dont Elizabeth Bennet doit apprendre à dépasser ses préjugés ?",
      "answers": [
        "M. Rochester",
        "M. Darcy",
        "Heathcliff"
      ],
      "correct": 1
    },
    {
      "id": "2523",
      "title": "Jane Eyre",
      "author": "Charlotte Brontë",
      "question": "Dans quel roman une jeune gouvernante tombe-t-elle amoureuse de M. Rochester ?",
      "answers": [
        "Jane Eyre",
        "La Petite Fadette",
        "Orgueil et Préjugés"
      ],
      "correct": 0
    },
    {
      "id": "444",
      "title": "La Petite Fadette",
      "author": "George Sand",
      "question": "Qui a écrit l’histoire d’amour entre Fadette et Landry ?",
      "answers": [
        "Colette",
        "Marguerite Duras",
        "George Sand"
      ],
      "correct": 2
    },
    {
      "id": "2015",
      "title": "Cyrano de Bergerac",
      "author": "Edmond Rostand",
      "question": "Qui a écrit ces mots sur le baiser : « Un point rose qu’on met sur l’i du verbe aimer » ?",
      "answers": [
        "Victor Hugo",
        "Edmond Rostand",
        "Alfred de Musset"
      ],
      "correct": 1,
      "quoteSource": "https://fr.wikisource.org/wiki/Page:Rostand_-_Cyrano_de_Bergerac.djvu/125",
      "quoteNote": "Cyrano de Bergerac, acte III, scène du balcon. Retrouvez le texte original."
    },
    {
      "id": "3058",
      "title": "Roméo et Juliette (adaptation manga)",
      "author": "William Shakespeare (adaptation : Megumi Isakawa)",
      "question": "Qui a écrit : « La fleur que nous nommons la rose, sentirait tout aussi bon sous un autre nom » ?",
      "answers": [
        "William Shakespeare",
        "Jane Austen",
        "Edmond Rostand"
      ],
      "correct": 0,
      "quoteSource": "https://fr.wikisource.org/wiki/Rom%C3%A9o_et_Juliette/Traduction_Mont%C3%A9gut%2C_1872",
      "quoteNote": "Roméo et Juliette, acte II, traduction Émile Montégut (1872). L’adaptation manga est dans nos rayons."
    },
    {
      "id": "1159",
      "title": "Et si c’était vrai...",
      "author": "Marc Lévy",
      "question": "Dans quel roman un homme découvre-t-il une mystérieuse jeune femme dans le placard de son nouvel appartement ?",
      "answers": [
        "Sauve-moi",
        "La Fille de papier",
        "Et si c’était vrai..."
      ],
      "correct": 2
    },
    {
      "id": "732",
      "title": "Le Mec de la tombe d’à côté",
      "author": "Katarina Mazetti",
      "question": "Où Désirée, bibliothécaire, et Benny, agriculteur, se rencontrent-ils ?",
      "answers": [
        "Dans un café",
        "Au cimetière",
        "Dans un train"
      ],
      "correct": 1
    },
    {
      "id": "1638",
      "title": "Quand souffle le vent du nord",
      "author": "Daniel Glattauer",
      "question": "Dans quel roman un courriel envoyé à la mauvaise personne déclenche-t-il une histoire d’amour ?",
      "answers": [
        "Quand souffle le vent du nord",
        "Un hiver pour te résister",
        "The Deal"
      ],
      "correct": 0
    },
    {
      "id": "3506",
      "title": "The Deal",
      "author": "Elle Kennedy",
      "question": "Quel sport pratique Garrett, qui demande à Hannah de l’aider pour ses examens dans The Deal ?",
      "answers": [
        "Rugby",
        "Basket",
        "Hockey sur glace"
      ],
      "correct": 2
    },
    {
      "id": "3538",
      "title": "Un hiver pour te résister",
      "author": "Morgane Moncomble",
      "question": "Dans quelle discipline Lily et Orion doivent-ils faire équipe ?",
      "answers": [
        "Tennis",
        "Patinage artistique",
        "Danse classique"
      ],
      "correct": 1
    }
  ]
}
};
function quizMonth(date=new Date()){const parts=new Intl.DateTimeFormat('fr-FR',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit'}).formatToParts(date);return parts.find(p=>p.type==='year').value+'-'+parts.find(p=>p.type==='month').value;}
// Ouverture anticipée du quiz de janvier le 28 décembre 2026 ; conserver la découverte de décembre en archive.
function quizEditionKey(date=new Date()){const month=quizMonth(date);const day=Number(new Intl.DateTimeFormat('fr-FR',{timeZone:'Europe/Paris',day:'numeric'}).format(date));return month==='2026-12'&&day>=28?'2027-01':month;}
function initLiteraryQuiz() {
  const panel = document.getElementById('quiz-panel'), root = document.getElementById('quiz-game');
  if (!panel || !root) return;
  let books = new Map(), questions = [], index = 0, score = 0, answered = false, started=false, gameMonth='', finished=false, trustedGame=false;
  const theme=document.getElementById('quiz-theme');
  const archives=document.getElementById('quiz-archives'),archiveList=document.getElementById('quiz-archive-list');
  let selectedArchive=null,quizReady=false;
  const edition=()=>QUIZ_MONTHS[quizEditionKey()];
  function updateTheme(){if(!started&&theme)theme.textContent=edition()?edition().theme+' · '+(edition().questionCount||6)+' questions pour jouer.':'Connaissez-vous les auteurs de nos livres ? Six questions, six découvertes à faire dans les rayons.';}
  updateTheme();
  const make = (tag, cls, text) => {const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
  const currentKey=()=>quizEditionKey();
  const archiveMonths=()=>['2026-12',...Object.keys(QUIZ_MONTHS)].filter((m,i,a)=>a.indexOf(m)===i && m<currentKey()).sort().reverse();
  const archiveEdition=m=>m==='2026-12'?{theme:'Le quiz découverte',questions:QUIZ_QUESTIONS,questionCount:6}:QUIZ_MONTHS[m];
  const monthLabel=m=>new Intl.DateTimeFormat('fr-FR',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(m+'-01T00:00:00Z'));
  function renderArchives(){
    if(!archives||!archiveList)return;
    const past=archiveMonths();archives.hidden=!past.length;
    archiveList.replaceChildren();
    if(selectedArchive){const current=make('button','quiz-choice','Jouer au quiz du mois');current.type='button';current.disabled=!quizReady;current.addEventListener('click',e=>start(e,null));archiveList.append(current);}
    for(const month of past){const e=archiveEdition(month);if(!e)continue;
      const button=make('button','quiz-choice',monthLabel(month)+' · '+e.theme);button.type='button';button.disabled=!quizReady;button.setAttribute('aria-label','Rejouer : '+monthLabel(month)+' — '+e.theme);button.addEventListener('click',event=>start(event,month));archiveList.append(button);
    }
  }
  function start(event, archivedMonth=null) {
    selectedArchive=archiveMonths().includes(archivedMonth)?archivedMonth:null;
    const active=selectedArchive?archiveEdition(selectedArchive):edition(); const pool=(active?.questions || QUIZ_QUESTIONS).filter(q=>q.source || !books.size || books.has(q.id));
    if(!pool.length){root.replaceChildren(make('p','','Le quiz se prépare. Réessayez dans un instant.'));return;}
    const shuffled=pool.slice();for(let i=shuffled.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];}
    questions=shuffled.slice(0,active?.questionCount||6);index=0;score=0;gameMonth=selectedArchive||currentKey(); started=true;finished=false;trustedGame=event?.isTrusted===true;
    if(theme)theme.textContent=(selectedArchive?'Archive · '+monthLabel(selectedArchive)+' · ':'')+(active?active.theme+' · '+(active.questionCount||6)+' questions pour jouer.':'Connaissez-vous les auteurs de nos livres ? Six questions, six découvertes à faire dans les rayons.');
    renderArchives();
    if(trustedGame)document.dispatchEvent(new CustomEvent('quiz-metric',{detail:{phase:'start',month:gameMonth}}));render();
  }
  function render() {
    root.replaceChildren();
    if(index>=questions.length){
      if(!finished){finished=true; if(trustedGame)document.dispatchEvent(new CustomEvent('quiz-metric',{detail:{phase:'complete',month:gameMonth}}));}
      root.append(make('p','quiz-progress','Résultat'),make('h3','quiz-score',score+' / '+questions.length),make('p','quiz-feedback-text',score===questions.length?'Bravo, un sans-faute !':'Bravo ! De nouvelles lectures vous attendent.'));
      let again=make('button','primary-button','Rejouer');again.type='button';again.addEventListener('click',event=>start(event,selectedArchive));root.append(again);again.focus({preventScroll:true});return;
    }
    answered=false;const q=questions[index];
    root.append(make('p','quiz-progress','Question '+(index+1)+' / '+questions.length+' · '+score+' bonne'+(score===1?'':'s')+' réponse'+(score===1?'':'s')));
    const heading=make('h3','quiz-question',q.question || 'Qui a écrit « '+q.title+' » ?');heading.tabIndex=-1;root.append(heading);
    const choices=make('div','quiz-choices');choices.setAttribute('role','group');choices.setAttribute('aria-label','Choisissez une réponse');
    q.answers.forEach((name,i)=>{const b=make('button','quiz-choice',name);b.type='button';b.addEventListener('click',event=>{if(!event.isTrusted)trustedGame=false;answer(i,choices);});choices.append(b);});
    root.append(choices);heading.focus({preventScroll:true});
  }
  function answer(i,choices) {
    if(answered)return;answered=true;const q=questions[index],correct=i===q.correct;if(correct)score++;
    [...choices.children].forEach((b,j)=>{b.disabled=true;if(j===q.correct)b.classList.add('quiz-correct');else if(j===i)b.classList.add('quiz-wrong');});
    const result=make('section','quiz-feedback');result.setAttribute('aria-live','polite');result.append(make('p','quiz-feedback-text',correct?'Bonne réponse !':'La bonne réponse est : '+q.answers[q.correct]+'.'));
    if(q.source){
      result.append(make('p','',q.explanation));
      const source=make('a','home-text-link','Source : '+q.sourceName);source.href=q.source;source.target='_blank';source.rel='noopener noreferrer';result.append(source);
      const more=make('p','');const benefits=make('a','home-text-link','Découvrir les bienfaits de la lecture');benefits.href='#bienfaits-lecture';more.append(benefits);result.append(more);
    }else{
    const record=books.get(q.id), cover=record?.cover?.src || q.cover;
    const card=make('div','quiz-book');if(cover){const image=make('img');image.src=cover;image.alt='Couverture de '+q.title;image.loading='lazy';image.addEventListener('error',()=>image.remove(),{once:true});card.append(image);}
    const label=make('div','quiz-book-copy');label.append(make('strong','',q.title),make('p','',q.author || q.answers[q.correct]));
    const link=make('a','home-text-link','Voir ce livre dans notre catalogue');link.href='#livre='+encodeURIComponent(q.id);link.setAttribute('aria-label','Voir la fiche de '+q.title);label.append(link);card.append(label);result.append(card);
    if(q.quoteSource){if(q.quoteNote)result.append(make('p','',q.quoteNote));const quote=make('a','home-text-link','Voir la citation dans son texte original');quote.href=q.quoteSource;quote.target='_blank';quote.rel='noopener noreferrer';result.append(quote);}
    }
    const next=make('button','primary-button',index+1===questions.length?'Voir mon résultat':'Question suivante');next.type='button';next.addEventListener('click',event=>{if(next.disabled)return;next.disabled=true; if(!event.isTrusted)trustedGame=false;index++;render();});result.append(next);root.append(result);next.focus({preventScroll:true});
  }
  document.addEventListener('home-books-ready',e=>{books=new Map(e.detail.map(b=>[String(b.id),b]));const button=document.getElementById('quiz-start');if(button)button.disabled=false;quizReady=true;renderArchives();});
  document.getElementById('quiz-start').addEventListener('click',start);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){updateTheme();renderArchives();}});
  renderArchives();
}

if (typeof document !== 'undefined') {initLiteraryQuiz();initNews();}
