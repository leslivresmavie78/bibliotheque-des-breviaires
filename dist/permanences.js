const el = id => document.getElementById(id);
const monthFormat = new Intl.DateTimeFormat('fr-FR', {month:'long', year:'numeric', timeZone:'UTC'});
const dayFormat = new Intl.DateTimeFormat('fr-FR', {weekday:'long', day:'numeric', month:'long', timeZone:'UTC'});
const clockParis = new Intl.DateTimeFormat('fr-CA', {year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZone:'Europe/Paris'});
function agendaUpcoming(allSlots, allEvents, now = new Date()) {
  const part = Object.fromEntries(clockParis.formatToParts(now).map(({type,value}) => [type,value]));
  const today = part.year + '-' + part.month + '-' + part.day, time = part.hour + ':' + part.minute;
  const upcomingSlots = allSlots.filter(row => row.date > today ||
    (row.date === today && (row.status !== 'open' || row.end > time)));
  const upcomingEvents = allEvents.filter(entry => {
    if (!entry.date) return entry.month >= today.slice(0,7);
    const last = entry.end || entry.date;
    if (last < today || (last === today && entry.end_time && entry.end_time <= time)) return false;
    if (entry.permanence_theme && entry.date === today &&
        allSlots.some(row => row.date === today && row.status === 'open') &&
        !upcomingSlots.some(row => row.date === today && row.status === 'open')) return false;
    return true;
  });
  const months = [...new Set([...upcomingSlots.map(row => row.date.slice(0,7)), ...upcomingEvents.map(entry => entry.month)])].sort();
  const nextOpen = upcomingSlots.filter(row => row.status === 'open')
    .sort((a,b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start))[0];
  return {today, slots:upcomingSlots, events:upcomingEvents, months, nextOpen, defaultMonth:nextOpen?.date.slice(0,7) || months[0]};
}
const namesFormat = new Intl.ListFormat('fr-FR');
let month, previous, next;
let slots = [], events = [], started = false, loaded = false;

function formatDate(format, value) { return format.format(new Date(value + 'T12:00:00Z')); }
function upperFirst(value) { return value.charAt(0).toUpperCase() + value.slice(1); }
function formatTime(value) {
  const [hours, minutes] = value.split(':');
  return Number(hours) + ' h' + (minutes === '00' ? '' : ' ' + minutes);
}
function append(parent, tag, css, value) {
  const node = document.createElement(tag);
  node.className = css;
  node.textContent = value;
  parent.append(node);
  return node;
}
function hours(start, end) { return `${formatTime(start)} à ${formatTime(end)}`; }
function sessionHeading(parent, time, title) {
  const line = append(parent, 'p', 'permanences-session-heading', '');
  if (time) append(line, 'span', 'permanences-time', time);
  if (title) append(line, 'span', 'permanences-session-name', title);
}
function renderEvents(entries) {
  const panel = el('permanences-events');
  panel.hidden = !entries.length;
  panel.replaceChildren();
  if (!entries.length) return;
  append(panel, 'h2', '', 'À venir · date à confirmer');
  const cards = append(panel, 'ul', 'permanences-event-list', '');
  for (const entry of entries) {
    const card = append(cards, 'li', 'permanences-event-card', '');
    const date = entry.date
      ? upperFirst(formatDate(dayFormat, entry.date)) + (entry.end ? ' et ' + formatDate(dayFormat, entry.end) : '')
      : 'Date à confirmer';
    append(card, 'p', 'permanences-event-date', date);
    append(card, 'h3', '', entry.title);
    if (entry.date) append(card, 'p', 'permanences-event-detail', 'Horaires à confirmer');
  }
  append(panel, 'h2', 'permanences-openings-title', 'Agenda du mois');
}

