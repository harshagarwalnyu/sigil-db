# Sigil query performance

## SQL inventory

Locations point to the first SQL line where practical. The application uses mysql2's `query` interface, either directly or through the typed wrapper at `server/src/db.ts:26`. Searches included both the wrapper and member calls. SQL embedded inside a larger statement is listed with its parent.

| Location | Statements and access paths |
| --- | --- |
| `server/src/auth.ts:55` | Session revalidation selects the account by its primary key. |
| `server/src/auth.ts:94`, `server/src/auth.ts:106` | Get the username column's collation once from the data dictionary. Compute a collation-aware username weight for throttling, without reading app rows. |
| `server/src/auth.ts:163` | Login selects by unique username and joins the linked student or instructor by primary key. |
| `server/src/auth.ts:186`, `server/src/auth.ts:193`, `server/src/auth.ts:216` | Increment failures and conditionally lock the account, re-read lock state, and clear failures and record successful login. All use the account primary key. |
| `server/src/db.ts:37`, `server/src/db.ts:41`, `server/src/db.ts:50`, `server/src/db.ts:57` | Set/clear the audit actor and acquire/release named workflow locks. |
| `server/src/db.ts:64`, `server/src/db.ts:77` | Read maximum primary-key ID on GRADE, DISCLOSURE_PROOF or VERIFIER, and append an AUDIT_LOG event. MySQL can find each maximum at the end of the primary-key index. |
| `server/src/jobs.ts:21`, `server/src/jobs.ts:28`, `server/src/jobs.ts:43`, `server/src/jobs.ts:63` | Call proof expiry, select unsent notifications plus student/grade/course details, claim a notification, or release its claim. The queue uses the sent-at index. Claims and releases use the primary key. |
| `server/src/publish.ts:13`, `server/src/publish.ts:20`, `server/src/publish.ts:34`, `server/src/publish.ts:50`, `server/src/publish.ts:55`, `server/src/publish.ts:59` | Acquire the publication lock, read ordered pending leaves, get the next checkpoint version from the unique university/term/version key, get the university public key by primary key, call publication and release the lock. |
| `server/src/routes/student.ts:21` | Transcript starts with the student's enrollment PK prefix, joins course, grade and checkpoint, and checks for newer versions using unique `supersedes_grade_id`. |
| `server/src/routes/student.ts:45`, `server/src/routes/student.ts:66`, `server/src/routes/student.ts:79` | List student notifications, mark unread notifications as read, and list recent proof views. The student/read index and proof/time index scope these to one student's records. |
| `server/src/routes/student.ts:97`, `server/src/routes/student.ts:126`, `server/src/routes/student.ts:138`, `server/src/routes/student.ts:141`, `server/src/routes/student.ts:142`, `server/src/routes/student.ts:149`, `server/src/routes/student.ts:155`, `server/src/routes/student.ts:157`, `server/src/routes/student.ts:177`, `server/src/routes/student.ts:182` | List/read phones, start a transaction, lock student, count and insert phone, commit/rollback, and delete by canonical or normalized number. Student and phone primary keys scope the reads and writes. |
| `server/src/routes/student.ts:198`, `server/src/routes/student.ts:207` | Get one enrolled course and read the grade versions for that student/course. The grade pair index scopes the history and the supersession key checks freshness. |
| `server/src/routes/student.ts:225`, `server/src/routes/student.ts:232` | List a student's current sealed grades and the full verifier directory. The grades use the student index prefix and unique supersession key. The directory returns every verifier and sorts by organization name. |
| `server/src/routes/student.ts:263`, `server/src/routes/student.ts:267`, `server/src/routes/student.ts:272`, `server/src/routes/student.ts:281`, `server/src/routes/student.ts:290`, `server/src/routes/student.ts:296`, `server/src/routes/student.ts:304`, `server/src/routes/student.ts:306`, `server/src/routes/student.ts:309` | Start proof-creation transaction. Read verifier by PK or unique email, optionally insert verifier, insert proof, insert disclosures from selected current sealed grade PKs, validate proof, commit/rollback. |
| `server/src/routes/student.ts:324`, `server/src/routes/student.ts:355` | List proofs with status, disclosed courses and indexed view counts, then revoke an individual proof by PK. Listing starts at the proof's student FK index. |
| `server/src/routes/instructor.ts:17`, `server/src/routes/instructor.ts:45`, `server/src/routes/instructor.ts:62` | List courses with indexed enrollment/grade counts, check one owned course by PK and fetch its roster. The roster uses the enrollment course FK, both enrollment/draft PK columns, the grade pair index and the unique supersession key. |
| `server/src/routes/instructor.ts:97`, `server/src/routes/instructor.ts:101`, `server/src/routes/instructor.ts:109`, `server/src/routes/instructor.ts:115`, `server/src/routes/instructor.ts:118`, `server/src/routes/instructor.ts:129`, `server/src/routes/instructor.ts:131` | Draft transaction, lock an open course, verify enrollment and absence of final grade, delete draft or upsert it via INSERT SELECT, commit/rollback. Checks use course, enrollment and grade pair keys. |
| `server/src/routes/instructor.ts:166`, `server/src/routes/instructor.ts:172`, `server/src/routes/instructor.ts:179`, `server/src/routes/instructor.ts:182`, `server/src/routes/instructor.ts:185`, `server/src/routes/instructor.ts:191`, `server/src/routes/instructor.ts:193`, `server/src/routes/instructor.ts:202`, `server/src/routes/instructor.ts:203`, `server/src/routes/instructor.ts:205` | Find already-graded students, count enrolled and graded rows, call bulk course submission or start partial submission. Lock course, set salt, insert hashed grades from indexed enrollment pairs, clear drafts, commit/rollback. |
| `server/src/routes/instructor.ts:222`, `server/src/routes/instructor.ts:231`, `server/src/routes/instructor.ts:268`, `server/src/routes/instructor.ts:279` | List current sealed grades and pending-request flags, list instructor requests and recent decisions, check one correction target, insert request. The instructor FK scopes history. Grade/status checks use the grade PK, supersession key and status/grade key. |
| `server/src/routes/registrar.ts:20`, `server/src/routes/registrar.ts:29` | Aggregate grades by term and count pending requests. University scope comes through instructor/course, and pending requests have a status/grade index. |
| `server/src/routes/registrar.ts:48`, `server/src/routes/registrar.ts:56`, `server/src/routes/registrar.ts:57`, `server/src/routes/registrar.ts:59`, `server/src/routes/registrar.ts:62`, `server/src/routes/registrar.ts:65`, `server/src/routes/registrar.ts:92` | In a read-only snapshot list pending and recent decided requests using shared joins, then commit/rollback. Call correction review for the write. |
| `server/src/routes/registrar.ts:111`, `server/src/routes/registrar.ts:158` | Publication dashboard groups grades and looks up latest checkpoints. Ledger joins student/course/checkpoint, classifies by unique supersession key, applies optional term, text and entry-type filters, and sorts newest-first before limiting to 5,000. |
| `server/src/routes/public.ts:97`, `server/src/routes/public.ts:121`, `server/src/routes/public.ts:137` | Registry list with optional university/term/IDs, demo accounts by unique usernames, and proof-tree leaves ordered by the checkpoint/leaf-index key. |
| `server/src/routes/public.ts:178`, `server/src/routes/public.ts:204`, `server/src/routes/public.ts:234`, `server/src/routes/public.ts:245` | Proof token lookup, conditional disclosed-grade lookup, final validity check, and deduped view insert. The token is unique, disclosure is keyed by proof and grade, and recent views use proof/time. |
| `server/src/app.ts:44`, `node_modules/express-mysql-session/index.js:162`, `node_modules/express-mysql-session/index.js:218`, `node_modules/express-mysql-session/index.js:261`, `node_modules/express-mysql-session/index.js:281`, `node_modules/express-mysql-session/index.js:366`, `node_modules/express-mysql-session/schema.sql:1` | The session store creates the table if necessary, reads/upserts/touches/deletes by session PK, and periodically deletes expired rows by expiry. Its administrative list/count/clear-all methods are outside Sigil's runtime calls. |
| `client/src/pages/RegistrarLedger.tsx:122`, `client/src/pages/RegistrarLedger.tsx:134` | All five sort choices and CSV serialization use the same fetched ledger rows. There is no separate export SQL or sort-specific request. |

