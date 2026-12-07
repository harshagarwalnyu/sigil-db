-- Platform tables for Milestone 4 (Harsh): audit trail, proof views, notifications,
-- plus indexes chosen from EXPLAIN on the app's real queries.

-- Append-only record of who did what. Triggers in 02_advanced/platform.sql fill it
-- for grade, correction, checkpoint and proof changes; the app adds sign-in events.
-- actor_user_id has no foreign key on purpose, so history survives account changes.
CREATE TABLE AUDIT_LOG (
    audit_id BIGINT AUTO_INCREMENT PRIMARY KEY,
    occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    actor_user_id INT,
    action VARCHAR(40) NOT NULL,
    entity VARCHAR(30) NOT NULL,
    entity_id INT,
    detail JSON,
    INDEX idx_audit_time (occurred_at),
    INDEX idx_audit_entity (entity, entity_id),
    INDEX idx_audit_actor (actor_user_id, occurred_at)
);

-- One row each time a verifier opens a share link, so a student can see who looked and when.
-- No IP address or browser data is kept.
CREATE TABLE PROOF_VIEW (
    view_id BIGINT AUTO_INCREMENT PRIMARY KEY,
    proof_id INT NOT NULL,
    viewed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    outcome VARCHAR(30) NOT NULL,
    FOREIGN KEY (proof_id) REFERENCES DISCLOSURE_PROOF(proof_id),
    INDEX idx_view_proof_time (proof_id, viewed_at)
);

-- Messages to students when a grade is published or corrected (filled by triggers).
-- The app shows them on the student home and emails them when SMTP is configured.
CREATE TABLE NOTIFICATION (
    notification_id BIGINT AUTO_INCREMENT PRIMARY KEY,
    student_id INT NOT NULL,
    grade_id INT NOT NULL,
    kind VARCHAR(20) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    read_at DATETIME,
    sent_at DATETIME,
    channel VARCHAR(10),
    FOREIGN KEY (student_id) REFERENCES STUDENT(student_id),
    FOREIGN KEY (grade_id) REFERENCES GRADE(grade_id),
    CHECK (kind IN ('grade_published', 'grade_corrected')),
    CHECK (channel IS NULL OR channel IN ('email', 'log')),
    CHECK ((sent_at IS NULL) = (channel IS NULL)),
    INDEX idx_notification_student (student_id, read_at),
    INDEX idx_notification_unsent (sent_at)
);

-- Same columns and collation as the Express MySQL store's auto-created table.
CREATE TABLE IF NOT EXISTS sessions (
    session_id VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
    expires INT UNSIGNED NOT NULL,
    data MEDIUMTEXT COLLATE utf8mb4_bin,
    PRIMARY KEY (session_id)
) ENGINE=InnoDB;

-- Indexes from EXPLAIN (MySQL 8.4, seed data):
-- registry filtered by term did a full index scan + filesort
CREATE INDEX idx_checkpoint_term ON MERKLE_CHECKPOINT (term, university_id, version_no);
-- pending-correction counts scanned the whole table
CREATE INDEX idx_request_status ON CORRECTION_REQUEST (status, grade_id);
-- the expiry job scanned every proof
CREATE INDEX idx_proof_status_expiry ON DISCLOSURE_PROOF (status, expires_at);
-- the transcript joins GRADE on (student_id, course_id); only course_id was usable
CREATE INDEX idx_grade_student_course ON GRADE (student_id, course_id);
