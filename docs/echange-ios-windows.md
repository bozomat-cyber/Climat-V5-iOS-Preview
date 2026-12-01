# Échange documentaire CliMat V5 iOS et Windows

Cette version de travail décrit le paquet officiel et les conventions proposées pour les sauvegardes personnelles. L’export standard individuel produit une sauvegarde Zstandard `<dictionnaire>-sauvegarde.sqlite.zst`. Les exports groupés produisent des sauvegardes ZIP compressées. L’action **Exporter la SQLite brute** fournit le fichier individuel utilisé par la comparaison et la fusion. La gestion permet aussi de prévisualiser une SQLite individuelle. La restauration ZIP peut réinstaller les dictionnaires absents. La fusion couvre les intitulés, rubriques textuelles et ajouts personnels compatibles. Le remplacement des bases installées et la fusion des sources et relations de fiches existantes restent à intégrer.

## Distribution officielle

Le ZIP `climat-v5-distribution-zip-v1` contient `manifest.json` et les neuf fichiers `<dictionnaire>.sqlite.zst`. Les fichiers ZIP sont stockés sans recompression. Le manifeste décrit pour chaque dictionnaire l’identité, la distribution GitHub, l’effectif, les tailles et les SHA-256 du membre et du SQLite décompressé. L’application compare les champs techniques au catalogue embarqué.

L’installation groupée conserve les dictionnaires déjà disponibles. Après interruption, resélectionner le même paquet. Le registre d’installation et les fichiers OPFS servent à retrouver les bases validées et à reprendre la décompression de la base interrompue.

Pour construire le paquet, préparer les neuf assets intacts sous les noms de membre puis lancer `node scripts/build-official-package.mjs ARCHIVES_DIR OUTPUT_DIR` avec Python 3.11+ et zstd. La sortie inclut l’archive, son manifeste et SHA256SUMS. Le script contrôle les empreintes, les effectifs et l’intégrité SQLite native avant de publier les fichiers dans le dossier de sortie.

## Sauvegarde personnelle `climat-v5-backup-zip-v1`

Le ZIP de sauvegarde contient `manifest.json` et un fichier `<dictionnaire>.sqlite` par dictionnaire disponible. Le manifeste comprend `format`, `createdAt`, `partial`, `missing` et `dictionaries`. Chaque membre est décrit par `id`, `file`, `bytes`, `sha256` et `originSha256`. L’origine désigne l’empreinte officielle enregistrée lors de l’installation. Elle ne constitue pas à elle seule une preuve de filiation au niveau des rubriques. L’export brut contient les journaux SQLite déjà présents dans la base.

Depuis Gestion des dictionnaires, l’action d’export prépare la sauvegarde. Enregistrer ou partager le fichier, puis fermer et effacer la copie temporaire. Sur iPhone, la taille maximale pouvant être partagée ou téléchargée reste à mesurer.

Pour restaurer, choisir **Restaurer une sauvegarde ZIP** et sélectionner le ZIP produit par l’application. Les dictionnaires déjà installés et ceux dont une installation est interrompue sont conservés. Une nouvelle sélection du même ZIP reprend les dictionnaires absents. Le résultat indique le statut de chacun. Les SQLite brutes peuvent être comparées depuis la ligne du dictionnaire.

## Corbeille locale

Chaque base utilise au besoin `climat_entry_trash(entry_id, state, changed_at)`. Le marqueur `trashed` masque la fiche dans la recherche et la consultation, tout en conservant ses données et les références dans les tables historiques. Le marqueur `restored` rend à nouveau la fiche disponible. Les changements figurent aussi dans le journal d’édition sous la clé `__trash__`. La purge définitive reste à intégrer.

## Fiches personnelles

`climat_personal_entries` associe la clé locale et l’UUID documentaire d’une fiche créée. Les clés personnelles sont attribuées dans la moitié haute des entiers exacts JavaScript (2^52 à 2^53 − 1). Elles sont vérifiées dans la base avant insertion. Un homonyme peut utiliser une clé normalisée suffixée par l’UUID pour respecter les contraintes d’unicité historiques. Le titre reste intact.

Les rubriques utilisent les tables documentaires du dictionnaire. Les sources personnelles sont stockées dans `climat_personal_sources` et leurs relations dans `climat_personal_relations`. Cette dernière table qualifie la cible par le dictionnaire, son identifiant et le type de relation. Les deux tables restent dans la SQLite concernée.

## Aperçu de comparaison

La commande **Comparer une SQLite** dans la ligne du dictionnaire valide le fichier dans une copie temporaire. Elle affiche des compteurs fondés sur les identifiants historiques et les UUID personnels, ainsi que les rubriques, sources et relations qui diffèrent. Les détails montrent les 50 premières fiches de chaque catégorie. Une fiche peut compter dans plusieurs catégories. L’aperçu actuel compare deux fichiers et signale les divergences pour examen.

