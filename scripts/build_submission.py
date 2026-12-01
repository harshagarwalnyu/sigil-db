"""Export COMMANDS.sql, final schema/ERD and genuine MySQL results for the report.

Builds a fresh synthetic database on MySQL 8.4. The password comes from
MYSQL_PWD or the interactive --ask-password prompt.
"""
import argparse
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import uuid

ROOT = Path(__file__).resolve().parents[1]
FIXTURE_MARK = 'sigil-submission-fixture-v1'

# These columns are included in the restorable synthetic dump. A schema change
# must be reviewed before any new columns can appear in a submission.
DUMP_COLUMNS = {
    'APP_USER': 'user_id username password_hash role student_id instructor_id university_id created_at last_login_at failed_logins locked_until',
    'AUDIT_LOG': 'audit_id occurred_at actor_user_id action entity entity_id detail',
    'CHECKPOINT_RECOVERY': 'recovery_id checkpoint_id public_key signature',
    'CORRECTION_REQUEST': 'request_id grade_id instructor_id proposed_letter_grade change_reason evidence_uri status requested_at reviewed_at reviewer_comment approved_grade_id',
    'COURSE': 'course_id instructor_id course_code title credit_hours term section submission_deadline',
    'DISCLOSED_GRADE': 'proof_id grade_id',
    'DISCLOSURE_PROOF': 'proof_id student_id verifier_id status created_at expires_at share_token revoked_at',
    'ENROLLMENT': 'student_id course_id enrolled_at',
    'GRADE': 'grade_id student_id course_id checkpoint_id supersedes_grade_id letter_grade salt leaf_hash leaf_index change_reason recorded_at',
    'GRADE_DRAFT': 'student_id course_id letter_grade saved_at',
    'INSTRUCTOR': 'instructor_id university_id first_name last_name email department',
    'LOGIN_ATTEMPT': 'username_key failed_logins locked_until reap_after',
    'MERKLE_CHECKPOINT': 'checkpoint_id university_id term version_no root_hash leaf_count signature published_at signing_public_key',
    'NOTIFICATION': 'notification_id student_id grade_id kind created_at read_at sent_at channel',
    'PROOF_VIEW': 'view_id proof_id viewed_at outcome',
    'STUDENT': 'student_id university_id first_name last_name email date_of_birth netid student_number',
    'STUDENT_PHONE': 'student_id phone_number',
    'UNIVERSITY': 'university_id name public_key signing_public_key',
    'VERIFIER': 'verifier_id organization_name contact_email owner_student_id directory_visible',
    'sessions': 'session_id expires data',
}
EVIDENCE_OMIT = {'password_hash', 'share_token', 'salt', 'email', 'contact_email', 'phone_number',
                 'date_of_birth', 'data', 'session_id', 'username_key', 'detail'}


def fixture_tables(marker, columns):
    if marker != FIXTURE_MARK:
        raise ValueError('The database does not have the submission fixture marker.')
    if columns != {name.upper(): set(fields.split()) for name, fields in DUMP_COLUMNS.items()}:
        raise ValueError('The fixture schema differs from the export allowlist.')
    return sorted(DUMP_COLUMNS)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mysql', default='mysql')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=3306)
    parser.add_argument('--user', default='root')
    parser.add_argument('--ask-password', action='store_true')
    parser.add_argument('--write-docs', action='store_true',
        help='also regenerate docs/final-schema.md and docs/final-erd.mmd (off by default: the Milestone 4 versions are edited by hand)')
    args = parser.parse_args()
    if args.ask_password:
        os.environ['MYSQL_PWD'] = getpass.getpass('MySQL password: ')
    connection = [f'--host={args.host}', f'--port={args.port}', f'--user={args.user}']
    client = [args.mysql, *connection]
    fixture = 'sigil_fixture_' + uuid.uuid4().hex
    env = {key: value for key, value in os.environ.items()
           if key not in {'DATABASE_URL', 'JAWSDB_URL', 'SIGNING_SECRET', 'NODE_ENV'}}
    env.update(DB_NAME=fixture, DB_HOST=args.host, DB_PORT=str(args.port), DB_USER=args.user,
               DB_PASSWORD=os.environ.get('MYSQL_PWD', ''))
    setup = subprocess.run(['node', 'scripts/db-setup.mjs', '--submission-fixture'], cwd=ROOT,
                           env=env, capture_output=True, text=True, encoding='utf-8')
    try:
        setup.check_returncode()
        export_fixture(args, client, connection, fixture)
    except subprocess.CalledProcessError as err:
        raise SystemExit(err.stderr or str(err)) from err
    finally:
        if 'Created submission fixture database.' in setup.stdout.splitlines():
            subprocess.run(client + ['--execute', f'DROP DATABASE `{fixture}`'], check=True)


