-- Registrar account writes. The app role can execute only the six entry points.

DELIMITER $$

-- Standalone calls own their transaction. An explicit caller transaction lets
-- profile and account creation commit together. Any failure rolls back the write.
DROP PROCEDURE IF EXISTS account_write_begin$$
CREATE PROCEDURE account_write_begin(OUT p_owns_transaction BOOLEAN)
SQL SECURITY DEFINER
BEGIN
    -- MySQL rejects SET TRANSACTION with 1568 while a transaction is active.
    DECLARE CONTINUE HANDLER FOR 1568 SET p_owns_transaction = FALSE;
    SET p_owns_transaction = TRUE;
    SET TRANSACTION READ WRITE;
    IF p_owns_transaction THEN
        START TRANSACTION;
    END IF;
END$$

-- Preserve only the application error number and discard raw database messages.
DROP PROCEDURE IF EXISTS account_write_failed$$
CREATE PROCEDURE account_write_failed(IN p_errno INT)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_errno INT;
    ROLLBACK;
    SET v_errno = CASE
        WHEN p_errno = 1062 THEN 51009
        WHEN p_errno IN (1205, 1213, 51003, 51004, 51009, 51010, 51011, 51012, 51013) THEN p_errno
        ELSE 51000
    END;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = v_errno;
END$$

DROP PROCEDURE IF EXISTS account_registrar_scope$$
CREATE PROCEDURE account_registrar_scope(IN p_actor_user_id INT, OUT p_university_id INT)
SQL SECURITY DEFINER
BEGIN
    SET p_university_id = NULL;
    SELECT university_id INTO p_university_id FROM APP_USER
    WHERE user_id = p_actor_user_id AND role = 'registrar' AND disabled_at IS NULL FOR SHARE;
    IF p_university_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51003;
    END IF;
END$$

DROP PROCEDURE IF EXISTS account_check_hash$$
CREATE PROCEDURE account_check_hash(IN p_hash TEXT)
SQL SECURITY DEFINER
BEGIN
    IF p_hash IS NULL OR CHAR_LENGTH(p_hash) <> 60
       OR NOT REGEXP_LIKE(p_hash, '^[$]2[aby][$]10[$][./A-Za-z0-9]{53}$', 'c') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51000;
    END IF;
END$$

DROP PROCEDURE IF EXISTS account_lock_target$$
CREATE PROCEDURE account_lock_target(
    IN p_target_user_id INT, IN p_university_id INT, OUT p_needs_unlock BOOLEAN
)
SQL SECURITY DEFINER
BEGIN
    SET p_needs_unlock = NULL;
    SELECT a.failed_logins <> 0 OR a.locked_until IS NOT NULL INTO p_needs_unlock
    FROM APP_USER a
    LEFT JOIN STUDENT s ON s.student_id = a.student_id
    LEFT JOIN INSTRUCTOR i ON i.instructor_id = a.instructor_id
    WHERE a.user_id = p_target_user_id
      AND ((a.role = 'student' AND s.university_id = p_university_id)
        OR (a.role = 'instructor' AND i.university_id = p_university_id))
    FOR UPDATE;
    IF p_needs_unlock IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51004;
    END IF;
    IF EXISTS (SELECT 1 FROM APP_USER WHERE user_id = p_target_user_id AND disabled_at IS NOT NULL FOR UPDATE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51010;
    END IF;
END$$

DROP PROCEDURE IF EXISTS create_student_account$$
CREATE PROCEDURE create_student_account(
    IN p_actor_user_id INT, IN p_username VARCHAR(50), IN p_hash TEXT, IN p_student_id INT
)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_user_id INT;
    DECLARE v_profile_id INT;
    DECLARE v_errno INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);
    CALL account_check_hash(p_hash);

    SELECT student_id INTO v_profile_id FROM STUDENT
    WHERE student_id = p_student_id AND university_id = v_university_id FOR UPDATE;
    IF v_profile_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51004;
    END IF;

    IF EXISTS (SELECT 1 FROM STUDENT WHERE student_id = v_profile_id AND archived_at IS NOT NULL FOR UPDATE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51011;
    END IF;

    INSERT INTO APP_USER (username, password_hash, role, student_id)
    VALUES (p_username, p_hash, 'student', v_profile_id);
    SET v_user_id = LAST_INSERT_ID();
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (p_actor_user_id, 'account_created', 'APP_USER', v_user_id,
            JSON_OBJECT('universityId', v_university_id, 'profileId', v_profile_id, 'role', 'student'));
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
    SELECT v_user_id AS user_id;
END$$

DROP PROCEDURE IF EXISTS create_student_profile$$
CREATE PROCEDURE create_student_profile(
    IN p_actor_user_id INT, IN p_first VARCHAR(25), IN p_last VARCHAR(25),
    IN p_email VARCHAR(50), IN p_dob DATE, IN p_netid TEXT, OUT p_student_id INT
)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_allocation_lock INT;
    DECLARE v_errno INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);

    IF p_netid IS NOT NULL AND (CHAR_LENGTH(p_netid) <> 6
       OR NOT REGEXP_LIKE(p_netid, '^[a-z]{2}[0-9]{4}$', 'c')) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51000;
    END IF;
    -- Serialize student ID allocation across all universities through commit.
    SELECT university_id INTO v_allocation_lock FROM UNIVERSITY ORDER BY university_id LIMIT 1 FOR UPDATE;
    SET p_student_id = 0;
    SELECT student_id INTO p_student_id FROM STUDENT ORDER BY student_id DESC LIMIT 1 FOR UPDATE;
    SET p_student_id = p_student_id + 1;
    INSERT INTO STUDENT (student_id, university_id, first_name, last_name, email, date_of_birth, netid)
    VALUES (p_student_id, v_university_id, p_first, p_last, p_email, p_dob, p_netid);
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (p_actor_user_id, 'student_created', 'STUDENT', p_student_id,
            JSON_OBJECT('universityId', v_university_id));
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
END$$

