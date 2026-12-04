#!/usr/bin/env python3
"""Contrôles sans IA ; enrichissement BnF explicite, borné et mis en cache."""
import argparse
import csv
import datetime as dt
import hashlib
import io
import json
import re
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zoneinfo import ZoneInfo

VERSION = 1
FINGERPRINT_VERSION = 2
GENERIC = {'', 'BOOK', 'book', 'Paperback', 'Hardcover', 'Mass Market Paperback', 'Unknown Binding'}
PROTECTED = {'_id', 'isbn', 'book_uuid', 'author_details', 'title', 'notes', 'description', 'genre', 'rating', 'series_details', 'series_uuids', 'date_added'}


def normalized(value):
    value = unicodedata.normalize('NFKD', value).casefold()
    return ' '.join(re.sub(r'[^a-z0-9]+', ' ', ''.join(c for c in value if not unicodedata.combining(c))).split())


def semantic_fingerprint(row):
    # L’application peut régénérer les UUID de contributeurs et de séries à l’import.
    # Leur changement et la sérialisation des séries ne sont pas de nouvelles saisies.
    values = {k: unicodedata.normalize('NFC', v) for k,v in row.items()
              if k not in {'last_update_date','author_uuids','series_uuids'}}
    values['series_details'] = re.sub(r'^[0-9a-fA-F-]{36},\s*','',values.get('series_details',''))
    return hashlib.sha256(json.dumps(values,sort_keys=True,ensure_ascii=False).encode()).hexdigest()


def isbn13(value):
    value = re.sub(r'[\s-]', '', (value or '').upper())
    if re.fullmatch(r'\d{13}', value):
        return value if sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(value)) % 10 == 0 else ''
    if re.fullmatch(r'\d{9}[\dX]', value) and sum((10-i)*(10 if c == 'X' else int(c)) for i,c in enumerate(value)) % 11 == 0:
        prefix = '978' + value[:9]
        return prefix + str((-sum(int(c)*(1 if i % 2 == 0 else 3) for i,c in enumerate(prefix))) % 10)
    return ''


def local_tag(element):
    return element.tag.rsplit('}', 1)[-1]


def parse_bnf(raw):
    root = ET.fromstring(raw)
    if any(local_tag(e) == 'diagnostic' for e in root.iter()):
        raise ValueError('Diagnostic SRU : réponse non exploitable')
    total = next((int(e.text) for e in root.iter() if local_tag(e) == 'numberOfRecords'), 0)
    if total > 5:
        return []  # résultats ambigus ou tronqués
    result = []
    for rec in root.iter():
        if local_tag(rec) != 'record' or not any(local_tag(e) == 'datafield' for e in rec):
            continue
        fields = defaultdict(list)
        for field in rec:
            if local_tag(field) == 'datafield':
                fields[field.get('tag')].append([(s.get('code'), ''.join(s.itertext()).strip()) for s in field])
        values = lambda tag, code: [value for field in fields[tag] for key,value in field if key == code]
        record_id = next((''.join(e.itertext()).strip() for e in rec if local_tag(e) == 'controlfield' and e.get('tag') == '001'), '')
        source = record_id if record_id.startswith('https://catalogue.bnf.fr/ark:/') else ''
        if not source:
            ark = next((v for v in values('003', 'a') if v.startswith('https://catalogue.bnf.fr/ark:/')), '')
            source = ark
        if not source:
            # UNIMARC 003 est un controlfield dans les réponses BnF.
            source = next((''.join(e.itertext()).strip() for e in rec if local_tag(e) == 'controlfield' and e.get('tag') == '003'), '')
        if not re.fullmatch(r'https?://catalogue\.bnf\.fr/ark:/12148/[A-Za-z0-9]+', source):
            continue
        source = source.replace('http://', 'https://', 1)
        for item in fields['010']:
            identifiers = {isbn13(v) for k,v in item if k == 'a'} - {''}
            bindings = {v.casefold().strip().rstrip('.') for k,v in item if k == 'b'}
            binding_values = {out for label,out in [('br','Broché'),('rel','Relié'),('cart','Cartonné')] if label in bindings}
            binding = next(iter(binding_values)) if len(binding_values) == 1 else ''
            pages_text = ' '.join(values('215','a'))
            page_matches = re.findall(r'(?<![\d,])\b(\d{1,5})\s*(?:p\.?\b|pages\b)', pages_text, re.I)
            pages = page_matches[0] if len(page_matches) == 1 and not re.search(r'\b[2-9]\d*\s*vol',pages_text,re.I) and not re.search(r'\d\s*[,–-]\s*\d',pages_text) and 0 < int(page_matches[0]) < 20000 else ''
            publishers = list(dict.fromkeys(values('214','c') or values('210','c')))
            dates = list(dict.fromkeys(values('214','d') or values('210','d')))
            date = dates[0] if len(dates) == 1 else ''
            year = re.fullmatch(r'(?:DL\s+|\[)?((?:18|19|20)\d{2})\]?', date, re.I)
            result.append({'isbns': sorted(identifiers), 'title': ' '.join(values('200','a')), 'authors': [v for tag in ['700','701','702','710','711','712'] for v in values(tag,'a')], 'publisher': publishers[0] if len(publishers)==1 else '', 'format': binding, 'pages': pages, 'edition_year': year[1] if year else '', 'source': source, 'pages_description': pages_text})
    return result


