CREATE TABLE IF NOT EXISTS CHECKPOINT_RECOVERY (
    recovery_id INT AUTO_INCREMENT PRIMARY KEY,
    checkpoint_id INT NOT NULL,
    public_key CHAR(64) NOT NULL,
    signature CHAR(128) NOT NULL,
    INDEX (checkpoint_id, recovery_id),
    FOREIGN KEY (checkpoint_id) REFERENCES MERKLE_CHECKPOINT(checkpoint_id)
);

DELIMITER $$

-- A key is fixed when a checkpoint is sealed. Older checkpoints keep using the
-- original UNIVERSITY.public_key. The publisher supplies the key it signed with
-- so a concurrent rotation cannot seal a checkpoint under a different key.
CREATE TRIGGER IF NOT EXISTS checkpoint_before_insert BEFORE INSERT ON MERKLE_CHECKPOINT
FOR EACH ROW
BEGIN
    IF NEW.signature NOT LIKE 'DEMO-ONLY%' OR @sigil_signing_key IS NOT NULL THEN
        SET NEW.signing_public_key = (SELECT COALESCE(signing_public_key, public_key)
                                      FROM UNIVERSITY WHERE university_id = NEW.university_id);
        IF @sigil_signing_key IS NOT NULL AND NOT (BINARY LOWER(NEW.signing_public_key) <=> BINARY @sigil_signing_key) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The university signing key changed. Try again.';
        END IF;
    END IF;
END$$

CREATE TRIGGER IF NOT EXISTS checkpoint_key_no_update BEFORE UPDATE ON MERKLE_CHECKPOINT
FOR EACH ROW
BEGIN
    IF NOT (NEW.signing_public_key <=> OLD.signing_public_key) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The checkpoint signing key cannot be changed';
    END IF;
END$$

CREATE TRIGGER IF NOT EXISTS checkpoint_recovery_no_update BEFORE UPDATE ON CHECKPOINT_RECOVERY
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Checkpoint recovery records cannot be changed';
END$$

CREATE TRIGGER IF NOT EXISTS checkpoint_recovery_no_delete BEFORE DELETE ON CHECKPOINT_RECOVERY
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Checkpoint recovery records cannot be deleted';
END$$

CREATE TRIGGER IF NOT EXISTS checkpoint_recovery_audit AFTER INSERT ON CHECKPOINT_RECOVERY
FOR EACH ROW
BEGIN
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (@sigil_actor, 'checkpoint_recovered', 'MERKLE_CHECKPOINT', NEW.checkpoint_id,
            JSON_OBJECT('public_key', NEW.public_key));
END$$

DELIMITER ;