| Database object and location | Statements and access paths |
| --- | --- |
| `sql/01_create/5_views.sql:2` | `COURSE_CONTEXT` joins COURSE and INSTRUCTOR on instructor ID. This mergeable view keeps university scoping available to the optimizer. |
| `sql/02_advanced/harsh.sql:28` (reads at `sql/02_advanced/harsh.sql:36`, `sql/02_advanced/harsh.sql:45`, `sql/02_advanced/harsh.sql:56`, `sql/02_advanced/harsh.sql:64`, `sql/02_advanced/harsh.sql:75`) | Grade insert trigger checks same university, checkpoint scope/bounds, original grade absence, predecessor equality and absence of a newer revision. These probe primary, grade-pair or unique supersession keys. |
| `sql/02_advanced/harsh.sql:91`, `sql/02_advanced/harsh.sql:115`, `sql/02_advanced/harsh.sql:126` | Grade update trigger permits sealing only and checks checkpoint/course scope and slot bounds by key. Grade delete trigger rejects the write without a table read. |
| `sql/02_advanced/harsh.sql:139`, `sql/02_advanced/harsh.sql:151`, `sql/02_advanced/harsh.sql:161`, `sql/02_advanced/harsh.sql:166` | `is_proof_valid` reads proof by PK, counts disclosures by proof prefix, and counts bad disclosures via grade PK and unique supersession checks. It short-circuits when the proof is missing, inactive, expired or empty. |
| `sql/02_advanced/harsh.sql:183`, `sql/02_advanced/harsh.sql:197`, `sql/02_advanced/harsh.sql:200`, `sql/02_advanced/harsh.sql:202` | `merkle_root_of` opens and fetches its ordered leaf cursor from the checkpoint/leaf-index key, then computes SHA-256 parent hashes. |
| `sql/02_advanced/harsh.sql:236`, `sql/02_advanced/harsh.sql:252`, `sql/02_advanced/harsh.sql:263`, `sql/02_advanced/harsh.sql:267`, `sql/02_advanced/harsh.sql:269`, `sql/02_advanced/harsh.sql:280`, `sql/02_advanced/harsh.sql:284`, `sql/02_advanced/harsh.sql:290`, `sql/02_advanced/harsh.sql:292`, `sql/02_advanced/harsh.sql:297`, `sql/02_advanced/harsh.sql:310`, `sql/02_advanced/harsh.sql:320`, `sql/02_advanced/harsh.sql:322` | `publish_checkpoint` counts waiting grades, allocates version, inserts checkpoint, opens and fetches one ordered cursor, seals each grade by PK, checks no stragglers and validates the root, commits and returns checkpoint metadata. The exception handler rolls back. |
| `sql/02_advanced/ui_workflows.sql:10`, `sql/02_advanced/ui_workflows.sql:13`, `sql/02_advanced/ui_workflows.sql:20`, `sql/02_advanced/ui_workflows.sql:35`, `sql/02_advanced/ui_workflows.sql:38`, `sql/02_advanced/ui_workflows.sql:44` | Enrollment insert checks university by student/course PK. Proof update validates state using OLD/NEW. Correction request insert checks grade/course ownership, sealed status and latest revision via keys. |
| `sql/02_advanced/ui_workflows.sql:52`, `sql/02_advanced/ui_workflows.sql:58`, `sql/02_advanced/ui_workflows.sql:59`, `sql/02_advanced/ui_workflows.sql:60`, `sql/02_advanced/ui_workflows.sql:66`, `sql/02_advanced/ui_workflows.sql:69`, `sql/02_advanced/ui_workflows.sql:70` | Single-grade routine is available in the database. It checks owned, open enrollment, inserts the hashed grade, deletes its draft and commits or rolls back. The app uses the batch route and its partial-roster equivalent. |
| `sql/02_advanced/ui_workflows.sql:75`, `sql/02_advanced/ui_workflows.sql:87`, `sql/02_advanced/ui_workflows.sql:91`, `sql/02_advanced/ui_workflows.sql:92`, `sql/02_advanced/ui_workflows.sql:94`, `sql/02_advanced/ui_workflows.sql:97`, `sql/02_advanced/ui_workflows.sql:98`, `sql/02_advanced/ui_workflows.sql:108`, `sql/02_advanced/ui_workflows.sql:110`, `sql/02_advanced/ui_workflows.sql:113`, `sql/02_advanced/ui_workflows.sql:118`, `sql/02_advanced/ui_workflows.sql:119` | Bulk submit transaction verifies course and roster counts, validates the JSON batch against enrollment pairs, loops over the bounded JSON cursor, inserts hashed grades, clears course drafts and commits or rolls back. |
| `sql/02_advanced/ui_workflows.sql:124`, `sql/02_advanced/ui_workflows.sql:135`, `sql/02_advanced/ui_workflows.sql:136`, `sql/02_advanced/ui_workflows.sql:137`, `sql/02_advanced/ui_workflows.sql:151`, `sql/02_advanced/ui_workflows.sql:155`, `sql/02_advanced/ui_workflows.sql:161`, `sql/02_advanced/ui_workflows.sql:164` | Correction-review transaction locks the request/grade, checks registrar scope, optionally inserts a hashed correction grade, updates the request status and commits or rolls back. |
| `sql/02_advanced/platform.sql:31`, `sql/02_advanced/platform.sql:48`, `sql/02_advanced/platform.sql:63`, `sql/02_advanced/platform.sql:69`, `sql/02_advanced/platform.sql:75` | Grade hash, checkpoint immutability and audit append-only triggers validate row values or reject writes without scanning a table. The baseline's separate seal-bounds trigger also recounted checkpoint leaves on every update. |
| `sql/02_advanced/platform.sql:84`, `sql/02_advanced/platform.sql:91`, `sql/02_advanced/platform.sql:94`, `sql/02_advanced/platform.sql:104`, `sql/02_advanced/platform.sql:108`, `sql/02_advanced/platform.sql:117`, `sql/02_advanced/platform.sql:126`, `sql/02_advanced/platform.sql:135`, `sql/02_advanced/platform.sql:144`, `sql/02_advanced/platform.sql:154` | After-write triggers append audit events for grades, checkpoints, requests and proofs, plus notifications for published originals or corrections. |
| `sql/02_advanced/platform.sql:162`, `sql/02_advanced/platform.sql:164`, `sql/02_advanced/platform.sql:166`, `sql/02_advanced/platform.sql:175` | Expiry range-updates active proofs and returns the affected count. The scheduled event calls the same procedure as the app job. |

