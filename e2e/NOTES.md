# Sigil browser test coverage

1. **Landing and public.** Render the landing page and find seeded Merkle roots in the registry. Verify both courses in the sample proof and check every observed request URL for the fragment token. Check the unknown-token error and legacy proof redirect.
2. **Student.** Sign in as `student1`, check the CS-UY transcript and GPA, and add and delete a phone number. Share one sealed grade, verify the link in a signed-out context, revoke it, and check that the guest sees the revoked verdict with no grades. Sign out.
3. **Instructor.** Sign in as `instructor1` (Salim Arfoui), save a draft in the open CS-UY 2124 roster, check it after reload, and download and inspect the CSV template. Request a correction on a sealed Fall 2025 CS-UY 1114 grade.
4. **Registrar.** Approve a pending CS-UY 1134 correction. Publish the Spring 2026 waiting grades, check the expected leaf count and full registry root, and use the student’s MA-UY 2314 history to verify that the corrected grade points to that exact checkpoint. Independently search and filter the seeded ledger and inspect the resulting CSV download.
5. **Access control.** Open registrar and instructor URLs as a student, verify the redirect and absence of staff data, and verify the corresponding API responses are `403`. Open a protected URL while signed out and check the sign-in redirect.
6. **Session security.** Check that bad passwords show an alert with status `401`, then lock the throwaway username on the fifth attempt with status `423` and a retry delay. After logout, check Back, reload, and the protected API. Replay the pre-logout cookie in an independent API context and verify it changes from `200` to `401`.
7. **Accessibility smoke.** Check one `h1` and unique DOM IDs on the public, student, instructor, and registrar routes, including detail pages. Axe is absent from the installed dependencies.

## App code and selectors

Tests use the app’s existing page roles and labels. Setup seeds a unique MySQL schema before Express starts and keeps the open roster’s submission deadline at least seven days in the future. The fixture signing key lets Chromium exercise the **Valid proof** verdict. The phone test removes any leftover phone entry through the API. The serial correction group’s `beforeAll` creates separate pending and approved requests, so each case works when selected individually. Retries are disabled for the group because its ledger writes persist for the run.

## Bugs and verification limits

- `npm run typecheck` passed. A separate strict TypeScript check of the E2E files passed, and Playwright listed all 19 tests.
- MySQL 8.4 accepted `root` with an empty password at `127.0.0.1:3400`. The E2E run seeded its unique schema and teardown dropped it after startup failed. A non-loopback host was rejected before setup.
- `E2E_DB_PORT=3400 npm run test:e2e` reached web-server startup, where the Windows sandbox returned `spawn EPERM`. A standalone Chromium launch also returned `spawn EPERM`. The full browser run is pending in an environment that permits those processes.
- The requested `db:setup -- --reset` succeeded. Plain `npm test` hit `spawn EPERM` in Vitest's default fork pool. After a fresh reset, all 66 tests passed with `npm test -- --pool=threads`.
- HTTP checks against Express on fresh non-default schemas verified correction fixtures, both the one-leaf and two-leaf publications, grade-to-checkpoint linkage, logout cookie invalidation, and lockout with `Retry-After`.
