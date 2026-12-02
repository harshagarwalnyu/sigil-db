The workspace permissions block writes to `../security-review/webadmin-spec.md`. The complete spec is below. I left the repository, sibling directory, and Git untouched.

# Sigil web administration spec

## 1. Website inventory

Route citations use `auth.ts` under `server/src/` and `student.ts`, `instructor.ts`, `registrar.ts`, and `public.ts` under `server/src/routes/`. Their API prefixes are mounted in `server/src/app.ts:64–68`. The current registrar pages are Home, Corrections, Publish, and Ledger (`client/src/App.tsx:185–188`).

**Gap** marks an operation proposed below. **By design** marks derived data, immutable history, or an operation reserved for another workflow or operator. Partial reads identify the missing administration surface.

| Entity and schema location | Create today | Read today | Update today | Deactivate today |
|---|---|---|---|---|
| `UNIVERSITY` · `1_khalid.sql:2` | Platform provisioning only | Public checkpoint identity and proof key, `public.ts:80,274`. **Gap** for registrar settings | **Gap** for display name. Key management is platform provisioning | Platform lifecycle decision |
| `INSTRUCTOR` · `1_khalid.sql:8` | **Gap** | Own display name and names in student history and registrar corrections, `auth.ts:221`, `student.ts:192`, `registrar.ts:42`. **Gap** for directory | **Gap** | **Gap** |
| `MERKLE_CHECKPOINT` · `1_khalid.sql:18` | Registrar publishes, `registrar.ts:131` | Public registry and registrar publish summary, `public.ts:80`, `registrar.ts:106` | Immutable by design | Immutable by design |
| `COURSE` · `1_khalid.sql:31` | **Gap** | Instructor courses and student transcript, `instructor.ts:12,56`, `student.ts:16,192`. **Gap** for registrar catalog | **Gap** | **Gap** |
| `STUDENT` · `2_mohammad.sql:2` | **Gap** | Own display name, instructor roster, registrar grade-linked data, and valid public proof identity, `auth.ts:221`, `instructor.ts:56`, `registrar.ts:42,152`, `public.ts:274`. **Gap** for directory | **Gap** | **Gap** |
| `VERIFIER` · `2_mohammad.sql:15` | Student can add an organization while creating a proof, `student.ts:253` | Organization picker and proof displays, `student.ts:220,320`, `public.ts:274` | Shared directory entry by design | Shared directory entry by design |
| `DISCLOSURE_PROOF` · `2_mohammad.sql:22` | Student creates, `student.ts:253` | Owner list and public token lookup, `student.ts:320`, `public.ts:273–274` | Revoke and replace for changes to recipients, contents, or expiry | Owner revokes, `student.ts:350`. Expiry job in `server/src/jobs.ts:20` |
| `STUDENT_PHONE` · `2_mohammad.sql:37` | Owner adds, `student.ts:132` | Owner lists, `student.ts:93` | **Gap** for atomic replacement. Add and remove are available | Owner removes, `student.ts:169` |
| `GRADE` · `3_pratyush.sql:4` | Instructor submits. Approved corrections append a row, `instructor.ts:154`, `registrar.ts:84` | Student transcript/history, instructor roster, registrar ledger, and proof, `student.ts:16,192`, `instructor.ts:56`, `registrar.ts:152`, `public.ts:274` | Academic values are immutable. Existing publish routine attaches seal metadata, `registrar.ts:131` | Immutable by design |
| `DISCLOSED_GRADE` · `3_pratyush.sql:36` | Proof creation attaches eligible grades, `student.ts:253` | Owner proof summary and public proof details, `student.ts:320`, `public.ts:274` | Replace the enclosing proof | Revoke the enclosing proof, `student.ts:350` |
| `ENROLLMENT` · `4_ui_support.sql:2` | **Gap** | Student transcript/history and instructor roster, `student.ts:16,192`, `instructor.ts:56`. **Gap** for registrar roster | **Gap** for re-enrollment. Course changes use drop and enroll | **Gap** for drop |
| `GRADE_DRAFT` · `4_ui_support.sql:11` | Instructor saves, `instructor.ts:88` | Instructor roster, `instructor.ts:56` | Instructor saves, `instructor.ts:88` | Instructor clears with `letter_grade: null`. Submission clears drafts, `instructor.ts:88,154` |
| `CORRECTION_REQUEST` · `4_ui_support.sql:21` | Instructor submits a pending request, `instructor.ts:259` | Instructor history and registrar queue, `instructor.ts:216`, `registrar.ts:42` | Registrar approves or rejects, `registrar.ts:84` | Workflow closes by decision, `registrar.ts:84`. A withdrawal state would require a separate policy decision |
| `COURSE_CONTEXT` · `5_views.sql:2` | Derived view | Used by transcript and ledger, `student.ts:16`, `registrar.ts:152` | Edit through `COURSE` | Archive through `COURSE` |
| `APP_USER` · `6_app_user.sql:4` | **Gap**. CLI hashes at `server/src/scripts/hashPassword.ts:1–14`, then SQL inserts | Own session and fixed demo list, `auth.ts:221`, `public.ts:113`. **Gap** for registrar account list | Login updates lockout counters, `auth.ts:134`. **Gaps** for unlock and reset | **Gap**. Logout ends one session, `auth.ts:212` |
| `AUDIT_LOG` · `7_platform.sql:7` | Login and DB-trigger events, e.g. `auth.ts:134`, `instructor.ts:154`, `registrar.ts:84,131`, `student.ts:253,350` | **Gap** for registrar activity history | Immutable by design | Immutable by design |
| `PROOF_VIEW` · `7_platform.sql:22` | Public lookup records a view, `public.ts:273–274`, insert at `public.ts:245` | Owner proof activity and counts, `student.ts:75,320` | Event record by design | Event record by design |
| `NOTIFICATION` · `7_platform.sql:33` | Grade correction and publication trigger it, `registrar.ts:84,131`, `sql/02_advanced/platform.sql:91,110` | Student inbox, `student.ts:41` | Student marks read, `student.ts:61`. Delivery job records channel and send time, `server/src/jobs.ts:29–63` | Mark read is the inbox action. Delivery history has no separate deactivation |

