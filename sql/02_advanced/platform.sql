-- Milestone 4 platform routines (Harsh)
-- 1. TRIGGERS   audit_log_no_update / audit_log_no_delete  (AUDIT_LOG is append-only)
-- 2. TRIGGERS   grade_after_insert / grade_after_update     (audit + student notifications)
-- 3. TRIGGERS   checkpoint_after_insert, request_after_insert / request_after_update,
--               proof_after_insert / proof_after_update      (audit)
-- 4. PROCEDURE  expire_proofs()  + EVENT expire_proofs_hourly
-- The app sets @sigil_actor (APP_USER.user_id) on its connection before a signed-in
-- write (withActor in server/src/db.ts); the triggers copy it into AUDIT_LOG.
-- It is NULL for seed data and scheduled jobs.

DROP TRIGGER IF EXISTS audit_log_no_update;
DROP TRIGGER IF EXISTS audit_log_no_delete;
DROP TRIGGER IF EXISTS grade_after_insert;
DROP TRIGGER IF EXISTS grade_after_update;
DROP TRIGGER IF EXISTS checkpoint_after_insert;
DROP TRIGGER IF EXISTS request_after_insert;
DROP TRIGGER IF EXISTS request_after_update;
DROP TRIGGER IF EXISTS proof_after_insert;
DROP TRIGGER IF EXISTS proof_after_update;
DROP PROCEDURE IF EXISTS expire_proofs;
DROP EVENT IF EXISTS expire_proofs_hourly;
DROP TRIGGER IF EXISTS grade_hash_check;
DROP TRIGGER IF EXISTS grade_seal_bounds;
DROP TRIGGER IF EXISTS checkpoint_before_update;
DROP TRIGGER IF EXISTS checkpoint_before_delete;

DELIMITER $$

-- A grade's leaf hash must really be the hash of its fields (same formula the
-- verifier uses), byte for byte. Rows always carry an explicit grade_id.
CREATE TRIGGER grade_hash_check BEFORE INSERT ON GRADE
FOR EACH ROW FOLLOWS grade_before_insert
BEGIN
    IF NEW.grade_id IS NULL OR NEW.grade_id <= 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='A grade needs an explicit grade_id (it is part of the hash)';
    END IF;
    IF BINARY NEW.leaf_hash <> BINARY SHA2(CONCAT_WS('|', NEW.grade_id, NEW.student_id, NEW.course_id,
                                                      NEW.letter_grade, NEW.salt), 256) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='leaf_hash does not match the grade fields';
    END IF;
END$$