def compatible(row, notice):
    names = [normalized(v.split(',')[0]) for v in row['author_details'].split('|')]
    return bool(isbn13(row['isbn']) in notice['isbns'] and normalized(row['title']) == normalized(notice['title']) and any(n and n == normalized(a) for n in names for a in notice['authors']))


def proposals(row, notices):
    notices = [notice for notice in notices if compatible(row, notice)]
    changes = []
    for field in ['publisher','format','pages','date_published']:
        old = row[field]
        if field == 'format' and old not in GENERIC:
            continue
        if field == 'pages' and old not in ('','0'):
            continue
        if field == 'publisher' and old.strip():
            continue
        if field == 'date_published' and old and old != '1970-01-01':
            continue
        key = 'edition_year' if field == 'date_published' else field
        candidates = [n for n in notices if n.get(key)]
        values = {n[key] for n in candidates}
        if len(values) != 1:
            continue
        value = next(iter(values))
        if field == 'format':
            if old == 'Hardcover' and value not in ('Relié','Cartonné'): continue
            if old in ('Paperback','Mass Market Paperback') and value != 'Broché': continue
            if old == 'Mass Market Paperback': value = 'Poche'
        if field == 'date_published' and value == '1970' and old: continue
        if value != old:
            changes.append({'_id':row['_id'],'titre':row['title'],'champ':field,'avant':old,'apres':value,'source':candidates[0]['source'],'justification':'ISBN équivalent 10/13, titre exact et auteur concordants ; valeur explicite de la notice de cette édition BnF.'})
    return changes


def fetch(isbn):
    url = 'https://catalogue.bnf.fr/api/SRU?' + urllib.parse.urlencode({'version':'1.2','operation':'searchRetrieve','query':f'bib.fuzzyISBN all "{isbn}"','recordSchema':'unimarcXchange','maximumRecords':5})
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    try:
        request = urllib.request.Request(url, headers={'User-Agent':'BibliothequeBreviairesQuality/1.0'})
        with urllib.request.urlopen(request, timeout=25) as response:
            records = parse_bnf(response.read())
        return isbn, {'status':'ok' if records else 'no_match','checked_at':now,'records':records}
    except Exception as error:
        return isbn, {'status':'error','checked_at':now,'records':[],'error':str(error)[:200]}


def cache_fresh(entry, now):
    try:
        age = (now - dt.datetime.fromisoformat(entry['checked_at'])).total_seconds()
        lifetime = {'ok':30*86400,'no_match':7*86400,'error':1800}[entry['status']]
        return 0 <= age < lifetime
    except (ValueError, KeyError, TypeError):
        return False


def write_json(path, data):
    path.parent.mkdir(parents=True,exist_ok=True)
    temporary = path.with_suffix(path.suffix+'.tmp')
    temporary.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    temporary.replace(path)


