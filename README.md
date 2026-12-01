# Sigil

## Milestone 4: web app (due Mon Nov 30, 11:59pm, no late submissions)

TypeScript everywhere: **Express** API in `server/`, **React + Vite** in `client/`, MySQL database from `build.sql`.
Live: https://sigil-primary-keys-ea279c830654.herokuapp.com/ (Heroku app `sigil-primary-keys`, JawsDB MySQL 8.4).

| Person | Screens (from Milestone 2) | Files to work in |
|---|---|---|
| Harsh | Skeleton, hosting, verifier 13-15 | `server/src/routes/public.ts`, `client/src/pages/Verify.tsx`, `Registry.tsx` |
| Khalid | Student 2-5 + database security (GRANTs) | `server/src/routes/student.ts`, `client/src/pages/StudentHome.tsx` |
| Pratyush | Sign in 1, instructor 6-8 + app security | `server/src/auth.ts`, `server/src/routes/instructor.ts`, `client/src/pages/Login.tsx`, `InstructorHome.tsx` |
| Mohammad | Registrar 9-12 + search/sort/CSV export | `server/src/routes/registrar.ts`, `client/src/pages/RegistrarHome.tsx` |

### Run it

**Option 1: Docker (one command).** Install [Docker Desktop](https://www.docker.com/products/docker-desktop/), then:
```bash
git clone https://github.com/harshagarwalnyu/sigil-db && cd sigil-db
docker compose up --build
```
Open http://127.0.0.1:3000. Compose binds the demo to IPv4 loopback. The first start loads the schema and demo data. Stop with Ctrl+C. The command `docker compose down -v` deletes the data. To give remote users access, use a separate Compose override and a TLS reverse proxy with a production configuration.

**Option 2: Deploy your own copy to Heroku.**

[![Deploy to Heroku](https://www.herokucdn.com/deploy/button.svg)](https://www.heroku.com/deploy?template=https://github.com/harshagarwalnyu/sigil-db)

The deploy button provisions JawsDB Kitefin, generates the session and signing secrets, and loads an empty database with `npm run db:setup -- --if-empty`. Heroku's release phase upgrades existing Sigil v2 and v3 databases with the same JawsDB account. An ordinary redeploy can keep the existing `SIGNING_SECRET`, including the explicit public demo value on a legacy demo database.

**Option 3: Without Docker** (Node.js 26 LTS and MySQL 8.4 installed):
1. `npm install`
2. Copy `.env.example` to `.env` and fill in your MySQL login.
   MySQL 8.4 has binary logging on by default, so first run `SET GLOBAL log_bin_trust_function_creators = 1;` as root (or start mysqld with `--log-bin-trust-function-creators=1`). Without it, the stored functions fail with `ERROR 1418`.
3. `npm run db:setup` (creates the `sigil` database and loads tables, triggers, procedures and seed data; no `mysql` client needed).
4. `npm run build`, then `npm start`, and open http://localhost:3000. For live reload while coding, run `npm run dev:server` and `npm run dev:client` in two terminals instead.

Demo accounts (password is `<username>-demo`, e.g. `student1-demo`): `student1`-`student4`, `instructor1`-`instructor3`, `registrar1`-`registrar3`.
Demo share link for the verifier: `/verify#t=demo-token-1`.

### Milestone 5 rubric map
| Requirement | Where in the app |
|---|---|
| Retrieve | Student transcript, grade history, registry, ledger |
| Add | Instructor drafts and final grades, correction requests, proof links, phone numbers |
| Update | Save drafts again, approve/reject corrections, revoke proof links, mark notifications read |
| Delete | Delete a phone number (student home), clear a draft grade (instructor) |
| Sort / search / filter | Ledger search box and **Sort by**; registry filters |
| Export | Ledger **Download CSV** |
| Import | Instructor **Import CSV file** (draft grades) |
| Multiple users | One shared MySQL database; open two browsers and sign in as different users |
| Returning users | Sign out and sign in again: drafts, proofs and phone numbers are still there |
| Database-level security | `sql/05_security/grants.sql` (roles, views, GRANT/REVOKE), checked by `scripts/check_security.py` in CI |
| Application-level security | bcrypt passwords, server sessions, role checks, lockout, rate limit, CSRF check, `?` placeholders |

### Three-minute demo
1. Open the site and pick **Try as student** (signs in as `student1`). The transcript shows sealed grades; Notifications lists published grades.
2. Open **Verify a proof** with `/verify#t=demo-token-1`. The browser re-hashes each disclosed grade, walks the Merkle path to the root, finds that root in the registry and checks its Ed25519 signature. Only the grades in the proof are revealed.
3. Open **Checkpoint registry** and find the same root (copy button on each row).
4. Back on the student home, **Proof link activity** now shows that link being opened.
5. **Share grades** (student): tick grades, pick an organization, get a share link (shown once, then only its fingerprint is kept) with a QR code. **My proof links** lists every link with its status and view count, and can revoke one.
   Browsers keep the proof token in the URL fragment, so it stays out of request paths and router logs.
   **Contact phone numbers** (student home): add a number (up to 5) or delete one. This is the app's add/delete on `STUDENT_PHONE`.
6. Sign in as `instructor1`: open **CS-UY 2124** (Object Oriented Programming) to enter grades (save drafts, then submit final), or use **Corrections** to ask for a corrected grade on a sealed one.
   **Import grades from a CSV file** (same page): select **Download CSV template**, fill in `letter_grade`, then select **Import CSV file**. The rows are saved as drafts.
7. Sign in as `registrar1`: approve or reject requests in **Corrections**, seal the term in **Publish** (the new root appears in the registry, signed), and search, sort or export (CSV) every grade version in **Ledger**.
8. Five wrong passwords lock an account for 15 minutes.

### Adding your screens (teammates)
- **Server:** add routes in your file under `server/src/routes/` (the router already checks your role). Take ids from `req.session.user`, never from the request. Validate input with `parse(schema, req.body)`. Run writes through `withActor(req.session.user!.userId, (db) => db.execute(...))` so the audit log records who did it. Publish with `publishCheckpoint()` from `server/src/publish.ts`.
- **Client:** fetch with `useApi("/your/path")` and render with `<PageState loading error data onRetry isEmpty empty>` so loading, empty and error states match. Use `DataTable`, `StatusBanner` and `EmptyState` from `client/src/components/`.
- **Tests:** add cases to `server/test/` and run `npm test` against a throwaway database.

### Settings (environment variables)
| Name | Default | What it does |
|---|---|---|
| `SIGNING_SECRET` | public demo value in development | Derives each university's Ed25519 signing key. Set a random value of 32 or more characters for a new production database. Existing production demo databases can keep the explicit demo value. Use the upgrade command to install a new signing key without resetting the database. |
| `DATABASE_URL` | `JAWSDB_URL`, then local `DB_*` settings | Optional primary MySQL connection URL. Heroku JawsDB supplies `JAWSDB_URL`. |
| `DB_SSL` | `false` | Set to `true` to use TLS in the app and setup. Use a DNS hostname that matches the database certificate. The certificate chain must be trusted. |
| `PUBLISHER_DATABASE_URL` | main connection | Optional separate publisher account on the same database. |
| `SESSION_DATABASE_URL` | main connection | Optional separate session account on the same database. |
| `SESSION_SECRET` | development value | Signs cookies and authenticates stored sessions. Set a long random value in production. Changing it ends existing sessions. |
| `VITE_ISSUER_KEYS` | unset | Optional build-time JSON map of university IDs to trusted 64-character Ed25519 public keys. Use a single key or an array of keys for a university that has rotated its key. Obtain pins directly from trusted university contacts. A matching pin confirms the issuer. A missing pin leaves the issuer unconfirmed. A configured pin that does not match causes the signature check to fail. Pass the value as a Docker build argument when building the image. |
| `TRUST_PROXY` | 1 on Heroku, else 0 | Proxy hops to trust for the client IP used by the rate limits. Set it when the app runs behind your own proxy; without it the HTTPS-only session cookie is not sent behind a TLS-terminating proxy and sign-in fails. |
| `DEMO_MODE` | `true` | One-click demo sign-in on the landing page. |
| `SMTP_URL`, `MAIL_FROM` | unset | Email students when a grade is published or corrected. Without SMTP, notifications only appear in the app. |
| `LOGIN_RATE_LIMIT` | `20` | Sign-in attempts per IP per 15 minutes (then HTTP 429). |
| `LOCKOUT_THRESHOLD`, `LOCKOUT_MINUTES` | `5`, `15` | Wrong passwords in a row before an account locks (HTTP 423), and for how long. Counters expire after 24 hours of inactivity or when a longer lock ends. The app removes up to 500 expired counters per minute. At 10,000 counters, a sign-in with an untracked username returns HTTP 429 until space is available. |
| `APP_ORIGIN` | unset | Public site origin for the cross-site write check; the Host header is used when unset. |

### Tests
`npm test` runs the API and database tests (Vitest + Supertest) against the MySQL in your `.env`. They change data, so use a throwaway database and run `npm run db:setup -- --reset` before each run. Use `npm test -- --pool=threads` if the environment blocks forks. CI runs the tests on a fresh MySQL 8.4 for every push.

### How it fits together
- **Signatures:** the publisher signs the full checkpoint tuple with Ed25519 and checks the signing key before sealing. The proof API hides grades if any checkpoint lacks a valid signature. The browser shows **Valid proof** when the grade, path and signature match the Sigil registry. An independent pin confirms the university key. Proofs with a public demo key show a warning. The browser checks an open proof again at expiry, at least once a minute while the proof is active, and when the tab becomes visible.
- **Public registry:** `GET /api/public/checkpoints` returns up to 50 rows in descending checkpoint ID order. Use `before` with the returned `next` cursor to get the next page. University, term and search filters apply to all pages. Search by the start of a university name or root hash. A search has a one-second database time limit. The `ids` parameter still accepts up to 50 checkpoint IDs for verification.
- **Proof activity:** openings with the same result within one minute can count as one recorded event. A student can select a listed verifier by ID or add a private verifier. The new contact remains private to that student, and adding it does not look up the email in the public directory.
- **Grade CSV templates:** keep the `sigil_netid_encoding` column and the NetID cells as supplied. The import reads the encoded NetIDs from the template and also accepts ordinary files with `netid` and `letter_grade`. It looks for the exact NetID first. If case is the only difference, the spelling must identify one student. An ambiguous spelling stops the import.
- **Audit log:** `AUDIT_LOG` is append-only and filled by triggers (grades, corrections, checkpoints, proofs) plus sign-in events. Run user-triggered writes through `withActor(userId, ...)` in `server/src/db.ts` so the log records who did it.
- **Expiry:** the `expire_proofs_hourly` MySQL event and a 10-minute app timer mark old proofs `expired`.
- **Validation:** check request input with `parse(schema, req.body)` (zod) from `server/src/http.ts`; bad input becomes a 400 with a readable message.
- **Logs:** each API call writes one JSON line with a request id; error responses include the same `requestId`.
- The student, instructor and registrar API routes check the role stored in the server-side session (`requireRole` in `server/src/auth.ts`), so the browser can't fake who it is. The exceptions are public on purpose: `/api/health`, `/api/auth/*`, and the verifier/registry routes under `/api/public/*`.
- SQL statements with input values use server-side parameters.
- Errors raised by our triggers/procedures (SQLSTATE 45000) come back to the UI as readable messages.
- Passwords are bcrypt hashes in `APP_USER` (new `sql/01_create/6_app_user.sql`); make one with `npm run hash-password -- <password>`.
- Heroku builds with `npm run build` and starts with the `Procfile`. Pushing to `main` redeploys once GitHub auto-deploy is turned on.

### Provision a production database

On self-managed MySQL, you can isolate publication and session storage. Run `npm run db:setup` once with administrative credentials and the production signing secret. Apply `sql/05_security/grants.sql` as the database administrator. Set passwords and unlock `sigil_app`, `sigil_publisher`, and `sigil_sessions`. Set the primary, publisher and session URLs to those accounts. Each configured service URL must use a distinct user on the same database.

JawsDB uses one account. When either service URL is omitted, that service uses the main connection pool and the app logs one shared-account warning on startup. The session HMAC still authenticates the payload, expiry and session ID. Sessions saved before this release require a new sign-in.

### Upgrade an existing database

Back up your v2 or v3 database before upgrading. Heroku runs `npm run db:setup -- --upgrade-existing` before switching web dynos. On self-managed MySQL, run the same command with the database administrator's connection, then reapply the optional grants if you use them. The command skips an empty database and applies any pending schema changes to an existing one. On v2 it also sets the installed proof expiry event to use UTC. [Heroku release phase](https://devcenter.heroku.com/articles/release-phase)

To rotate signing keys, set `SIGNING_SECRET` to a new random value and run the upgrade command with that value before starting the app. New checkpoints record their signing key. Old checkpoints still use their original key, and old proofs with demo keys still show the demo warning.

The upgrade lists the original seed organizations in the public verifier directory. It retains any recorded private owner. Legacy recipients with an unknown owner stay out of the directory and new proof selections. Their existing proof links still work. An administrator can set `owner_student_id` after confirming who created the recipient, or set `directory_visible` for an ownerless organization after confirming it belongs in the public directory.

The app, setup and expiry scheduler use UTC sessions. Converting legacy dates is a separate manual operation. If the database previously stored local-clock values, stop the web processes and pause the expiry event during the review and conversion. Preserve dates entered as UTC, including deadlines with that intent. Convert only confirmed local-clock deadlines, proof dates and login cooldowns, once, in a transaction. The example assumes you have reviewed the affected proof IDs and confirmed MySQL has the original time zone loaded.

```sql
SET SESSION time_zone = '+00:00';
SET @old_zone = 'America/New_York';
SELECT CONVERT_TZ('2026-01-15 12:00:00', @old_zone, '+00:00') AS conversion_check;
START TRANSACTION;
-- Replace the example ID with the reviewed IDs of proofs whose dates used this clock.
UPDATE DISCLOSURE_PROOF
SET created_at = CONVERT_TZ(created_at, @old_zone, '+00:00'),
    expires_at = CONVERT_TZ(expires_at, @old_zone, '+00:00'),
    revoked_at = CONVERT_TZ(revoked_at, @old_zone, '+00:00')
WHERE proof_id IN (123);
-- Review the converted dates before you commit.
COMMIT;
```

Use the original offset for each date if the source data has ambiguous daylight-saving times. Keep the legacy time-zone provenance for immutable grade, checkpoint and audit history.

### Recover an invalid checkpoint signature

A signed-in registrar can recover an invalid seal for their university, including on a single-account JawsDB deployment. Get the checkpoint ID from the public registry. Send `GET /api/registrar/publish/<checkpointId>/recovery` to see its root, grade count and sealed grade IDs. Review those grades in the ledger. Confirm the examined set by sending `POST` to the same URL with the returned `root_hash` and `leaf_count` as JSON.

The server checks the count and rebuilds the root from the sealed grades before signing it with the active key. It appends the recovery signature and an audit entry with the registrar's user ID. The original checkpoint, signature, grade rows and existing proof links remain in place.

---

# Milestone 3 (DB setup and SQL)

## Who does what
| Person | Tables (CREATE + 10+ rows) |
|---|---|
| Khalid | University, Instructor, MerkleCheckpoint, Course |
| Mohammad | Student, DisclosureProof, Verifier, Student_Phone |
| Pratyush | DisclosedGrade, Grade |
| Harsh | 2+ advanced commands (different types), GitHub |

**Rule:** do NOT populate any table until everyone has created theirs.

## Layout (files run in this order)
- `sql/01_create/<n>_<name>.sql` – CREATE TABLE (Khalid → Mohammad → Pratyush)
- `sql/01_create/4_ui_support.sql` – enrollment, grade drafts, correction requests
- `sql/01_create/5_views.sql` – derived course university context
- `sql/02_advanced/harsh.sql` – triggers / functions / procedures
- `sql/03_seed/<n>_<name>.sql` – INSERT data
- `sql/04_queries/<name>.sql` – queries the app uses (not run by build)
- `sql/05_security/grants.sql` – database security: roles, per-user views, GRANT/REVOKE (run after build.sql on a self-managed MySQL; CI tests it with `scripts/check_security.py`)

## Keeping everyone's database the same
GitHub is the master copy. Never change the database by hand; change your file, push, and rebuild.
```bash
git pull
mysql -u <user> -p < build.sql   # drops and rebuilds `sigil` from every file in order
```
Edit only your own files, then `git add sql/ && git commit -m "msg" && git push`.
In DataGrip: open a terminal in the repo and run the mysql command above (DataGrip's editor doesn't support `SOURCE`).

## Table names (team decision: ERD style, UPPER_SNAKE_CASE)
`UNIVERSITY`, `STUDENT`, `STUDENT_PHONE`, `INSTRUCTOR`, `COURSE`, `MERKLE_CHECKPOINT`, `GRADE`, `VERIFIER`, `DISCLOSURE_PROOF`, `DISCLOSED_GRADE`, `ENROLLMENT`, `GRADE_DRAFT`, `CORRECTION_REQUEST`
Use these exact names in CREATE TABLE and in every FOREIGN KEY ... REFERENCES.

## Columns Harsh's advanced commands rely on
- `GRADE`: grade_id, student_id, course_id, checkpoint_id (**nullable**, NULL until published), supersedes_grade_id (nullable), letter_grade, salt, leaf_hash, leaf_index (nullable), change_reason, recorded_at
- `MERKLE_CHECKPOINT.checkpoint_id` must be `AUTO_INCREMENT`
- `DISCLOSURE_PROOF.status` uses `'active'` / `'revoked'`
- No `ON DELETE CASCADE` on foreign keys pointing into GRADE (cascades skip triggers)
- Test them: `mysql -u <user> -p --force sigil < sql/tests/harsh_tests.sql`, then rerun build.sql

## Current implementation and validation

The implementation targets **MySQL 8.4 LTS**. Milestone 2's PostgreSQL selection
is historical; this milestone uses MySQL syntax and tooling.

Harsh's application queries are in `sql/04_queries/harsh.sql`: proof lookup,
disclosed grade evidence, the public checkpoint registry, backend tree leaves,
and mobile proof creation/selection/revocation. The write examples roll back.
The student, instructor and registrar query files cover screens 2-12. Shared
workflow procedures implement original-grade submission, atomic whole-roster
submission, correction approval/rejection, and irreversible proof revocation.

Milestone 1 feedback is addressed: `COURSE.university_id` has been removed.
University membership is derived through the required instructor;
`COURSE_CONTEXT` exposes it for query convenience without storing it twice.

On Windows, run `./scripts/install-windows.ps1` from your own PowerShell to install
MySQL and DataGrip with WinGet. Then use **MySQL Configurator** to initialize the
server and set your own root password. In DataGrip, add a MySQL data source at
`localhost:3306`, download its JDBC driver if prompted, and test the connection.
For local development, if function creation reports error 1418, an administrator
can enable `SET GLOBAL log_bin_trust_function_creators = 1;` on that local server.

Run the fail-fast build and regression checks on a disposable `sigil` database:

```powershell
python scripts/validate.py --mysql "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe" --ask-password --rebuild
```

`--rebuild` drops and recreates `sigil`, then restores the seed data after a
successful test run. Without it, validation requires a fresh existing seed
database and leaves the publication test committed; rebuild before repeating.
No third-party Python packages are needed. The runner expands
`SOURCE` statements and stops on any unexpected SQL error. GitHub Actions runs
the same checks against a fresh MySQL 8.4 container.

`python scripts/check_seed.py` checks the actual seed INSERTs, leaf hashes,
Merkle roots, counts and indexes without MySQL. This does not validate MySQL
constraints or stored routines.

See [implementation notes](docs/implementation-notes.md) for the publication
exception to append-only grades, fixture cryptography, and verification limits.

## Milestone 4 submission files

- `Milestone4.pdf`: the submitted Milestone 4 report (web app).

## Milestone 3 submission files

- `Milestone3.pdf`: the submitted Milestone 3 report.
- `COMMANDS.sql`: a real MySQL export containing all tables, data, views,
  routines and triggers, followed by the four tested application-query files.
  It can be imported by itself; no `SOURCE` dependencies are required.
- `docs/final-erd.pdf` / `docs/final-erd.png` (render with `python scripts/render_erd.py`, needs pymupdf) and `docs/final-erd.mmd`: final ERD for the report, all 17 tables.
- `docs/final-schema.md`: final schema statements matching the implementation.
- `report-evidence/`: actual MySQL schema/data/count outputs and test results.
- `docs/milestone3-review.md`: rubric assessment and remaining submission tasks.

The individual peer evaluation is submitted separately.

To refresh the SQL export and report evidence, use an account that can create and drop a disposable schema on a MySQL 8.4 development server. The exporter creates a new marked fixture from the repository seed, exports allowlisted data and drops that fixture. It does not read from the application database. The restorable SQL contains synthetic values. Evidence omits password hashes, proof tokens and private contact fields.

```powershell
python scripts/build_submission.py --mysql "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe" --ask-password
python scripts/render_erd.py
```

The diagram renderer needs `reportlab`; the other scripts use Python's standard
library. Use `--port 33307` when connecting to the isolated validation server.

