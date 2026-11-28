-- Demo accounts (Harsh). Password for each is <username>-demo, e.g. student1-demo.
-- Demo-only credentials: change or delete these before any real use.
INSERT INTO APP_USER (user_id, username, password_hash, role, student_id, instructor_id, university_id) VALUES
(1, 'student1', '$2a$10$W.AGgiHQTy/wrlc.Pkkr6.V8K.Y8A/k9GiBkJv3RVAxH95dID3VSy', 'student', 1, NULL, NULL),
(2, 'student2', '$2a$10$bHI5HdAvQ/O3GxKDZWKEge//4yUqKZaWyHc717wtjVZCFvdveNthm', 'student', 2, NULL, NULL),
(3, 'student3', '$2a$10$v07o1zBJA84p.HJf5zFD2.nLDFkvED4lKG8lKyhA55QIs1gOt.Drq', 'student', 3, NULL, NULL),
(4, 'student4', '$2a$10$v7vQOl8QAmQhR7Uk6KTb2.0qe1UiYVLmZehWAW8cpyOe1g50NERcS', 'student', 4, NULL, NULL),
(5, 'instructor1', '$2a$10$baEL1BeNmAwr2iYglovZHO6d8F4C91sGc4TC4sgC70/ZPb66phU46', 'instructor', NULL, 1, NULL),
(6, 'instructor2', '$2a$10$h/oBJD04GC09UTg7OklHI.LT5AUsqMII1MSM0obbF6ozQ6zGgrclS', 'instructor', NULL, 2, NULL),
(7, 'instructor3', '$2a$10$ssjsRxJOxGtwnQnwu8Uw1OVxionnkSdCRrtwiIArE3jR7fF3tM7oG', 'instructor', NULL, 3, NULL),
(8, 'registrar1', '$2a$10$dmt/OrAssfEjRmK6ZiyNhOyOyuwUOH.9aCDpHSDKeV7x62P7jqj7W', 'registrar', NULL, NULL, 1),
(9, 'registrar2', '$2a$10$SUJqmXA0/PsTqPbouayGm.TjOiNlLrO0.lnvV34rcELi1MvZTaLhW', 'registrar', NULL, NULL, 2),
(10, 'registrar3', '$2a$10$nr8SvGo/qjgj5as9nS0QcedvT.DgG4kmUx80Mu.9qNaxAvZ4BzvH.', 'registrar', NULL, NULL, 3);