## Fixture and method

- MySQL 8.4.9 on the dedicated local server at port 3403. Reset and load the demo schema, then run `npm run db:scale -- --students 20000`. The loader reuses its 10 universities and adds 20,000 students, 1,000 instructors, 4,000 courses across 8 synthetic term labels, 120,000 enrollments, 100,000 grades, 30,000 proofs, 200,000 views and 20,000 session records. There are 94,000 originals, 4,000 first corrections and 2,000 second corrections. Trigger records and synthetic login events bring AUDIT_LOG to 300,000 rows. Demo seed rows remain.
- The synthetic IDs and values are repeatable, with timestamps relative to the load for expiry-sensitive tables. Each 500-row batch runs all foreign keys, checks and triggers. The generator establishes enrollment, uses the course's instructor and university, gives each grade a unique ID and computes the same UTF-8 `SHA2(CONCAT_WS('|', grade_id, student_id, course_id, letter_grade, salt), 256)` checked by MySQL. Correction layers are inserted in predecessor order.
- The bulk equivalent of publication creates 70 signed checkpoints and inserts their leaves in the same ascending grade-ID slots used by the app. The transaction checks every root with `merkle_root_of` and every checkpoint's leaf count before commit. It also validates a synthetic proof. Direct sealed inserts produce the same published-original and corrected-grade notifications. They do not produce the intermediate `grade_sealed` audit events that an online publication does. The fixture fills audit volume with synthetic logins and leaves one term per university unpublished for the end-to-end benchmark.
- Run `node --env-file-if-exists=.env scripts/measure-performance.mjs` against a freshly scaled database with statement history enabled. It emits JSON Lines with raw iterator plans, engine-reported `ROWS_EXAMINED` and actual statement time. Times use the median of five executions after one warm-up. DML samples roll back after each run. Read the same median sample for both reported columns. Append `--publish` to measure one full publication at the end. That call commits a new checkpoint and the same fixture must be reloaded to repeat it.
- The main samples use the first synthetic student, course, proof and university. Term-filtered ledger and registry queries use Spring 2027. Publication uses Fall 2030, except for the already-sealed Spring 2027 count. The two proof disclosures and 200 expired sessions make the fixed-size and range plans easy to reproduce.
- `EXPLAIN ANALYZE` measures the SQL iterators. The timing table uses actual statement-event time, which also captures work outside those iterators. For single-table mutations MySQL 8.4.9 can show the static DML plan, and the harness runs `EXPLAIN ANALYZE` on the equivalent row selector. The dedupe insert has an iterator plan and a separate range-probe plan. For stored functions and procedures, the harness reports inner query plans and times the real invocation. Full publication uses per-thread `Handler_read%` deltas to count engine read requests across nested work. These include index probes and cursor reads and are a different metric from rows examined. Query latency excludes HTTP, bcrypt, React, browser CSV serialization and network round trips, except that the full publication wall time includes one client round trip.

