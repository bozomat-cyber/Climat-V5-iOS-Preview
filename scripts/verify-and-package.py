import hashlib
import json
import sqlite3
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def validate_file(path, size, sha):
    if path.stat().st_size != size or digest(path) != sha:
        raise ValueError(f'Taille ou SHA-256 incorrecte pour {path.name}')


source, output, catalog = map(Path, sys.argv[1:4])
manifest_name = sys.argv[4]
manifest = json.loads(catalog.read_text())
manifest['createdAt'] = datetime.now(timezone.utc).isoformat()
archive_name = 'CliMat_V5_Dictionnaires_Officiels.zip'
with tempfile.TemporaryDirectory(dir=output) as temp:
    staging = Path(temp)
    with ZipFile(staging / archive_name, 'w', compression=ZIP_STORED) as package:
        for record in manifest['dictionaries']:
            archive = source / record['file']
            validate_file(archive, record['archiveBytes'], record['archiveSha256'])
            sqlite = staging / 'verify.sqlite'
            subprocess.run(['zstd', '-d', '--no-progress', '-q', '-o', str(sqlite), '--', str(archive)], check=True)
            validate_file(sqlite, record['sqliteBytes'], record['sqliteSha256'])
            dictionary = record['id']
            code = 'memoires' if dictionary == 'memoires-transgenerationnelles' else dictionary
            db = sqlite3.connect(sqlite.as_uri() + '?mode=ro&immutable=1', uri=True)
            try:
                if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                    raise ValueError(f'Intégrité SQLite incorrecte pour {dictionary}')
                counts = db.execute('SELECT dictionary_code, COUNT(*) FROM entries GROUP BY dictionary_code').fetchall()
                if counts != [(code, record['entries'])]:
                    raise ValueError(f'Effectifs inattendus pour {dictionary}: {counts}')
                if dictionary == 'prenoms':
                    count = db.execute('SELECT COUNT(*) FROM entries WHERE id IN (4956,19937) AND title=?', ('Georges',)).fetchone()[0]
                    if count != 2:
                        raise ValueError('Les deux fiches Georges sont attendues')
            finally:
                db.close()
            sqlite.unlink()
            package.write(archive, arcname=record['file'])
            print(dictionary, record['entries'], 'entrées, intégrité et SHA-256 vérifiées', flush=True)
        data = json.dumps(manifest, ensure_ascii=False, indent=2) + '\n'
        package.writestr(manifest_name, data)
    (staging / manifest_name).write_text(data, encoding='utf-8')
    sums = '\n'.join(f'{digest(staging / name)}  {name}' for name in (archive_name, manifest_name)) + '\n'
    (staging / 'SHA256SUMS').write_text(sums, encoding='utf-8')
    for name in (archive_name, manifest_name, 'SHA256SUMS'):
        (staging / name).replace(output / name)
print((output / archive_name).stat().st_size, 'octets', flush=True)
