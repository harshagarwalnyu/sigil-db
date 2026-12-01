# Sigil browser test coverage

1. **Landing and public.** Render the landing page and find seeded Merkle roots in the registry. Verify both courses in the sample proof and check every observed request URL for the fragment token. Check the unknown-token error and legacy proof redirect.
2. **Student.** Sign in as `student1`, check the CS-UY transcript and GPA, and add and delete a phone number. Share one sealed grade, verify the link in a signed-out context, revoke it, and check that the guest sees the revoked verdict with no grades. Sign out.
3. **Instructor.** Sign in as `instructor1` (Salim Arfoui), save a draft in the open CS-UY 2124 roster, check it after reload, and download and inspect the CSV template. Request a correction on a sealed MA-UY 2314 grade.
4. **Registrar.** Approve the instructor’s correction, publish the Spring 2026 waiting grade, and compare the complete published root with the registry. Independently search and filter the seeded ledger and inspect the resulting CSV download.
5. **Access control.** Open registrar and instructor URLs as a student, verify the redirect and absence of staff data, and verify the corresponding API responses are `403`. Open a protected URL while signed out and check the sign-in redirect.
6. **Session security.** Check the fifth bad password displays the lockout message for a nonexistent username. After logout, use Back and reload to check that the transcript stays inaccessible and its API returns `401`.
7. **Accessibility smoke.** Check one `h1` and unique DOM IDs on the public, student, instructor, and registrar routes, including detail pages. Axe is absent from the installed dependencies.

## App code and selectors

No app source files, test IDs, or accessible names were changed. Tests use the existing page roles, labels, and visible copy. The fixture uses a signing key dedicated to this test instance so Chromium can exercise the app’s **Valid proof** verdict. Setup keeps the seeded open roster’s submission deadline at least seven days in the future. Requesting, approving, and publishing a correction run in one serial group with retries disabled because approval and publication persist until the next reset.

## Bugs and verification limits

No application defects were confirmed. The Windows workspace returned `spawn EPERM` when Playwright attempted to start the web server and when Vitest attempted to start its default fork pool. The MySQL reset succeeded. All 66 existing tests passed with `npm test -- --pool=threads` after a fresh reset. Two separate HTTP checks against freshly seeded MySQL exercised proof lookup and revocation, role denials, lockout, draft saving, correction approval, publication, and ledger filtering. A standalone Chromium launch also failed with access denied, so browser assertions still require a full run in CI or a local shell that permits the required child processes.
