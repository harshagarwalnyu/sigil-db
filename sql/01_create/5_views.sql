-- University is derived, not redundantly stored on COURSE.
CREATE VIEW COURSE_CONTEXT AS
SELECT c.course_id, c.instructor_id, c.course_code, c.title, c.credit_hours, c.term,
       c.section, c.submission_deadline, i.university_id
FROM COURSE c JOIN INSTRUCTOR i ON i.instructor_id=c.instructor_id;
