-- Registrar profile and account lifecycle writes. Grant EXECUTE on the public routines only.

DELIMITER $$

DROP PROCEDURE IF EXISTS set_account_active$$
CREATE PROCEDURE set_account_active(IN p_actor_user_id INT, IN p_target_user_id INT,
    IN p_active BOOLEAN, IN p_reason VARCHAR(500))
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_errno INT;
    DECLARE v_target_id INT;
    DECLARE v_disabled DATETIME;
    DECLARE v_archived DATETIME;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);
    IF p_active IS NULL OR (NOT p_active AND (p_reason IS NULL OR CHAR_LENGTH(TRIM(p_reason)) = 0)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51000;
    END IF;
    SELECT a.user_id, a.disabled_at, COALESCE(s.archived_at, i.archived_at)
        INTO v_target_id, v_disabled, v_archived
    FROM APP_USER a
    LEFT JOIN STUDENT s ON s.student_id = a.student_id
    LEFT JOIN INSTRUCTOR i ON i.instructor_id = a.instructor_id
    WHERE a.user_id = p_target_user_id
      AND ((a.role = 'student' AND s.university_id = v_university_id)
        OR (a.role = 'instructor' AND i.university_id = v_university_id))
    FOR UPDATE;
    IF v_target_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51004;
    END IF;
    IF p_active AND v_archived IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51011;
    END IF;
    IF p_active AND v_disabled IS NOT NULL THEN
        UPDATE APP_USER SET disabled_at = NULL WHERE user_id = v_target_id;
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (p_actor_user_id, 'account_reactivated', 'APP_USER', v_target_id,
                JSON_OBJECT('universityId', v_university_id, 'reason', p_reason));
    ELSEIF NOT p_active AND v_disabled IS NULL THEN
        UPDATE APP_USER SET disabled_at = NOW(), session_version = session_version + 1 WHERE user_id = v_target_id;
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (p_actor_user_id, 'account_deactivated', 'APP_USER', v_target_id,
                JSON_OBJECT('universityId', v_university_id, 'reason', p_reason));
    END IF;
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
END$$

DROP PROCEDURE IF EXISTS update_student_profile$$
CREATE PROCEDURE update_student_profile(IN p_actor_user_id INT, IN p_profile_id INT, IN p_patch JSON)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_errno INT;
    DECLARE v_profile_id INT;
    DECLARE v_archived DATETIME;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);
    SELECT student_id, archived_at INTO v_profile_id, v_archived
    FROM STUDENT WHERE student_id = p_profile_id AND university_id = v_university_id FOR UPDATE;
    IF v_profile_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51004;
    END IF;
    IF v_archived IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51011;
    END IF;
    IF (JSON_VALUE(p_patch, '$.netid') IS NOT NULL
        AND (CHAR_LENGTH(JSON_VALUE(p_patch, '$.netid')) <> 6
             OR NOT REGEXP_LIKE(JSON_VALUE(p_patch, '$.netid'), '^[a-z]{2}[0-9]{4}$', 'c')))
       OR JSON_VALUE(p_patch, '$.dateOfBirth' RETURNING DATE) > UTC_DATE() THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51000;
    END IF;
    UPDATE STUDENT SET
        first_name = IF(JSON_CONTAINS_PATH(p_patch, 'one', '$.firstName'), JSON_VALUE(p_patch, '$.firstName'), first_name),
        last_name = IF(JSON_CONTAINS_PATH(p_patch, 'one', '$.lastName'), JSON_VALUE(p_patch, '$.lastName'), last_name),
        email = IF(JSON_CONTAINS_PATH(p_patch, 'one', '$.email'), JSON_VALUE(p_patch, '$.email'), email),
        date_of_birth = IF(JSON_CONTAINS_PATH(p_patch, 'one', '$.dateOfBirth'), JSON_VALUE(p_patch, '$.dateOfBirth'), date_of_birth),
        netid = IF(JSON_CONTAINS_PATH(p_patch, 'one', '$.netid'), JSON_VALUE(p_patch, '$.netid'), netid)
    WHERE student_id = v_profile_id;
    IF ROW_COUNT() > 0 THEN
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (p_actor_user_id, 'student_updated', 'STUDENT', v_profile_id,
                JSON_OBJECT('universityId', v_university_id, 'fields',
                    JSON_OBJECT('firstName', JSON_CONTAINS_PATH(p_patch, 'one', '$.firstName'),
                                'lastName', JSON_CONTAINS_PATH(p_patch, 'one', '$.lastName'),
                                'email', JSON_CONTAINS_PATH(p_patch, 'one', '$.email'),
                                'dateOfBirth', JSON_CONTAINS_PATH(p_patch, 'one', '$.dateOfBirth'),
                                'netid', JSON_CONTAINS_PATH(p_patch, 'one', '$.netid'))));
    END IF;
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
END$$

