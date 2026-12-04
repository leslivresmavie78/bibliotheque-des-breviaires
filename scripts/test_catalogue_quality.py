#!/usr/bin/env python3
"""Garde-fous pour les corrections automatiques de notices bibliographiques."""
import copy
import csv
import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import catalogue_quality as quality


def row():
    data={name:'' for name in quality.PROTECTED|{'publisher','format','pages','date_published','last_update_date'}}
    data.update(_id='1',book_uuid='uuid1',title='Criminel',author_details='Slaughter, Karin',isbn='9782253086031',format='book',genre='Roman adulte | Enquête • Justice • Secret',date_added='2026-11-30',notes='Note personnelle à préserver',rating='4.5')
    return data


def notice():
    return {'isbns':['9782253086031'],'title':'Criminel','authors':['Slaughter'],'publisher':'LGF','format':'Broché','pages':'636','edition_year':'2016','source':'https://catalogue.bnf.fr/ark:/12148/cb123456789'}


class QualityTests(unittest.TestCase):
    def test_import_reference_regeneration_is_not_a_content_change(self):
        a=row();a.update(author_uuids='old-author',series_uuids='12345678-1234-1234-1234-123456789012',series_details='12345678-1234-1234-1234-123456789012, Série (1)')
        b=copy.deepcopy(a);b.update(author_uuids='new-author',series_uuids='abcdefab-abcd-abcd-abcd-abcdefabcdef',series_details='Série (1)')
        self.assertEqual(quality.semantic_fingerprint(a),quality.semantic_fingerprint(b))

    def test_unicode_composition_does_not_create_false_changes(self):
        import unicodedata
        a=row();a['author_details']='Lenoir, Frédéric';b=copy.deepcopy(a);b['author_details']=unicodedata.normalize('NFD',a['author_details'])
        self.assertEqual(quality.semantic_fingerprint(a),quality.semantic_fingerprint(b))

    def test_real_bibliographical_change_is_detected(self):
        a=row();b=copy.deepcopy(a);b['pages']='100'
        self.assertNotEqual(quality.semantic_fingerprint(a),quality.semantic_fingerprint(b))

    def test_author_case_regression_is_detected(self):
        a=row();b=copy.deepcopy(a);b['author_details']=a['author_details'].upper()
        self.assertNotEqual(quality.semantic_fingerprint(a),quality.semantic_fingerprint(b))

    def test_isbn10_equivalence(self):
        self.assertEqual(quality.isbn13('2-253-17016-X'),'9782253170167')

    def test_other_identifier_is_not_isbn(self):
        for value in ['OCLC:1234567890123','Claire Béchet','9782253086032','0000000000001']:
            self.assertEqual(quality.isbn13(value),'')

    def test_wrong_title_rejected(self):
        n=notice();n['title']='Autre ouvrage'
        self.assertEqual(quality.proposals(row(),[n]),[])

    def test_wrong_author_rejected(self):
        n=notice();n['authors']=['Autre']
        self.assertEqual(quality.proposals(row(),[n]),[])

    def test_existing_information_preserved(self):
        r=row();r.update(format='Poche',publisher='Autre édition',pages='650',date_published='2018-03')
        self.assertEqual(quality.proposals(r,[notice()]),[])

    def test_conflicting_notices_rejected_per_field(self):
        n=notice();other=notice();other.update(format='Relié',pages='700',publisher='Autre',edition_year='2017')
        self.assertEqual(quality.proposals(row(),[n,other]),[])

    def test_no_fictitious_day(self):
        changes=quality.proposals(row(),[notice()])
        self.assertEqual(next(c['apres'] for c in changes if c['champ']=='date_published'),'2016')

    def test_specific_format_not_overwritten(self):
        r=row();r['format']='Cartonné'
        self.assertNotIn('format',[c['champ'] for c in quality.proposals(r,[notice()])])

    def test_cache_expiry_distinguishes_error_and_no_match(self):
        now=dt.datetime.now(dt.timezone.utc);stamp=(now-dt.timedelta(hours=1)).isoformat()
        self.assertFalse(quality.cache_fresh({'checked_at':stamp,'status':'error'},now))
        self.assertTrue(quality.cache_fresh({'checked_at':stamp,'status':'no_match'},now))

    def test_multivolume_pages_never_copied(self):
        xml='''<root><numberOfRecords>1</numberOfRecords><record><controlfield tag="003">http://catalogue.bnf.fr/ark:/12148/cb123456789</controlfield><datafield tag="010"><subfield code="a">9782253086031</subfield><subfield code="b">br.</subfield></datafield><datafield tag="200"><subfield code="a">Criminel</subfield></datafield><datafield tag="215"><subfield code="a">2 vol. (603, 631 p.)</subfield></datafield><datafield tag="700"><subfield code="a">Slaughter</subfield></datafield></record></root>'''
        notices=quality.parse_bnf(xml)
        self.assertEqual(notices[0]['pages'],'')
        self.assertEqual(notices[0]['source'],'https://catalogue.bnf.fr/ark:/12148/cb123456789')

    def test_audit_no_network_and_stable_second_pass(self):
        with tempfile.TemporaryDirectory() as directory:
            base=Path(directory);source=base/'source.csv';data=row()
            with source.open('w',encoding='utf-8-sig',newline='') as f:
                writer=csv.DictWriter(f,fieldnames=list(data));writer.writeheader();writer.writerow(data)
            original=source.read_bytes()
            with patch.object(quality,'fetch',side_effect=AssertionError('Réseau interdit')):
                first=quality.run(source,base/'first',base/'state.json')
                second=quality.run(source,base/'second',base/'state.json')
            self.assertTrue(first['initial_baseline']);self.assertIsNone(first['new_vs_previous'])
            self.assertEqual(second['new_vs_previous'],0);self.assertEqual(second['modified_vs_previous'],0)
            self.assertEqual(first['lookups']+second['lookups'],0);self.assertEqual(source.read_bytes(),original)

    def test_enrichment_uses_cache_and_preserves_personal_data(self):
        with tempfile.TemporaryDirectory() as directory:
            base=Path(directory);source=base/'source.csv';data=row()
            with source.open('w',encoding='utf-8-sig',newline='') as f:
                writer=csv.DictWriter(f,fieldnames=list(data));writer.writeheader();writer.writerow(data)
            state={'schema_version':1,'fingerprints':{},'isbn_cache':{'9782253086031':{'status':'ok','checked_at':dt.datetime.now(dt.timezone.utc).isoformat(),'records':[notice()]}}}
            (base/'state.json').write_text(json.dumps(state))
            with patch.object(quality,'fetch',side_effect=AssertionError('Le cache doit suffire')):
                report=quality.run(source,base/'out',base/'state.json',True)
            with (base/'out/catalogue_corrige.csv').open(encoding='utf-8-sig',newline='') as f:new=next(csv.DictReader(f))
            for field in quality.PROTECTED:self.assertEqual(new[field],data[field])
            self.assertEqual(new['format'],'Broché');self.assertEqual(report['lookups'],0)


if __name__=='__main__':unittest.main()