The `sessions` table is created outside `sql/01_create`. Sign-in creates and logout destroys session state. Password reset and account deactivation will invalidate all of the target’s sessions through the existing request guard. (`server/src/app.ts:36–50`, `server/src/auth.ts:51–81,194–224`)

## 2. Common API and audit rules

- Registrar routes below use the `/api/registrar` prefix and the existing `requireRole("registrar")` guard. Bind `U = req.session.user!.universityId`, requiring a non-null value. Never accept tenant or actor IDs from the browser. Scope reads, referenced IDs, and writes. Return the same `404` for missing and foreign IDs, `409` for conflicts within the caller’s permitted operation, and `400` for validation. Existing same-origin and `no-store` middleware covers these routes. (`server/src/routes/registrar.ts:10–11,14–25`, `server/src/app.ts:54–68`)
- All bodies are `z.object(...).strict()` unless a discriminated union is shown. `ID = z.number().int().min(1).max(2147483647)`. Path and query IDs use the coercing equivalent. `text(n) = z.string().trim().min(1).max(n)`. PATCH fields are optional with at least one required. `empty = z.object({}).strict()`. `reason = text(500)` is required where shown. GETs have no body. Lists use a validated ID cursor and `limit` from 1 to 100. Bind SQL values and use fixed allowlists for PATCH columns. (`server/src/http.ts:26–35`, `server/src/db.ts:16–28`)
- Wrap each mutation in `withActor(session.userId, ...)`. Extend `audit()` to accept a connection and tenant ID so the mutation and audit insert commit or roll back together. Its current pool-level insert would run outside the transaction. Add nullable `AUDIT_LOG.university_id` and an index on `(university_id, audit_id)`. Record action, entity, primary ID, and minimal structured details. Whitelist changed field names and IDs. Keep credentials, proof tokens, and personal field values out of audit and error logs. Use the existing triggers for actions they already log. (`server/src/db.ts:31–43,69–84`, `sql/02_advanced/platform.sql:79–168`)
- All new SQL uses explicit column lists. Migrate positional seed inserts and test fixtures when adding columns. After migrating `COURSE`, recreate `COURSE_CONTEXT` if its projection needs to expose the new field. Historical reads must continue to resolve archived rows. (`sql/01_create/5_views.sql:2–4`, `sql/03_seed/1_khalid.sql:15`, `sql/03_seed/4_ui_support.sql:47`)

## 3. Accounts

**Screen** · Registrar → Accounts lists student and instructor accounts, linked profiles, and active, locked, activation pending, or deactivated state. Create account offers an existing profile picker or a new profile form. Detail actions confirm unlock, reset, and deactivate. Initial scope is student and instructor. Creating or managing registrar accounts requires a separate explicit privilege and product decision.

