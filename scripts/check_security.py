"""Apply sql/05_security/grants.sql and check that each database account can do what it
should and nothing more, by logging in as that account.

Usage (CI): python scripts/check_security.py --container sigil-mysql
Needs MYSQL_PWD (root) in the environment. Test passwords are random per run and
never printed or stored.
"""
import argparse
import os
import secrets
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DENIED = ("ERROR 1142", "ERROR 1143", "ERROR 1044", "ERROR 1370", "ERROR 1227")


def run(target, user, password, sql):
    env = dict(os.environ, MYSQL_PWD=password)
    if target.container:
        cmd = ["docker", "exec", "-i", "-e", "MYSQL_PWD", target.container, "mysql"]
    else:  # a local MySQL server: --mysql <client path> --host --port
        cmd = [target.mysql, "--protocol=TCP", f"--host={target.host}", f"--port={target.port}"]
    return subprocess.run(
        cmd + ["--batch", "--raw", "--skip-column-names", f"--user={user}", "sigil"],
        input="SET SESSION time_zone = '+00:00';\n" + sql, text=True, capture_output=True, env=env,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--container", help="Docker container running MySQL")
    parser.add_argument("--mysql", help="path to a local mysql client (instead of --container)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default="3306")
    args = parser.parse_args()
    if not args.container and not args.mysql:
        parser.error("give --container or --mysql")
    root_pw = os.environ.get("MYSQL_PWD", "")
    failures = []

    def root(sql):
        r = run(args, "root", root_pw, sql)
        if r.returncode != 0:
            raise SystemExit(f"root query failed: {r.stderr.strip()}")
        return r.stdout.strip()

    print("Applying sql/05_security/grants.sql", flush=True)
    root((ROOT / "sql/05_security/grants.sql").read_text(encoding="utf-8"))

    accounts = ["sigil_app", "dev_harsh", "student1", "student2", "instructor1", "registrar1", "registrar2", "verifier1"]
    pw = {a: secrets.token_hex(16) for a in accounts}
    root("".join(f"ALTER USER '{a}'@'%' IDENTIFIED BY '{pw[a]}' ACCOUNT UNLOCK;\n" for a in accounts))

    def allowed(user, sql, expect=None, label=None):
        r = run(args, user, pw[user], sql)
        name = label or f"{user}: {sql}"
        if r.returncode != 0:
            failures.append(f"{name} should work, got {r.stderr.strip()}")
        elif expect is not None and r.stdout.strip() != str(expect):
            failures.append(f"{name} returned {r.stdout.strip()!r}, expected {expect!r}")
        else:
            print(f"ok   allowed  {name}")

    def denied(user, sql):
        r = run(args, user, pw[user], sql)
        if r.returncode != 0 and r.stderr.strip().startswith(DENIED):
            print(f"ok   denied   {user}: {sql}")
        else:
            failures.append(f"{user}: {sql} should be denied, got rc={r.returncode} {r.stderr.strip() or r.stdout.strip()}")

    def rows(expr, frm):
        """One string that lists every row (sorted), so swapped or extra rows are caught."""
        return f"SELECT COALESCE(GROUP_CONCAT({expr} ORDER BY {expr} SEPARATOR ','), '') {frm};"

    current = "NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)"
    # Students: exactly their own current grades and proof links, through the views.
    for user, sid in (("student1", 1), ("student2", 2)):
        allowed(user, rows("CONCAT_WS('|', course_code, term, letter_grade)", "FROM my_grades"),
                root(rows("CONCAT_WS('|', c.course_code, c.term, g.letter_grade)",
                          f"FROM GRADE g JOIN COURSE c ON c.course_id = g.course_id WHERE g.student_id = {sid} AND {current}")),
                f"{user}: my_grades has exactly their current grades")
        allowed(user, rows("proof_id", "FROM my_proofs"), root(rows("proof_id", f"FROM DISCLOSURE_PROOF WHERE student_id = {sid}")),
                f"{user}: my_proofs has exactly their proof links")
        allowed(user, rows("phone_number", "FROM my_phones"),
                root(rows("phone_number", f"FROM STUDENT_PHONE WHERE student_id = {sid}")),
                f"{user}: my_phones has exactly their phone numbers")
    denied("student1", "SELECT letter_grade FROM GRADE;")
    denied("student1", "SELECT username FROM APP_USER;")
    denied("student1", "SELECT phone_number FROM STUDENT_PHONE;")
    denied("dev_harsh", "SELECT phone_number FROM STUDENT_PHONE;")
    denied("student1", "SELECT * FROM university_ledger;")
    denied("student1", "UPDATE GRADE SET letter_grade = 'A' WHERE grade_id = 1;")

    # Instructors: exactly their own roster and requests.
    inst = "(SELECT instructor_id FROM APP_USER WHERE username = 'instructor1')"
    allowed("instructor1", rows("CONCAT_WS('|', course_code, term, first_name, last_name)", "FROM my_roster"),
            root(rows("CONCAT_WS('|', c.course_code, c.term, s.first_name, s.last_name)",
                      f"FROM ENROLLMENT e JOIN COURSE c ON c.course_id = e.course_id JOIN STUDENT s ON s.student_id = e.student_id "
                      f"WHERE c.instructor_id = {inst} AND e.dropped_at IS NULL")),
            "instructor1: my_roster has exactly their students")
    allowed("instructor1", rows("request_id", "FROM my_correction_requests"),
            root(rows("request_id", f"FROM CORRECTION_REQUEST WHERE instructor_id = {inst}")),
            "instructor1: my_correction_requests has exactly their requests")
    denied("instructor1", "SELECT * FROM my_grades;")
    denied("instructor1", "SELECT first_name FROM STUDENT;")

    # Registrars: exactly their own university's ledger and pending requests.
    for user in ("registrar1", "registrar2"):
        uni = f"(SELECT university_id FROM APP_USER WHERE username = '{user}')"
        allowed(user, rows("grade_id", "FROM university_ledger"),
                root(rows("g.grade_id", f"FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id WHERE c.university_id = {uni}")),
                f"{user}: university_ledger has exactly their university's grades")
        allowed(user, rows("request_id", "FROM university_pending_corrections"),
                root(rows("r.request_id", f"FROM CORRECTION_REQUEST r JOIN GRADE g ON g.grade_id = r.grade_id JOIN COURSE_CONTEXT c ON c.course_id = g.course_id WHERE r.status = 'pending' AND c.university_id = {uni}")),
                f"{user}: university_pending_corrections is their university's pending requests")
    denied("registrar1", "DELETE FROM GRADE WHERE grade_id = 1;")

    # Verifiers: public checkpoints only.
    allowed("verifier1", rows("CONCAT_WS('|', term, version_no, root_hash)", "FROM public_checkpoints"),
            root(rows("CONCAT_WS('|', term, version_no, root_hash)", "FROM MERKLE_CHECKPOINT")), "verifier1: public_checkpoints")
    denied("verifier1", "SELECT * FROM my_grades;")

    # No end-user view may expose a secret column.
    leaks = root("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'sigil' AND TABLE_NAME IN "
                 "('my_grades','my_proofs','my_phones','my_roster','my_correction_requests','university_ledger',"
                 "'university_pending_corrections','public_checkpoints') AND COLUMN_NAME IN ('salt','password_hash','share_token');")
    if leaks != "0":
        failures.append(f"{leaks} secret column(s) found in end-user views")
    else:
        print("ok   no secret columns in end-user views")

    # App server: every kind of statement the API runs must work...
    allowed("sigil_app", "START TRANSACTION; SELECT COUNT(*) >= 0 FROM COURSE WHERE course_id = 1 FOR UPDATE; ROLLBACK;", 1,
            "sigil_app: SELECT ... FOR UPDATE on COURSE")
    allowed("sigil_app", "SELECT is_proof_valid(1) IS NOT NULL;", 1, "sigil_app: call is_proof_valid()")
    allowed("sigil_app", "CALL expire_proofs();", label="sigil_app: call expire_proofs()")
    denied("sigil_app", "SELECT merkle_root_of(1);")
    denied("sigil_app", "CALL submit_original_grade(1, -1, 1, 1, 'A');")
    invalid_batch = run(args, "sigil_app", pw["sigil_app"], "CALL submit_course_grades(1, -1, JSON_ARRAY());")
    if invalid_batch.returncode and invalid_batch.stderr.startswith("ERROR 51004"):
        print("ok   constraint  sigil_app: submit_course_grades rejects an invalid course")
    else:
        failures.append("sigil_app: submit_course_grades should run and reject an invalid course")
    allowed("sigil_app", "CREATE TABLE IF NOT EXISTS sessions (session_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL, "
            "expires INT UNSIGNED NOT NULL, data MEDIUMTEXT COLLATE utf8mb4_bin, PRIMARY KEY (session_id)) ENGINE=InnoDB; "
            "INSERT INTO sessions VALUES ('chk', 1, '{}') ON DUPLICATE KEY UPDATE expires = VALUES(expires); "
            "UPDATE sessions SET expires = 2 WHERE session_id = 'chk'; DELETE FROM sessions WHERE session_id = 'chk';",
            label="sigil_app: session store create/insert/update/delete")
    denied("sigil_app", "START TRANSACTION; INSERT INTO GRADE (grade_id, student_id, course_id, letter_grade, salt, leaf_hash) "
           "VALUES (2147483600, 1, 11, 'A', 's', SHA2('2147483600|1|11|A|s',256)); ROLLBACK;")
    allowed("sigil_app", "INSERT INTO STUDENT_PHONE (student_id, phone_number) SELECT student_id, phone_number FROM STUDENT_PHONE WHERE FALSE; "
            "DELETE FROM STUDENT_PHONE WHERE student_id = -1;", label="sigil_app: add and delete phone numbers")
    denied("sigil_app", "UPDATE STUDENT_PHONE SET phone_number = '0000000' WHERE student_id = -1;")
    denied("instructor1", "SELECT phone_number FROM my_phones;")
    allowed("sigil_app", "INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail) "
            "SELECT NULL, 'check', 'CHECK', NULL, NULL FROM DUAL WHERE FALSE;", label="sigil_app: append to AUDIT_LOG")
    allowed("sigil_app", "UPDATE APP_USER SET failed_logins = failed_logins, locked_until = NULL, last_login_at = NOW() WHERE user_id = -1;",
            label="sigil_app: update login counters")
    course_columns = "instructor_id, course_code, title, credit_hours, term, section, submission_deadline"
    enrollment_columns = "student_id, course_id, enrolled_at"
    registrar_id = int(root("SELECT user_id FROM APP_USER WHERE username = 'registrar1';"))
    course_code = "CHECK-" + secrets.token_hex(6)
    allowed("sigil_app", f"CALL registrar_create_course({registrar_id}, 1, '{course_code}', 'Security check', 1, "
            "'Fall 2099', '001', NULL);", label="sigil_app: create course through the definer")
    fixture = root(f"SELECT course_id FROM COURSE WHERE course_code='{course_code}';")
    if not fixture:
        raise SystemExit("Course routine fixture was not created")
    course = int(fixture)
    try:
        denied("sigil_app", f"START TRANSACTION; INSERT INTO COURSE ({course_columns}) "
               f"VALUES (1, UUID(), 'Direct write', 1, 'Fall 2099', '001', NULL); ROLLBACK;")
        denied("sigil_app", f"START TRANSACTION; UPDATE COURSE SET instructor_id=2 WHERE course_id={course}; ROLLBACK;")
        denied("sigil_app", f"START TRANSACTION; UPDATE COURSE SET archived_at=UTC_TIMESTAMP() WHERE course_id={course}; ROLLBACK;")
        denied("sigil_app", f"START TRANSACTION; INSERT INTO ENROLLMENT ({enrollment_columns}) "
               f"VALUES (1, {course}, UTC_TIMESTAMP(6)); ROLLBACK;")
        allowed("sigil_app", f"CALL registrar_edit_course({registrar_id}, {course}, NULL, NULL, 'Edited', "
                "NULL, NULL, NULL, FALSE, NULL);", label="sigil_app: edit course through the definer")
        enroll = f"CALL registrar_write_enrollment({registrar_id}, {course}, 1, FALSE, NULL, NULL);"
        allowed("sigil_app", enroll, label="sigil_app: enroll through the definer")
        denied("sigil_app", f"START TRANSACTION; UPDATE ENROLLMENT SET dropped_at=UTC_TIMESTAMP() "
               f"WHERE student_id=1 AND course_id={course}; ROLLBACK;")
        denied("sigil_app", f"START TRANSACTION; DELETE FROM ENROLLMENT WHERE student_id=1 AND course_id={course}; ROLLBACK;")
        denied("sigil_app", f"START TRANSACTION; DELETE FROM COURSE WHERE course_id={course}; ROLLBACK;")
        denied("sigil_app", f"START TRANSACTION; INSERT INTO GRADE_DRAFT VALUES (1, {course}, 'A', UTC_TIMESTAMP()); ROLLBACK;")
        draft = f"CALL save_course_drafts(1, {course}, JSON_ARRAY(JSON_OBJECT('student_id',1,'letter_grade',"
        allowed("sigil_app", draft + "'A')));", label="sigil_app: save a draft through the definer")
        denied("sigil_app", f"START TRANSACTION; UPDATE GRADE_DRAFT SET letter_grade='B' WHERE student_id=1 AND course_id={course}; ROLLBACK;")
        denied("sigil_app", f"START TRANSACTION; DELETE FROM GRADE_DRAFT WHERE student_id=1 AND course_id={course}; ROLLBACK;")
        allowed("sigil_app", draft + "NULL)));", label="sigil_app: clear a draft through the definer")
        drop = (f"SET @confirmed=(SELECT enrolled_at FROM ENROLLMENT WHERE course_id={course} AND student_id=1); "
                f"CALL registrar_write_enrollment({registrar_id}, {course}, 1, TRUE, @confirmed, 'Security check');")
        allowed("sigil_app", drop + enroll + drop + f"CALL registrar_archive_course({registrar_id}, {course}, 'Security check');",
                label="sigil_app: drop, re-enroll and archive through definers")
        observed_audits = root(f"SELECT COUNT(*) FROM AUDIT_LOG WHERE actor_user_id={registrar_id} "
                               f"AND entity IN ('COURSE','ENROLLMENT') AND entity_id={course};")
        if observed_audits != "7":
            failures.append(f"Expected 7 registrar course/enrollment audit records, got {observed_audits}")
        for sql, errno in (
            (f"CALL registrar_create_course({registrar_id}, 2, UUID(), 'Foreign', 1, 'Fall 2099', '001', NULL);", 51004),
            (f"CALL registrar_edit_course({registrar_id}, {course}, 2, NULL, NULL, NULL, NULL, NULL, FALSE, NULL);", 51004),
            (f"CALL registrar_archive_course({registrar_id}, 2, 'Foreign course');", 51004),
            (f"CALL registrar_write_enrollment({registrar_id}, {course}, 2, FALSE, NULL, NULL);", 51004),
            (f"CALL registrar_write_enrollment({registrar_id}, 2, 1, FALSE, NULL, NULL);", 51004),
            (f"CALL registrar_archive_course(-1, {course}, 'Missing registrar');", 51003),
            (f"CALL submit_selected_grades(1, {course}, JSON_ARRAY());", 51001),
        ):
            result = run(args, "sigil_app", pw["sigil_app"], sql)
            if not result.returncode or not result.stderr.startswith(f"ERROR {errno} (45000)"):
                failures.append(f"Expected SQLSTATE 45000 and error {errno} for {sql}, got {result.stderr.strip()!r}")
            else:
                print(f"ok   rejected {sql.split('(')[0]} ({errno})")
        denied("registrar1", f"CALL registrar_archive_course({registrar_id}, {course}, 'Direct end-user call');")
    finally:
        root(f"DELETE FROM GRADE_DRAFT WHERE course_id={course}; DELETE FROM ENROLLMENT WHERE course_id={course}; "
             f"DELETE FROM COURSE WHERE course_id={course};")

    local_student = root("SELECT user_id FROM APP_USER WHERE username = 'student1';")
    foreign_student = root("SELECT user_id FROM APP_USER WHERE username = 'student2';")
    foreign_profile = root(
        "SELECT s.student_id FROM STUDENT s LEFT JOIN APP_USER a USING (student_id) "
        "WHERE s.university_id <> 1 AND a.user_id IS NULL ORDER BY s.student_id LIMIT 1;"
    )
    hash_sql = "'$2b$10$" + "A" * 53 + "'"
    account_columns = "username, password_hash, role, student_id, instructor_id"
    denied("sigil_app", f"START TRANSACTION; UPDATE APP_USER SET password_hash = {hash_sql} "
           f"WHERE user_id = {registrar_id}; ROLLBACK;")
    denied("sigil_app", f"START TRANSACTION; INSERT INTO APP_USER ({account_columns}) "
           f"VALUES ('check_direct', {hash_sql}, 'student', {foreign_profile}, NULL); ROLLBACK;")
    denied("sigil_app", "START TRANSACTION; "
           "INSERT INTO STUDENT (student_id, university_id, first_name, last_name, email, date_of_birth) "
           "SELECT MAX(student_id) + 1, 1, 'Check', 'Direct', 'check.direct@example.test', '2000-01-01' FROM STUDENT; "
           "ROLLBACK;")
    denied("sigil_app", "START TRANSACTION; INSERT INTO INSTRUCTOR (university_id, first_name, last_name, email) "
           "VALUES (1, 'Check', 'Direct', 'check.direct@example.test'); ROLLBACK;")

    suffix = secrets.token_hex(5)
    student_name, instructor_name = f"check_s_{suffix}", f"check_i_{suffix}"
    result = run(args, "sigil_app", pw["sigil_app"], f"""
        START TRANSACTION;
        CALL create_student_profile({registrar_id}, 'Check', 'Student', '{student_name}@example.test',
                                    '2000-01-01', NULL, @student_id);
        CALL create_instructor_profile({registrar_id}, 'Check', 'Instructor', '{instructor_name}@example.test',
                                       @instructor_id);
        CALL create_student_account({registrar_id}, '{student_name}', {hash_sql}, @student_id);
        CALL create_instructor_account({registrar_id}, '{instructor_name}', {hash_sql}, @instructor_id);
        SET @student_user_id = (SELECT user_id FROM APP_USER WHERE username = '{student_name}');
        UPDATE APP_USER SET failed_logins = 1 WHERE user_id = @student_user_id;
        CALL unlock_account({registrar_id}, @student_user_id);
        CALL reset_account_password({registrar_id}, @student_user_id, {hash_sql});
        SELECT COUNT(*) FROM AUDIT_LOG
        WHERE actor_user_id = {registrar_id} AND JSON_EXTRACT(detail, '$.universityId') = 1
          AND ((entity = 'STUDENT' AND entity_id = @student_id AND action = 'student_created')
            OR (entity = 'INSTRUCTOR' AND entity_id = @instructor_id AND action = 'instructor_created')
            OR (entity = 'APP_USER' AND entity_id = @student_user_id
                AND action IN ('account_created', 'account_password_reset', 'account_unlocked'))
            OR (entity = 'APP_USER' AND action = 'account_created'
                AND entity_id = (SELECT user_id FROM APP_USER WHERE username = '{instructor_name}')));
        ROLLBACK;
    """)
    if result.returncode or result.stdout.splitlines()[-1:] != ["6"]:
        failures.append(f"sigil_app: all six account routines should work and audit their writes: {result.stderr.strip()!r}")
    else:
        print("ok   allowed  sigil_app: all six registrar account routines and their audit entries")
    if root(f"SELECT COUNT(*) FROM APP_USER WHERE username IN ('{student_name}', '{instructor_name}');") != "0":
        failures.append("Account writes escaped their caller transaction")

    def rejected_call(sql, errno):
        r = run(args, "sigil_app", pw["sigil_app"], f"START TRANSACTION; {sql}; ROLLBACK;")
        if r.returncode and r.stderr.strip().startswith(f"ERROR {errno} (45000)") and \
                r.stderr.strip().endswith("Account operation failed"):
            print(f"ok   rejected {sql.split('(')[0]} ({errno})")
        else:
            failures.append(f"Expected a generic account error {errno} for {sql}, got {r.stderr.strip()!r}")

    for target in (registrar_id, foreign_student):
        rejected_call(f"CALL reset_account_password({registrar_id}, {target}, {hash_sql})", 51004)
        rejected_call(f"CALL unlock_account({registrar_id}, {target})", 51004)
    rejected_call(f"CALL create_student_account({registrar_id}, 'check_foreign', {hash_sql}, {foreign_profile})", 51004)
    rejected_call(f"CALL unlock_account({local_student}, {local_student})", 51003)
    rejected_call(f"CALL reset_account_password({registrar_id}, {local_student}, 'invalid')", 51000)
    denied("sigil_app", "CALL account_registrar_scope(1, @university_id);")
    denied("registrar1", f"CALL unlock_account({registrar_id}, {local_student});")
    for column in ("user_id", "username", "role", "student_id", "instructor_id", "university_id"):
        denied("sigil_app", f"UPDATE APP_USER SET {column} = {column} WHERE user_id = -1;")
    for table, key in (("APP_USER", "user_id"), ("STUDENT", "student_id"), ("INSTRUCTOR", "instructor_id")):
        denied("sigil_app", f"DELETE FROM {table} WHERE {key} = -1;")
    for table, key in (("STUDENT", "student_id"), ("INSTRUCTOR", "instructor_id")):
        for column in (key, "university_id", "email"):
            denied("sigil_app", f"UPDATE {table} SET {column} = {column} WHERE {key} = -1;")
    for user in ("registrar1", "student1", "instructor1"):
        denied(user, "SELECT password_hash FROM APP_USER;")
        denied(user, f"INSERT INTO APP_USER ({account_columns}) VALUES ('check_user', '', 'student', 1, NULL);")
        denied(user, "UPDATE APP_USER SET password_hash = '' WHERE user_id = -1;")
        denied(user, "INSERT INTO STUDENT (student_id, university_id, first_name, last_name, email, date_of_birth) "
               "VALUES (-1, 1, 'Check', 'User', 'check@example.test', '2000-01-01');")
        denied(user, "INSERT INTO INSTRUCTOR (university_id, first_name, last_name, email) "
               "VALUES (1, 'Check', 'User', 'check@example.test');")
        denied(user, f"INSERT INTO COURSE ({course_columns}) SELECT {course_columns} FROM COURSE WHERE FALSE;")
        denied(user, "UPDATE COURSE SET archived_at=NOW() WHERE course_id=-1;")
        denied(user, f"INSERT INTO ENROLLMENT ({enrollment_columns}) "
               f"SELECT {enrollment_columns} FROM ENROLLMENT WHERE FALSE;")
        denied(user, "UPDATE ENROLLMENT SET dropped_at=NOW() WHERE course_id=-1;")
        for table in ("COURSE", "ENROLLMENT"):
            denied(user, f"DELETE FROM {table} WHERE course_id=-1;")
    allowed("sigil_app", "UPDATE DISCLOSURE_PROOF SET status = 'revoked' WHERE proof_id = -1;", label="sigil_app: revoke a proof")
    allowed("sigil_app", "UPDATE NOTIFICATION SET read_at = NOW(), sent_at = NULL, channel = NULL WHERE notification_id = -1;",
            label="sigil_app: mark notifications")
    # ...and nothing that rewrites history, reads around the workflow, or changes the schema.
    denied("sigil_app", "UPDATE GRADE SET letter_grade = 'A' WHERE grade_id = -1;")
    denied("sigil_app", "DELETE FROM GRADE WHERE grade_id = -1;")
    denied("sigil_app", "INSERT INTO GRADE (grade_id, student_id, course_id, letter_grade, salt, leaf_hash, supersedes_grade_id, change_reason) "
           "SELECT grade_id, student_id, course_id, letter_grade, salt, leaf_hash, grade_id, 'x' FROM GRADE WHERE FALSE;")
    denied("sigil_app", "DELETE FROM AUDIT_LOG WHERE audit_id = -1;")
    denied("sigil_app", "UPDATE AUDIT_LOG SET action = 'check' WHERE audit_id = -1;")
    denied("sigil_app", "UPDATE DISCLOSURE_PROOF SET revoked_at = NULL WHERE proof_id = -1;")
    denied("sigil_app", "DROP TABLE GRADE;")
    denied("sigil_app", "DROP TABLE sessions;")
    denied("sigil_app", "ALTER TABLE sessions ADD COLUMN x INT;")
    denied("sigil_app", "GRANT SELECT ON sigil.GRADE TO 'student1'@'%';")

    # Developers: read for debugging, no secrets, no writes.
    allowed("dev_harsh", "SELECT COUNT(*) > 0 FROM APP_USER WHERE username = 'student1';", 1, "dev_harsh: SELECT username FROM APP_USER")
    denied("dev_harsh", "SELECT password_hash FROM APP_USER;")
    denied("dev_harsh", "SELECT salt FROM GRADE;")
    denied("dev_harsh", "SELECT share_token FROM DISCLOSURE_PROOF;")
    denied("dev_harsh", "INSERT INTO UNIVERSITY (name, public_key) VALUES ('x', 'y');")

    # Re-running the script keeps accounts and their passwords (no outage for the app), and
    # removes role-in-role grants added by hand.
    root("GRANT role_developer TO role_student;")
    root((ROOT / "sql/05_security/grants.sql").read_text(encoding="utf-8"))
    allowed("sigil_app", "SELECT 1;", 1, "sigil_app still logs in after re-running grants.sql")
    allowed("student1", "SELECT COUNT(*) >= 0 FROM my_grades;", 1, "student1 still has its role after re-running grants.sql")
    denied("student1", "SELECT first_name FROM STUDENT;")


    if failures:
        raise SystemExit("FAIL:\n" + "\n".join(failures))
    print("PASS: database security checks")


if __name__ == "__main__":
    main()
