# Implementation decisions

MySQL 8.4 is the implementation target. [Milestone 4](../Milestone4.pdf) is the
submitted web app report. These notes describe the current app and database.

Courses require an instructor and derive their university through that instructor.
COURSE does not store university_id, addressing the Milestone 1 redundancy
feedback. COURSE_CONTEXT is a view joining COURSE to INSTRUCTOR. University addresses
from the earlier overview are outside the implemented schema; UNIVERSITY stores
the ID, name, and public key. STUDENT_PHONE and DISCLOSED_GRADE are the two
additional relations supporting the eight core entities. ENROLLMENT, GRADE_DRAFT
and CORRECTION_REQUEST support the roster, saved drafts and approval screens, making
13 stored relations in the Milestone 3 model. Milestone 4 added APP_USER, AUDIT_LOG,
PROOF_VIEW and NOTIFICATION for the web app, making 17 tables in the submitted
schema. [Database setup](../scripts/db-setup.mjs) also creates the runtime
`sessions` table. A reset drops and recreates it, so users sign in again.

Grade content is append-only: corrections insert a new row, and deletion is
blocked. There is exactly one permitted metadata update: an unpublished grade
may receive its checkpoint_id and zero-based leaf_index together. The checkpoint
must match the course university and term, and the index must be in range and
unique within that checkpoint. No grade content may change during sealing.
This is an explicit exception to the older blanket prohibition on UPDATE.

Seed leaf hashes use SHA-256 of the UTF-8 string
`grade_id|student_id|course_id|letter_grade|salt`. Parents hash the concatenated
raw 32-byte child hashes, not their hexadecimal text. A one-leaf tree's root is
that leaf hash. Larger trees duplicate an unpaired final child at each level.
Leaves are ordered by leaf_index, starting at zero. Checkpoint 1 has two leaves
(original grade 1 and correction 11); the correction was recorded before that
checkpoint's publication. Checkpoint 11 has two Spring 2026 grades; the other
seed checkpoints each have one leaf. Proof 1 reveals two current grades while
withholding another, demonstrating a genuine subset of a multi-course transcript.

The raw SQL seed has fixed salts, `keyN` keys, and `DEMO-ONLY` signatures.
Database setup replaces those keys and signatures with Ed25519 public keys and
signatures derived from `SIGNING_SECRET`. Seed salts stay fixed. The grade
submission and correction routines generate random salts for new grades.
The local app and setup can use the public demo secret. The live app uses a
configured secret. Production startup and setup require a value of at least 32
characters and reject the public demo value.

[publish.ts](../server/src/publish.ts) holds a MySQL lock for the term and
university and shares the grade ID lock with grade writers. It checks the grade
count and version when the registrar supplies them, signs the root, and checks
the signature against the university's stored public key.
[`publish_checkpoint`](../sql/02_advanced/harsh.sql) recomputes the root from the
grades it seals and rolls back on a mismatch. The application checks the
signature before it calls the procedure.

`is_proof_valid` checks active status, expiration, nonempty disclosure,
ownership, publication, and current grade version. The
[lookup route](../server/src/routes/public.ts) checks validity again while
reading the grades and after it builds the Merkle paths. It uses the MySQL
clock for expiry. It reconstructs each tree from ordered leaf hashes, including
superseded leaves, and returns the paths for disclosed grades.
The [browser verifier](../client/src/merkle.ts) checks the leaf hashes, Merkle
paths, registry roots, and Ed25519 signatures with the keys from Sigil. An
independent university identity check requires a public key from a trusted
source.

A proof checked offline can establish inclusion in a signed historical
checkpoint. Checks for a current grade or revocation require fresh state.
New links use `/verify#t=<token>`. [student.ts](../server/src/routes/student.ts)
generates a base64url token from 24 random bytes and stores its 64-character
SHA-256 hex hash in `DISCLOSURE_PROOF.share_token`. Seed tokens are predictable
fixtures. [Verify.tsx](../client/src/pages/Verify.tsx) sends the token in the
body of `POST /api/public/proofs/lookup`. The old GET lookup remains available
for existing callers. Both methods use the same rate limit and view insert.
The insert skips a view when the same proof and outcome already have a row
from the last minute.

Drafts are separate from final grades. The [instructor route](../server/src/routes/instructor.ts)
calls `submit_course_grades` for a first submission that covers the full roster.
It uses a transaction for partial submissions and leaves students with no grade
in the batch open. `review_correction` records the decision on a pending
request and appends a grade on approval. [db.ts](../server/src/db.ts) supplies
ID allocation and named locks for writes.

The [security section](../README.md#security) maps the application checks and
MySQL grants to their source files. The [grant script](../sql/05_security/grants.sql)
uses scoped views, restricted writes, and individual routine grants on
self-managed MySQL. The hosted JawsDB account cannot create users and roles.