## Before and after on MySQL 8.4.9

| Query | Before rows examined | Before ms | After rows examined | After ms |
| --- | ---: | ---: | ---: | ---: |
| Login | 1 | 0.165 | 1 | 0.643 |
| currentUser | 1 | 0.075 | 1 | 0.375 |
| Session store, lookup | 1 | 0.077 | 1 | 0.222 |
| Session store, expiry sweep | 20,000 | 10.554 | 200 | 9.313 |
| Student transcript | 33 | 0.428 | 33 | 1.124 |
| Instructor roster | 135 | 0.494 | 135 | 0.873 |
| Ledger, unfiltered (all five UI sorts and CSV) | 34,918 | 68.685 | 34,918 | 228.301 |
| Ledger, term | 5,805 | 10.218 | 5,805 | 40.572 |
| Ledger, search NetID | 29,326 | 40.057 | 29,326 | 163.993 |
| Ledger, search first name | 30,898 | 50.255 | 30,898 | 230.560 |
| Ledger, search last name | 29,414 | 55.582 | 29,414 | 166.531 |
| Ledger, search full name | 29,341 | 43.169 | 29,341 | 261.873 |
| Ledger, search course | 29,537 | 48.551 | 29,537 | 250.369 |
| Ledger, search grade ID | 29,326 | 41.664 | 29,326 | 94.017 |
| Ledger, type Original | 34,918 | 63.403 | 34,918 | 186.909 |
| Ledger, type Correction | 30,319 | 55.505 | 30,319 | 141.266 |
| Ledger, type Superseded | 30,519 | 53.277 | 30,519 | 130.519 |
| Ledger, term + search + type | 4,655 | 7.285 | 4,655 | 13.908 |
| Registry, all | 172 | 0.438 | 172 | 1.107 |
| Registry, university | 18 | 0.228 | 18 | 0.524 |
| Registry, term | 30 | 0.235 | 30 | 0.428 |
| Registry, university + term | 2 | 0.161 | 2 | 0.693 |
| Registry, IDs | 6 | 0.261 | 6 | 0.675 |
| Proof lookup, token | 8 | 0.422 | 8 | 0.932 |
| Proof lookup, disclosed grades | 28 | 0.942 | 28 | 1.598 |
| is_proof_valid (function) | 8 | 0.264 | 8 | 0.702 |
| is_proof_valid, proof row | 1 | 0.081 | 1 | 0.317 |
| is_proof_valid, count | 2 | 0.095 | 2 | 0.198 |
| is_proof_valid, bad grades | 4 | 0.175 | 4 | 0.487 |
| PROOF_VIEW dedupe, new | 9 | 0.424 | 9 | 0.954 |
| PROOF_VIEW dedupe, repeat | 1 | 0.132 | 1 | 0.212 |
| PROOF_VIEW dedupe, range probe | 1 | 0.134 | 1 | 0.252 |
| Notification job | 80 | 0.409 | 80 | 0.803 |
| Notification claim | 1 | 0.544 | 1 | 0.703 |
| expire_proofs (call) | 0 | 13.974 | 0 | 39.959 |
| expire_proofs, update | 600 | 15.216 | 600 | 42.747 |
| Publish, pending leaves | 2,905 | 4.947 | 2,905 | 5.325 |
| Publish, pending count | 1,705 | 3.219 | 1,705 | 0.910 |
| Publish, pending count in sealed term | 1,805 | 3.023 | 505 | 1.141 |
| Publish, seal candidates | 2,905 | 3.136 | 2,905 | 2.508 |
| Publish, legacy next minimum | 1,705 | 3.232 | 1,705 | 1.596 |
| Publish / proof tree, checkpoint leaf scan | 1,300 | 2.932 | 1,300 | 5.938 |
| Publish, merkle_root_of (function) | 1,301 | 42.724 | 1,301 | 132.095 |

