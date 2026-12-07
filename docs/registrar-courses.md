# Registrar courses and rosters

The registrar **Courses** page lists courses in the registrar’s university. It includes search, a term filter, an archive filter, course creation and editing, and a roster for each course. The roster shows active and dropped enrollments and whether a draft or final grade exists. Registrars can find students by name, email, or ID, enroll or re-enroll them, and drop them with a reason.

Course and roster writes share the grade lock with draft saves, submission, correction, and publication. The SQL routines audit each course or roster change in its transaction. Dropping clears a draft within the same transaction and requires the exact enrollment timestamp shown in the confirmation. A prior enrollment, including a dropped row, prevents reassignment. After any final grade, course metadata is fixed and a changed deadline must be in the past.

Archiving requires a final grade for every active enrollment. It closes enrollment and original grading while keeping existing grades available for transcripts, proofs, publication, and correction. Instructor and student enrollment reads exclude dropped rows.

## Files changed

| Area | Files |
| --- | --- |
| Registrar API | `server/src/routes/registrarCourses.ts`, `server/src/routes/registrar.ts` |
| Instructor and student API | `server/src/routes/instructor.ts`, `server/src/routes/student.ts` |
| Web | `client/src/App.tsx`, `client/src/pages/RegistrarCourses.tsx`, `client/src/pages/InstructorHome.tsx`, `client/src/pages/InstructorGrades.tsx` |
| Tables and workflow SQL | `sql/00_reset_tables.sql`, `sql/01_create/1_khalid.sql`, `sql/01_create/4_ui_support.sql`, `sql/01_create/5_views.sql`, `sql/02_advanced/ui_workflows.sql` |
| Seed and example SQL | `sql/03_seed/2_mohammad.sql`, `sql/03_seed/4_ui_support.sql`, `sql/04_queries/khalid.sql`, `sql/04_queries/mohammad.sql`, `sql/04_queries/pratyush.sql` |
| Database privileges | `sql/05_security/grants.sql`, `scripts/check_security.py` |
| Setup and deployment | `scripts/db-schema.mjs`, `scripts/db-setup.mjs`, `scripts/db-migrate.mjs`, `package.json`, `Procfile`, `Dockerfile` |
| Tests | `server/test/api.test.ts`, `sql/tests/workflow_tests.sql`, `scripts/check-db-migration.mjs` |
| Documentation | `docs/registrar-courses.md` |

## Migration and deployment

1. Heroku runs `npm run db:migrate` during the release phase using `DATABASE_URL`, `JAWSDB_URL`, or the local `DB_*` variables. On an empty database the release step exits successfully and the existing postdeploy setup loads the current schema.
2. Run the migration with the schema owner. It acquires the app’s grade lock and probes trigger, routine, and view creation and removal with scratch objects. On a managed server, the provider must permit trigger creation under its binary logging policy. On installations with `role_app`, the migration owner also needs to inspect and grant its privileges. The migration reinstalls the runtime EXECUTE grants from `grants.sql` and removes the legacy direct write grants. Compose runs the migration before starting the application against an existing volume.
3. Schedule the upgrade during a maintenance window if SQL callers run independently of the app lock. MySQL commits each DDL statement. The migration stages procedures before cutover, replaces views with `CREATE OR REPLACE VIEW`, and swaps other objects one at a time. It attempts to restore the previous definition if replacement creation fails. If the process is interrupted between DROP and CREATE, rerun `npm run db:migrate` before reopening writes. The version row is written after the migration verifies the installed objects and applicable role grants.
4. The application and setup use UTC sessions. Course deadlines use UTC DATETIME at second precision, with the deadline second inclusive. Enrollment revisions use UTC DATETIME at microsecond precision. The migration interprets legacy course and enrollment times in the previous MySQL server default zone, or in the zone supplied by the optional `SIGIL_LEGACY_TIME_ZONE` override. It rejects ambiguous legacy times or unsupported conversions for operator resolution. The SQL deadline checks use a post-lock `SYSDATE()` clock and are intended for row-based binary logging.

For local verification, run `npm run db:check-migration -- .migtest-main`. The check uses two temporary schemas on the configured local server. It verifies the capability preflight against a restricted account, interrupts the upgrade after dropping the existing submission procedure, and verifies that retry restores both the procedure and its role grant. It also checks that the migration preserves rows, converts legacy deadlines once, and produces the same schema as a fresh setup.

## Verification and scope

- Typecheck and production build passed.
- MySQL on port 3401 was reset before the test run. All **82 tests** passed, including **7 new API tests**.
- The SQL grant checks and the two-run migration comparison passed.
- Student and instructor profile editing and archiving are out of scope. The current profile schema treats existing profiles as active. The course and roster flows check that each selected profile belongs to the registrar’s university.
- Verification used local MySQL. The Heroku release was not run against the live database.

## Review fixes

| Finding | Result |
| --- | --- |
| High — Failed release can remove live grading objects | Fixed. Added capability probes, staged and verified procedure definitions, adjacent swaps with restoration on creation error, atomic roster view replacement, and a version marker after verification. |
| High — Upgrades can lose grants and Compose can start on an outdated schema | Fixed. Retry reinstalls grants from the manifest, verifies the runtime role, and removes direct writes on the migrated tables. Compose migrates before starting the app. |
| High — Direct course and enrollment writes bypass tenant and ledger rules | Fixed. Registrar writes and audit entries use scoped definer transactions. The SQL role checks exercise real-row write denials, allowed routine calls, and cross-university rejection. |
| Medium — Direct original-grade and draft writes can bypass enrollment or archive checks | Fixed. The original-grade trigger rejects dropped and archived targets, and the runtime role writes grades and drafts through checked routines. Historical imports of sealed grades and subsequent corrections remain supported. |
| Medium — Direct writes can reverse the row lock order | Fixed. The checked course, enrollment, draft, and original-grade writers acquire the course lock first. Deadlock or lock timeout returns a retryable HTTP 503. |
| Medium — Instructor roster ownership can change between reads | Fixed. Course and roster data come from one instructor-scoped SQL statement. |
| Medium — Local DATETIME handling changes deadlines | Fixed. UTC storage, UTC setup and runtime sessions, legacy conversion, and the post-lock database clock cover explicit offsets, future dates, and lock waits. |
| Medium — A stale drop confirmation can remove a later enrollment | Fixed. The routine compares the confirmed microsecond timestamp under lock and the UI reloads the roster on conflict. The confirmation receives keyboard focus and explains draft cleanup. |
| Fixture note — The invalid-hash test could select a dropped enrollment | Fixed. The fixture now selects active enrollments only. |
| Inventory note — Privileged SQL could rewrite an existing non-null drop timestamp | The runtime role’s direct enrollment UPDATE grant was removed. Schema-owner timestamp updates remain available for legacy UTC conversion. |

Verification on MySQL 8.4 at port 3405 passed typecheck, production build, a schema reset and **87 tests**, the SQL security check, and the migration check against `.migtest-main`.
