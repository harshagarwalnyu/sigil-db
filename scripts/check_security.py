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


def run(container, user, password, sql):
    env = dict(os.environ, MYSQL_PWD=password)
    return subprocess.run(
        ["docker", "exec", "-i", "-e", "MYSQL_PWD", container, "mysql", "--batch", "--raw",
         "--skip-column-names", f"--user={user}", "sigil"],
        input=sql, text=True, capture_output=True, env=env,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--container", required=True)
    args = parser.parse_args()
    root_pw = os.environ["MYSQL_PWD"]
    failures = []

    def root(sql):
        r = run(args.container, "root", root_pw, sql)
        if r.returncode != 0:
            raise SystemExit(f"root query failed: {r.stderr.strip()}")
        return r.stdout.strip()

    print("Applying sql/05_security/grants.sql", flush=True)
    root((ROOT / "sql/05_security/grants.sql").read_text(encoding="utf-8"))

    accounts = ["sigil_app", "dev_harsh", "student1", "student2", "instructor1", "registrar1", "registrar2", "verifier1"]
    pw = {a: secrets.token_hex(16) for a in accounts}
    root("".join(f"ALTER USER '{a}'@'%' IDENTIFIED BY '{pw[a]}' ACCOUNT UNLOCK;\n" for a in accounts))

    def allowed(user, sql, expect=None, label=None):
        r = run(args.container, user, pw[user], sql)
        name = label or f"{user}: {sql}"
        if r.returncode != 0:
            failures.append(f"{name} should work, got {r.stderr.strip()}")
        elif expect is not None and r.stdout.strip() != str(expect):
            failures.append(f"{name} returned {r.stdout.strip()!r}, expected {expect!r}")
        else:
            print(f"ok   allowed  {name}")

    def denied(user, sql):
        r = run(args.container, user, pw[user], sql)
        if r.returncode != 0 and r.stderr.strip().startswith(DENIED):
            print(f"ok   denied   {user}: {sql}")
        else:
            failures.append(f"{user}: {sql} should be denied, got rc={r.returncode} {r.stderr.strip() or r.stdout.strip()}")

    current = "NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)"
    # Students: only their own current grades, through the view.
    for user, sid in (("student1", 1), ("student2", 2)):
        allowed(user, "SELECT COUNT(*) FROM my_grades;", root(f"SELECT COUNT(*) FROM GRADE g WHERE g.student_id = {sid} AND {current};"))
    denied("student1", "SELECT * FROM GRADE;")
    denied("student1", "SELECT * FROM APP_USER;")
    denied("student1", "SELECT * FROM university_ledger;")
    denied("student1", "UPDATE GRADE SET letter_grade = 'A' WHERE grade_id = 1;")

    # Instructors: their own roster only.
    allowed("instructor1", "SELECT COUNT(*) FROM my_roster;",
            root("SELECT COUNT(*) FROM ENROLLMENT e JOIN COURSE c ON c.course_id = e.course_id JOIN APP_USER a ON a.instructor_id = c.instructor_id WHERE a.username = 'instructor1';"))
    denied("instructor1", "SELECT * FROM my_grades;")
    denied("instructor1", "SELECT * FROM STUDENT;")

    # Registrars: the ledger of their own university only.
    for user in ("registrar1", "registrar2"):
        allowed(user, "SELECT COUNT(*) FROM university_ledger;",
                root(f"SELECT COUNT(*) FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id = g.course_id JOIN APP_USER a ON a.university_id = c.university_id WHERE a.username = '{user}';"))
    denied("registrar1", "DELETE FROM GRADE WHERE grade_id = 1;")

    # Verifiers: public checkpoints only.
    allowed("verifier1", "SELECT COUNT(*) FROM public_checkpoints;", root("SELECT COUNT(*) FROM MERKLE_CHECKPOINT;"))
    denied("verifier1", "SELECT * FROM my_grades;")

    # App server: reads all, writes only where the API needs to; history is append-only.
    allowed("sigil_app", "SELECT COUNT(*) > 0 FROM GRADE;", 1)
    allowed("sigil_app", "UPDATE APP_USER SET failed_logins = failed_logins WHERE user_id = -1;")
    denied("sigil_app", "UPDATE GRADE SET letter_grade = 'A' WHERE grade_id = -1;")
    denied("sigil_app", "DELETE FROM GRADE WHERE grade_id = -1;")
    denied("sigil_app", "DELETE FROM AUDIT_LOG WHERE audit_id = -1;")
    denied("sigil_app", "UPDATE APP_USER SET password_hash = '' WHERE user_id = -1;")
    denied("sigil_app", "DROP TABLE GRADE;")
    denied("sigil_app", "GRANT SELECT ON sigil.GRADE TO 'student1'@'%';")

    # Developers: read for debugging, no secrets, no writes.
    allowed("dev_harsh", "SELECT COUNT(*) > 0 FROM APP_USER WHERE username = 'student1';", 1, "dev_harsh: SELECT username FROM APP_USER")
    denied("dev_harsh", "SELECT password_hash FROM APP_USER;")
    denied("dev_harsh", "SELECT salt FROM GRADE;")
    denied("dev_harsh", "SELECT share_token FROM DISCLOSURE_PROOF;")
    denied("dev_harsh", "INSERT INTO UNIVERSITY (name, public_key) VALUES ('x', 'y');")

    if failures:
        raise SystemExit("FAIL:\n" + "\n".join(failures))
    print("PASS: database security checks")


if __name__ == "__main__":
    main()
