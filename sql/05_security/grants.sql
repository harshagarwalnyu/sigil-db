-- Database-level security for Sigil (Milestone 4, part 3).
-- Run as an administrator AFTER build.sql:   mysql -u root -p < sql/05_security/grants.sql
-- JawsDB (our Heroku database) does not allow CREATE USER / CREATE ROLE, so this script is
-- run on a self-managed MySQL 8.4 (local or Docker); CI runs it and tests it on every push.
--
-- Two groups of database accounts:
--   * Developers and services: the DBA, the developers, and the app server's own account.
--   * End users: one MySQL account per person (named like their Sigil username), each with a
--     role that can read only its own views. Students, instructors, registrars and verifiers
--     therefore see different data, and none of them can read the base tables.
--
-- No passwords are stored here. Every account is created LOCKED with no password; the DBA
-- sets a password and unlocks it, for example:
--   ALTER USER 'sigil_app'@'%' IDENTIFIED BY '<secret from the password manager>' ACCOUNT UNLOCK;

USE sigil;

-- Re-runnable: accounts and their passwords are kept (CREATE ... IF NOT EXISTS); the roles'
-- privileges are cleared and granted again below, so the result is always exactly this file.

-- ---------------------------------------------------------------------------------------
-- 1. Views for end users. Each view keeps only the rows of the person who is logged in:
--    USER() is the MySQL login (e.g. 'student1@localhost'), matched to APP_USER.username.
--    The views run with their creator's rights (SQL SECURITY DEFINER), so end users need
--    SELECT on the view only, never on the tables behind it. Secret columns (salt,
--    password_hash, share_token) are never in a view.
-- ---------------------------------------------------------------------------------------

-- Student: my current grades (a replaced grade is hidden; its correction is shown).
CREATE OR REPLACE SQL SECURITY DEFINER VIEW my_grades AS
SELECT c.course_code, c.title, c.term, c.credit_hours, g.letter_grade,
       g.change_reason, g.recorded_at, (g.checkpoint_id IS NOT NULL) AS sealed
FROM GRADE g
JOIN COURSE c ON c.course_id = g.course_id
JOIN APP_USER a ON a.student_id = g.student_id
WHERE a.role = 'student' AND a.username = SUBSTRING_INDEX(USER(), '@', 1)
  AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id);

-- Student: my proof links (who can see my grades, and until when).
CREATE OR REPLACE SQL SECURITY DEFINER VIEW my_proofs AS
SELECT p.proof_id, v.organization_name, p.status, p.created_at, p.expires_at, p.revoked_at
FROM DISCLOSURE_PROOF p
JOIN VERIFIER v ON v.verifier_id = p.verifier_id
JOIN APP_USER a ON a.student_id = p.student_id
WHERE a.role = 'student' AND a.username = SUBSTRING_INDEX(USER(), '@', 1);

-- Student: my contact phone numbers.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW my_phones AS
SELECT p.phone_number
FROM STUDENT_PHONE p
JOIN APP_USER a ON a.student_id = p.student_id
WHERE a.role = 'student' AND a.username = SUBSTRING_INDEX(USER(), '@', 1);

-- Instructor: the roster of the courses I teach, with each student's current grade.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW my_roster AS
SELECT c.course_code, c.term, c.section, s.netid, s.first_name, s.last_name,
       (SELECT g.letter_grade FROM GRADE g
         WHERE g.student_id = e.student_id AND g.course_id = e.course_id
           AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id = g.grade_id)) AS letter_grade
FROM ENROLLMENT e
JOIN COURSE c ON c.course_id = e.course_id
JOIN STUDENT s ON s.student_id = e.student_id
JOIN APP_USER a ON a.instructor_id = c.instructor_id
WHERE a.role = 'instructor' AND a.username = SUBSTRING_INDEX(USER(), '@', 1);

-- Instructor: the correction requests I sent.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW my_correction_requests AS
SELECT r.request_id, c.course_code, c.term, s.netid, g.letter_grade AS current_letter,
       r.proposed_letter_grade, r.change_reason, r.status, r.requested_at, r.reviewed_at
FROM CORRECTION_REQUEST r
JOIN GRADE g ON g.grade_id = r.grade_id
JOIN COURSE c ON c.course_id = g.course_id
JOIN STUDENT s ON s.student_id = g.student_id
JOIN APP_USER a ON a.instructor_id = r.instructor_id
WHERE a.role = 'instructor' AND a.username = SUBSTRING_INDEX(USER(), '@', 1);

