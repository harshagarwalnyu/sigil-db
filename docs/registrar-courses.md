# Registrar courses and rosters

The registrar **Courses** page lists courses in the registrar’s university. It includes search, a term filter, an archive filter, course creation and editing, and a roster for each course. The roster shows active and dropped enrollments and whether a draft or final grade exists. Registrars can find students by name, email, or ID, enroll or re-enroll them, and drop them with a reason.

Course and roster writes share the grade lock with saves, submission, correction, and publication. The API audits each change in its transaction. Dropping clears a draft within the same transaction. A prior enrollment, including a dropped row, prevents reassignment. After any final grade, course metadata is fixed and a changed deadline must be in the past. The form displays deadlines in UTC and MySQL compares them using its own clock.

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
2. For an existing database, the migration checks for each column before adding it. It recreates the affected triggers, procedures, and `my_roster` from the same definitions used by fresh setup. Run the migration with the schema owner. On local installations using the optional SQL roles, apply `sql/05_security/grants.sql` as the database administrator after the upgrade to install the new column grants.
3. If the release fails during DDL, correct the reported database error and rerun the release migration. If the database uses the optional SQL roles, reapply `grants.sql` after recovery to restore the configured routine and view permissions.

For local verification, pass a directory containing the previous `build.sql` and its `sql/` tree to `npm run db:check-migration -- .migtest`. The check uses two temporary schemas on the configured local server. It loads the previous schema with its seed data, migrates it twice, checks that existing row counts are preserved, and compares columns, keys, trigger and routine names and definitions, and the two course-related views against fresh setup. It also runs the migration on an empty database and after fresh setup. The verification fixture came from the checked-out SQL copied before edits, without using Git.

## Verification and scope

- Typecheck and production build passed.
- MySQL on port 3401 was reset before the test run. All **82 tests** passed, including **7 new API tests**.
- The SQL grant checks and the two-run migration comparison passed.
- Student and instructor profile editing and archiving are out of scope. The current profile schema treats existing profiles as active. The course and roster flows check that each selected profile belongs to the registrar’s university.
- Verification used local MySQL. The Heroku release was not run against the live database.
