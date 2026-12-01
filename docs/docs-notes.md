# Documentation refresh

## README.md

- Added Pratyush's frontend UX work to the role table. Described the shared
  components, NYU violet theme, transcript and roster filters, GPA summary,
  and in-place refreshes.
- Updated the Heroku post-deploy command and the local Node.js requirement.
  Explained how setup signs the seed checkpoints and creates the session table.
- Updated the demo sign-in label and account instructions. Named Salim Arfoui
  and the four seeded NYU Tandon courses. Updated the student, instructor,
  and registrar steps to match the current buttons and confirmation prompts.
  Explained the one-time link display, fragment format, sample proof expiry,
  and recorded proof views.
- Updated both Milestone 5 security rows and the sort, search, and filter row.
- Completed the environment table with runtime and database settings, session
  and signing secrets, proxy trust, origin checks, demo mode, mail, and login
  limits. Corrected the default sender and explained what demo mode controls.
- Recorded the discovered test count of 66 cases in four files. Listed the
  API and database, CSV, phone, and proof-link counts and the CI checks.
- Added a security table with source links for cookies, account and role
  checks, passwords, lockout, login and lookup limits, CSRF, proxy trust,
  input and SQL handling, proof tokens, duplicate view handling, signing,
  database permissions, and session setup. Replaced the old blanket SQL and
  session statements and clarified API logging and token masking.
- Documented the configured signing secret on the live app, the stored key
  check, the effects of a reset, and the reason to restart after a live reset.
  Specified where to run the database grant script.
- Clarified the app timer and optional MySQL event for proof expiry. Added
  `expired` to the list of proof statuses in the SQL section.
- Linked the submitted Milestone 4 report and the current implementation notes.
  Identified the Milestone 3 assessment and checklist as historical.

## docs/

- [implementation-notes.md](implementation-notes.md) now describes the submitted
  schema and runtime session table, the seed and configured signing keys,
  publication locks and checks, proof verification and lookup, token storage,
  duplicate views, draft and final grade transactions, and database grants.
  It links the Milestone 4 report and the README security map.
- [final-schema.md](final-schema.md) explains the stored proof token hash and
  adds the runtime session table outside the 17 submitted relations.
- [milestone3-review.md](milestone3-review.md) dates the assessment and checklist
  to Milestone 3. It replaces the stale web app status with the current
  capabilities and links the report and security map.
- [nyu-course-sources.md](nyu-course-sources.md) names Salim Arfoui and links
  the seed files for the NYU Tandon demo.
- This file records the refresh.

## Checks

- Compared the README and docs with the changes from `1e67161` to `HEAD`
  and read the current source and seed files.
- Counted `it(` declarations and confirmed the count with the Vitest list
  command using `--configLoader native`.