## Conventions de fusion proposées

Les identifiants historiques restent qualifiés par le dictionnaire. Un UUID aléatoire sous-tend l’identité d’une nouvelle fiche personnelle et doit voyager avec le contenu. Un identifiant SQLite local reste nécessaire avec un schéma entier. L’import doit remapper les collisions de clés techniques et leurs associations, en conservant l’UUID documentaire. Les titres servent à l’affichage et à la recherche. Les Georges 4956 et 19937 restent deux entrées.

La comparaison d’une rubrique s’appuie sur des empreintes de valeurs typées. Le codage doit distinguer ligne absente, valeur SQL NULL, texte vide, valeur structurée et suppression explicite. Pour établir une filiation, les deux branches doivent présenter les empreintes de la même référence vérifiable. Le journal d’édition iOS actuel peut informer sur des modifications locales, avec une limite historique puisque son encodage regroupe la valeur NULL et l’absence. Les suppressions volontaires nécessitent un marqueur persistant, y compris après vidage de la corbeille.

Les sources s’identifient par une description structurée complète et leurs associations aux rubriques. Les relations utilisent les identités qualifiées de la source et de la cible, et le type. Les deux ensembles nécessitent un suivi des suppressions volontaires. Après une fusion, la transaction de chaque dictionnaire doit pouvoir être relue dans un historique compact, et le journal groupé doit conserver la progression entre transactions indépendantes.

La fusion doit reprendre les nouveautés compatibles, conserver les modifications locales et soumettre les conflits et suppressions à arbitrage. La restauration remplace les données par une sauvegarde validée, après une nouvelle sauvegarde de la base active et confirmation explicite. La validation sur le logiciel Windows métier reste à réaliser après implémentation du contrat.

## Fusion de textes avec la référence officielle

1. Sur la ligne du dictionnaire installé, ouvrir **Comparer une SQLite** et choisir l’export individuel à analyser.
2. Choisir **Préparer une fusion avec la référence officielle**, puis sélectionner la distribution d’origine `.sqlite.zst` ou `.sqlite`. Le moteur vérifie l’empreinte SHA‑256 de la SQLite officielle. L’export importé identifie son origine dans `climat_exchange_origin(dictionary_id, sha256)`. Une SQLite officielle strictement identique à la référence est acceptée également. Pour un export plus ancien ou sans référence vérifiable, choisir **Arbitrer des textes sans référence**. Chaque changement textuel exige alors une décision explicite.
3. Vérifier les intitulés et rubriques des fiches présentes dans les trois versions. Les textes modifiés des deux côtés, les valeurs locales explicitement vides et les vides importés demandent un choix. Le contenu local demeure si la décision est reportée.
4. Préparer puis enregistrer la sauvegarde SQLite dans Fichiers. Resélectionner ce fichier avant de confirmer l’application des choix. La révision locale et l’empreinte de la sauvegarde sont contrôlées avant la transaction.
5. Le résultat peut être téléchargé en JSON. Les 50 dernières opérations sont consultables depuis l’historique du dictionnaire. Les exports individuels de ce format se restaurent dans un emplacement libre avec **Restaurer une SQLite ou Zstandard**. Les fichiers `.sqlite.zst` se sélectionnent directement.

**Ajout uniquement** applique les fiches personnelles cochées en conservant leurs identifiants locaux, UUID, rubriques en texte, sources et relations compatibles. Une collision ou un lien vers une identité personnelle qui ne peut être résolue reste à examiner. Les fiches documentaires nouvelles sans UUID, les changements de sources, de relations ou de métadonnées des fiches existantes figurent dans l’aperçu. Leur fusion spécialisée reste à intégrer.

Les marqueurs explicites de mise à la corbeille ou de restauration sont proposés individuellement lorsque l’identité est vérifiable. Les cases sont décochées par défaut. La restauration rend visible le contenu local conservé dans la corbeille. La purge définitive reste distincte.

Les textes compatibles passent en arbitrage si leurs sources ou relations diffèrent entre les versions. Un arbitrage textuel préserve les associations locales.

## Comparaison groupée d’une sauvegarde ZIP

Dans **Gestion des dictionnaires**, choisir **Comparer une sauvegarde ZIP** et ouvrir une sauvegarde CliMat. Le manifeste, l’empreinte et l’intégrité SQLite des membres comparés sont vérifiés. Les bases installées sont comparées successivement. Le bilan signale les dictionnaires absents et les erreurs par dictionnaire. Cette commande laisse les bases installées en lecture seule pendant la comparaison. L’application des changements se fait encore depuis la fusion individuelle.
