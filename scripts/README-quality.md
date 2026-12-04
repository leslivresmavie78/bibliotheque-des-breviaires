# Contrôle du catalogue avec un budget de recherches borné

`catalogue_quality.py` utilise uniquement la bibliothèque standard Python et aucune IA.

## Contrôle local, sans requête réseau

```bash
python3 scripts/catalogue_quality.py /chemin/Export.csv --output /chemin/controle --cache /chemin/etat_qualite.json
```

Le contrôle conserve les empreintes des fiches, compare les ajouts et modifications avec la référence précédente et produit une liste d’anomalies. Le premier passage établit une référence ; il ne présente pas tous les livres comme de nouvelles entrées. Les identifiants non ISBN et dates 1970 restent des signalements, jamais des corrections présumées. Une alerte ne prouve pas une erreur et un champ présent ne garantit pas sa véracité.

## Compléments bibliographiques explicites

```bash
python3 scripts/catalogue_quality.py /chemin/Export.csv --output /chemin/lot --cache /chemin/etat_qualite.json --enrich --target-books 120 --max-lookups 350
```

Les 200 derniers ajouts sont prioritaires, puis les éditions depuis 2020, depuis 2000 et le reste du fonds. Les bornes limitent les nouvelles requêtes, pas la qualité exigée. Le programme peut s’arrêter en dessous de l’objectif et le signale. Les requêtes BnF SRU sont regroupées par lots de 15 avec trois connexions au maximum. Un cache conserve les résultats positifs 30 jours, les absences sept jours et les erreurs 30 minutes. Une limitation HTTP 429 ou un refus HTTP 403 arrête les nouveaux lots.

L’application d’une valeur exige l’équivalence mathématique ISBN-10/ISBN-13, le titre normalisé exact et un auteur concordant dans la notice. Les variantes d’un même titre ne sont pas assimilées automatiquement. En cas de valeurs contradictoires, le champ est laissé inchangé. La pagination d’une notice à plusieurs volumes n’est pas copiée. Les éditeurs et paginations déjà renseignés sont conservés ; seuls les formats vides ou génériques sont complétés. Une date manquante ou 1970 peut recevoir l’année explicite de l’édition, sans jour inventé. Il ne s’agit pas de l’année de première publication de l’œuvre.

Le CSV complet garde les colonnes d’origine, les identifiants, ISBN, UUID, notes personnelles et chiffrées, résumés, genres, séries, statuts et données de gestion. Aucun rapprochement de doublons ni reclassement de genre n’est effectué. Les avis et âges nécessitent des sources et une vérification distinctes ; ils ne sont pas générés par ce programme. Le journal conserve la source BnF et la date de vérification de chaque champ corrigé.

Les sorties et le cache doivent rester hors du dépôt : ils peuvent contenir des informations de gestion. Ne publier que les fichiers générés par `import_catalogue.py`. L’outil ne publie rien et ne réalise pas l’import sur le téléphone. À chaque export, rapprocher les corrections précédentes des nouvelles saisies avant toute réintégration ; les empreintes signalent les différences sans résoudre automatiquement les conflits.

Sources : https://api.bnf.fr/fr/api-sru-catalogue-general et https://www.bnf.fr/fr/centre-d-aide/recuperation-de-donnees.

Validation : `python3 scripts/test_catalogue_quality.py`.

## Réexport Android et reprise — 4 décembre 2026

Les empreintes sémantiques de version 2 ignorent la régénération des références d’auteurs et de séries, le préfixe d’import de série et les différences Unicode NFC/NFD. Elles continuent de détecter les vrais changements de champs, y compris les régressions de casse des auteurs. Les UUID du nouvel export restent intacts. Pour migrer un ancien cache, ajouter `--previous-source /chemin/Export_precedent_corrige.csv` au premier contrôle ; les passages suivants réutilisent les empreintes sémantiques enregistrées. Les nouveaux livres sont prioritaires même si leur date d’ajout est ancienne.

Lancer directement l’enrichissement après le rapprochement, ou conserver le résultat du premier diagnostic pour identifier les nouveaux livres : un contrôle enregistre sa propre référence et une seconde commande ne doit pas interpréter zéro nouvel ajout comme le bilan du passage entier. La reconstitution des préfixes d’import et la normalisation Unicode sont comptées séparément des nouvelles corrections bibliographiques. Ce programme a 16 tests, dont quatre contrôles des empreintes et du réexport.