**Tenant predicate** · For accounts, join `APP_USER a` to `STUDENT s` on `a.student_id` and to `INSTRUCTOR i` on `a.instructor_id`, using left joins. Require `(a.role='student' AND s.university_id=U) OR (a.role='instructor' AND i.university_id=U)`. The role/link CHECK requires `a.university_id` to be null for these roles. For mutations, select the target with this predicate `FOR UPDATE` inside the transaction, then write by the resulting `user_id`. Keep role, tenant and the linked profile immutable in this UI. (`sql/01_create/6_app_user.sql:4–24`)

| Route and Zod body | SQL and audit |
|---|---|
| `GET /accounts`, `GET /accounts/:id` | `SELECT` scoped `a.user_id, a.username, a.role, a.student_id, a.instructor_id, a.last_login_at, a.locked_until, a.disabled_at, a.activation_expires_at` and the profile display name. Exclude hashes and credentials from responses |
| `POST /accounts` · discriminated union on `role`, one branch for `student` and one for `instructor`. Each accepts `profile: z.union([strict({id: ID}), strict({create: StudentCreate or InstructorCreate})])` and optional `usernameStem` matching `[a-z0-9_]{3,20}` | Lock an active same-university profile, or insert one with `U` as described below. `INSERT INTO APP_USER (username,password_hash,role,student_id,instructor_id,activation_expires_at) VALUES (?,?,?,?,?,DATE_ADD(NOW(),INTERVAL 24 HOUR))`. Set the other role’s FK to null. Audit `account_created` and, if applicable, the profile’s create event in the same transaction. Return `201` with ID, username, and temporary password once |
| `POST /accounts/:id/unlock` · `{reason}` | `UPDATE APP_USER SET failed_logins=0,locked_until=NULL WHERE user_id=? AND disabled_at IS NULL`. Audit `account_unlocked` on change. An already unlocked row with zero failures is a success with no extra event. An inactive account returns `409` |
| `POST /accounts/:id/reset-password` · `{reason}` | Replace `password_hash` with a freshly salted bcrypt hash, set `activation_expires_at=DATE_ADD(NOW(),INTERVAL 24 HOUR)`, and clear both lockout fields. Require `disabled_at IS NULL`. Audit `account_password_reset`. Return the new temporary password once, after commit |
| `POST /accounts/:id/deactivate` · `{reason}` | `UPDATE APP_USER SET disabled_at=NOW() WHERE user_id=? AND disabled_at IS NULL`. Audit `account_deactivated` on change. A repeated request succeeds without adding an event. Keep the linked profile and historical records |

**Credentials and sessions**

- Add `APP_USER.disabled_at DATETIME NULL` and `activation_expires_at DATETIME NULL`. Both default to null for existing users. `locked_until` is a timed throttle. Check `disabled_at` in sign-in and `currentUser()` before permitting access. Treat a disabled account as a failed sign-in through the dummy-hash and ghost-lockout path. Hide disabled seed accounts from the demo list. Add active-account predicates to the account-backed SQL views so deactivation applies there too. (`server/src/auth.ts:45,51–68,142–178`, `server/src/routes/public.ts:113–125`, `sql/05_security/grants.sql:29–96`)
- Recommend a server-generated temporary password over a registrar-selected password. It avoids registrar password reuse and gives the user control of their permanent password. Generate 24 random bytes as base64url, hash with bcrypt cost **10**, and show the plaintext only in the success screen. Use `Cache-Control: no-store`, keep it in component memory, and clear it on dismissal or navigation. Give it to the user through a verified channel. If delivery or the response fails, issue a reset from Accounts. (`server/src/auth.ts:45`, `server/src/scripts/hashPassword.ts:10–14`, `sql/03_seed/5_app_user.sql:4–13`)
- Add `/activate` with `POST /api/auth/activate` and `{username: Username, temporaryPassword: Password, newPassword: Password}`. `Password` requires at least one character and at most 72 UTF-8 bytes. The new password requires at least 12 characters and must differ from the temporary password. Share login throttling, lockout, and generic error handling. Pending credentials cannot create a session through `/login`. After bcrypt verification, atomically `UPDATE APP_USER SET password_hash=?,activation_expires_at=NULL,failed_logins=0,locked_until=NULL WHERE user_id=? AND BINARY password_hash=BINARY ? AND disabled_at IS NULL AND activation_expires_at>NOW() AND (locked_until IS NULL OR locked_until<=NOW())`. Require one affected row, append `account_activated` with the user as actor, and send the user to sign in. Derive audit tenant from the linked profile. Only one concurrent exchange succeeds.
- Reset takes effect at commit. Existing sessions have a fingerprint of the previous hash and fail their next protected request. `GET /me` returns `user: null`. Deactivation uses the same guard. Guard the successful-login update with the hash observed before bcrypt and the active/permanent state, and guard stale failed-login updates with the observed hash and state so they cannot change a reset account’s counters. A request that already passed its guard may be in flight at commit. Recheck account state on the transaction connection for new privileged writes. (`server/src/auth.ts:30,51–68,164–175,194–225`)