function render(reset = false, now = new Date()) {
  if (!loaded) return;
  const list = el('permanences-list'), message = el('permanences-message');
  const agenda = agendaUpcoming(slots, events, now);
  const oldMonth = month.value;
  const requestedMonth = reset === true ? new URLSearchParams(location.search).get('mois') : oldMonth;
  if (Array.from(month.options, option => option.value).join('|') !== agenda.months.join('|')) {
    month.replaceChildren();
    for (const value of agenda.months)
      month.add(new Option(upperFirst(formatDate(monthFormat, value + '-01')), value));
  }
  month.value = agenda.months.includes(requestedMonth) ? requestedMonth : agenda.defaultMonth || '';
  el('permanences-controls').hidden = !agenda.months.length;
  if (!agenda.months.length) {
    previous.disabled = next.disabled = true;
    list.replaceChildren();
    renderEvents([]);
    message.textContent = 'Aucune prochaine date publiée pour le moment.';
    return;
  }
  const days = new Map(agenda.slots.filter(row => row.date.startsWith(month.value + '-')).map(row => [row.date, {...row, events:[]}]));
  const monthEvents = agenda.events.filter(entry => entry.month === month.value);
  for (const entry of monthEvents.filter(entry => entry.date)) {
    const first = Number(entry.date.slice(-2));
    const last = Number((entry.end || entry.date).slice(-2));
    for (let day = first; day <= last && day <= 31; day++) {
      const date = entry.month + '-' + String(day).padStart(2, '0');
      if (date < agenda.today) continue;
      if (!days.has(date)) days.set(date, {date, status:'event', events:[]});
      days.get(date).events.push(entry);
    }
  }
  const visible = [...days.values()].sort((a,b) => a.date.localeCompare(b.date));
  previous.disabled = month.selectedIndex <= 0;
  next.disabled = month.selectedIndex >= month.options.length - 1;
  list.replaceChildren();
  renderEvents(monthEvents.filter(entry => !entry.date));
  message.textContent = agenda.nextOpen && month.value === agenda.defaultMonth ? 'Prochaine permanence : ' + formatDate(dayFormat, agenda.nextOpen.date) + ', ' + hours(agenda.nextOpen.start, agenda.nextOpen.end) + '.' : (visible.length ? '' : 'Aucune date publiée pour ce mois.');
  for (const row of visible) {
    const item = append(list, 'li', 'permanences-slot', '');
    item.dataset.status = row.status;
    const when = append(item, 'time', 'permanences-date', upperFirst(formatDate(dayFormat, row.date)));
    when.dateTime = row.date;
    const info = append(item, 'div', 'permanences-info', '');
    const special = row.status === 'open' && row.label?.trim().toLocaleLowerCase('fr-FR') === 'ouverture exceptionnelle';
    if (row.status === 'open') sessionHeading(info, hours(row.start, row.end), special ? 'Ouverture exceptionnelle' : 'Permanence');
    else if (row.status !== 'event') sessionHeading(info, '', row.status === 'closed' ? 'Fermée' : 'À confirmer');
    if (row.label && !special) append(info, 'p', 'permanences-note', row.label);
    if (row.status === 'open' && row.volunteers?.length)
      append(info, 'p', 'permanences-hosts', 'De permanence : ' + namesFormat.format(row.volunteers));
    for (const entry of row.events) {
      if (entry.kind === 'chess') {
        const session = append(info, 'div', 'permanences-chess', '');
        sessionHeading(session, hours(entry.start_time, entry.end_time), entry.title);
        append(session, 'p', '', 'Bibliothèque réservée au club sur ce créneau.');
        const enrollment = append(session, 'p', '', 'Pour les enfants, inscription obligatoire auprès de l’ASLB : ');
        const link = append(enrollment, 'a', '', 'aslb78610@gmail.com');
        link.href = 'mailto:aslb78610@gmail.com';
        continue;
      }
      const within = row.status === 'open' && entry.permanence_theme === true;
      const timed = /^([01]\d|2[0-3]):[0-5]\d$/.test(entry.start_time || '') &&
        /^([01]\d|2[0-3]):[0-5]\d$/.test(entry.end_time || '') && entry.start_time < entry.end_time;
      const block = append(info, 'div', within ? 'permanences-theme' : 'permanences-session', '');
      if (within) append(block, 'p', 'permanences-event-title', 'Thème de la permanence : ' + entry.title);
      else sessionHeading(block, timed ? hours(entry.start_time, entry.end_time) : '', entry.title);
      if (Array.isArray(entry.hosts) && entry.hosts.length && entry.hosts.every(name => typeof name === 'string' && name.trim())) {
        append(block, 'p', 'permanences-hosts', 'Animée par ' + namesFormat.format(entry.hosts));
      }
      if (typeof entry.detail === 'string' && entry.detail.trim()) {
        append(block, 'p', 'permanences-event-detail', entry.detail);
      } else if (!within && !timed) {
        append(block, 'p', 'permanences-event-detail', 'Horaires à confirmer');
      }
    }
  }
}
function change(offset) {
  const following = month.selectedIndex + offset;
  if (following < 0 || following >= month.options.length) return;
  const clicked = offset < 0 ? previous : next;
  month.selectedIndex = following;
  render();
  if (clicked.disabled) month.focus();
}