-- Registrar: every grade version at my university (the full ledger, without salts).
CREATE OR REPLACE SQL SECURITY DEFINER VIEW university_ledger AS
SELECT g.grade_id, s.netid, s.first_name, s.last_name, c.course_code, c.term, g.letter_grade,
       g.supersedes_grade_id, g.change_reason, g.recorded_at, g.checkpoint_id, g.leaf_hash
FROM GRADE g
JOIN STUDENT s ON s.student_id = g.student_id
JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
JOIN APP_USER a ON a.university_id = c.university_id
WHERE a.role = 'registrar' AND a.username = SUBSTRING_INDEX(USER(), '@', 1);

-- Registrar: correction requests waiting for a decision at my university.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW university_pending_corrections AS
SELECT r.request_id, c.course_code, c.term, s.netid, g.letter_grade AS current_letter,
       r.proposed_letter_grade, r.change_reason, r.requested_at
FROM CORRECTION_REQUEST r
JOIN GRADE g ON g.grade_id = r.grade_id
JOIN COURSE_CONTEXT c ON c.course_id = g.course_id
JOIN STUDENT s ON s.student_id = g.student_id
JOIN APP_USER a ON a.university_id = c.university_id
WHERE r.status = 'pending' AND a.role = 'registrar' AND a.username = SUBSTRING_INDEX(USER(), '@', 1);

-- Verifier (employer) and everyone: the public, signed checkpoints. No student data.
CREATE OR REPLACE SQL SECURITY DEFINER VIEW public_checkpoints AS
SELECT u.name AS university, m.term, m.version_no, m.root_hash, m.leaf_count, m.signature, m.published_at
FROM MERKLE_CHECKPOINT m
JOIN UNIVERSITY u ON u.university_id = m.university_id;

-- ---------------------------------------------------------------------------------------
-- 2. Roles (groups of privileges).
-- ---------------------------------------------------------------------------------------
CREATE ROLE IF NOT EXISTS role_dba, role_app, role_publisher, role_sessions, role_developer,
  role_student, role_instructor, role_registrar, role_verifier;
REVOKE ALL PRIVILEGES, GRANT OPTION FROM role_dba, role_app, role_publisher, role_sessions, role_developer,
  role_student, role_instructor, role_registrar, role_verifier;
-- Also remove any role-in-role membership added by hand (e.g. GRANT role_developer TO
-- role_student), so a student can never inherit base-table access.
REVOKE IF EXISTS role_dba, role_app, role_publisher, role_sessions, role_developer, role_student, role_instructor, role_registrar, role_verifier
  FROM role_dba, role_app, role_publisher, role_sessions, role_developer, role_student, role_instructor, role_registrar, role_verifier;

-- DBA: owns the schema (build.sql, migrations, these grants).
GRANT ALL PRIVILEGES ON sigil.* TO role_dba WITH GRANT OPTION;

-- App server: only what the Express API needs. It can only
-- INSERT grades, never UPDATE or DELETE them, and only the columns the API writes.
-- Corrections (supersedes_grade_id) go through review_correction, which checks the rules.
-- No DDL (ALTER/DROP) on the ledger and no GRANT.
GRANT SELECT (user_id, username, password_hash, role, student_id, instructor_id, university_id,
  failed_logins, locked_until) ON sigil.APP_USER TO role_app;
GRANT SELECT ON sigil.CORRECTION_REQUEST TO role_app;
GRANT SELECT ON sigil.COURSE TO role_app;
GRANT SELECT ON sigil.COURSE_CONTEXT TO role_app;
GRANT SELECT ON sigil.DISCLOSED_GRADE TO role_app;
GRANT SELECT ON sigil.DISCLOSURE_PROOF TO role_app;
GRANT SELECT ON sigil.ENROLLMENT TO role_app;
GRANT SELECT ON sigil.GRADE TO role_app;
GRANT SELECT ON sigil.GRADE_DRAFT TO role_app;
GRANT SELECT ON sigil.INSTRUCTOR TO role_app;
GRANT SELECT ON sigil.MERKLE_CHECKPOINT TO role_app;
GRANT SELECT ON sigil.NOTIFICATION TO role_app;
GRANT SELECT ON sigil.PROOF_VIEW TO role_app;
GRANT SELECT (student_id, first_name, last_name, email, netid) ON sigil.STUDENT TO role_app;
GRANT SELECT ON sigil.STUDENT_PHONE TO role_app;
GRANT SELECT ON sigil.UNIVERSITY TO role_app;
GRANT SELECT (verifier_id, organization_name, owner_student_id, directory_visible) ON sigil.VERIFIER TO role_app;
GRANT SELECT ON sigil.LOGIN_ATTEMPT TO role_app;
GRANT SELECT ON sigil.CHECKPOINT_RECOVERY TO role_app;
-- EXECUTE only on the routines the API calls, not schema-wide: test helpers and internal
-- routines such as merkle_root_of stay out of reach of the web account.
GRANT EXECUTE ON PROCEDURE sigil.submit_course_grades TO role_app;
GRANT EXECUTE ON PROCEDURE sigil.review_correction TO role_app;
GRANT EXECUTE ON PROCEDURE sigil.publish_checkpoint TO role_publisher;
GRANT SELECT (leaf_hash, grade_id, course_id, checkpoint_id, leaf_index) ON sigil.GRADE TO role_publisher;
GRANT SELECT (course_id, university_id, term) ON sigil.COURSE_CONTEXT TO role_publisher;
GRANT SELECT (checkpoint_id, university_id, term, version_no, root_hash, leaf_count, signature, signing_public_key)
  ON sigil.MERKLE_CHECKPOINT TO role_publisher;
