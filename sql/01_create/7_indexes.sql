-- Publish pending grades: look up or count by course and checkpoint together.
-- Sealed-term pending count: 1,805 -> 505 rows examined, 3.023 -> 1.141 ms.
-- InnoDB drops its implicit COURSE FK index when this index takes over.
CREATE INDEX idx_grade_course_checkpoint ON GRADE (course_id, checkpoint_id);

-- Express session store's periodic DELETE by expiry.
-- Expiry sweep: 20,000 -> 200 rows examined, 10.554 -> 9.313 ms.
CREATE INDEX idx_sessions_expires ON sessions (expires);
