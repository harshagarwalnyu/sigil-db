-- These entry points take the actor ID from the authenticated application.
-- Lock order for existing courses: COURSE, profiles, ENROLLMENT, then drafts.
DELIMITER $$

DROP PROCEDURE IF EXISTS registrar_course_scope$$
CREATE PROCEDURE registrar_course_scope(IN p_actor INT, IN p_course INT, OUT p_university INT,
    OUT p_owner INT, OUT p_archived DATETIME, OUT p_deadline DATETIME)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_university INT;
    SET p_owner = NULL;
    CALL account_registrar_scope(p_actor, p_university);
    SELECT instructor_id, archived_at, submission_deadline INTO p_owner, p_archived, p_deadline
    FROM COURSE WHERE course_id = p_course FOR UPDATE;
    SELECT university_id INTO v_university FROM INSTRUCTOR WHERE instructor_id = p_owner FOR SHARE;
    IF NOT (v_university <=> p_university) THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51004, MESSAGE_TEXT='Course not found.';
    END IF;
END$$

DROP PROCEDURE IF EXISTS registrar_create_course$$
CREATE PROCEDURE registrar_create_course(IN p_actor INT, IN p_instructor INT, IN p_code VARCHAR(50),
    IN p_title VARCHAR(255), IN p_credits INT, IN p_term VARCHAR(50), IN p_section VARCHAR(10), IN p_deadline DATETIME)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_university INT;
    DECLARE v_course INT;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
    START TRANSACTION;
    CALL account_registrar_scope(p_actor, v_university);
    IF NOT EXISTS (SELECT 1 FROM INSTRUCTOR WHERE instructor_id=p_instructor AND university_id=v_university FOR SHARE) THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51004, MESSAGE_TEXT='Instructor not found.';
    END IF;
    INSERT INTO COURSE (instructor_id, course_code, title, credit_hours, term, section, submission_deadline)
    VALUES (p_instructor, p_code, p_title, p_credits, p_term, p_section, p_deadline);
    SET v_course = LAST_INSERT_ID();
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (p_actor, 'course_created', 'COURSE', v_course,
        JSON_OBJECT('universityId', v_university, 'courseId', v_course, 'instructorId', p_instructor));
    COMMIT;
    SELECT v_course AS courseId;
END$$