DROP PROCEDURE IF EXISTS create_instructor_account$$
CREATE PROCEDURE create_instructor_account(
    IN p_actor_user_id INT, IN p_username VARCHAR(50), IN p_hash TEXT, IN p_instructor_id INT
)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_user_id INT;
    DECLARE v_profile_id INT;
    DECLARE v_errno INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);
    CALL account_check_hash(p_hash);

    SELECT instructor_id INTO v_profile_id FROM INSTRUCTOR
    WHERE instructor_id = p_instructor_id AND university_id = v_university_id FOR UPDATE;
    IF v_profile_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51004;
    END IF;

    IF EXISTS (SELECT 1 FROM INSTRUCTOR WHERE instructor_id = v_profile_id AND archived_at IS NOT NULL FOR UPDATE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account operation failed', MYSQL_ERRNO = 51011;
    END IF;

    INSERT INTO APP_USER (username, password_hash, role, instructor_id)
    VALUES (p_username, p_hash, 'instructor', v_profile_id);
    SET v_user_id = LAST_INSERT_ID();
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (p_actor_user_id, 'account_created', 'APP_USER', v_user_id,
            JSON_OBJECT('universityId', v_university_id, 'profileId', v_profile_id, 'role', 'instructor'));
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
    SELECT v_user_id AS user_id;
END$$

DROP PROCEDURE IF EXISTS create_instructor_profile$$
CREATE PROCEDURE create_instructor_profile(
    IN p_actor_user_id INT, IN p_first VARCHAR(100), IN p_last VARCHAR(100),
    IN p_email VARCHAR(255), OUT p_instructor_id INT
)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_errno INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);

    INSERT INTO INSTRUCTOR (university_id, first_name, last_name, email)
    VALUES (v_university_id, p_first, p_last, p_email);
    SET p_instructor_id = LAST_INSERT_ID();
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (p_actor_user_id, 'instructor_created', 'INSTRUCTOR', p_instructor_id,
            JSON_OBJECT('universityId', v_university_id));
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
END$$

DROP PROCEDURE IF EXISTS reset_account_password$$
CREATE PROCEDURE reset_account_password(IN p_actor_user_id INT, IN p_target_user_id INT, IN p_hash TEXT)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_needs_unlock BOOLEAN;
    DECLARE v_errno INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);
    CALL account_check_hash(p_hash);
    CALL account_lock_target(p_target_user_id, v_university_id, v_needs_unlock);

    UPDATE APP_USER SET password_hash = p_hash, failed_logins = 0, locked_until = NULL
    WHERE user_id = p_target_user_id;
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (p_actor_user_id, 'account_password_reset', 'APP_USER', p_target_user_id,
            JSON_OBJECT('universityId', v_university_id));
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
END$$

DROP PROCEDURE IF EXISTS unlock_account$$
CREATE PROCEDURE unlock_account(IN p_actor_user_id INT, IN p_target_user_id INT)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_owns_transaction BOOLEAN;
    DECLARE v_university_id INT;
    DECLARE v_needs_unlock BOOLEAN;
    DECLARE v_errno INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        GET STACKED DIAGNOSTICS CONDITION 1 v_errno = MYSQL_ERRNO;
        CALL account_write_failed(v_errno);
    END;

    CALL account_write_begin(v_owns_transaction);
    CALL account_registrar_scope(p_actor_user_id, v_university_id);
    CALL account_lock_target(p_target_user_id, v_university_id, v_needs_unlock);

    IF v_needs_unlock THEN
        UPDATE APP_USER SET failed_logins = 0, locked_until = NULL WHERE user_id = p_target_user_id;
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (p_actor_user_id, 'account_unlocked', 'APP_USER', p_target_user_id,
                JSON_OBJECT('universityId', v_university_id));
    END IF;
    IF v_owns_transaction THEN
        COMMIT;
    END IF;
END$$

DELIMITER ;
