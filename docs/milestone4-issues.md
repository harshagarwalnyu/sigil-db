# Remaining Repository & Milestone 4/5 Issues (Outside PR #17)

Issues identified on `main` during the review of PR #17, tracked separately from `student-phone` so they can be addressed or referenced cleanly.

## 1. `scripts/build_submission.py` overwrites Milestone 4 docs with Milestone 3 output
- **Location:** `scripts/build_submission.py` (lines 53–94)
- **Issue:** Running `python scripts/build_submission.py` unconditionally overwrites `docs/final-erd.mmd` using a hardcoded 13-table Mermaid relationship list (dropping the Milestone 4 `PROOF_VIEW`, `NOTIFICATION`, and `APP_USER` edges added in commit `b310f58`) and overwrites `docs/final-schema.md` (stripping the `## Application and platform relations (Milestone 4)` section and the 4 `EXPLAIN`-derived index notes).
- **Suggested fix:** Update `scripts/build_submission.py` to match the 17-table Milestone 4 ERD/schema (or add a flag/skip overwriting `docs/` unless requested).

## 2. Stale Milestone 3 snapshots in `report-evidence/` and `docs/`
- **Locations:**
  - `report-evidence/test-results.txt`: still shows the `2026-11-09` Milestone 3 validation output (with `DEMO-ONLY-signature-*` and SQL-only test output) and does not include Milestone 4 `npm test` (Vitest API/DB suite) or `scripts/check_security.py` results.
  - `report-evidence/README.md` (lines 13, 23): still states `"For each of the 13 tables"` / `"describe all 13 tables"` even though `report-evidence/` covers 17 tables after PR #17.
  - `report-evidence/proof_view-data.txt`: captures 0 rows because `build_submission.py` runs against a fresh DB before any proof link is opened (worth capturing sample `PROOF_VIEW` rows after opening `/verify/demo-token-1` if included in the report).
  - `docs/implementation-notes.md` (lines 10–13, 55): still states `"making 13 stored relations in the final model"` and `"not an implemented web app"`.
- **Suggested fix:** Refresh `report-evidence/test-results.txt` (including `npm test` and `check_security.py`), update `report-evidence/README.md` for 17 tables, and note Milestone 3 scope clearly in `docs/implementation-notes.md`.

## 3. `README.md` Option 3 (non-Docker local MySQL) omits `log_bin_trust_function_creators=1`
- **Location:** `README.md` (lines 30–34 vs line 151)
- **Issue:** `is_proof_valid` and `merkle_root_of` are declared `NOT DETERMINISTIC READS SQL DATA`, so MySQL 8.4 (with binary logging enabled by default) fails with `ERROR 1418` unless `log_bin_trust_function_creators=1` is enabled. Both `compose.yaml` and GitHub Actions pass `--log-bin-trust-function-creators=1`, but `README.md` Option 3 ("Without Docker") runs `npm run db:setup` without mentioning it (it is only noted later in the Milestone 3 Windows/DataGrip section at line 151).
- **Suggested fix:** Add a one-line prerequisite to `README.md` Option 3 before `npm run db:setup`.

## 4. `sql/05_security/grants.sql` creates DB accounts for only 7 of the 10 seeded `APP_USER` logins
- **Location:** `sql/05_security/grants.sql` (lines 182–183) vs `sql/03_seed/5_app_user.sql`
- **Issue:** `APP_USER` seeds `student1`–`student4`, `instructor1`–`instructor3`, and `registrar1`–`registrar3`, whereas `grants.sql` only creates MySQL accounts for `student1`–`student2`, `instructor1`–`instructor2`, `registrar1`–`registrar2`, and `verifier1` (`student3`, `student4`, `instructor3`, and `registrar3` do not have matching MySQL accounts if tested directly at the DB level).
- **Suggested fix:** Add `'student3'@'%'`, `'student4'@'%'`, `'instructor3'@'%'`, and `'registrar3'@'%'` to `grants.sql` (and `SET DEFAULT ROLE ALL`).

## 5. Minor SQL / UI hygiene
- **`client/src/pages/InstructorGrades.tsx` (lines 60, 68):** `/drafts` and `/submit` interpolate `${courseId}` without `encodeURIComponent`, unlike line 33 (`/roster`).
- **`sql/04_queries/khalid.sql` (line 63):** Only demonstrates `SELECT` on `STUDENT_PHONE`; adding `INSERT` / `DELETE` examples (matching PR #17's endpoints) keeps `sql/04_queries/` aligned with the app.
- **`sql/02_advanced/ui_workflows.sql` (`submit_original_grade`):** Not called by `server/src/routes/instructor.ts` (which uses `submit_course_grades` or an explicit transaction as noted at `instructor.ts` line 152). Ensure the Milestone 4 report accurately states which stored routines the Express app invokes directly.

## 6. Milestone 4 / Milestone 5 demo reminder (operational)
- **Database-level security demo:** `app.json` uses Heroku JawsDB, which disallows `CREATE USER` / `CREATE ROLE` (as documented in `README.md` and `sql/05_security/grants.sql`). Ensure the Milestone 5 demo has a local or Docker MySQL 8.4 instance ready to demonstrate `sql/05_security/grants.sql` and `scripts/check_security.py`.