-- Sealing can only fill a free slot inside the checkpoint's declared size,
-- so nothing can be added to a checkpoint after it was published.
CREATE TRIGGER grade_seal_bounds BEFORE UPDATE ON GRADE
FOR EACH ROW FOLLOWS grade_before_update
BEGIN
    IF NEW.checkpoint_id IS NOT NULL AND OLD.checkpoint_id IS NULL AND (
           NEW.leaf_index >= (SELECT leaf_count FROM MERKLE_CHECKPOINT WHERE checkpoint_id = NEW.checkpoint_id)
        OR (SELECT COUNT(*) FROM GRADE WHERE checkpoint_id = NEW.checkpoint_id)
           >= (SELECT leaf_count FROM MERKLE_CHECKPOINT WHERE checkpoint_id = NEW.checkpoint_id)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='This checkpoint is full; publish a new version instead';
    END IF;
END$$

-- Published checkpoints are permanent. The only allowed change is replacing a
-- DEMO-ONLY placeholder signature with a real one (db:setup signs the seed data).
CREATE TRIGGER checkpoint_before_update BEFORE UPDATE ON MERKLE_CHECKPOINT
FOR EACH ROW
BEGIN
    IF NOT (    OLD.signature LIKE 'DEMO-ONLY%'
            AND NEW.checkpoint_id <=> OLD.checkpoint_id
            AND NEW.university_id <=> OLD.university_id
            AND BINARY NEW.term <=> BINARY OLD.term
            AND NEW.version_no <=> OLD.version_no
            AND BINARY NEW.root_hash <=> BINARY OLD.root_hash
            AND NEW.leaf_count <=> OLD.leaf_count
            AND NEW.published_at <=> OLD.published_at) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Published checkpoints cannot be changed';
    END IF;
END$$

CREATE TRIGGER checkpoint_before_delete BEFORE DELETE ON MERKLE_CHECKPOINT
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Published checkpoints cannot be deleted';
END$$

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON AUDIT_LOG
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The audit log is append-only';
END$$

CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON AUDIT_LOG
FOR EACH ROW
BEGIN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The audit log is append-only';
END$$

CREATE TRIGGER grade_after_insert AFTER INSERT ON GRADE
FOR EACH ROW
BEGIN
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (@sigil_actor,
            IF(NEW.supersedes_grade_id IS NULL, 'grade_recorded', 'grade_corrected'),
            'GRADE', NEW.grade_id,
            JSON_OBJECT('student_id', NEW.student_id, 'course_id', NEW.course_id,
                        'supersedes_grade_id', NEW.supersedes_grade_id));
    IF NEW.supersedes_grade_id IS NOT NULL THEN
        INSERT INTO NOTIFICATION (student_id, grade_id, kind)
        VALUES (NEW.student_id, NEW.grade_id, 'grade_corrected');
    ELSEIF NEW.checkpoint_id IS NOT NULL THEN
        INSERT INTO NOTIFICATION (student_id, grade_id, kind)
        VALUES (NEW.student_id, NEW.grade_id, 'grade_published');
    END IF;
END$$

-- Publishing sets checkpoint_id on a pending grade: that is the "grade published" moment.
CREATE TRIGGER grade_after_update AFTER UPDATE ON GRADE
FOR EACH ROW
BEGIN
    IF OLD.checkpoint_id IS NULL AND NEW.checkpoint_id IS NOT NULL THEN
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (@sigil_actor, 'grade_sealed', 'GRADE', NEW.grade_id,
                JSON_OBJECT('checkpoint_id', NEW.checkpoint_id, 'leaf_index', NEW.leaf_index));
        IF NEW.supersedes_grade_id IS NULL THEN
            INSERT INTO NOTIFICATION (student_id, grade_id, kind)
            VALUES (NEW.student_id, NEW.grade_id, 'grade_published');
        END IF;
    END IF;
END$$

CREATE TRIGGER checkpoint_after_insert AFTER INSERT ON MERKLE_CHECKPOINT
FOR EACH ROW
BEGIN
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (@sigil_actor, 'checkpoint_published', 'MERKLE_CHECKPOINT', NEW.checkpoint_id,
            JSON_OBJECT('university_id', NEW.university_id, 'term', NEW.term,
                        'version_no', NEW.version_no, 'root_hash', NEW.root_hash));
END$$

CREATE TRIGGER request_after_insert AFTER INSERT ON CORRECTION_REQUEST
FOR EACH ROW
BEGIN
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (@sigil_actor, CONCAT('correction_', NEW.status), 'CORRECTION_REQUEST', NEW.request_id,
            JSON_OBJECT('grade_id', NEW.grade_id));
END$$

CREATE TRIGGER request_after_update AFTER UPDATE ON CORRECTION_REQUEST
FOR EACH ROW
BEGIN
    IF NOT (OLD.status <=> NEW.status) THEN
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (@sigil_actor, CONCAT('correction_', NEW.status), 'CORRECTION_REQUEST', NEW.request_id,
                JSON_OBJECT('grade_id', NEW.grade_id, 'approved_grade_id', NEW.approved_grade_id));
    END IF;
END$$

CREATE TRIGGER proof_after_insert AFTER INSERT ON DISCLOSURE_PROOF
FOR EACH ROW
BEGIN
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (@sigil_actor, 'proof_created', 'DISCLOSURE_PROOF', NEW.proof_id,
            JSON_OBJECT('student_id', NEW.student_id, 'verifier_id', NEW.verifier_id,
                        'expires_at', NEW.expires_at));
END$$

CREATE TRIGGER proof_after_update AFTER UPDATE ON DISCLOSURE_PROOF
FOR EACH ROW
BEGIN
    IF NOT (OLD.status <=> NEW.status) THEN
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (@sigil_actor, CONCAT('proof_', NEW.status), 'DISCLOSURE_PROOF', NEW.proof_id,
                JSON_OBJECT('from', OLD.status, 'expires_at', NEW.expires_at));
    END IF;
END$$

-- Marks active proofs past their expiry date as 'expired'. is_proof_valid already
-- refuses them; this keeps the stored status accurate for lists and reports.
CREATE PROCEDURE expire_proofs()
BEGIN
    UPDATE DISCLOSURE_PROOF SET status = 'expired'
    WHERE status = 'active' AND expires_at <= UTC_TIMESTAMP();
    SELECT ROW_COUNT() AS expired;
END$$

DELIMITER ;

-- Runs inside MySQL when event_scheduler is ON. The app also calls expire_proofs()
-- every 10 minutes, so hosts that don't allow events still stay accurate.
CREATE EVENT expire_proofs_hourly
ON SCHEDULE EVERY 1 HOUR
DO CALL expire_proofs();