GRANT SELECT (university_id, public_key, signing_public_key) ON sigil.UNIVERSITY TO role_publisher;
GRANT SELECT ON sigil.CHECKPOINT_RECOVERY TO role_publisher;
GRANT INSERT (checkpoint_id, public_key, signature) ON sigil.CHECKPOINT_RECOVERY TO role_publisher;
GRANT EXECUTE ON PROCEDURE sigil.expire_proofs TO role_app;
GRANT EXECUTE ON FUNCTION sigil.is_proof_valid TO role_app;
GRANT LOCK TABLES ON sigil.* TO role_app;                     -- needed for SELECT ... FOR UPDATE
GRANT INSERT (grade_id, student_id, course_id, letter_grade, salt, leaf_hash) ON sigil.GRADE TO role_app;
GRANT INSERT (proof_id, grade_id) ON sigil.DISCLOSED_GRADE TO role_app;
GRANT INSERT (proof_id, student_id, verifier_id, status, created_at, expires_at, share_token)
  ON sigil.DISCLOSURE_PROOF TO role_app;
GRANT INSERT (verifier_id, organization_name, contact_email, owner_student_id) ON sigil.VERIFIER TO role_app;
GRANT INSERT (grade_id, instructor_id, proposed_letter_grade, change_reason, evidence_uri, status, requested_at)
  ON sigil.CORRECTION_REQUEST TO role_app;
GRANT INSERT (actor_user_id, action, entity, entity_id, detail) ON sigil.AUDIT_LOG TO role_app;  -- append only
GRANT INSERT (proof_id, outcome) ON sigil.PROOF_VIEW TO role_app;                                -- append only
GRANT INSERT, DELETE, UPDATE (letter_grade, saved_at) ON sigil.GRADE_DRAFT TO role_app;
GRANT INSERT, DELETE ON sigil.STUDENT_PHONE TO role_app;      -- students add/delete their own numbers
GRANT UPDATE (last_login_at, failed_logins, locked_until) ON sigil.APP_USER TO role_app;
GRANT UPDATE (status) ON sigil.DISCLOSURE_PROOF TO role_app;  -- a trigger sets revoked_at
GRANT UPDATE (read_at, sent_at, channel) ON sigil.NOTIFICATION TO role_app;
GRANT INSERT, UPDATE, DELETE ON sigil.LOGIN_ATTEMPT TO role_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sigil.sessions TO role_sessions;

-- Developers: read access for debugging, but not to secrets. Column-level grants leave out
-- APP_USER.password_hash, GRADE.salt and DISCLOSURE_PROOF.share_token. No writes.
GRANT SELECT ON sigil.UNIVERSITY TO role_developer;
GRANT SELECT ON sigil.INSTRUCTOR TO role_developer;
GRANT SELECT ON sigil.STUDENT TO role_developer;
GRANT SELECT ON sigil.COURSE TO role_developer;
GRANT SELECT ON sigil.COURSE_CONTEXT TO role_developer;
GRANT SELECT ON sigil.ENROLLMENT TO role_developer;
GRANT SELECT ON sigil.GRADE_DRAFT TO role_developer;
GRANT SELECT ON sigil.CORRECTION_REQUEST TO role_developer;
GRANT SELECT ON sigil.MERKLE_CHECKPOINT TO role_developer;
GRANT SELECT ON sigil.VERIFIER TO role_developer;
GRANT SELECT ON sigil.DISCLOSED_GRADE TO role_developer;
GRANT SELECT ON sigil.AUDIT_LOG TO role_developer;
GRANT SELECT ON sigil.PROOF_VIEW TO role_developer;
GRANT SELECT ON sigil.NOTIFICATION TO role_developer;
-- STUDENT_PHONE is left out on purpose: personal contact data developers don't need.
GRANT SELECT (grade_id, student_id, course_id, checkpoint_id, supersedes_grade_id, letter_grade,
              leaf_hash, leaf_index, change_reason, recorded_at) ON sigil.GRADE TO role_developer;