**Username and duplicates**

- `Username = z.string().min(3).max(50).regex(/^[a-z0-9_]+$/).refine(s => !/[^a-z0-9_]/.test(s))`. Validate the entire stored string without trimming or Unicode normalization. Use the same canonical input for login, activation, and lockout keys. Preflight legacy usernames before enforcing login validation. Resolve any exceptions before cutover and add a matching DB CHECK. (`server/src/auth.ts:85–111`, `sql/01_create/6_app_user.sql:6–8`)
- Generate `u${U}_${stem}_${randomBytes(8).toString("hex")}` on the server, with `student` or `instructor` as the default stem. Keep global username uniqueness for sign-in and retry rare unique-key collisions internally. Never expose a username availability endpoint or let a caller probe an exact stored username via creation. A duplicate link to a scoped profile returns `409` with the same message for active and deactivated accounts. Roll back a new profile if account creation fails. Sanitize `ER_DUP_ENTRY` before it reaches the generic error logger. (`sql/01_create/6_app_user.sql:6–10`, `server/src/http.ts:76–79`)
- To prevent duplicate responses from revealing another university’s profile data, migrate `STUDENT.email/netid/student_number` and `INSTRUCTOR.email` from global uniqueness to unique indexes on `(university_id, field)`. Verify integrations that rely on global uniqueness before enabling profile writes. A generic conflict message alone still exposes whether a globally unique value was taken.

## 4. People, courses, and enrollment

### Student and instructor directories

**Screens** · Registrar → Students and Instructors. List, create, edit, archive, and open the linked account. Create-account can reuse each create form.

- `StudentCreate = {firstName: text(25), lastName: text(25), email: z.email().max(50), dateOfBirth: z.iso.date(), netid: text(25).nullish(), studentNumber: z.string().regex(/^[0-9]{9}$/).nullish()}`. Reject future birth dates. Check existing student-number conventions before enforcing digits for edits. `InstructorCreate = {firstName: text(100), lastName: text(100), email: z.email().max(255).nullish(), department: text(255).nullish()}`. Preserve existing nullable instructor names on reads and unrelated edits. (`sql/01_create/2_mohammad.sql:2–13`, `sql/01_create/1_khalid.sql:8–16`)
- `GET /students`, `/instructors`, `/students/:id`, `/instructors/:id` select explicit fields with `WHERE university_id=U`; limit the directory summaries to fields needed for lookup. `POST /students` and `/instructors` use their create schema and `INSERT` the validated columns plus `university_id=U`. Migrate `STUDENT.student_id` to `AUTO_INCREMENT`, retaining existing IDs and FKs. The instructor ID already auto-increments. Audit `student_created` or `instructor_created`.
- `PATCH /students/:id`, `/instructors/:id` use the corresponding nonempty partial create schema. `UPDATE <person> SET <allowed fields> WHERE <id>=? AND university_id=U AND archived_at IS NULL`. Audit `student_updated` or `instructor_updated`. Changes to names or email can affect current proof display or notification delivery because those routes join live profiles. (`server/src/routes/public.ts:174–184`, `server/src/jobs.ts:28–36`)
- `POST /students/:id/archive`, `/instructors/:id/archive` take `{reason}`. Add nullable `archived_at` to both tables. Lock the scoped profile and set `archived_at=NOW()`, disabling any linked account in the same transaction. Audit both changes. Refuse student archive while an active ungraded enrollment remains in an open course. Refuse instructor archive while assigned to an unarchived course. Archived profiles are ineligible for new accounts, course assignments, or enrollments. Preserve proof and ledger history. Keep account deactivation separately available when a login needs to end before academic work is complete.

