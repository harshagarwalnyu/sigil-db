# Registrar profiles and account status

The registrar **People** page has Students and Instructors tabs. Registrars can search their university's profiles, include archived profiles, edit active profiles, and open the linked account. Students have date of birth and NetID fields. Instructors have a department field. NetID edits use the same format as the existing account creation form.

Archiving requires a reason. A student must have a final grade for each active enrollment in an open course. An instructor must have no assignments to unarchived courses. The archive and any linked account deactivation commit together. Archived profiles remain in academic records and cannot receive new accounts, course assignments, or enrollments.

In **Accounts**, a registrar can deactivate a student or instructor account with a reason and reactivate an account whose profile is still active. Disabled sign-ins use the existing dummy bcrypt hash and the same failed sign-in response as a wrong password. Deactivation advances the account's session version, so old sessions stay invalid after reactivation.

Profile edits, archive, and account status changes use `SQL SECURITY DEFINER` routines. Each routine checks the registrar and university in MySQL and writes its audit entries in the same transaction. The application role can execute the new entry points. Its existing login counter privileges are unchanged. Account and course pickers show active profiles, and MySQL checks eligibility during account creation, course assignment, and enrollment.

## Files changed

| Area | Files |
| --- | --- |
| Client | `client/src/App.tsx`, `client/src/pages/RegistrarPeople.tsx`, `client/src/pages/RegistrarAccounts.tsx`, `client/src/components/ReasonDialog.tsx`, `client/src/styles.css` |
| API | `server/src/auth.ts`, `server/src/routes/public.ts`, `server/src/routes/registrar.ts`, `server/src/routes/registrarPeople.ts`, `server/src/routes/registrarAccounts.ts`, `server/src/routes/registrarCourses.ts` |
| Schema and seed | `build.sql`, `sql/01_create/1_khalid.sql`, `sql/01_create/2_mohammad.sql`, `sql/01_create/6_app_user.sql`, `sql/03_seed/1_khalid.sql` |
| Routines and grants | `sql/02_advanced/accounts.sql`, `sql/02_advanced/profiles.sql`, `sql/02_advanced/ui_workflows.sql`, `sql/05_security/grants.sql` |
| Migration and checks | `scripts/db-migrate.mjs`, `scripts/check-db-migration.mjs`, `scripts/check_security.py`, `server/test/api.test.ts` |
| Documentation | `docs/registrar-profiles.md` |

## Migration

Run `npm run db:migrate` with the existing schema account. Heroku already runs this command in its release phase with the JawsDB connection. The migration uses the same connection and environment settings as before.

The migration checks `information_schema` before adding `STUDENT.archived_at`, `INSTRUCTOR.archived_at`, `APP_USER.disabled_at`, and `APP_USER.session_version`. Existing rows start active with session version zero. Profile uniqueness for student email, NetID, and student number, and for instructor email, is enforced within each university. The migration checks for those indexes before replacing the old global indexes.

It reloads the routines and triggers from the same SQL as fresh setup, restores routine grants when the optional local SQL role exists, and refreshes installed account-backed views. The migration check used `.tmp/registrar-profiles-main`, an ignored fixture extracted from `git archive origin/main build.sql sql`. It checks that two migration runs preserve row counts and that the resulting columns, keys, unique indexes, routines, triggers, and tracked views match a fresh setup.

## Verification and scope

- `npm run typecheck` and `npm run build` passed.
- MySQL at `127.0.0.1:3404` was reset before running `npm test -- --pool=threads`. All 91 tests passed across four files, including six new registrar API tests. These cover archive rules, proofs and ledger history after archive, and login and session behavior.
- The MySQL 8.4 grant script, database security checks, and origin/main migration check passed.
- Creating profiles remains part of the existing Accounts workflow. This change covers the directory actions in the requested scope. A live Heroku release and manual browser testing were skipped.
