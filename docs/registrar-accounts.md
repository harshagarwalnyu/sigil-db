# Registrar accounts

Registrars can open **Accounts** to search and manage student and instructor accounts at their university. The page can link an existing profile or create a profile and account in one transaction. New student profiles also require a date of birth because the existing schema and the spec require it. The database allocates instructor and account IDs. Student profiles use `nextIds` with the ID allocation lock held through commit.

The API provides `GET /api/registrar/accounts`, `GET /api/registrar/accounts/profiles`, `POST /api/registrar/accounts`, and the `POST /api/registrar/accounts/:userId/password` and `/unlock` actions. It uses the existing role and CSRF guards. A foreign account or profile ID gets the same 404 as a missing ID. Conflicts return a neutral 409. The existing global unique keys still apply to usernames and profile email addresses.

Account passwords are set by the registrar, validated at 12–72 UTF-8 bytes, and stored using bcrypt cost 10. A reset also clears the lockout counters. The existing password-hash fingerprint check ends older sessions on their next protected request. Account and profile changes use the same transaction as their audit entries. These entries record IDs and role information only. They store the university ID in the existing audit detail field.

## Files changed

- `client/src/App.tsx` and `client/src/pages/RegistrarAccounts.tsx` add the registrar-only navigation, searchable table, and account forms.
- `server/src/db.ts`, `server/src/routes/registrar.ts`, and `server/src/routes/registrarAccounts.ts` add ID allocation support, transactional auditing, and the scoped account API.
- `sql/05_security/grants.sql` and `scripts/check_security.py` add and verify the column-level privileges needed by the service account.
- `server/test/api.test.ts` adds nine registrar account tests.
- `accounts-notes.md` records the scope and results.

## Verification

- `npm run typecheck` passed.
- `npm run build -- --configLoader native` passed. The Windows sandbox blocked the default config loader from writing in `node_modules/.vite-temp`.
- All 75 tests passed across four files, including the nine registrar account tests. The run used `npm test -- --pool=threads --configLoader native` after `npm run db:setup -- --reset`. Both commands used MySQL at `127.0.0.1:3401` as root with an empty password. An earlier run encountered a seeded-notification race with another local process. A fresh reset and rerun passed.
- `scripts/check_security.py` passed against MySQL at `127.0.0.1:3401`.

## Deferred work

- Course create and edit depend on the spec's active-instructor and course archive state. They also need transactional checks that preserve instructor assignments once students enroll and protect course metadata and deadlines once final grades exist.
- Enrollment and drop need `ENROLLMENT.dropped_at` and the profile/course archive fields. The existing insert trigger checks university membership. Re-enrollment needs a matching trigger guard, and drop needs to clear drafts and refuse when there is a final grade. Roster, transcript, draft, and original-grade paths must use the active-enrollment condition. Course and roster writes must share the grade workflow's locking order.
- Activation, deactivation, profile editing and archiving, per-university profile uniqueness, and a tenant-indexed audit feed remain outside the requested account workflows.
