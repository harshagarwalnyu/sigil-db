-- Each ALTER is atomic. Skip completed changes when a release retries.
SET @round_two_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'UNIVERSITY' AND column_name = 'signing_public_key'
), 'DO 0', 'ALTER TABLE UNIVERSITY ADD COLUMN signing_public_key CHAR(64) NULL');
PREPARE round_two_alter FROM @round_two_ddl;
EXECUTE round_two_alter;
DEALLOCATE PREPARE round_two_alter;

SET @round_two_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'MERKLE_CHECKPOINT' AND column_name = 'signing_public_key'
), 'DO 0', 'ALTER TABLE MERKLE_CHECKPOINT
    ADD COLUMN signing_public_key CHAR(64) NULL,
    ADD INDEX idx_checkpoint_root_id (root_hash, checkpoint_id)');
PREPARE round_two_alter FROM @round_two_ddl;
EXECUTE round_two_alter;
DEALLOCATE PREPARE round_two_alter;

SET @round_two_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'VERIFIER' AND column_name = 'directory_visible'
), 'DO 0', 'ALTER TABLE VERIFIER ADD COLUMN directory_visible BOOLEAN NOT NULL DEFAULT FALSE');
PREPARE round_two_alter FROM @round_two_ddl;
EXECUTE round_two_alter;
DEALLOCATE PREPARE round_two_alter;

SET @round_two_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'LOGIN_ATTEMPT' AND column_name = 'reap_after'
), 'DO 0', 'ALTER TABLE LOGIN_ATTEMPT
    ADD COLUMN reap_after DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD INDEX idx_login_reap (reap_after)');
PREPARE round_two_alter FROM @round_two_ddl;
EXECUTE round_two_alter;
DEALLOCATE PREPARE round_two_alter;

-- Legacy account counters have no last-attempt time. Keep current locks.
UPDATE LOGIN_ATTEMPT SET reap_after = locked_until WHERE locked_until > reap_after;
UPDATE APP_USER SET failed_logins = 0, locked_until = NULL
WHERE locked_until IS NULL OR locked_until <= NOW();

SOURCE sql/03_seed/public_verifiers.sql;
SOURCE sql/02_advanced/checkpoint_recovery.sql;
