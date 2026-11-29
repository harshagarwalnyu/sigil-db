-- Drops every Sigil table and view so a database you can't DROP (e.g. JawsDB on Heroku)
-- can be rebuilt with the build.sql statements. WIPES ALL DATA. Not run by build.sql.
-- Order is reverse dependency order (children first), so it works even with FK checks on.
DROP VIEW IF EXISTS COURSE_CONTEXT;
DROP TABLE IF EXISTS APP_USER;
DROP TABLE IF EXISTS CORRECTION_REQUEST;
DROP TABLE IF EXISTS GRADE_DRAFT;
DROP TABLE IF EXISTS DISCLOSED_GRADE;
DROP TABLE IF EXISTS DISCLOSURE_PROOF;
DROP TABLE IF EXISTS GRADE;
DROP TABLE IF EXISTS ENROLLMENT;
DROP TABLE IF EXISTS STUDENT_PHONE;
DROP TABLE IF EXISTS VERIFIER;
DROP TABLE IF EXISTS COURSE;
DROP TABLE IF EXISTS MERKLE_CHECKPOINT;
DROP TABLE IF EXISTS INSTRUCTOR;
DROP TABLE IF EXISTS STUDENT;
DROP TABLE IF EXISTS UNIVERSITY;
-- Also drop the app's login sessions so no old cookie survives a rebuild.
-- Restart the web dyno afterwards (heroku ps:restart) so the table is recreated.
DROP TABLE IF EXISTS sessions;
