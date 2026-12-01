-- Schema changes for an existing Sigil database. Each ALTER is atomic in MySQL 8
-- and guarded so the release can retry after a partial upgrade.
-- Legacy date conversion is a separate manual step. See README.md.

SET SESSION time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS sessions (
    session_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
    expires INT UNSIGNED NOT NULL,
    data MEDIUMTEXT COLLATE utf8mb4_bin
) DEFAULT CHARACTER SET utf8mb4;

CREATE TABLE IF NOT EXISTS LOGIN_ATTEMPT (
    username_key BINARY(32) PRIMARY KEY,
    failed_logins INT UNSIGNED NOT NULL,
    locked_until DATETIME NULL
);

SET @round_one_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'VERIFIER' AND column_name = 'owner_student_id'
), 'DO 0', 'ALTER TABLE VERIFIER
    DROP INDEX contact_email,
    ADD COLUMN owner_student_id INT NULL,
    ADD UNIQUE KEY uq_directory_email ((IF(owner_student_id IS NULL, contact_email, NULL))),
    ADD FOREIGN KEY (owner_student_id) REFERENCES STUDENT(student_id)');
PREPARE round_one_alter FROM @round_one_ddl;
EXECUTE round_one_alter;
DEALLOCATE PREPARE round_one_alter;

SET @round_one_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'MERKLE_CHECKPOINT' AND index_name = 'idx_checkpoint_university_term_id'
), 'DO 0', 'ALTER TABLE MERKLE_CHECKPOINT
    ADD INDEX idx_checkpoint_term_id (term, checkpoint_id),
    ADD INDEX idx_checkpoint_university_id (university_id, checkpoint_id),
    ADD INDEX idx_checkpoint_university_term_id (university_id, term, checkpoint_id)');
PREPARE round_one_alter FROM @round_one_ddl;
EXECUTE round_one_alter;
DEALLOCATE PREPARE round_one_alter;
