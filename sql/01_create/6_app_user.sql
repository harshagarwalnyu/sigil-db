-- App login accounts for Milestone 4 (Harsh). One row per person who signs in.
-- Passwords are stored only as bcrypt hashes (never plain text).
-- Verifiers don't sign in: they open a proof's share link.
CREATE TABLE LOGIN_ATTEMPT (
    username_key BINARY(32) PRIMARY KEY,
    failed_logins INT UNSIGNED NOT NULL,
    locked_until DATETIME NULL,
    reap_after DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_login_reap (reap_after)
);

CREATE TABLE APP_USER (
    user_id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) NOT NULL UNIQUE,
    password_hash CHAR(60) NOT NULL,
    role VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, -- exact match: 'student', not 'Student'
    student_id INT UNIQUE,
    instructor_id INT UNIQUE,
    university_id INT,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login_at DATETIME,
    failed_logins INT NOT NULL DEFAULT 0,   -- wrong passwords in a row; reset on success
    locked_until DATETIME,                  -- sign-in refused until then (account lockout)
    FOREIGN KEY (student_id) REFERENCES STUDENT(student_id),
    FOREIGN KEY (instructor_id) REFERENCES INSTRUCTOR(instructor_id),
    FOREIGN KEY (university_id) REFERENCES UNIVERSITY(university_id),
    CHECK (role IN ('student','instructor','registrar')),
    -- Each account is linked to exactly the record its role needs.
    CHECK ((role='student' AND student_id IS NOT NULL AND instructor_id IS NULL AND university_id IS NULL)
        OR (role='instructor' AND instructor_id IS NOT NULL AND student_id IS NULL AND university_id IS NULL)
        OR (role='registrar' AND university_id IS NOT NULL AND student_id IS NULL AND instructor_id IS NULL))
);
