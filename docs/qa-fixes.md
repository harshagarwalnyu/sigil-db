# Sigil browser QA fixes

| Finding | Change | Files |
| --- | --- | --- |
| F1 | Unknown, expired, and revoked links have separate messages. Retry is available for network and server failures. | `client/src/pages/Verify.tsx` |
| F2 | The verifier explains that the student chose the recipient. It shows the expiry date and time in the viewer’s time zone. | `client/src/pages/Verify.tsx` |
| F3 | Share, Copy proof link, and Show QR code appear only when the server reports that the proof link is valid. | `client/src/pages/Verify.tsx` |
| F4 | The sign-in error asks the user to check their username, password, and Caps Lock. The F4 correction identified the grey fill as Chrome’s password manager, so no CSS fix was needed. | `client/src/pages/Login.tsx` |
| F5 | The Username label uses an explicit input ID. The placeholder remains an example. | `client/src/pages/Login.tsx` |
| F6 | Revoke opens a modal dialog with Cancel focused. The proof table keeps its column widths. The search input is wider where there is room. | `client/src/pages/StudentProofs.tsx`, `client/src/components/ConfirmButton.tsx`, `client/src/styles.css` |
| F7 | The 404 page links signed-in users to their role home. Students see “Back to my transcript.” | `client/src/App.tsx` |
| F8 | The QR component uses fixed alt text on both proof pages. | `client/src/components/QrCode.tsx`, `client/src/pages/CreateProof.tsx`, `client/src/pages/Verify.tsx` |
| F9 | A wrong-role redirect names the role the page requires and the user’s current role. A signed-out deep link prompts for sign-in and returns the user to the requested path, query, and fragment after sign-in. A unit test covers the same-origin path rule. | `client/src/App.tsx`, `client/src/auth.tsx`, `client/src/returnTo.ts`, `client/src/pages/Login.tsx`, `client/src/demo.tsx`, `server/test/return-to.test.ts` |
| F10 | Each grade select is named “Grade for Last, First (NetID).” | `client/src/pages/InstructorGrades.tsx` |
| F11 | Clear roster counts, a wider grade select, a stable “Save drafts” button label, and a live status below the roster. The import instructions ask instructors to review the drafts before submitting. | `client/src/pages/InstructorGrades.tsx`, `client/src/pages/GradeCsvImport.tsx`, `client/src/styles.css` |
| F12 | The instructor page announces that the template download started and gives the filename. | `client/src/pages/GradeCsvImport.tsx`, `client/src/csv.ts` |
| F13 | The ledger gives Student, Course, and Grade more room and limits the Type column. It shows “Preparing…” and confirms when the download starts. The search placeholder fits, and each state has one Clear filters button. Both CSV exports use a shared, tested cell encoder. The server returns JSON and has no CSV export. | `client/src/pages/RegistrarLedger.tsx`, `client/src/pages/GradeCsvImport.tsx`, `client/src/csv.ts`, `client/src/styles.css`, `server/test/csv-export.test.ts` |
| F14 | CS-UY 1114’s original grade stays in v1. The correction is requested and approved after v1, then sealed at index zero in v2 (checkpoint 12). Grade IDs, salts, and leaf hashes stay the same. The test checks the demo proof’s checkpoint IDs. Seeded correction notifications use the grade’s recorded time. Publication notifications use the checkpoint’s publication time. | `sql/03_seed/1_khalid.sql`, `sql/03_seed/3_pratyush.sql`, `sql/03_seed/4_ui_support.sql`, `server/test/api.test.ts` |
| F15 | At narrow widths, Menu opens the nav and account controls. Tables show a sideways scroll hint when their contents overflow. | `client/src/App.tsx`, `client/src/components/DataTable.tsx`, `client/src/styles.css` |
| F16 | The registry and student proof activity tables grow with the page. They keep horizontal scrolling when needed. | `client/src/pages/Registry.tsx`, `client/src/pages/StudentSections.tsx`, `client/src/components/DataTable.tsx`, `client/src/styles.css` |
| F17 | The registry and verifier show a Demo data note when the server has demo mode enabled. | `client/src/pages/Registry.tsx`, `client/src/pages/Verify.tsx`, `client/src/demo.tsx`, `server/src/routes/public.ts`, `client/src/styles.css` |
| F18 | Landing buttons say “Sign in as demo student,” “Sign in as demo instructor,” or “Sign in as demo registrar.” Mouse navigation hides the heading outline when focus is outside `:focus-visible`. | `client/src/pages/Landing.tsx`, `client/src/styles.css` |

## Verification

- `npm run typecheck` and `npm run build` passed.
- `npm run db:setup -- --reset` passed on MySQL at `127.0.0.1:3401` as `root` with an empty password and signed all 12 checkpoints.
- `npm test -- --pool=threads` passed all 91 tests with the same database settings. Windows denied Vitest’s fork worker startup.
- `python scripts/check_seed.py` verified all 14 grade hashes and 12 checkpoint roots, counts, and leaf indexes.
- A MySQL query confirmed that all 14 seeded notification timestamps match their grade or checkpoint events.
- Browser verification remained blocked. The in-app browser control was unavailable, and Windows denied headless Edge startup. This left the 375px layout, browser download behavior, and focus changes without a browser retest. The live deployment’s HSTS and cookie flags were outside this fix pass.
