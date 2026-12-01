# Sigil

## Milestone 4: web app (due Mon Nov 30, 11:59pm, no late submissions)

TypeScript everywhere: **Express** API in `server/`, **React + Vite** in `client/`, MySQL database from `build.sql`.
Live: https://sigil-primary-keys-ea279c830654.herokuapp.com/ (Heroku app `sigil-primary-keys`, JawsDB MySQL 8.4).

| Person | Screens (from Milestone 2) | Files to work in |
|---|---|---|
| Harsh | Skeleton, hosting, verifier 13-15 | `server/src/routes/public.ts`, `client/src/pages/Verify.tsx`, `Registry.tsx` |
| Khalid | Student 2-5 + database security (GRANTs) | `server/src/routes/student.ts`, `client/src/pages/StudentHome.tsx` |
| Pratyush | Sign in 1, instructor 6-8, app security and frontend UX | `server/src/auth.ts`, `server/src/routes/instructor.ts`, `client/src/pages/Login.tsx`, `InstructorHome.tsx` |
| Mohammad | Registrar 9-12 + search/sort/CSV export | `server/src/routes/registrar.ts`, `client/src/pages/RegistrarHome.tsx` |

### Run it

**Option 1: Docker (one command).** Install [Docker Desktop](https://www.docker.com/products/docker-desktop/), then:
```bash
git clone https://github.com/harshagarwalnyu/sigil-db && cd sigil-db
docker compose up --build
```
Open http://localhost:3000. The first start loads the schema and demo data. Stop with Ctrl+C; `docker compose down -v` also deletes the data.

**Option 2: Deploy your own copy to Heroku.**

[![Deploy to Heroku](https://www.herokucdn.com/deploy/button.svg)](https://www.heroku.com/deploy?template=https://github.com/harshagarwalnyu/sigil-db)

The button creates the app, adds JawsDB MySQL, generates `SESSION_SECRET` and `SIGNING_SECRET`, and runs `npm run db:setup -- --if-empty` after deploy. See [app.json](app.json).

**Option 3: Without Docker** (Node.js 26.13 or later in the 26.x series and MySQL 8.4 installed):
1. `npm install`
2. Copy `.env.example` to `.env` and fill in your MySQL login.
   MySQL 8.4 has binary logging on by default, so first run `SET GLOBAL log_bin_trust_function_creators = 1;` as root (or start mysqld with `--log-bin-trust-function-creators=1`). Without it, the stored functions fail with `ERROR 1418`.
3. Run `npm run db:setup`. It creates the database if needed, loads the schema and seed data, signs the seed checkpoints, and creates the `sessions` table. The script connects directly to MySQL.
4. `npm run build`, then `npm start`, and open http://localhost:3000. For live reload while coding, run `npm run dev:server` and `npm run dev:client` in two terminals instead.

The demo accounts are `student1` through `student4`, `instructor1` through `instructor3`, and `registrar1` through `registrar3`. The password uses the `<username>-demo` pattern. For example, use `student1-demo` for `student1`.
The sample proof link is `/verify#t=demo-token-1`. Database setup gives this proof at least 90 days before it expires.

### Milestone 5 rubric map
| Requirement | Where in the app |
|---|---|
| Retrieve | Student transcript, grade history, registry, ledger |
| Add | Instructor drafts and final grades, correction requests, proof links, phone numbers |
| Update | Save drafts again, approve/reject corrections, revoke proof links, mark notifications read |
| Delete | Delete a phone number (student home), clear a draft grade (instructor) |
| Sort / search / filter | Ledger search, term and entry type filters, and **Sort by**. The transcript, roster and registry also have filters. |
| Export | Ledger **Download CSV** |
| Import | Instructor **Import CSV file** (draft grades) |
| Multiple users | One shared MySQL database; open two browsers and sign in as different users |
| Returning users | Sign out and sign in again: drafts, proofs and phone numbers are still there |
| Database-level security | MySQL roles, per-user views, restricted table and column grants, and `EXECUTE` grants for individual routines. See [Security](#security) and [the CI grant checks](scripts/check_security.py). |
| Application-level security | bcrypt passwords, role and account checks on each protected request, login lockout and rate limits, CSRF checks, SQL parameters, proof lookup controls, and signing key checks. See [Security](#security). |

### Three-minute demo
1. On the landing page, select **Student sign-in** under **Try the demo**. This signs you in as `student1`. The NYU Tandon transcript shows the GPA and sealed grades in **CS-UY 1114** (Intro To Programming & Problem Solving), **CS-UY 1134** (Data Structures and Algorithms), and **MA-UY 2314** (Discrete Mathematics). **Notifications** lists grade updates.
2. Open `/verify#t=demo-token-1` on the same site. The browser hashes each disclosed grade again, follows its Merkle path to the root, and checks the root against the registry. It uses Ed25519 to check the signature when the browser supports it.
3. Open **Checkpoint registry** and find the roots from the proof. Use the copy button on a row to copy its root hash.
4. Return to the student home. **Proof link activity** shows recorded views. Repeated lookups of the same proof with the same outcome within one minute do not add to the count.
5. Select **Share grades**, tick the grades to share, and pick an organization. Copy the link before leaving the page. This page shows the link and its QR code once. New links use `/verify#t=<token>`. **My proof links** shows each link's status and view count and lets you revoke it. To show an add and delete operation, use **Contact phone numbers** on the student home. You can keep up to five numbers.
6. Sign out and sign in as `instructor1` (Salim Arfoui). Select **Enter grades** for the Fall 2026 **CS-UY 2124** (Object Oriented Programming) section if it is still open. Save drafts, then confirm the final submission. To import drafts, select **Download CSV template**, fill in `letter_grade`, then select **Import CSV file**. Use **Corrections** to request a change to a sealed grade.
7. Sign out and sign in as `registrar1`. Approve or reject requests in **Corrections**. In **Publish**, confirm the grade count and version for the term with grades waiting to be sealed. The signed checkpoint appears in the registry. In **Ledger**, search, filter by term or entry type, sort, or select **Download CSV**.

### Adding your screens (teammates)
- **Server:** add routes in your file under `server/src/routes/` (the router already checks your role). Take ids from `req.session.user`, never from the request. Validate input with `parse(schema, req.body)`. Run writes through `withActor(req.session.user!.userId, (db) => db.query(...))` so the audit log records who did it. Publish with `publishCheckpoint()` from `server/src/publish.ts`.
- **Client:** fetch with `useApi("/your/path")` and render with `<PageState loading error data onRetry isEmpty empty>` so loading, empty and error states match. Use `DataTable`, `StatusBanner` and `EmptyState` from `client/src/components/`.
- **Design:** Pratyush's frontend UX update adds transcript and roster filters, a GPA summary, and in-place refreshes. The shared components and [design tokens](client/src/styles.css) give the light and dark themes the NYU violet palette.
- **Tests:** add cases to `server/test/` and run `npm test` against a throwaway database.

### Settings (environment variables)
| Name | Default | What it does |
|---|---|---|
| `NODE_ENV` | unset | Set to `production` to require the secrets below and use HTTPS-only session cookies. |
| `PORT` | `3000` | HTTP port for Express. |
| `DATABASE_URL`, `JAWSDB_URL` | unset | MySQL connection URL. The app and setup use `DATABASE_URL` first, then `JAWSDB_URL`, then the separate settings below. |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | `localhost`, `3306`, `sigil` | MySQL host, port, and database when there is no connection URL. |
| `DB_USER`, `DB_PASSWORD` | app requires `DB_USER` without a URL, setup defaults to `root`; password defaults to empty | MySQL credentials when there is no connection URL. |
| `DB_SSL` | off | Set to `true` to use TLS and verify the MySQL certificate. |
| `SESSION_SECRET` | development fallback, required in production | Signs the session cookie. |
| `SIGNING_SECRET` | public demo value outside production, required in production | Derives each university's Ed25519 key. Use the same random value in the app and setup. Production rejects the demo value and values shorter than 32 characters. |
| `TRUST_PROXY` | `1` when `DYNO` is set, otherwise `0` | Number of proxy hops Express trusts. This affects the client address used by rate limits and HTTPS detection for secure cookies. |
| `APP_ORIGIN` | unset | Public URL whose host is used to check the `Origin` header on writes. The check uses the request's `Host` header by default. |
| `DEMO_MODE` | `true` | Set to `false` to hide one-click demo sign-in. Seeded logins still work through the sign-in form. |
| `SMTP_URL` | unset | SMTP connection URL for grade notifications. In-app notifications work without SMTP. |
| `MAIL_FROM` | `Sigil <no-reply@sigil.invalid>` | Sender for grade notification emails. |
| `LOGIN_RATE_LIMIT` | `20` | Login attempts per client address per 15 minutes. The API returns HTTP 429 after the limit. |
| `LOCKOUT_THRESHOLD`, `LOCKOUT_MINUTES` | `5`, `15` | Number of consecutive failed logins that starts a lockout, and its duration in minutes. The API returns HTTP 423 for locked names. |

### Tests
`npm test` runs 66 Vitest cases in four files. The 48 API and database cases use Supertest and the MySQL connection in your environment or `.env`. The other 18 cases cover CSV grade import (8), phone normalization (6), and proof links (4).

The database cases change data. Run `npm run db:setup -- --reset` on a throwaway database before testing. CI runs the suite on fresh MySQL 8.4. The separate grant checks run on self-managed MySQL in CI.

### Security

| Control | Where it runs |
|---|---|
| Session cookies | [app.ts](server/src/app.ts) stores sessions in MySQL and sets `HttpOnly`, `SameSite=Lax`, and `Secure` in production. [auth.ts](server/src/auth.ts) changes the session ID on sign-in. |
| Account and role checks | [auth.ts](server/src/auth.ts) checks `APP_USER` on each protected request and when `/api/auth/me` restores a session. It ends the session if the account is gone or its role, scope, or password hash changed. The [student](server/src/routes/student.ts), [instructor](server/src/routes/instructor.ts), and [registrar](server/src/routes/registrar.ts) routes use the session IDs to limit access. |
| Passwords, lockout, and login rate limit | [auth.ts](server/src/auth.ts) checks bcrypt hashes. Known and unknown usernames get the same failure and lockout responses. Known accounts use MySQL counters. Unknown names use bounded in-memory counters keyed by MySQL `WEIGHT_STRING` under the `APP_USER.username` collation. The login limit applies per client address. |
| CSRF | [middleware.ts](server/src/middleware.ts) blocks disallowed `Sec-Fetch-Site` values and checks the host of any `Origin` header. API writes with a session cookie require an accepted `Origin` or `Sec-Fetch-Site: same-origin`. Localhost origins are allowed in development. |
| Proxy trust | [config.ts](server/src/config.ts) reads `TRUST_PROXY`. [app.ts](server/src/app.ts) sets the Express proxy hop count for secure cookies and rate limits. |
| Input and SQL | [http.ts](server/src/http.ts) validates requests with Zod. The [API routes](server/src/routes) pass request values to SQL as parameters. |
| Proof links | [proofLink.ts](client/src/proofLink.ts) puts the token in the `/verify#t=` fragment. [Verify.tsx](client/src/pages/Verify.tsx) sends it in the body of `POST /api/public/proofs/lookup`. The fragment stays out of the request URL. [student.ts](server/src/routes/student.ts) stores the SHA-256 hash of the token. |
| Public lookups and view counts | [public.ts](server/src/routes/public.ts) limits proof lookups to 120 per minute per client address and registry lookups to 300. Proof replies use `Cache-Control: no-store`. The lookup skips recording a view when the same proof and outcome already have a row from the last minute. |
| Signing secrets and publication | [config.ts](server/src/config.ts) and [db-setup.mjs](scripts/db-setup.mjs) refuse the public demo secret in production. [publish.ts](server/src/publish.ts) verifies the new signature against the stored university public key before it calls `publish_checkpoint`. |
| Database permissions | [grants.sql](sql/05_security/grants.sql) gives end users access through scoped views and restricts app writes. The app role has individual `EXECUTE` grants for `submit_course_grades`, `review_correction`, `publish_checkpoint`, `expire_proofs`, and `is_proof_valid`. [check_security.py](scripts/check_security.py) checks allowed and denied operations in CI. |
| Session store setup | [db-setup.mjs](scripts/db-setup.mjs) creates the `sessions` table after loading the seed. A reset drops old sessions through [00_reset_tables.sql](sql/00_reset_tables.sql) and creates an empty store. Users then sign in again. |

### How it fits together
- **Signatures:** every checkpoint root is signed with Ed25519 (`server/src/signing.ts`). The verifier page checks the signature in the browser with the university's public key. To publish (screen 11), compute the root, sign it with `signCheckpoint()`, then `CALL publish_checkpoint(...)`; the procedure recomputes the root from the sealed grades and refuses a mismatch.
- **Audit log:** `AUDIT_LOG` is append-only and filled by triggers (grades, corrections, checkpoints, proofs) plus sign-in events. Run user-triggered writes through `withActor(userId, ...)` in `server/src/db.ts` so the log records who did it.
- **Expiry:** [jobs.ts](server/src/jobs.ts) calls `expire_proofs()` every 10 minutes to mark past-due proofs `expired`. The [MySQL event](sql/02_advanced/platform.sql) calls the same routine when event scheduling is on.
- **Validation:** check request input with `parse(schema, req.body)` (zod) from `server/src/http.ts`; bad input becomes a 400 with a readable message.
- **Logs:** [middleware.ts](server/src/middleware.ts) gives each request an ID and logs API requests other than health checks. It masks tokens in legacy proof API paths. Error responses include the same `requestId`.
- Errors raised by our triggers/procedures (SQLSTATE 45000) come back to the UI as readable messages.
- Passwords are bcrypt hashes in `APP_USER` (new `sql/01_create/6_app_user.sql`); make one with `npm run hash-password -- <password>`.
- Heroku builds with `npm run build` and starts with the `Procfile`. Pushing to `main` redeploys once GitHub auto-deploy is turned on.

### Heroku database notes
The live app uses a configured signing secret. Use one secret for database setup and for the app that reads that database. Changing the app secret alone leaves the stored keys in place and causes publication to fail its key check.

JawsDB gives one fixed database. On this host, `npm run db:setup` uses that database and skips the `DROP DATABASE`, `CREATE DATABASE`, and `USE` lines in `build.sql`. To reload the live database (wipes the app data and signs users out):
```bash
heroku run "npm run db:setup -- --reset" -a sigil-primary-keys
heroku ps:restart -a sigil-primary-keys
```
Setup recreates the session table. The restart clears the app's in-memory registry and Merkle tree caches.

Run the role and grant script on self-managed MySQL 8.4. The JawsDB account lacks the privileges to create MySQL users and roles.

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
- `DISCLOSURE_PROOF.status` allows `'active'`, `'revoked'`, and `'expired'`.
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

- [Milestone4.pdf](Milestone4.pdf) is the submitted web app report. See [implementation notes](docs/implementation-notes.md) for the current behavior.

## Milestone 3 submission files

- `Milestone3.pdf`: the submitted Milestone 3 report.
- `COMMANDS.sql`: a real MySQL export containing all tables, data, views,
  routines and triggers, followed by the four tested application-query files.
  It can be imported by itself; no `SOURCE` dependencies are required.
- `docs/final-erd.pdf` / `docs/final-erd.png` (render with `python scripts/render_erd.py`, needs pymupdf) and `docs/final-erd.mmd`: final ERD for the report, all 17 tables.
- `docs/final-schema.md`: final schema statements matching the implementation.
- `report-evidence/`: actual MySQL schema/data/count outputs and test results.
- `docs/milestone3-review.md` records the rubric assessment and checklist from the Milestone 3 review.

The individual peer evaluation is submitted separately.

To refresh the SQL export and report evidence after a clean build:

```powershell
python scripts/build_submission.py --mysql "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe" --ask-password
python scripts/render_erd.py
```

The diagram renderer needs `reportlab`; the other scripts use Python's standard
library. Use `--port 33307` when connecting to the isolated validation server.