### Course catalog

**Screens** · Registrar → Courses, with Create/Edit, Archive, and Roster. Scope through `COURSE.instructor_id → INSTRUCTOR.university_id`.

- `CourseCreate = {instructorId: ID, courseCode: text(50), title: text(255), creditHours: ID, term: text(50), section: text(10).default("001"), submissionDeadline: z.iso.datetime({offset:true}).nullable()}`. Validate term in the existing `Season YYYY` format while accepting legacy terms on reads. Convert deadline input to the same time basis as the DB’s `NOW()` and show the timezone in the form. Null means no deadline. (`server/src/db.ts:18–23`, `sql/01_create/1_khalid.sql:31–42`, `sql/02_advanced/ui_workflows.sql:60–63,93–96`)
- `GET /courses`, `/courses/:id` select through the instructor join `WHERE i.university_id=U`. `POST /courses` uses `CourseCreate`. Lock an active instructor in `U`, then `INSERT INTO COURSE (instructor_id,course_code,title,credit_hours,term,section,submission_deadline) VALUES (?,?,?,?,?,?,?)`. Respect the instructor/course code/term/section unique key and positive credits check. Audit `course_created`.
- `PATCH /courses/:id` uses the nonempty partial course schema without applying create defaults. Lock the scoped course, confirm any new instructor is active in `U`, then perform a parameterized `UPDATE` of allowlisted fields by locked ID. Freeze course code, title, credits, term, section and instructor after the first final grade. Reassign only before any enrollment exists. A deadline change must preserve the existing recorded grades and cannot reopen a course with final grades. Audit `course_updated`. The grade hash covers IDs and letter grade, while proofs and transcripts also display live course metadata. A term move can conflict with checkpoint membership. (`sql/02_advanced/platform.sql:31–39`, `sql/02_advanced/harsh.sql:44–52,114–120`, `server/src/routes/public.ts:205–216`)
- `POST /courses/:id/archive` takes `{reason}`. Add nullable `COURSE.archived_at`. `UPDATE COURSE SET archived_at=NOW() WHERE course_id=? AND archived_at IS NULL` after a scoped locking read. Refuse if an active enrollment still needs a final grade. Block new enrollment, draft saves, and original grade submission. Preserve historical reads, publication of existing grades, and corrections. Audit `course_archived`.

### Roster

- `GET /courses/:courseId/enrollments` joins `ENROLLMENT`, `STUDENT`, `COURSE`, and `INSTRUCTOR`, requiring both student and instructor university to equal `U`. Show active and dropped status and whether a draft or final grade exists.
- `POST /courses/:courseId/enrollments` takes `{studentId: ID}`. Scope and lock the active course and student in `U`. Use DB time and the existing boundary `submission_deadline IS NULL OR NOW() <= submission_deadline`. Insert `(student_id,course_id,enrolled_at)` with `NOW()` or, for a previously dropped row, `UPDATE ENROLLMENT SET dropped_at=NULL,enrolled_at=NOW() WHERE student_id=? AND course_id=? AND dropped_at IS NOT NULL`. An already active enrollment returns `409`. Audit `student_enrolled` or `student_reenrolled`, recording both IDs.
- `POST /courses/:courseId/enrollments/:studentId/drop` takes `{reason}`. Under the same scope, lock and deadline check, refuse if **any** final `GRADE` exists for the pair. Delete any unfinished `GRADE_DRAFT` using the existing grant, and `UPDATE ENROLLMENT SET dropped_at=NOW() WHERE student_id=? AND course_id=? AND dropped_at IS NULL` in the same transaction. Audit `student_dropped` with both IDs and whether a draft was cleared. Repeated drops are idempotent.
- Add `ENROLLMENT.dropped_at DATETIME NULL`. Keep the composite PK and both FKs. The existing insert trigger enforces same-university membership. Keep key columns out of UPDATE grants and add a reactivation trigger check for same tenant, active profiles/course, deadline, and absence of a final grade. Apply `dropped_at IS NULL` to roster counts, transcript, student course-history eligibility, draft writes, both original-submission routines, and `my_roster`. (`sql/01_create/4_ui_support.sql:2–18`, `sql/02_advanced/ui_workflows.sql:10–18,52–119`, `server/src/routes/student.ts:16,192`, `server/src/routes/instructor.ts:12,56,88,154`, `sql/05_security/grants.sql:55–64`)
- Acquire `withLock(db, "sigil-ids:grade", ...)` before starting course-edit/archive and roster-write transactions, matching instructor saves and submission, registrar correction, and publication. Recheck scope, assignment, archive state and eligibility after the lock. Use course row locks consistently in any supported routine that can be called outside those API paths. Serialize profile archive against new assignment/enrollment with the profile row lock and a consistent lock order. Retry transient deadlocks only for transactions confirmed rolled back. (`server/src/db.ts:48–58`, `server/src/routes/instructor.ts:96,164–179`, `server/src/routes/registrar.ts:89–92`, `server/src/publish.ts:13–17`)

