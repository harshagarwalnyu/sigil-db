# Registrar accounts

Registrars can open **Accounts** to search and manage student and instructor accounts at their university. The page can link an existing profile or create a profile and account in one transaction. New student profiles require a date of birth and can include a NetID for CSV grading. The database allocates instructor and account IDs and serializes student ID allocation through commit.

The API provides `GET /api/registrar/accounts`, `GET /api/registrar/accounts/profiles`, `POST /api/registrar/accounts`, and the `POST /api/registrar/accounts/:userId/password` and `/unlock` actions. It uses the existing role and CSRF guards. A foreign account or profile ID gets the same 404 as a missing ID. Conflicts return a neutral 409. The existing global unique keys still apply to usernames and profile email addresses.

Account passwords are set by the registrar, validated at 12–72 UTF-8 bytes, and stored using bcrypt cost 10. A reset also clears the lockout counters. The existing password-hash fingerprint check ends older sessions on their next protected request. Account and profile changes use the same transaction as their audit entries. These entries record IDs and role information only. They store the university ID in the existing audit detail field.

## Files changed

- `client/src/App.tsx` and `client/src/pages/RegistrarAccounts.tsx` add the registrar-only navigation, searchable table, and account forms.
- `server/src/routes/registrar.ts` and `server/src/routes/registrarAccounts.ts` provide the scoped account API.
- `sql/02_advanced/accounts.sql` provides the account and profile procedures. `sql/05_security/grants.sql` and `scripts/check_security.py` set and verify the service account's privileges.
- `server/test/api.test.ts` covers the registrar account API, CSV templates for new students, and sign-ins that overlap a password reset.

## Initial verification

- `npm run typecheck` passed.
- `npm run build -- --configLoader native` passed. The Windows sandbox blocked the default config loader from writing in `node_modules/.vite-temp`.
- All 75 tests passed across four files, including the nine registrar account tests. The run used `npm test -- --pool=threads --configLoader native` after `npm run db:setup -- --reset`. Both commands used MySQL at `127.0.0.1:3401` as root with an empty password. An earlier run encountered a seeded-notification race with another local process. A fresh reset and rerun passed.
- `scripts/check_security.py` passed against MySQL at `127.0.0.1:3401`.

## Deferred work

- Course create and edit depend on the spec's active-instructor and course archive state. They also need transactional checks that preserve instructor assignments once students enroll and protect course metadata and deadlines once final grades exist.
- Enrollment and drop need `ENROLLMENT.dropped_at` and the profile/course archive fields. The existing insert trigger checks university membership. Re-enrollment needs a matching trigger guard, and drop needs to clear drafts and refuse when there is a final grade. Roster, transcript, draft, and original-grade paths must use the active-enrollment condition. Course and roster writes must share the grade workflow's locking order.
- Activation, deactivation, profile editing and archiving, per-university profile uniqueness, and a tenant-indexed audit feed remain outside the requested account workflows.

## Review fixes

- **Direct database writes.** The service role uses six definer procedures for account creation, profile creation, password reset, and unlock. The procedures verify the registrar and university scope, reject registrar targets, check the bcrypt format on writes that accept a hash, and audit changes in the same transaction. The API preserves the existing 403, 404, and 409 responses. The privilege checks exercise allowed calls and reject direct writes and out-of-scope calls against real rows.
- **In-flight sign-in.** Both counter updates require an exact match for the hash read before bcrypt. A stale attempt returns 401 without a success audit or a session. Integration tests change the stored hash after the login reads it and verify both correct and incorrect password attempts.
- **Username and email availability.** Global username uniqueness is an accepted risk because sign-in uses a global username. Existing profile email keys remain global within each profile table. Username and email conflicts return the same generic 409. The difference between a successful creation and a 409 still reveals whether the chosen username or email is already in use, including across universities.
- **Student NetID.** New students can have a unique NetID in the seeded format of two lowercase letters followed by four digits. An integration test enrolls a new student in a course and verifies their NetID in the instructor's CSV template.
- **Password truncation.** Both Accounts password inputs accept the full pasted value. The forms validate 12–72 UTF-8 bytes, show a validation error before sending an invalid value, and clear the field when a valid submission starts.

The database procedures derive the university from the supplied registrar ID. The shared service credential can still supply another registrar's ID if compromised. That credential also retains the counter updates and audit inserts used by sign-in.

For an existing database, load `sql/02_advanced/accounts.sql` into the Sigil schema before reapplying `sql/05_security/grants.sql`. The fresh database build loads the procedures automatically.

**Verification.** Type checking and the production build passed. The build used `--configLoader native` because the Windows sandbox blocked Vite's temporary config file. After resetting MySQL at `127.0.0.1:3404`, all **78 tests across four files** passed with `npm test -- --pool=threads --configLoader native`. The grants script and database security checks passed on the same instance.
