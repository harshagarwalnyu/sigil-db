-- Workflow support for Milestone 2 screens 6-10. Actor IDs must come from
-- authenticated server sessions, never directly from browser form fields.
DELIMITER $$
-- SYSDATE reads the clock after the row lock. Use row-based logging for these writes.
DROP PROCEDURE IF EXISTS course_clock$$
CREATE PROCEDURE course_clock(OUT p_now DATETIME(6))
SQL SECURITY DEFINER
BEGIN
    DECLARE v_zone VARCHAR(64) DEFAULT @@session.time_zone;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        SET SESSION time_zone = v_zone;
        RESIGNAL;
    END;
    SET SESSION time_zone = '+00:00';
    SET p_now = SYSDATE(6);
    SET SESSION time_zone = v_zone;
END$$

DROP PROCEDURE IF EXISTS check_enrollment_open$$
CREATE PROCEDURE check_enrollment_open(IN p_student INT, IN p_course INT)
BEGIN
    DECLARE v_instructor INT DEFAULT NULL;
    DECLARE v_archived DATETIME;
    DECLARE v_deadline DATETIME;
    DECLARE v_now DATETIME(6);
    SELECT instructor_id, archived_at, submission_deadline INTO v_instructor, v_archived, v_deadline
    FROM COURSE WHERE course_id=p_course FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM STUDENT s JOIN INSTRUCTOR i ON i.university_id=s.university_id
          WHERE s.student_id=p_student AND i.instructor_id=v_instructor) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Enrollment requires the same university';
    END IF;
    CALL course_clock(v_now);
    IF v_archived IS NOT NULL OR TIMESTAMPDIFF(SECOND, v_deadline, v_now)>0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='This course is closed';
    END IF;
    IF EXISTS (SELECT 1 FROM GRADE WHERE student_id=p_student AND course_id=p_course FOR SHARE) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='This enrollment has a final grade';
    END IF;
END$$

DROP TRIGGER IF EXISTS enrollment_before_insert$$
CREATE TRIGGER enrollment_before_insert BEFORE INSERT ON ENROLLMENT
FOR EACH ROW
BEGIN
    CALL check_enrollment_open(NEW.student_id, NEW.course_id);
END$$

DROP TRIGGER IF EXISTS enrollment_before_update$$
CREATE TRIGGER enrollment_before_update BEFORE UPDATE ON ENROLLMENT
FOR EACH ROW
BEGIN
    IF (OLD.dropped_at IS NULL) <> (NEW.dropped_at IS NULL) THEN
        CALL check_enrollment_open(NEW.student_id, NEW.course_id);
        IF NEW.dropped_at IS NOT NULL AND EXISTS (
            SELECT 1 FROM GRADE_DRAFT WHERE student_id=NEW.student_id AND course_id=NEW.course_id FOR SHARE
        ) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Clear the draft before dropping this enrollment';
        END IF;
    END IF;
END$$

