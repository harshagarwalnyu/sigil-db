-- INSERT seed data (10+ rows per table): khalid
-- Do NOT run until every table is created.
INSERT INTO UNIVERSITY (university_id, name, public_key) VALUES
(1, 'NYU Tandon School of Engineering', 'key1'),
(2, 'Stanford University', 'key2'),
(3, 'Harvard University', 'key3'),
(4, 'University of California, Berkeley', 'key4'),
(5, 'Princeton University', 'key5'),
(6, 'Columbia University', 'key6'),
(7, 'University of Chicago', 'key7'),
(8, 'Yale University', 'key8'),
(9, 'Cornell University', 'key9'),
(10, 'Carnegie Mellon University', 'key10');

INSERT INTO INSTRUCTOR VALUES
(1, 1, 'Salim', 'Arfoui', 'salim.arfoui@nyu.edu', 'Computer Science'),
(2, 2, 'Sarah', 'Johnson', 'sarah.johnson@stanford.edu', 'Mathematics'),
(3, 3, 'Michael', 'Brown', 'michael.brown@harvard.edu', 'Economics'),
(4, 4, 'Emily', 'Davis', 'emily.davis@berkeley.edu', 'Physics'),
(5, 5, 'David', 'Wilson', 'david.wilson@princeton.edu', 'Chemistry'),
(6, 6, 'Jessica', 'Miller', 'jessica.miller@columbia.edu', 'Biology'),
(7, 7, 'Robert', 'Taylor', 'robert.taylor@uchicago.edu', 'Statistics'),
(8, 8, 'Laura', 'Anderson', 'laura.anderson@yale.edu', 'History'),
(9, 9, 'James', 'Thomas', 'james.thomas@cornell.edu', 'Engineering'),
(10, 10, 'Linda', 'Moore', 'linda.moore@cmu.edu', 'Software Engineering');

INSERT INTO COURSE (course_id, instructor_id, course_code, title, credit_hours, term) VALUES
(1, 1, 'CS-UY 1114', 'Intro To Programming & Problem Solving', 4, 'Fall 2025'),
(2, 2, 'MATH201', 'Calculus II', 3, 'Fall 2025'),
(3, 3, 'ECON101', 'Microeconomics', 3, 'Fall 2025'),
(4, 4, 'PHYS101', 'General Physics', 4, 'Fall 2025'),
(5, 5, 'CHEM101', 'General Chemistry', 4, 'Fall 2025'),
(6, 6, 'BIO101', 'Intro to Biology', 4, 'Fall 2025'),
(7, 7, 'STAT201', 'Probability', 3, 'Fall 2025'),
(8, 8, 'HIST101', 'World History', 3, 'Fall 2025'),
(9, 9, 'ENGR101', 'Intro to Engineering', 3, 'Fall 2025'),
(10, 10, 'SE301', 'Software Design', 3, 'Fall 2025');

INSERT INTO MERKLE_CHECKPOINT (checkpoint_id, university_id, term, version_no, root_hash, leaf_count, signature, published_at)
SELECT course_id, university_id, term, 1,
       CASE WHEN course_id = 1 THEN
           SHA2(CONCAT(
               UNHEX(SHA2(CONCAT_WS('|', 1, 1, 1, 'B+', 'salt1'), 256)),
               UNHEX(SHA2(CONCAT_WS('|', 11, 1, 1, 'A', 'salt11'), 256))
           ), 256)
       ELSE SHA2(CONCAT_WS('|', course_id, course_id, course_id,
                    CASE course_id
                        WHEN 2 THEN 'A' WHEN 3 THEN 'B' WHEN 4 THEN 'A-'
                        WHEN 5 THEN 'B+' WHEN 6 THEN 'A' WHEN 7 THEN 'B'
                        WHEN 8 THEN 'A-' WHEN 9 THEN 'B+' WHEN 10 THEN 'A'
                    END, CONCAT('salt', course_id)), 256)
       END,
       CASE WHEN course_id = 1 THEN 2 ELSE 1 END,
       CONCAT('DEMO-ONLY-signature-', course_id),
       '2026-01-01 00:00:00'
FROM COURSE_CONTEXT;