def export_fixture(args, client, connection, fixture):
    def query(sql, table=False):
        result = subprocess.run(client + (['--table'] if table else ['--batch','--raw','--skip-column-names'])
                                + [fixture,'--execute',sql], check=True, capture_output=True, text=True, encoding='utf-8')
        return result.stdout

    marker = query("SELECT table_comment FROM information_schema.tables WHERE table_schema=DATABASE() AND UPPER(table_name)='APP_USER'").strip()
    columns = {}
    for row in query("SELECT c.table_name,c.column_name FROM information_schema.columns c "
                     "JOIN information_schema.tables t USING (table_schema, table_name) "
                     "WHERE c.table_schema=DATABASE() AND t.table_type='BASE TABLE'").splitlines():
        table, column = row.split('\t')
        columns.setdefault(table.upper(), set()).add(column)
    tables = fixture_tables(marker, columns)
    evidence = ROOT / 'report-evidence'
    evidence.mkdir(exist_ok=True)
    metadata = {}
    for table in tables:
        columns = [line.split('\t') for line in query(
            f"SELECT COLUMN_NAME,DATA_TYPE,COLUMN_KEY,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='{table}' ORDER BY ORDINAL_POSITION").splitlines()]
        foreign_keys = [line.split('\t') for line in query(
            f"SELECT COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='{table}' AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY ORDINAL_POSITION").splitlines()]
        foreign_keys = [[column,target.upper(),key] for column,target,key in foreign_keys]
        metadata[table] = {'columns':columns,'foreign_keys':foreign_keys}
        (evidence / f'{table.lower()}-schema.txt').write_text(f'DESCRIBE {table};\n' + query(f'DESCRIBE `{table}`',True),encoding='utf-8')
        fields = [field for field in DUMP_COLUMNS[table].split() if field not in EVIDENCE_OMIT]
        if fields:
            sql = 'SELECT ' + ', '.join(f'`{field}`' for field in fields) + f' FROM `{table}`'
            (evidence / f'{table.lower()}-data.txt').write_text(sql + ';\n' + query(sql,True),encoding='utf-8')
    count_query = ' UNION ALL '.join(f"SELECT '{t}' AS table_name,COUNT(*) AS row_count FROM `{t}`" for t in tables)
    (evidence / 'row-counts.txt').write_text(query(count_query,True),encoding='utf-8')
    (evidence / 'server.txt').write_text(query("SELECT VERSION() AS mysql_version, 'submission fixture' AS source, UTC_TIMESTAMP() AS captured_at",True),encoding='utf-8')
    (evidence / 'schema-metadata.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8')

    docs = ROOT / 'docs'
    docs.mkdir(exist_ok=True)
    schema = ['# Final relational schema','',
        'PK marks primary-key attributes; FK names the referenced relation. Nullable attributes are suffixed with ?. The SQL export contains all CHECK and UNIQUE constraints.','',
        'COURSE has no university_id: COURSE.instructor_id → INSTRUCTOR.instructor_id → INSTRUCTOR.university_id. COURSE_CONTEXT is a derived view, not an additional stored relation.','']
    mermaid = ['erDiagram',
        '    UNIVERSITY ||--o{ INSTRUCTOR : employs',
        '    UNIVERSITY ||--o{ STUDENT : admits',
        '    UNIVERSITY ||--o{ MERKLE_CHECKPOINT : publishes',
        '    INSTRUCTOR ||--o{ COURSE : teaches',
        '    STUDENT ||--o{ STUDENT_PHONE : has',
        '    STUDENT ||--o{ ENROLLMENT : joins',
        '    COURSE ||--o{ ENROLLMENT : includes',
        '    ENROLLMENT ||--o| GRADE_DRAFT : saves',
        '    STUDENT ||--o{ GRADE : receives',
        '    COURSE ||--o{ GRADE : awards',
        '    GRADE |o--o| GRADE : supersedes',
        '    MERKLE_CHECKPOINT |o--|{ GRADE : seals',
        '    STUDENT ||--o{ DISCLOSURE_PROOF : creates',
        '    VERIFIER ||--o{ DISCLOSURE_PROOF : receives',
        '    DISCLOSURE_PROOF ||--|{ DISCLOSED_GRADE : reveals',
        '    GRADE ||--o{ DISCLOSED_GRADE : disclosed_as',
        '    GRADE ||--o{ CORRECTION_REQUEST : reviewed_in',
        '    INSTRUCTOR ||--o{ CORRECTION_REQUEST : requests',
        '    GRADE |o--o| CORRECTION_REQUEST : produced_by']
    for table in tables:
        item = metadata[table]
        fk = {row[0]:f'{row[1]}.{row[2]}' for row in item['foreign_keys']}
        attrs = []
        mermaid.append(f'    {table} {{')
        for name,kind,key,nullable in item['columns']:
            tags = (['PK'] if key=='PRI' else []) + (['FK'] if name in fk else [])
            if key=='UNI': tags.append('UK')
            attrs.append(name + ('?' if nullable=='YES' else '') + (' ['+', '.join(tags)+']' if tags else '')
                         + (' → '+fk[name] if name in fk else ''))
            mermaid.append(f'        {kind} {name}' + (' '+', '.join(tags) if tags else ''))
        mermaid.append('    }')
        schema += [f'**{table}**('+', '.join(attrs)+')','']
    schema += ['The checkpoint and proof minimum-one-child relationships express valid published business objects. A proof may temporarily have zero selected grades during a transaction; is_proof_valid rejects an empty proof.','',
        'Normalization: ENROLLMENT and GRADE_DRAFT depend on their complete (student_id, course_id) key; phone numbers and disclosed grades use separate relations. University membership is derived through INSTRUCTOR rather than duplicated on COURSE. GPA and current-grade status remain derived.','']
    if args.write_docs:
        (docs / 'final-schema.md').write_text('\n'.join(schema),encoding='utf-8')
        (docs / 'final-erd.mmd').write_text('\n'.join(mermaid)+'\n',encoding='utf-8')

    # This is a real server export, including data, routines and triggers.
    mysql_path = Path(args.mysql)
    dump = str(mysql_path.with_name('mysqldump.exe' if mysql_path.suffix.lower()=='.exe' else 'mysqldump')) if mysql_path.parent != Path('.') else 'mysqldump'
    actual_names = query('SHOW FULL TABLES').splitlines()
    names_by_upper = {line.split('\t')[0].upper(): line.split('\t')[0] for line in actual_names}
    selected = [names_by_upper[table.upper()] for table in tables + ['COURSE_CONTEXT']]
    result = subprocess.run([dump,*connection,'--routines','--triggers','--events','--no-tablespaces',
        '--set-gtid-purged=OFF',fixture,*selected],check=True,capture_output=True,text=True,encoding='utf-8')
    exported = re.sub(r'/\*!\d+ DEFINER=`[^`]+`@`[^`]+`\*/', '', result.stdout)
    exported = re.sub(r'DEFINER=`[^`]+`@`[^`]+`\s*', '', exported)
    exported = re.sub(r'^-- Host:.*\n', '', exported, flags=re.MULTILINE)
    exported = exported.replace(f"database '{fixture}'", "database 'sigil'")
    # Windows folds table names to lower case. Preserve the team's upper-case
    # identifiers so this export also imports on case-sensitive Linux MySQL.
    names = {name.lower():name for name in tables + ['COURSE_CONTEXT']}
    names[fixture] = 'sigil'
    exported = re.sub(r'`([^`]+)`', lambda m:'`'+names.get(m[1].lower(),m[1])+'`',exported)
    bundle = ['-- Sigil: actual MySQL export plus tested application queries.',
              '-- WARNING: importing recreates the disposable sigil database.',
              '-- Checkpoints in this snapshot are signed with the public demo SIGNING_SECRET.',
              '-- To use your own SIGNING_SECRET, load with `npm run db:setup -- --reset` instead.',
              "DROP DATABASE IF EXISTS sigil;\nCREATE DATABASE sigil;\nUSE sigil;\nSET SESSION time_zone = '+00:00';",
              exported]
    for path in sorted((ROOT / 'sql/04_queries').glob('*.sql')):
        bundle += [f'\n-- Application queries: {path.name}\n',path.read_text(encoding='utf-8')]
    (ROOT / 'COMMANDS.sql').write_text('\n'.join(line.rstrip() for line in '\n'.join(bundle).splitlines())+'\n',encoding='utf-8')
    print(f'Exported COMMANDS.sql and {len(tables)} schema/data captures'
          + (', final-schema.md and final-erd.mmd' if args.write_docs else ' (docs/ left unchanged; pass --write-docs to regenerate)'))


if __name__=='__main__':
    main()