DROP PROCEDURE IF EXISTS check_grade_draft$$
CREATE PROCEDURE check_grade_draft(IN p_student INT, IN p_course INT)
BEGIN
    CALL check_enrollment_open(p_student, p_course);
    IF NOT EXISTS (SELECT 1 FROM ENROLLMENT
        WHERE student_id=p_student AND course_id=p_course AND dropped_at IS NULL FOR SHARE
    ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The student is not enrolled';
    END IF;
END$$

DROP TRIGGER IF EXISTS grade_draft_before_insert$$
CREATE TRIGGER grade_draft_before_insert BEFORE INSERT ON GRADE_DRAFT
FOR EACH ROW
BEGIN
    CALL check_grade_draft(NEW.student_id, NEW.course_id);
END$$

DROP TRIGGER IF EXISTS grade_draft_before_update$$
CREATE TRIGGER grade_draft_before_update BEFORE UPDATE ON GRADE_DRAFT
FOR EACH ROW
BEGIN
    CALL check_grade_draft(NEW.student_id, NEW.course_id);
END$$

-- Privileged imports can load sealed historical grades before enrollment is
-- populated. Existing dropped rows and archived courses always reject originals.
DROP TRIGGER IF EXISTS grade_original_state$$
CREATE TRIGGER grade_original_state BEFORE INSERT ON GRADE
FOR EACH ROW PRECEDES grade_before_insert
BEGIN
    DECLARE v_archived DATETIME;
    DECLARE v_dropped DATETIME;
    DECLARE v_enrolled DATETIME(6);
    IF NEW.supersedes_grade_id IS NULL THEN
        SELECT archived_at INTO v_archived FROM COURSE WHERE course_id=NEW.course_id FOR SHARE;
        IF v_archived IS NOT NULL THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Cannot record an original grade on an archived course';
        END IF;
        SELECT enrolled_at, dropped_at INTO v_enrolled, v_dropped FROM ENROLLMENT
        WHERE student_id=NEW.student_id AND course_id=NEW.course_id FOR SHARE;
        IF v_dropped IS NOT NULL THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Cannot record an original grade on a dropped enrollment';
        END IF;
        IF v_enrolled IS NULL AND NEW.checkpoint_id IS NULL THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The student is not enrolled';
        END IF;
    END IF;
END$$

DROP PROCEDURE IF EXISTS save_course_drafts$$
CREATE PROCEDURE save_course_drafts(IN p_instructor INT, IN p_course INT, IN p_batch JSON)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_done BOOLEAN DEFAULT FALSE;
    DECLARE v_student INT;
    DECLARE v_letter VARCHAR(10);
    DECLARE v_owner INT DEFAULT NULL;
    DECLARE v_archived DATETIME;
    DECLARE v_deadline DATETIME;
    DECLARE v_now DATETIME(6);
    DECLARE drafts CURSOR FOR
        SELECT student_id, letter_grade FROM JSON_TABLE(p_batch, '$[*]' COLUMNS(
            input_order FOR ORDINALITY, student_id INT PATH '$.student_id',
            letter_grade VARCHAR(10) PATH '$.letter_grade')) entries
        ORDER BY student_id, input_order;
    DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_done=TRUE;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
    START TRANSACTION;
    SELECT instructor_id, archived_at, submission_deadline INTO v_owner, v_archived, v_deadline
    FROM COURSE WHERE course_id=p_course FOR UPDATE;
    IF v_owner IS NULL OR NOT (v_owner <=> p_instructor) THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51004, MESSAGE_TEXT='You do not teach this course';
    END IF;
    CALL course_clock(v_now);
    IF v_archived IS NOT NULL OR TIMESTAMPDIFF(SECOND, v_deadline, v_now)>0 THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51001, MESSAGE_TEXT='This course is closed';
    END IF;
    IF p_batch IS NULL OR JSON_TYPE(p_batch)<>'ARRAY' OR JSON_LENGTH(p_batch)=0 THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51001, MESSAGE_TEXT='Invalid draft batch';
    END IF;
    OPEN drafts;
    draft_loop: LOOP
        FETCH drafts INTO v_student, v_letter;
        IF v_done THEN LEAVE draft_loop; END IF;
        IF NOT EXISTS (SELECT 1 FROM ENROLLMENT WHERE student_id=v_student AND course_id=p_course AND dropped_at IS NULL FOR SHARE)
            OR EXISTS (SELECT 1 FROM GRADE WHERE student_id=v_student AND course_id=p_course)
        THEN
            SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009,
                MESSAGE_TEXT='A student in this list has a final grade already, or is not enrolled. Reload the roster.';
        END IF;
        IF v_letter IS NULL THEN
            DELETE FROM GRADE_DRAFT WHERE student_id=v_student AND course_id=p_course;
        ELSE
            IF v_letter NOT IN ('A','A-','B+','B','B-','C+','C','C-','D+','D','F') THEN
                SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51001, MESSAGE_TEXT='Invalid draft grade';
            END IF;
            INSERT INTO GRADE_DRAFT (student_id, course_id, letter_grade, saved_at)
            VALUES (v_student, p_course, v_letter, UTC_TIMESTAMP())
            ON DUPLICATE KEY UPDATE letter_grade=v_letter, saved_at=UTC_TIMESTAMP();
        END IF;
    END LOOP;
    CLOSE drafts;
    COMMIT;
END$$

DROP TRIGGER IF EXISTS proof_before_update$$
CREATE TRIGGER proof_before_update BEFORE UPDATE ON DISCLOSURE_PROOF
FOR EACH ROW
BEGIN
    IF OLD.status='revoked' AND NEW.status<>'revoked' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Revocation cannot be undone';
    END IF;
    IF NEW.status='revoked' AND OLD.status<>'revoked' THEN
        SET NEW.revoked_at=NOW();
    END IF;
    -- The expiry job marks old proofs 'expired'; one becomes active again only with a new future expiry.
    IF OLD.status='expired' AND NEW.status='active' AND NEW.expires_at<=NOW() THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Extend the expiry date to reactivate this proof';
    END IF;
END$$

DROP TRIGGER IF EXISTS request_before_insert$$
CREATE TRIGGER request_before_insert BEFORE INSERT ON CORRECTION_REQUEST
FOR EACH ROW
BEGIN
    IF NOT EXISTS (SELECT 1 FROM GRADE g JOIN COURSE_CONTEXT c ON c.course_id=g.course_id
        WHERE g.grade_id=NEW.grade_id AND c.instructor_id=NEW.instructor_id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Request must come from the course instructor';
    END IF;
    -- Historical approved requests refer to the old grade they replaced.
    IF NEW.status IN ('draft','pending') AND NOT EXISTS (
        SELECT 1 FROM GRADE g WHERE g.grade_id=NEW.grade_id
          AND g.checkpoint_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM GRADE n WHERE n.supersedes_grade_id=g.grade_id)
    ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Request must target the current sealed grade';
    END IF;
END$$

DROP PROCEDURE IF EXISTS write_original_grades$$
CREATE PROCEDURE write_original_grades(IN p_instructor INT,IN p_course INT,IN p_batch JSON,IN p_full BOOLEAN)
SQL SECURITY DEFINER
BEGIN
    DECLARE v_done BOOLEAN DEFAULT FALSE;
    DECLARE v_grade INT;
    DECLARE v_student INT;
    DECLARE v_letter VARCHAR(2);
    DECLARE v_salt CHAR(64);
    DECLARE v_expected INT;
    DECLARE v_seen INT;
    DECLARE v_distinct INT;
    DECLARE v_bad INT;
    DECLARE v_owner INT DEFAULT NULL;
    DECLARE v_archived DATETIME;
    DECLARE v_deadline DATETIME;
    DECLARE v_now DATETIME(6);
    DECLARE roster CURSOR FOR
        SELECT grade_id,student_id,letter_grade FROM JSON_TABLE(p_batch,'$[*]' COLUMNS(
            grade_id INT PATH '$.grade_id',student_id INT PATH '$.student_id',
            letter_grade VARCHAR(10) PATH '$.letter_grade')) batch_rows ORDER BY student_id;
    DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_done=TRUE;
    DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
    START TRANSACTION;
    SELECT instructor_id, archived_at, submission_deadline INTO v_owner, v_archived, v_deadline
    FROM COURSE WHERE course_id=p_course FOR UPDATE;
    IF v_owner IS NULL OR NOT (v_owner <=> p_instructor) THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51004, MESSAGE_TEXT='You do not teach this course';
    END IF;
    CALL course_clock(v_now);
    IF v_archived IS NOT NULL OR TIMESTAMPDIFF(SECOND, v_deadline, v_now)>0 THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51001, MESSAGE_TEXT='This course is closed';
    END IF;
    IF p_batch IS NULL OR JSON_TYPE(p_batch)<>'ARRAY' THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51001, MESSAGE_TEXT='Invalid grade batch';
    END IF;
    SELECT COUNT(*) INTO v_expected FROM ENROLLMENT WHERE course_id=p_course AND dropped_at IS NULL;
    SELECT COUNT(*),COUNT(DISTINCT student_id),
        COALESCE(SUM(grade_id IS NULL OR grade_id<=0 OR student_id IS NULL OR letter_grade IS NULL
            OR letter_grade NOT IN ('A','A-','B+','B','B-','C+','C','C-','D+','D','F')
            OR NOT EXISTS (SELECT 1 FROM ENROLLMENT e WHERE e.course_id=p_course AND e.student_id=b.student_id
                AND e.dropped_at IS NULL)),0)
        INTO v_seen,v_distinct,v_bad
    FROM JSON_TABLE(p_batch,'$[*]' COLUMNS(grade_id INT PATH '$.grade_id',student_id INT PATH '$.student_id',
        letter_grade VARCHAR(10) PATH '$.letter_grade')) b;
    IF v_seen=0 OR (p_full AND v_expected<>v_seen) OR v_seen<>v_distinct OR v_bad<>0 THEN
        SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51001,
            MESSAGE_TEXT='The submission must contain valid grades for enrolled students. Reload the roster.';
    END IF;
    OPEN roster;
    grade_loop: LOOP
        FETCH roster INTO v_grade,v_student,v_letter;
        IF v_done THEN LEAVE grade_loop; END IF;
        IF EXISTS (SELECT 1 FROM GRADE WHERE student_id=v_student AND course_id=p_course) THEN
            SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=51009,
                MESSAGE_TEXT='Some of these students have a final grade already. Reload the roster.';
        END IF;
        SET v_salt=HEX(RANDOM_BYTES(32));
        INSERT INTO GRADE (grade_id,student_id,course_id,letter_grade,salt,leaf_hash)
        VALUES (v_grade,v_student,p_course,v_letter,v_salt,
            SHA2(CONCAT_WS('|',v_grade,v_student,p_course,v_letter,v_salt),256));
        DELETE FROM GRADE_DRAFT WHERE student_id=v_student AND course_id=p_course;
    END LOOP;
    CLOSE roster;
    COMMIT;
END$$

DROP PROCEDURE IF EXISTS submit_original_grade$$
CREATE PROCEDURE submit_original_grade(
    IN p_instructor INT, IN p_grade_id INT, IN p_student INT,
    IN p_course INT, IN p_letter VARCHAR(2)
)
SQL SECURITY DEFINER
BEGIN
    CALL write_original_grades(p_instructor, p_course,
        JSON_ARRAY(JSON_OBJECT('grade_id', p_grade_id, 'student_id', p_student, 'letter_grade', p_letter)), FALSE);
END$$

-- JSON batch contains explicit grade_id, student_id and letter_grade values.
-- The entire enrolled roster is validated and submitted in one transaction.
DROP PROCEDURE IF EXISTS submit_course_grades$$
CREATE PROCEDURE submit_course_grades(IN p_instructor INT,IN p_course INT,IN p_batch JSON)
SQL SECURITY DEFINER
BEGIN
    CALL write_original_grades(p_instructor, p_course, p_batch, TRUE);
END$$

DROP PROCEDURE IF EXISTS submit_selected_grades$$
CREATE PROCEDURE submit_selected_grades(IN p_instructor INT,IN p_course INT,IN p_batch JSON)
SQL SECURITY DEFINER
BEGIN
    CALL write_original_grades(p_instructor, p_course, p_batch, FALSE);
END$$

-- p_new_grade_id is an application-assigned unused ID. A duplicate is rejected
-- atomically; an allocator must retry collisions rather than use unlocked MAX+1.
DROP PROCEDURE IF EXISTS review_correction$$
CREATE PROCEDURE review_correction(
    IN p_request INT, IN p_registrar_university INT, IN p_approve BOOLEAN,
    IN p_comment VARCHAR(500), IN p_new_grade_id INT
)
BEGIN
    DECLARE v_grade INT DEFAULT NULL;
    DECLARE v_student INT;
    DECLARE v_course INT;
    DECLARE v_letter VARCHAR(2);
    DECLARE v_reason VARCHAR(500);
    DECLARE v_salt CHAR(64);
    DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
    START TRANSACTION;
    SELECT r.grade_id,g.student_id,g.course_id,r.proposed_letter_grade,r.change_reason
        INTO v_grade,v_student,v_course,v_letter,v_reason
    FROM CORRECTION_REQUEST r JOIN GRADE g ON g.grade_id=r.grade_id
    JOIN COURSE_CONTEXT c ON c.course_id=g.course_id
    WHERE r.request_id=p_request AND r.status='pending'
      AND c.university_id=p_registrar_university FOR UPDATE;
    IF v_grade IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='No pending request for this university';
    END IF;
    IF p_approve IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Approval decision is required';
    END IF;
    IF p_approve THEN
        SET v_salt=HEX(RANDOM_BYTES(32));
        INSERT INTO GRADE
            (grade_id,student_id,course_id,supersedes_grade_id,letter_grade,salt,leaf_hash,change_reason)
        VALUES (p_new_grade_id,v_student,v_course,v_grade,v_letter,v_salt,
            SHA2(CONCAT_WS('|',p_new_grade_id,v_student,v_course,v_letter,v_salt),256),v_reason);
        UPDATE CORRECTION_REQUEST SET status='approved', reviewed_at=NOW(),
            reviewer_comment=p_comment, approved_grade_id=p_new_grade_id WHERE request_id=p_request;
    ELSE
        IF p_comment IS NULL OR CHAR_LENGTH(TRIM(p_comment))=0 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Rejecting a request requires a comment';
        END IF;
        UPDATE CORRECTION_REQUEST SET status='rejected', reviewed_at=NOW(),
            reviewer_comment=p_comment WHERE request_id=p_request;
    END IF;
    COMMIT;
END$$
DELIMITER ;