DROP PROCEDURE IF EXISTS archive_student_profile$$
CREATE PROCEDURE archive_student_profile(IN p_actor_user_id INT, IN p_profile_id INT, IN p_reason VARCHAR(500))
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_errno INT;
    DECLARE v_profile_id INT;
    DECLARE v_archived DATETIME;
    DECLARE v_user_id INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);
    IF p_reason IS NULL OR CHAR_LENGTH(TRIM(p_reason)) = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51000;
    END IF;
    SELECT student_id, archived_at INTO v_profile_id, v_archived
    FROM STUDENT WHERE student_id = p_profile_id AND university_id = v_university_id FOR UPDATE;
    IF v_profile_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51004;
    END IF;
    IF v_archived IS NULL THEN
        IF EXISTS (SELECT 1 FROM ENROLLMENT e JOIN COURSE c ON c.course_id = e.course_id
                WHERE e.student_id = v_profile_id AND e.dropped_at IS NULL AND c.archived_at IS NULL
                  AND (c.submission_deadline IS NULL OR NOW() <= c.submission_deadline)
                  AND NOT EXISTS (
                      SELECT 1 FROM GRADE g WHERE g.student_id = e.student_id AND g.course_id = e.course_id
                  ) FOR SHARE) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51012;
        END IF;
        UPDATE STUDENT SET archived_at = NOW() WHERE student_id = v_profile_id;
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (p_actor_user_id, 'student_archived', 'STUDENT', v_profile_id,
                JSON_OBJECT('universityId', v_university_id, 'reason', p_reason));

        SELECT user_id INTO v_user_id FROM APP_USER WHERE student_id = v_profile_id FOR UPDATE;
        IF v_user_id IS NOT NULL THEN
            CALL set_account_active(p_actor_user_id, v_user_id, FALSE, p_reason);
        END IF;
    END IF;
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
END$$

DROP PROCEDURE IF EXISTS update_instructor_profile$$
CREATE PROCEDURE update_instructor_profile(IN p_actor_user_id INT, IN p_profile_id INT, IN p_patch JSON)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_errno INT;
    DECLARE v_profile_id INT;
    DECLARE v_archived DATETIME;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);
    SELECT instructor_id, archived_at INTO v_profile_id, v_archived
    FROM INSTRUCTOR WHERE instructor_id = p_profile_id AND university_id = v_university_id FOR UPDATE;
    IF v_profile_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51004;
    END IF;
    IF v_archived IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51011;
    END IF;
    UPDATE INSTRUCTOR SET
        first_name = IF(JSON_CONTAINS_PATH(p_patch, 'one', '$.firstName'), JSON_VALUE(p_patch, '$.firstName'), first_name),
        last_name = IF(JSON_CONTAINS_PATH(p_patch, 'one', '$.lastName'), JSON_VALUE(p_patch, '$.lastName'), last_name),
        email = IF(JSON_CONTAINS_PATH(p_patch, 'one', '$.email'), JSON_VALUE(p_patch, '$.email'), email),
        department = IF(JSON_CONTAINS_PATH(p_patch, 'one', '$.department'), JSON_VALUE(p_patch, '$.department'), department)
    WHERE instructor_id = v_profile_id;
    IF ROW_COUNT() > 0 THEN
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (p_actor_user_id, 'instructor_updated', 'INSTRUCTOR', v_profile_id,
                JSON_OBJECT('universityId', v_university_id, 'fields',
                    JSON_OBJECT('firstName', JSON_CONTAINS_PATH(p_patch, 'one', '$.firstName'),
                                'lastName', JSON_CONTAINS_PATH(p_patch, 'one', '$.lastName'),
                                'email', JSON_CONTAINS_PATH(p_patch, 'one', '$.email'),
                                'department', JSON_CONTAINS_PATH(p_patch, 'one', '$.department'))));
    END IF;
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
END$$

DROP PROCEDURE IF EXISTS archive_instructor_profile$$
CREATE PROCEDURE archive_instructor_profile(IN p_actor_user_id INT, IN p_profile_id INT, IN p_reason VARCHAR(500))
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_errno INT;
    DECLARE v_profile_id INT;
    DECLARE v_archived DATETIME;
    DECLARE v_user_id INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);
    IF p_reason IS NULL OR CHAR_LENGTH(TRIM(p_reason)) = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51000;
    END IF;
    SELECT instructor_id, archived_at INTO v_profile_id, v_archived
    FROM INSTRUCTOR WHERE instructor_id = p_profile_id AND university_id = v_university_id FOR UPDATE;
    IF v_profile_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51004;
    END IF;
    IF v_archived IS NULL THEN
        IF EXISTS (SELECT 1 FROM COURSE WHERE instructor_id = v_profile_id AND archived_at IS NULL FOR SHARE) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51013;
        END IF;
        UPDATE INSTRUCTOR SET archived_at = NOW() WHERE instructor_id = v_profile_id;
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (p_actor_user_id, 'instructor_archived', 'INSTRUCTOR', v_profile_id,
                JSON_OBJECT('universityId', v_university_id, 'reason', p_reason));

        SELECT user_id INTO v_user_id FROM APP_USER WHERE instructor_id = v_profile_id FOR UPDATE;
        IF v_user_id IS NOT NULL THEN
            CALL set_account_active(p_actor_user_id, v_user_id, FALSE, p_reason);
        END IF;
    END IF;
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
END$$

-- Lock the instructor during assignment so it cannot race profile archiving.
DROP TRIGGER IF EXISTS course_before_assign_insert$$
CREATE TRIGGER course_before_assign_insert BEFORE INSERT ON COURSE
FOR EACH ROW
BEGIN
    DECLARE v_archived DATETIME;
    SELECT archived_at INTO v_archived FROM INSTRUCTOR WHERE instructor_id = NEW.instructor_id FOR SHARE;
    IF v_archived IS NOT NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'This instructor is archived';
    END IF;
END$$

DROP TRIGGER IF EXISTS course_before_assign_update$$
CREATE TRIGGER course_before_assign_update BEFORE UPDATE ON COURSE
FOR EACH ROW
BEGIN
    DECLARE v_archived DATETIME;
    IF NEW.instructor_id <> OLD.instructor_id OR (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL) THEN
        SELECT archived_at INTO v_archived FROM INSTRUCTOR WHERE instructor_id = NEW.instructor_id FOR SHARE;
        IF v_archived IS NOT NULL THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'This instructor is archived';
        END IF;
    END IF;
END$$

DELIMITER ;
