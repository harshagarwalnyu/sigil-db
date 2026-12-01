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
from build_submission import DUMP_COLUMNS, FIXTURE_MARK, fixture_tables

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
        input=sql, text=True, capture_output=True, env=env,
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

    # Regression: ordinary databases and unexpected columns cannot reach export.
    fixture_columns = {name.upper(): set(fields.split()) for name, fields in DUMP_COLUMNS.items()}
    fixture_tables(FIXTURE_MARK, fixture_columns)
    for marker, extra in (("sigil-setup-v4", False), (FIXTURE_MARK, True)):
        if extra:
            fixture_columns["STUDENT"].add("private_note")
        try:
            fixture_tables(marker, fixture_columns)
        except ValueError:
            pass
        else:
            failures.append("Submission export accepted a missing fixture marker or unexpected column")

    def root(sql):
        r = run(args, "root", root_pw, sql)
        if r.returncode != 0:
            raise SystemExit(f"root query failed: {r.stderr.strip()}")
        return r.stdout.strip()

    print("Applying sql/05_security/grants.sql", flush=True)
    root((ROOT / "sql/05_security/grants.sql").read_text(encoding="utf-8"))

    accounts = ["sigil_app", "sigil_publisher", "sigil_sessions", "dev_harsh", "student1", "student2", "instructor1", "registrar1", "registrar2", "verifier1"]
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
                      f"FROM ENROLLMENT e JOIN COURSE c ON c.course_id = e.course_id JOIN STUDENT s ON s.student_id = e.student_id WHERE c.instructor_id = {inst}")),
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
    denied("sigil_app", "CALL publish_checkpoint(3, 'Fall 2025', REPEAT('f', 64), 'x');")
    allowed("sigil_publisher", "SELECT COUNT(root_hash) FROM (SELECT leaf_hash AS root_hash FROM GRADE "
            "JOIN COURSE_CONTEXT USING (course_id) WHERE university_id = 3 AND term = 'Fall 2025') AS leaves;",
            label="sigil_publisher: read grade leaves")
    publish = run(args, "sigil_publisher", pw["sigil_publisher"], "CALL publish_checkpoint(3, 'Fall 2025', REPEAT('f', 64), 'x');")
    if publish.returncode == 0 or "Root hash does not match" not in publish.stderr:
        failures.append(f"sigil_publisher should reach the root check: {publish.stderr.strip()}")
    else:
        print("ok   allowed  sigil_publisher: call publish_checkpoint and reach the root check")
    denied("sigil_publisher", "SELECT password_hash FROM APP_USER;")
    denied("sigil_publisher", "SELECT * FROM sessions;")
    denied("sigil_app", "SELECT * FROM sessions;")
    denied("sigil_app", "UPDATE sessions SET data = '{}' WHERE session_id = 'chk';")
    allowed("sigil_sessions", "INSERT INTO sessions VALUES ('chk', 1, '{}') ON DUPLICATE KEY UPDATE expires = VALUES(expires); "
            "SELECT COUNT(*) AS n FROM sessions WHERE session_id = 'chk'; "
            "UPDATE sessions SET expires = 2 WHERE session_id = 'chk'; DELETE FROM sessions WHERE session_id = 'chk';",
            1, label="sigil_sessions: session store read/insert/update/delete")
    denied("sigil_sessions", "SELECT password_hash FROM APP_USER;")
    denied("sigil_sessions", "ALTER TABLE sessions ADD COLUMN x INT;")
    denied("sigil_sessions", "CALL publish_checkpoint(3, 'Fall 2025', REPEAT('f', 64), 'x');")
    allowed("sigil_app", "INSERT INTO GRADE (grade_id, student_id, course_id, letter_grade, salt, leaf_hash) "
            "SELECT grade_id, student_id, course_id, letter_grade, salt, leaf_hash FROM GRADE WHERE FALSE;",
            label="sigil_app: INSERT a new grade (the six API columns)")
    allowed("sigil_app", "INSERT INTO GRADE_DRAFT (student_id, course_id, letter_grade, saved_at) "
            "SELECT student_id, course_id, 'A', NOW() FROM ENROLLMENT WHERE FALSE "
            "ON DUPLICATE KEY UPDATE letter_grade = VALUES(letter_grade), saved_at = NOW(); "
            "DELETE FROM GRADE_DRAFT WHERE student_id = -1;", label="sigil_app: save and clear drafts")
    allowed("sigil_app", "INSERT INTO STUDENT_PHONE (student_id, phone_number) SELECT student_id, phone_number FROM STUDENT_PHONE WHERE FALSE; "
            "DELETE FROM STUDENT_PHONE WHERE student_id = -1;", label="sigil_app: add and delete phone numbers")
    denied("sigil_app", "UPDATE STUDENT_PHONE SET phone_number = '0000000' WHERE student_id = -1;")
    denied("instructor1", "SELECT phone_number FROM my_phones;")
    allowed("sigil_app", "INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail) "
            "SELECT NULL, 'check', 'CHECK', NULL, NULL FROM DUAL WHERE FALSE;", label="sigil_app: append to AUDIT_LOG")
    allowed("sigil_app", "UPDATE APP_USER SET failed_logins = failed_logins, locked_until = NULL, last_login_at = NOW() WHERE user_id = -1;",
            label="sigil_app: update login counters")
    allowed("sigil_app", "START TRANSACTION; "
            "UPDATE APP_USER a LEFT JOIN LOGIN_ATTEMPT l ON l.username_key = UNHEX(REPEAT('ab', 32)) "
            "SET a.last_login_at = NOW(), a.failed_logins = 0, a.locked_until = NULL, "
            "l.failed_logins = 0, l.locked_until = NULL "
            "WHERE a.username = 'student1' AND (l.locked_until IS NULL OR l.locked_until <= NOW()); ROLLBACK;",
            label="sigil_app: clear both lockout counters on sign-in")
    allowed("sigil_app", "START TRANSACTION; INSERT INTO LOGIN_ATTEMPT (username_key, failed_logins, locked_until) VALUES (UNHEX(REPEAT('ab', 32)), 1, NULL) "
            "ON DUPLICATE KEY UPDATE failed_logins = failed_logins + 1; "
            "SELECT COUNT(*) FROM LOGIN_ATTEMPT WHERE username_key = UNHEX(REPEAT('ab', 32)); ROLLBACK;",
            1, label="sigil_app: shared lockout store")
    denied("sigil_app", "SELECT contact_email FROM VERIFIER;")
    allowed("sigil_app", "SELECT student_id, first_name, last_name, email, netid FROM STUDENT LIMIT 1;")
    denied("sigil_app", "SELECT date_of_birth FROM STUDENT;")
    denied("sigil_app", "SELECT student_number FROM STUDENT;")
    allowed("sigil_app", "DELETE FROM LOGIN_ATTEMPT WHERE reap_after <= NOW() AND locked_until IS NULL LIMIT 0;")
    denied("sigil_app", "INSERT INTO CHECKPOINT_RECOVERY (checkpoint_id, public_key, signature) VALUES (1, REPEAT('0', 64), REPEAT('0', 128));")
    allowed("sigil_publisher", "START TRANSACTION; INSERT INTO CHECKPOINT_RECOVERY (checkpoint_id, public_key, signature) "
            "VALUES (1, REPEAT('0', 64), REPEAT('0', 128)); ROLLBACK;")
    denied("sigil_publisher", "UPDATE CHECKPOINT_RECOVERY SET signature = REPEAT('1', 128) WHERE checkpoint_id = 1;")
    denied("sigil_publisher", "DELETE FROM CHECKPOINT_RECOVERY WHERE checkpoint_id = 1;")
    allowed("sigil_app", "UPDATE DISCLOSURE_PROOF SET status = 'revoked' WHERE proof_id = -1;", label="sigil_app: revoke a proof")
    allowed("sigil_app", "UPDATE NOTIFICATION SET read_at = NOW(), sent_at = NULL, channel = NULL WHERE notification_id = -1;",
            label="sigil_app: mark notifications")
    # ...and nothing that rewrites history, reads around the workflow, or changes the schema.
    denied("sigil_app", "UPDATE GRADE SET letter_grade = 'A' WHERE grade_id = -1;")
    denied("sigil_app", "DELETE FROM GRADE WHERE grade_id = -1;")
    denied("sigil_app", "INSERT INTO GRADE (grade_id, student_id, course_id, letter_grade, salt, leaf_hash, supersedes_grade_id, change_reason) "
           "SELECT grade_id, student_id, course_id, letter_grade, salt, leaf_hash, grade_id, 'x' FROM GRADE WHERE FALSE;")
    denied("sigil_app", "DELETE FROM AUDIT_LOG WHERE audit_id = -1;")
    denied("sigil_app", "UPDATE APP_USER SET password_hash = '' WHERE user_id = -1;")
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