The expiry `CALL` wrapper reports zero examined rows. The underlying UPDATE and its trigger work are shown separately. The legacy next-minimum row measures the retired SQL on both schemas to show what the index alone would do. Timing shifted across runs even on identical point-lookup plans. Rows examined and iterator access paths give the more stable comparison.

| Full publication, 1,200 grades | Before engine read requests | Before wall ms | After engine read requests | After wall ms |
| --- | ---: | ---: | ---: | ---: |
| University 1, Fall 2030 | — | 7,081.760 | 12,781 | 1,629.138 |
| University 2, Fall 2030 | 2,959,913 | 19,104.095 | 12,769 | 963.622 |

The university 1 baseline timing was captured before the handler-counter probe was added. The paired university 2 run measures the same number of leaves and reports comparable counters. Each full call committed and verified its checkpoint root.

## Why the plans make sense

- The login, session-store lookup and session revalidation each examine one row. The transcript starts with six synthetic enrollments and the roster with one course's enrollments. The existing grade pair and supersession indexes bound their join work. Sorting these short result sets is cheap.
- The registry sorts the result by university name, parsed academic year/season, and checkpoint version. The whole-registry request returns all checkpoints. Filtered plans use the existing checkpoint keys, including an exact university/term lookup in the measured term plan and primary-key ranges for selected IDs.
- The proof token is unique. Validation touches two disclosure rows and uses the grade PK and unique supersession key. The existing `idx_view_proof_time` plan applies both proof ID and the one-minute range before testing the outcome, so the 200,000-row table needs no extra key for dedupe. The checkpoint/leaf-index unique key already gives `merkle_root_of` and the proof tree their leaves in order.
- The notification worker uses `idx_notification_unsent` with the implicit InnoDB PK suffix and stops at 20 jobs. The resulting 80 examined rows are 20 jobs plus three PK joins per job. `idx_proof_status_expiry` limits the expiry update to 300 matching proofs out of 30,000 synthetic proofs. The update's 600 examined rows include the trigger's work.
- Ledger uses the university's instructor/course keys, then joins grades by course. An exact term reduces the grade candidates to one university-term before the sort. A global grade-time index would walk grades from all universities to serve a single registrar. The candidate COURSE indexes tested here also lost to the existing covering instructor-led key. The database returns up to 5,000 rows in newest-first order, then React applies recorded time, student, course, term or grade ID sorting and serializes the same rows to CSV as requested.
- Ledger's substring search applies leading-wildcard `LIKE` across student and course fields, including a concatenated full name. B-trees cannot seek to an arbitrary infix. The exact grade-ID comparison also sits behind a cast and the same OR, so it uses the scoped ledger pass. A prefix-search API could use column indexes. A token-based FULLTEXT option would require per-table indexes and candidate merging, or a search projection. Either option changes match semantics, so this pass preserves the current API.
- Publication's old `MIN(grade_id)` was repeated once per seal plus one final check. Even with the composite index, the first minimum over the 1,200 candidates still examines the same number of rows as before. The old trigger also recounted the growing checkpoint for each grade. A single ordered cursor keeps the same grade-ID and leaf-index order. The upper bound in `grade_before_update`, the nonnegative check and unique `(checkpoint_id, leaf_index)` ensure that a checkpoint of size *n* has at most *n* distinct slots, so the repeated count was redundant. The procedure retains its transaction, checks that all candidates were sealed, and recomputes the root before commit.
- `SHOW INDEX` confirmed that `idx_grade_course_checkpoint` took over from InnoDB's implicit single-column course FK index. GRADE keeps the same number of indexes. The replacement is wider and must be updated when a grade is sealed. AUDIT_LOG gains zero indexes, so every append keeps the same index maintenance. The session index adds maintenance on touch and expiry changes in exchange for the smaller periodic delete.

## Verification

- `npm run typecheck` and `npm run build` passed.
- With `DB_HOST=127.0.0.1`, `DB_PORT=3403`, `DB_USER=root` and an empty password, `npm run db:setup -- --reset` passed. The default Vitest pool hit Windows `spawn EPERM`. `npm test -- --pool=threads` passed all 66 tests across 4 files.
- A second reset after the tests restored the demo seed before the final scale load and measurements. The loader refused both production mode and a non-local URL before connecting.
- A separate query found zero mismatched leaf hashes across the 100,000 synthetic grade rows. Sample valid, expired and revoked proofs returned 1, 0 and 0 from `is_proof_valid`.

## What to say in the presentation

- With 100,000 synthetic grades and 200,000 proof views, login and session revalidation still examined one row each. A repeated proof view also examined one row.
- An expiry index cut session cleanup from 20,000 examined rows to 200, a 100× reduction.
- Sealing 1,200 grades for one term went from 2,959,913 engine read requests to 12,769 after replacing the repeated scans with an ordered cursor and existing slot constraints.
- The exact term filter cut the ledger from 34,918 examined rows to 5,805. Substring searches without a term still examined about 29,000–31,000 rows, and all five browser sorts and CSV shared the database result.