DROP PROCEDURE IF EXISTS registrar_edit_course$$
CREATE PROCEDURE registrar_edit_course(IN p_actor INT, IN p_course INT,
    IN p_instructor INT, IN p_code VARCHAR(50), IN p_title VARCHAR(255), IN p_credits INT,
    IN p_term VARCHAR(50), IN p_section VARCHAR(10), IN p_has_deadline BOOLEAN, IN p_deadline DATETIME)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_university INT;
    DECLARE v_owner INT;
    DECLARE v_archived DATETIME;
    DECLARE v_deadline DATETIME;
    DECLARE v_now DATETIME(6);
    DECLARE v_code VARCHAR(50);
    DECLARE v_title VARCHAR(255);
    DECLARE v_credits INT;
    DECLARE v_term VARCHAR(50);
    DECLARE v_section VARCHAR(10);
    DECLARE v_fields JSON DEFAULT (JSON_ARRAY());
    DECLARE v_metadata_changed BOOLEAN;
    DECLARE v_deadline_changed BOOLEAN;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
    START TRANSACTION;
    CALL registrar_course_scope(p_actor, p_course, v_university, v_owner, v_archived, v_deadline);
    IF p_instructor IS NOT NULL AND p_instructor <> v_owner AND NOT EXISTS (
        SELECT 1 FROM INSTRUCTOR WHERE instructor_id=p_instructor AND university_id=v_university FOR SHARE
    ) THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51004, MESSAGE_TEXT='Instructor not found.';
    END IF;
    SELECT course_code, title, credit_hours, term, section INTO v_code, v_title, v_credits, v_term, v_section
    FROM COURSE WHERE course_id=p_course;
    IF p_instructor <> v_owner THEN SET v_fields=JSON_ARRAY_APPEND(v_fields, '$', 'instructorId'); END IF;
    IF BINARY p_code <> BINARY v_code THEN SET v_fields=JSON_ARRAY_APPEND(v_fields, '$', 'courseCode'); END IF;
    IF BINARY p_title <> BINARY v_title THEN SET v_fields=JSON_ARRAY_APPEND(v_fields, '$', 'title'); END IF;
    IF p_credits <> v_credits THEN SET v_fields=JSON_ARRAY_APPEND(v_fields, '$', 'creditHours'); END IF;
    IF BINARY p_term <> BINARY v_term THEN SET v_fields=JSON_ARRAY_APPEND(v_fields, '$', 'term'); END IF;
    IF BINARY p_section <> BINARY v_section THEN SET v_fields=JSON_ARRAY_APPEND(v_fields, '$', 'section'); END IF;
    SET v_metadata_changed = JSON_LENGTH(v_fields) > 0;
    SET v_deadline_changed = COALESCE(p_has_deadline, FALSE) AND NOT (p_deadline <=> v_deadline);
    IF (v_metadata_changed OR v_deadline_changed) AND EXISTS (SELECT 1 FROM GRADE WHERE course_id=p_course) THEN
        IF v_metadata_changed THEN
            SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='Course details cannot change after a final grade.';
        END IF;
        CALL course_clock(v_now);
        IF p_deadline IS NULL OR TIMESTAMPDIFF(SECOND, p_deadline, v_now)<=0 THEN
            SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='The deadline must be in the past once a final grade exists.';
        END IF;
    END IF;
    IF p_instructor <> v_owner AND EXISTS (SELECT 1 FROM ENROLLMENT WHERE course_id=p_course) THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='The instructor cannot change after a student enrolls.';
    END IF;
    IF v_deadline_changed THEN SET v_fields=JSON_ARRAY_APPEND(v_fields, '$', 'submissionDeadline'); END IF;
    IF JSON_LENGTH(v_fields) > 0 THEN
        UPDATE COURSE SET instructor_id=COALESCE(p_instructor, v_owner), course_code=COALESCE(p_code, v_code),
            title=COALESCE(p_title, v_title), credit_hours=COALESCE(p_credits, v_credits), term=COALESCE(p_term, v_term),
            section=COALESCE(p_section, v_section), submission_deadline=IF(v_deadline_changed, p_deadline, v_deadline)
        WHERE course_id=p_course;
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (p_actor, 'course_updated', 'COURSE', p_course,
            JSON_OBJECT('universityId', v_university, 'courseId', p_course, 'fields', v_fields,
                        'instructorId', COALESCE(p_instructor, v_owner)));
    END IF;
    COMMIT;
END$$

DROP PROCEDURE IF EXISTS registrar_archive_course$$
CREATE PROCEDURE registrar_archive_course(IN p_actor INT, IN p_course INT, IN p_reason VARCHAR(500))
SQL SECURITY DEFINER
BEGIN
    DECLARE v_university INT;
    DECLARE v_owner INT;
    DECLARE v_archived DATETIME;
    DECLARE v_deadline DATETIME;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
    START TRANSACTION;
    CALL registrar_course_scope(p_actor, p_course, v_university, v_owner, v_archived, v_deadline);
    IF p_reason IS NULL OR CHAR_LENGTH(TRIM(p_reason))=0 THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='An archive reason is required.';
    END IF;
    IF v_archived IS NULL THEN
        IF EXISTS (SELECT 1 FROM ENROLLMENT e WHERE e.course_id=p_course AND e.dropped_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM GRADE g WHERE g.student_id=e.student_id AND g.course_id=p_course)) THEN
            SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='Some students still need a final grade.';
        END IF;
        UPDATE COURSE SET archived_at=UTC_TIMESTAMP() WHERE course_id=p_course;
        INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
        VALUES (p_actor, 'course_archived', 'COURSE', p_course,
            JSON_OBJECT('universityId', v_university, 'courseId', p_course, 'reason', TRIM(p_reason)));
    END IF;
    COMMIT;
END$$