GRANT SELECT (user_id, username, role, student_id, instructor_id, university_id, created_at,
              last_login_at, failed_logins, locked_until) ON sigil.APP_USER TO role_developer;
GRANT SELECT (proof_id, student_id, verifier_id, status, created_at, expires_at, revoked_at)
  ON sigil.DISCLOSURE_PROOF TO role_developer;

-- End users: SELECT on their own views only.
GRANT SELECT ON sigil.my_grades TO role_student;
GRANT SELECT ON sigil.my_proofs TO role_student;
GRANT SELECT ON sigil.my_phones TO role_student;
GRANT SELECT ON sigil.public_checkpoints TO role_student;
GRANT SELECT ON sigil.my_roster TO role_instructor;
GRANT SELECT ON sigil.my_correction_requests TO role_instructor;
GRANT SELECT ON sigil.public_checkpoints TO role_instructor;
GRANT SELECT ON sigil.university_ledger TO role_registrar;
GRANT SELECT ON sigil.university_pending_corrections TO role_registrar;
GRANT SELECT ON sigil.public_checkpoints TO role_registrar;
GRANT SELECT ON sigil.public_checkpoints TO role_verifier;

-- Grade history is append-only. Even if someone later adds a broad grant by mistake, these
-- REVOKEs (re-run with this script) take back any UPDATE/DELETE on the history tables.
REVOKE IF EXISTS UPDATE, DELETE ON sigil.GRADE FROM role_app, role_developer;
REVOKE IF EXISTS UPDATE, DELETE ON sigil.AUDIT_LOG FROM role_app, role_developer;
REVOKE IF EXISTS UPDATE, DELETE ON sigil.MERKLE_CHECKPOINT FROM role_app, role_developer;
REVOKE IF EXISTS UPDATE, DELETE ON sigil.PROOF_VIEW FROM role_app, role_developer;

-- ---------------------------------------------------------------------------------------
-- 3. Accounts. Created locked with no password (see the top of the file).
-- ---------------------------------------------------------------------------------------
CREATE USER IF NOT EXISTS 'sigil_admin'@'localhost' ACCOUNT LOCK;   -- DBA: local connections only
CREATE USER IF NOT EXISTS 'sigil_app'@'%' ACCOUNT LOCK;             -- the Express server
CREATE USER IF NOT EXISTS 'sigil_publisher'@'%', 'sigil_sessions'@'%' ACCOUNT LOCK;
CREATE USER IF NOT EXISTS 'dev_harsh'@'%', 'dev_khalid'@'%', 'dev_mohammad'@'%', 'dev_pratyush'@'%' ACCOUNT LOCK;
CREATE USER IF NOT EXISTS 'student1'@'%', 'student2'@'%', 'student3'@'%', 'student4'@'%',
  'instructor1'@'%', 'instructor2'@'%', 'instructor3'@'%',
  'registrar1'@'%', 'registrar2'@'%', 'registrar3'@'%', 'verifier1'@'%' ACCOUNT LOCK;

GRANT role_dba TO 'sigil_admin'@'localhost';
GRANT role_app TO 'sigil_app'@'%';
GRANT role_publisher TO 'sigil_publisher'@'%';
GRANT role_sessions TO 'sigil_sessions'@'%';
GRANT role_developer TO 'dev_harsh'@'%', 'dev_khalid'@'%', 'dev_mohammad'@'%', 'dev_pratyush'@'%';
GRANT role_student TO 'student1'@'%', 'student2'@'%', 'student3'@'%', 'student4'@'%';
GRANT role_instructor TO 'instructor1'@'%', 'instructor2'@'%', 'instructor3'@'%';
GRANT role_registrar TO 'registrar1'@'%', 'registrar2'@'%', 'registrar3'@'%';
GRANT role_verifier TO 'verifier1'@'%';

-- Turn each account's role on automatically when it logs in.
SET DEFAULT ROLE ALL TO 'sigil_admin'@'localhost', 'sigil_app'@'%', 'sigil_publisher'@'%', 'sigil_sessions'@'%',
  'dev_harsh'@'%', 'dev_khalid'@'%', 'dev_mohammad'@'%', 'dev_pratyush'@'%',
  'student1'@'%', 'student2'@'%', 'student3'@'%', 'student4'@'%',
  'instructor1'@'%', 'instructor2'@'%', 'instructor3'@'%',
  'registrar1'@'%', 'registrar2'@'%', 'registrar3'@'%', 'verifier1'@'%';

-- Review what each role can do.
SHOW GRANTS FOR role_app;
SHOW GRANTS FOR role_student;