def audit(rows):
    issues=[]
    for row in rows:
        def flag(code, field, reason):issues.append({'_id':row['_id'],'titre':row['title'],'controle':code,'champ':field,'motif':reason})
        if row['isbn'].strip() and not isbn13(row['isbn']):flag('identifiant_non_isbn','isbn','Autre identifiant ou texte ; ne pas convertir ni supprimer automatiquement.')
        if not row['isbn'].strip():flag('isbn_absent','isbn','Peut être non applicable à une édition ancienne ; identification à confirmer.')
        if row['date_published']=='1970-01-01':flag('date_1970_a_confirmer','date_published','Signal de contrôle ; cette date peut être authentique.')
        value=row['date_published'].strip()
        if not value:flag('date_edition_absente','date_published','Rechercher l’édition possédée ; ne pas inventer le mois ni le jour.')
        elif value!='1970-01-01':
            try:
                if re.fullmatch(r'\d{4}',value):
                    if not 1<=int(value)<=dt.date.today().year+1:raise ValueError()
                elif re.fullmatch(r'\d{4}-\d{2}',value):dt.datetime.strptime(value,'%Y-%m')
                else:dt.datetime.fromisoformat(value.replace('Z','+00:00'))
            except ValueError:flag('format_date_a_verifier','date_published','Format atypique ou date invalide ; pas de correction sans source.')
        for field,code in [('publisher','editeur_absent'),('format','format_absent'),('pages','pagination_absente'),('notes','avis_absent')]:
            if not row[field].strip() or (field=='pages' and row[field]=='0'):flag(code,field,'Complément à rechercher ; absence non assimilée à une erreur.')
        if row['format'] in GENERIC and row['format']:flag('format_generique','format','Précision bibliographique à rechercher pour cet ISBN.')
        if row['rating'] in ('','0'):flag('note_non_documentee','rating','Conserver non noté tant qu’aucune moyenne sourcée n’est vérifiée.')
        if not row['description'].strip():flag('resume_absent','description','Résumé à rechercher sur le bon ouvrage.')
        themes=row['genre'].split('|')[-1].split('•') if '|' in row['genre'] else []
        if len({normalized(v) for v in themes if v.strip()})<3:flag('moins_de_trois_themes','genre','Présentation à reprendre sans inventer des thèmes.')
        if bool(row['series_details'].strip()) != bool(row['series_uuids'].strip()):flag('serie_reference_incoherente','series_details','Contrôler le nom et UUID avant import.')
        if row['series_details'] and not row['series_details'].startswith(row['series_uuids']+', '):flag('serie_serialisation_import','series_details','Vérifier le préfixe UUID requis par Book Catalogue.')
    groups=defaultdict(list)
    for row in rows:groups[(normalized(row['title']),normalized(row['author_details']))].append(row)
    for group in groups.values():
        if len(group)>1:
            for row in group:issues.append({'_id':row['_id'],'titre':row['title'],'controle':'meme_titre_auteur_a_examiner','champ':'_id','motif':'Éditions, exemplaires ou tomes possibles ; aucune fusion automatique. Groupe : '+', '.join(r['_id'] for r in group)})
    return issues