DROP PROCEDURE IF EXISTS registrar_write_enrollment$$
CREATE PROCEDURE registrar_write_enrollment(IN p_actor INT, IN p_course INT, IN p_student INT,
    IN p_drop BOOLEAN, IN p_confirmed DATETIME(6), IN p_reason VARCHAR(500))
SQL SECURITY DEFINER
enrollment_write: BEGIN
    DECLARE v_university INT;
    DECLARE v_owner INT;
    DECLARE v_archived DATETIME;
    DECLARE v_deadline DATETIME;
    DECLARE v_enrolled DATETIME(6) DEFAULT NULL;
    DECLARE v_dropped DATETIME;
    DECLARE v_now DATETIME(6);
    DECLARE v_action VARCHAR(30);
    DECLARE v_cleared INT DEFAULT 0;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
    START TRANSACTION;
    CALL registrar_course_scope(p_actor, p_course, v_university, v_owner, v_archived, v_deadline);
    IF NOT EXISTS (SELECT 1 FROM STUDENT WHERE student_id=p_student AND university_id=v_university FOR SHARE) THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51004, MESSAGE_TEXT='Student not found.';
    END IF;
    SELECT enrolled_at, dropped_at INTO v_enrolled, v_dropped FROM ENROLLMENT
    WHERE student_id=p_student AND course_id=p_course FOR UPDATE;
    IF p_drop THEN
        IF v_enrolled IS NULL THEN
            SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51004, MESSAGE_TEXT='Enrollment not found.';
        END IF;
        IF NOT (v_enrolled <=> p_confirmed) THEN
            SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51010, MESSAGE_TEXT='This enrollment changed. Review the refreshed roster before dropping.';
        END IF;
        IF p_reason IS NULL OR CHAR_LENGTH(TRIM(p_reason))=0 THEN
            SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='A drop reason is required.';
        END IF;
        IF v_dropped IS NOT NULL THEN
            COMMIT;
            LEAVE enrollment_write;
        END IF;
    END IF;
    IF p_drop AND EXISTS (SELECT 1 FROM GRADE WHERE student_id=p_student AND course_id=p_course) THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='This student has a final grade.';
    END IF;
    CALL course_clock(v_now);
    IF v_archived IS NOT NULL OR TIMESTAMPDIFF(SECOND, v_deadline, v_now)>0 THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='This course is closed.';
    END IF;
    IF NOT p_drop AND v_enrolled IS NOT NULL AND v_dropped IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='This student is already enrolled.';
    END IF;
    IF NOT p_drop AND EXISTS (SELECT 1 FROM GRADE WHERE student_id=p_student AND course_id=p_course) THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009, MESSAGE_TEXT='This student has a final grade.';
    END IF;
    IF p_drop THEN
        DELETE FROM GRADE_DRAFT WHERE student_id=p_student AND course_id=p_course;
        SET v_cleared=ROW_COUNT();
        UPDATE ENROLLMENT SET dropped_at=UTC_TIMESTAMP() WHERE student_id=p_student AND course_id=p_course;
        SET v_action='student_dropped';
    ELSEIF v_enrolled IS NULL THEN
        INSERT INTO ENROLLMENT (student_id, course_id, enrolled_at) VALUES (p_student, p_course, v_now);
        SET v_action='student_enrolled';
    ELSE
        UPDATE ENROLLMENT SET dropped_at=NULL, enrolled_at=GREATEST(v_now, v_enrolled + INTERVAL 1 MICROSECOND)
        WHERE student_id=p_student AND course_id=p_course;
        SET v_action='student_reenrolled';
    END IF;
    INSERT INTO AUDIT_LOG (actor_user_id, action, entity, entity_id, detail)
    VALUES (p_actor, v_action, 'ENROLLMENT', p_course,
        IF(p_drop, JSON_OBJECT('universityId', v_university, 'courseId', p_course, 'studentId', p_student,
                              'reason', TRIM(p_reason), 'draftCleared', JSON_EXTRACT(IF(v_cleared > 0, 'true', 'false'), '$')),
                   JSON_OBJECT('universityId', v_university, 'courseId', p_course, 'studentId', p_student)));
    COMMIT;
END$$
DELIMITER ;