## 5. Remaining gaps and workflow boundaries

- **University settings.** `GET /university` and `PATCH /university` with `{name: text(255)}`. `SELECT university_id,name,public_key FROM UNIVERSITY WHERE university_id=U`; update only `name` by `U`. Respect the global unique name constraint, audit `university_renamed`, and clear the public registry cache after commit. University creation, retirement, and signing-key lifecycle require a platform owner and a separate trust/onboarding design. A registrar’s existing university scope cannot authorize provisioning another university. Preserve historical keys for signature verification. (`sql/01_create/1_khalid.sql:2–6`, `server/src/routes/public.ts:80–110`, `server/src/signing.ts:23–32`, `server/src/publish.ts:50–54`)
- **Administration activity.** Registrar → Activity, `GET /audit` with validated cursor, limit, and optional action enum. `SELECT audit_id,occurred_at,actor_user_id,action,entity,entity_id,detail FROM AUDIT_LOG WHERE university_id=U AND audit_id<? ORDER BY audit_id DESC LIMIT ?`. Start with the scoped administration events defined here. Existing unscoped rows remain platform-visible. Add tenant attribution to future existing login and trigger events if needed, using the event target at write time. Do not rewrite historical audit rows. (`sql/01_create/7_platform.sql:7–18`, `sql/02_advanced/platform.sql:79–89`)
- **Phone replacement.** Student → Contact phone numbers, `PUT /api/student/phones` with `{oldNumber: text(20), newNumber: text(20)}`. Use the student’s session ID and derive university from that student row. Lock the student, reuse existing phone normalization and legacy matching, and replace the owned row with `DELETE` plus `INSERT` in one transaction. A duplicate rolls back with `409`. Preserve the five-number limit and audit `student_phone_replaced` without either number. (`server/src/routes/student.ts:104–183`, `sql/01_create/2_mohammad.sql:37–48`)
- **Shared verifier and proof records.** Continue selecting or creating organizations as a student during proof creation. Verifier rows are global and can be referenced by multiple universities, so global edits and retirement need a separately authorized platform directory workflow. Student proof replacement uses the existing create and revoke actions. Revocation is irreversible and expiry remains automatic. (`sql/01_create/2_mohammad.sql:15–35`, `server/src/routes/student.ts:253–314,350–359`, `sql/02_advanced/ui_workflows.sql:20–33`)
- **Ledger and events.** No new grade, checkpoint, proof-view, or audit rewrite/delete endpoints. Grade corrections go through the existing request, decision, and publication workflow. Publication’s existing seal attachment is the sole grade-row update exception. Notifications retain their existing mark-read workflow. (`sql/02_advanced/ui_workflows.sql:35–50,124–165`, `sql/02_advanced/harsh.sql:88–132,236–308`, `sql/02_advanced/platform.sql:58–89`)

## 6. Database grants and checks

Add or extend only these column-level grants for `role_app` in `sql/05_security/grants.sql:119–146`. Existing SELECT, routine, login-state, draft, and session-store privileges already cover the other operations.

| Table | New INSERT columns | New UPDATE columns |
|---|---|---|
| `APP_USER` | `username, password_hash, role, student_id, instructor_id, activation_expires_at` | `password_hash, activation_expires_at, disabled_at` |
| `STUDENT` | `university_id, first_name, last_name, email, date_of_birth, netid, student_number` | `first_name, last_name, email, date_of_birth, netid, student_number, archived_at` |
| `INSTRUCTOR` | `university_id, first_name, last_name, email, department` | `first_name, last_name, email, department, archived_at` |
| `COURSE` | `instructor_id, course_code, title, credit_hours, term, section, submission_deadline` | Same fields plus `archived_at` |
| `ENROLLMENT` | `student_id, course_id, enrolled_at` | `dropped_at, enrolled_at` |
| `UNIVERSITY` | — | `name` |
| `AUDIT_LOG` | Add `university_id` to the existing column list | — |