def run(source, output, cache_path, enrich=False, target_books=120, max_lookups=350, previous_source=None):
    raw=source.read_bytes(); reader=csv.DictReader(io.StringIO(raw.decode('utf-8-sig'),newline='')); fields=reader.fieldnames; rows=list(reader)
    required=PROTECTED|{'publisher','pages','format','date_published','last_update_date'}
    if not required.issubset(fields or []) or any(not r['_id'] or not r['book_uuid'] for r in rows) or len(rows)!=len({r['_id'] for r in rows}) or len(rows)!=len({r['book_uuid'] for r in rows}):raise ValueError('Colonnes ou identifiants invalides ; aucune correction produite.')
    output.mkdir(parents=True,exist_ok=True)
    cache=json.loads(cache_path.read_text()) if cache_path.exists() else {'schema_version':VERSION,'isbn_cache':{},'fingerprints':{}}
    if cache.get('schema_version')!=VERSION:raise ValueError('Version du cache incompatible')
    now=dt.datetime.now(dt.timezone.utc); entries=cache['isbn_cache']; before=[dict(r) for r in rows]
    baseline=cache.get('semantic_fingerprints')
    if baseline is None and previous_source is not None:
        with previous_source.open(encoding='utf-8-sig',newline='') as stream:
            baseline={r['book_uuid']:semantic_fingerprint(r) for r in csv.DictReader(stream)}
    initial_baseline = baseline is None
    baseline=baseline or {}
    fingerprints={r['book_uuid']:semantic_fingerprint(r) for r in rows}
    new=sum(uuid not in baseline for uuid in fingerprints)
    changed=sum(uuid in baseline and val!=baseline[uuid] for uuid,val in fingerprints.items())
    latest={r['_id'] for r in sorted(rows,key=lambda r:(r['date_added'],int(r['_id'])),reverse=True)[:200]}
    def priority(r):
        year=int(r['date_published'][:4]) if re.match(r'^\d{4}',r['date_published']) else 0
        return (r['book_uuid'] not in baseline,r['_id'] in latest,year>=2020,year>=2000,r['date_added'],int(r['_id']))
    candidates=[r for r in sorted(rows,key=priority,reverse=True) if isbn13(r['isbn']) and (r['format'] in GENERIC or not r['publisher'].strip() or r['pages'] in ('','0') or r['date_published'] in ('','1970-01-01'))]
    changes=[]; requests=0; reused=0; checked=0; stopped=False
    if enrich:
        for start in range(0,len(candidates),15):
            batch=candidates[start:start+15]; needed=list(dict.fromkeys(isbn13(r['isbn']) for r in batch if not cache_fresh(entries.get(isbn13(r['isbn']),{}),now)))
            if requests+len(needed)>max_lookups:stopped=True;break
            reused+=sum(cache_fresh(entries.get(isbn13(r['isbn']),{}),now) for r in batch)
            with ThreadPoolExecutor(max_workers=3) as pool:
                for isbn,entry in pool.map(fetch,needed): entries[isbn]=entry
            requests+=len(needed)
            for row in batch:
                entry=entries.get(isbn13(row['isbn']),{})
                proposed=proposals(row,entry.get('records',[]))
                for change in proposed:
                    change['verifie_le']=entry['checked_at'];row[change['champ']]=change['apres'];changes.append(change)
                if proposed:row['last_update_date']=dt.datetime.now(ZoneInfo('Europe/Paris')).strftime('%Y-%m-%d %H:%M:%S')
                checked+=1
            write_json(cache_path,cache)
            print(json.dumps({'checked':checked,'requests':requests,'changed_books':len({r['_id'] for r in changes})}),flush=True)
            if len({r['_id'] for r in changes})>=target_books:break
            if any(entries.get(isbn,{}).get('error','').startswith(('HTTP Error 429','HTTP Error 403')) for isbn in needed):stopped=True;break
    for old,new_row in zip(before,rows):
        if any(old[k]!=new_row[k] for k in set(fields)-{'publisher','format','pages','date_published','last_update_date'}):raise AssertionError('Champ protégé modifié')
    if enrich:
        with (output/'catalogue_corrige.csv').open('w',encoding='utf-8-sig',newline='') as stream:
            writer=csv.DictWriter(stream,fieldnames=fields,lineterminator='\n');writer.writeheader();writer.writerows(rows)
        with (output/'journal.csv').open('w',encoding='utf-8-sig',newline='') as stream:
            writer=csv.DictWriter(stream,fieldnames=['_id','titre','champ','avant','apres','source','justification','verifie_le'],lineterminator='\n');writer.writeheader();writer.writerows(changes)
    issues=audit(rows)
    with (output/'controles.csv').open('w',encoding='utf-8-sig',newline='') as stream:
        writer=csv.DictWriter(stream,fieldnames=['_id','titre','controle','champ','motif'],lineterminator='\n');writer.writeheader();writer.writerows(issues)
    cache['semantic_fingerprints']={r['book_uuid']:semantic_fingerprint(r) for r in rows}
    cache['fingerprint_version']=FINGERPRINT_VERSION
    cache['fingerprints']={r['book_uuid']:hashlib.sha256(json.dumps({k:v for k,v in r.items() if k!='last_update_date'},sort_keys=True,ensure_ascii=False).encode()).hexdigest() for r in rows}
    write_json(cache_path,cache)
    result={'schema_version':VERSION,'source_sha256':hashlib.sha256(raw).hexdigest(),'rows':len(rows),'columns':len(fields),'mode':'enrichissement' if enrich else 'controle_sans_reseau','initial_baseline':initial_baseline,'new_vs_previous':None if initial_baseline else new,'modified_vs_previous':None if initial_baseline else changed,'lookups':requests,'cache_hits':reused,'candidates_checked':checked,'changed_books':len({r['_id'] for r in changes}),'changed_fields':len(changes),'changes_by_field':dict(Counter(r['champ'] for r in changes)),'issues':dict(Counter(r['controle'] for r in issues)),'lookup_limit_reached':stopped,'rules_version':VERSION,'checked_at':now.isoformat(),'complete_book_guarantee':False}
    cache['baseline_created']=cache.get('baseline_created',now.isoformat());write_json(cache_path,cache)
    write_json(output/'bilan.json',result)
    print(json.dumps(result,ensure_ascii=False),flush=True)
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path);parser.add_argument('--output',type=Path,required=True);parser.add_argument('--cache',type=Path,required=True)
    parser.add_argument('--enrich',action='store_true');parser.add_argument('--target-books',type=int,default=120);parser.add_argument('--max-lookups',type=int,default=350)
    parser.add_argument('--previous-source',type=Path,help='Référence corrigée précédente pour migrer les anciennes empreintes.')
    args=parser.parse_args()
    if args.target_books<1 or args.max_lookups<0:parser.error('Bornes invalides')
    run(args.source,args.output,args.cache,args.enrich,args.target_books,args.max_lookups,args.previous_source)
