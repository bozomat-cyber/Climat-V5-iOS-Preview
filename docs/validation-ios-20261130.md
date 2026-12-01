# Validation intermédiaire iOS du 30 novembre 2026

Le tag `climat-v5-ios-jalon-20261130` référence `3c00c62b2ab69d94747ca2c2442402939986378a`, source du déploiement constaté. La branche de travail est `ios-evolutions-20261130`.

## Distribution officielle

Les neuf assets de la release correspondent aux tailles et aux SHA-256 du catalogue. GitHub Actions a vérifié également les neuf SQLite décompressées, les effectifs et les identifiants 4956 et 19937 des deux Georges. Total confirmé de 53 111 fiches.

Le ZIP pèse 59 682 139 octets. Son empreinte SHA-256 est `1ae62aef5a768d6274fbd5c00cadfd0657c4d130310c4a41d18558ccc82fa781`.

[Release du dépôt documentaire privé](https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/tag/climat-v5-ios-dictionnaires-20261130)

## Tests

- SQLite native sur les neuf distributions réelles, avec création homonyme, rubriques, source, relations dans les deux sens, réouverture, édition, mise à la corbeille, restauration et intégrité.
- Chromium en profil persistant et écran iPhone simulé, avec neuf rubriques sans débordement horizontal, installation du ZIP complet et export individuel de Résolutions hors ligne. Les deux installations groupées ont pris environ 26 à 33 secondes sur ces exécutions. La SQLite exportée a été rouverte dans SQLite natif.
- Chromium a également comparé la SQLite exportée et produit hors ligne un ZIP complet de neuf SQLite. Le second test a mesuré environ 52 secondes pour l’export avec téléchargement. Le manifeste et les dix membres du ZIP ont passé le contrôle.
- Chromium a restauré les neuf SQLite hors ligne dans un profil vierge en environ 19 secondes et a retrouvé une fiche personnelle saisie avant l’export.
- Chromium en profil temporaire, avec arrêt à Prénoms après sept installations en raison du quota OPFS du profil. Le test en profil persistant a réussi sur ce même parcours.
- WebKit Linux en profil persistant, avec l’installation de Résolutions confirmée. L’export hors ligne de la version testée a dépassé le délai de 60 secondes. Le dernier diagnostic situe le blocage à l’ouverture du dictionnaire après le passage hors ligne.
- Tests locaux de règles de comparaison, aperçu SQLite synthétique, corbeille, validation ZIP, précache et export vérifié avec SQLite natif. La campagne documentaire a exécuté aussi les trois tests historiques de renvois sur les fichiers réels.
- Comparaison de deux lectures du corpus Prénoms en SQLite natif. 49 163 fiches identiques, en environ 75 secondes avant et 64 secondes après mise en cache des relations archivées. Ces mesures proviennent du serveur de test.

[Première exécution sur le corpus réel](https://github.com/bozomat-cyber/CliMat-V5-Automatisation/actions/runs/46505914626) · [Exécution incluant export groupé et aperçu](https://github.com/bozomat-cyber/CliMat-V5-Automatisation/actions/runs/46506599462) · [Exécution incluant la restauration](https://github.com/bozomat-cyber/CliMat-V5-Automatisation/actions/runs/46507210274) · [Renvois et mesure de Prénoms](https://github.com/bozomat-cyber/CliMat-V5-Automatisation/actions/runs/46507986059)

## Validation sur iPhone à effectuer sur une candidate

Mesurer l’espace utilisé pendant l’installation et la reprise de Prénoms, puis tester la même archive depuis Safari et la PWA installée. Vérifier la réouverture en mode avion, la recherche des deux Georges, les fiches personnelles, la corbeille et les liens entre dictionnaires. Vérifier le téléchargement et le partage des sauvegardes vers Fichiers et iCloud Drive. Mesurer l’export groupé et la comparaison de Prénoms. Rejouer aussi la restauration ZIP dans un stockage vide. La validation de la fusion complète attend son intégration.

## Reprise du 1er décembre 2026

Le scénario navigateur sur Résolutions a installé l’archive officielle, rouvert SQLite, comparé une SQLite modifiée, vérifié l’archive d’origine Zstandard et préparé une sauvegarde externe. Chromium et WebKit Linux ont refusé le mauvais fichier de sauvegarde et appliqué la fusion hors ligne après sélection du bon fichier. Chromium a aussi restauré la sauvegarde individuelle dans un profil vierge.

[Contrôles de fusion et réouverture SQLite](https://github.com/bozomat-cyber/CliMat-V5-Automatisation/actions/runs/46583280240)

Le chemin SAHPOOL est maintenant privilégié lors d’une nouvelle installation, avec validation avant publication de la base locale. Les installations antérieures restent ouvertes selon le stockage enregistré. La restauration individuelle, l’arbitrage sans référence et les ajouts personnels exigent aussi les essais sur iPhone physique.


Le scénario de fusion a ensuite vérifié dans les deux navigateurs l’ajout d’une fiche personnelle avec sa source et sa relation. Le parcours séparé avec les neuf dictionnaires a validé sur Chromium l’installation, l’export hors ligne et la restauration dans un profil vierge. WebKit Linux a validé l’installation et l’export individuel hors ligne de Résolutions.

[Ajout personnel et fusion en navigateur](https://github.com/bozomat-cyber/CliMat-V5-Automatisation/actions/runs/46584089682) · [Parcours à neuf dictionnaires](https://github.com/bozomat-cyber/CliMat-V5-Automatisation/actions/runs/46583921758)

Chromium et WebKit Linux ont également validé sur Résolutions l’import d’une mise à la corbeille proposée. Le test vérifie que la case est décochée à l’ouverture du plan, puis sélectionne la fiche et contrôle le bilan après fusion. Les tests SQLite vérifient que le contenu et les relations restent en corbeille et qu’une restauration distincte retrouve l’édition personnelle.

[Validation navigateur des décisions de corbeille](https://github.com/bozomat-cyber/CliMat-V5-Automatisation/actions/runs/46584303825)