Omit `APP_USER.university_id` from INSERT. With its default null and role/link CHECK, the service cannot insert a registrar via this grant. Omit UPDATE on account identity, role, and links and on tenant ownership of profile rows. These are service-account privileges. The API enforces tenant isolation and same-tenant course reassignment.

In `scripts/check_security.py:55–70,131–186`:

- Add `allowed("sigil_app", ...)` checks for every new INSERT/UPDATE shape, with rollback fixtures or zero-row statements. Include account activation, audit insert with tenant ID, and dropping/re-enrolling via UPDATE. Replace the existing `password_hash` denial at line 168 with an allow check.
- Add `denied(...)` for INSERT into `APP_USER` with `university_id`, updates of username/role/link/tenant columns, profile and course PK updates, enrollment key updates, `UNIVERSITY.public_key` updates, and DELETE of the new admin entities. Assert UPDATE/DELETE denial separately for `GRADE`, `AUDIT_LOG`, `MERKLE_CHECKPOINT`, and `PROOF_VIEW`. Retain denials for direct correction inserts and extra routine execution.
- Verify the account shape CHECK rejects a registrar INSERT using the permitted columns. Check this as a constraint failure, separately from permission-denied checks. Check real `registrar1`, `student1`, and `instructor1` MySQL users still cannot mutate the new tables or read `APP_USER.password_hash`. Confirm account-backed views stop returning private rows for a disabled fixture account. Reapply grants and rerun the checks.

## 7. Tests to add in `server/test/api.test.ts`

Extend the existing sign-in, role guard, and role-screen suites at lines 51, 150, and 410. Use independent cookie agents and fixtures in two universities.

- `registrar creates an account for an existing student and a new instructor with bcrypt cost 10`
- `account creation rejects a registrar role and rolls back profile creation on a duplicate`
- `account creation validates canonical usernames and keeps foreign profiles and accounts out of reach`
- `same profile creation data in another university does not reveal a conflict`
- `temporary credentials expire, cannot sign in, and can be exchanged exactly once`
- `registrar unlock clears the lock and failed attempts only for a scoped active account`
- `password reset invalidates two existing sessions and rejects the old password`
- `disabled accounts cannot sign in, use existing sessions, or receive a new temporary password`
- `login racing a reset or deactivation cannot establish a usable stale session`
- `account mutations and their audit events commit together without recording credentials`
- `registrar writes reject other roles, foreign IDs, and cross-site requests`
- `registrar edits scoped profiles and archives them only when academic obligations allow it`
- `registrar creates and edits a course with a local instructor and preserves graded course metadata`
- `registrar archives a completed course without hiding its ledger or blocking publication and correction`
- `registrar enrolls, drops with a draft, and re-enrolls before the deadline`
- `enrollment actions reject foreign students, closed courses, and drops with a final grade`
- `drop racing single or full-roster submission leaves enrollment and grade state consistent`
- `dropped enrollments are excluded from rosters and draft and original-grade submissions`
- `registrar activity returns only explicitly attributed events from the session university`
- `student replaces an owned phone atomically and keeps the old number on duplicate failure`

## 8. Implementation order and size

| Order | Deliverable | Estimated changed lines |
|---|---|---:|
| 1 | Preflight legacy usernames and identifiers. Add lifecycle columns, allocation and uniqueness migrations, seed fixes, and migration verification | 150–250 |
| 2 | Add transactional auditing, scoped API foundations, and account creation, activation, unlock, reset, and deactivation. Build Accounts UI | 550–850 |
| 3 | Add directory, course, and roster APIs and screens. Update all enrollment readers and submission paths in the same release | 700–1,100 |
| 4 | Add university settings, administration activity, and phone replacement | 200–350 |
| 5 | Finalize column grants and run DB privilege, API, and browser acceptance checks | 350–600 |

Estimate **1,950–3,150 changed lines**, including tests. Highest-risk areas are changing globally unique profile identifiers, rolling out account state with consistent login/session checks across instances, and coordinating drop with drafts and both grading paths. Deploy and verify schema and routines before enabling dependent screens. Test on self-managed MySQL 8.4 as `sigil_app`. The repo states that JawsDB cannot apply the role/user setup, so verify effective production credentials separately. (`sql/05_security/grants.sql:3–4`)
