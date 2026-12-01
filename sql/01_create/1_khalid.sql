-- CREATE TABLE statements: khalid
CREATE TABLE UNIVERSITY (
    university_id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL UNIQUE,
    public_key VARCHAR(255) NOT NULL,
    signing_public_key CHAR(64) NULL
);

CREATE TABLE INSTRUCTOR (
    instructor_id INT AUTO_INCREMENT PRIMARY KEY,
    university_id INT NOT NULL,
    first_name VARCHAR(100),
    last_name VARCHAR(100),
    email VARCHAR(255) UNIQUE,
    department VARCHAR(255),
    FOREIGN KEY (university_id) REFERENCES UNIVERSITY(university_id)
);

CREATE TABLE MERKLE_CHECKPOINT (
    checkpoint_id INT AUTO_INCREMENT PRIMARY KEY,
    university_id INT NOT NULL,
    term VARCHAR(50) NOT NULL,
    version_no INT NOT NULL CHECK (version_no > 0),
    root_hash CHAR(64) NOT NULL,
    leaf_count INT NOT NULL CHECK (leaf_count > 0),
    signature TEXT NOT NULL,
    published_at DATETIME NOT NULL,
    signing_public_key CHAR(64) NULL,
    UNIQUE (university_id, term, version_no),
    INDEX idx_checkpoint_term_id (term, checkpoint_id),
    INDEX idx_checkpoint_university_id (university_id, checkpoint_id),
    INDEX idx_checkpoint_university_term_id (university_id, term, checkpoint_id),
    INDEX idx_checkpoint_root_id (root_hash, checkpoint_id),
    FOREIGN KEY (university_id) REFERENCES UNIVERSITY(university_id)
);

CREATE TABLE COURSE (
    course_id INT AUTO_INCREMENT PRIMARY KEY,
    instructor_id INT NOT NULL,
    course_code VARCHAR(50) NOT NULL,
    title VARCHAR(255) NOT NULL,
    credit_hours INT NOT NULL CHECK (credit_hours > 0),
    term VARCHAR(50) NOT NULL,
    section VARCHAR(10) NOT NULL DEFAULT '001',
    submission_deadline DATETIME,
    UNIQUE (instructor_id, course_code, term, section),
    FOREIGN KEY (instructor_id) REFERENCES INSTRUCTOR(instructor_id)
);