async function load() {
  const message = el('permanences-message');
  try {
    const [response, eventData] = await Promise.all([
      fetch('./permanences.json', {cache:'no-cache'}),
      fetch('./animations.json?v=3', {cache:'no-cache'}).then(response => response.ok ? response.json() : null).catch(() => null)
    ]);
    const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && Number.isFinite(Date.parse(value));
    events = (Array.isArray(eventData?.events) ? eventData.events : []).filter(entry =>
      /^\d{4}-(0[1-9]|1[0-2])$/.test(entry?.month || '') && typeof entry.title === 'string' &&
      (!entry.date || (isDate(entry.date) && entry.date.startsWith(entry.month + '-'))) &&
      (entry.kind !== 'chess' || (entry.date && /^([01]\d|2[0-3]):[0-5]\d$/.test(entry.start_time || '') &&
        /^([01]\d|2[0-3]):[0-5]\d$/.test(entry.end_time || '') && entry.start_time < entry.end_time)) &&
      (!entry.end || (entry.date && isDate(entry.end) && entry.end.startsWith(entry.month + '-') && entry.end > entry.date)))
      .sort((a,b) => (a.date || '').localeCompare(b.date || ''));
    if (!response.ok) throw new Error('Planning indisponible');
    const data = await response.json();
    slots = data.slots.filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
      (['closed','pending'].includes(row.status) ||
        (row.status === 'open' && /^\d{2}:\d{2}$/.test(row.start) && /^\d{2}:\d{2}$/.test(row.end))))
      .sort((a,b) => a.date.localeCompare(b.date) || (a.start || '').localeCompare(b.start || ''));
    loaded = true;
    render(true);
  } catch {
    message.textContent = 'Le calendrier n’a pas pu être chargé. Réessayez en actualisant la page.';
  }
}
export function setPermanencesView(visible) {
  el('permanences').hidden = !visible;
  const nav = el('permanences-nav');
  nav.classList.toggle('active', visible);
  nav.setAttribute('aria-pressed', String(visible));
  el('footer-permanences').setAttribute('aria-current', visible ? 'page' : 'false');
  if (visible && !started) {
    started = true;
    const dateList = el('permanences-list');
    const eventsPanel = document.createElement('section');
    eventsPanel.id = 'permanences-events';
    eventsPanel.hidden = true;
    dateList.before(eventsPanel);
    month = el('permanences-month');
    previous = el('permanences-prev');
    next = el('permanences-next');
    month.addEventListener('change', () => render());
    previous.addEventListener('click', () => change(-1));
    next.addEventListener('click', () => change(1));
    load();
    window.setInterval(() => {
      if (!document.hidden && !el('permanences').hidden) render();
    }, 60000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !el('permanences').hidden) render();
    });
  } else if (visible && loaded) {
    render(true);
  }
}
