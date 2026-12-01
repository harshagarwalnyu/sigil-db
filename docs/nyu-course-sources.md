# NYU Tandon course sources for the demo data

The demo university (`UNIVERSITY.university_id = 1`) is **NYU Tandon School of
Engineering**. Its four seeded courses are real courses from the Tandon BS in
Computer Science degree plan. Codes, titles and credits are copied exactly from
the NYU Bulletin, 2025-2026 edition (verified 2026-12-01).

The demo instructor `instructor1` is Salim Arfoui. The university, instructor
and Fall 2025 course are in [1_khalid.sql](../sql/03_seed/1_khalid.sql). The
other NYU Tandon offerings are in [4_ui_support.sql](../sql/03_seed/4_ui_support.sql).

The live bulletin (bulletins.nyu.edu) refused connections on 2026-12-01, so the
values were read from Internet Archive captures of the same bulletin pages:

- BS in Computer Science, Program Requirements and Sample Plan of Study:
  https://bulletins.nyu.edu/undergraduate/engineering/programs/computer-science-bs/
  (capture 2026-02-08: https://web.archive.org/web/20260208215329/https://bulletins.nyu.edu/undergraduate/engineering/programs/computer-science-bs/)
- CS-UY course descriptions:
  https://bulletins.nyu.edu/undergraduate/engineering/courses/cs-uy/
  (capture 2025-10-03: https://web.archive.org/web/20251003193150/https://bulletins.nyu.edu/undergraduate/engineering/courses/cs-uy/)
- MA-UY course descriptions:
  https://bulletins.nyu.edu/undergraduate/engineering/courses/ma-uy/
  (capture 2025-10-03: https://web.archive.org/web/20251003193150/https://bulletins.nyu.edu/undergraduate/engineering/courses/ma-uy/)
- Program overview (credit totals only: 31 CS credits, 16 math credits, 128 total;
  it links to the bulletin for the course list):
  https://engineering.nyu.edu/academics/programs/computer-science-bs

## Courses used in the seed

| course_id | Code | Title (bulletin spelling) | Credits | Term in seed | Sample-plan semester |
|---|---|---|---|---|---|
| 1 | CS-UY 1114 | Intro To Programming & Problem Solving | 4 | Fall 2025 | 1st |
| 21 | CS-UY 1134 | Data Structures and Algorithms | 4 | Spring 2026 | 2nd |
| 22 | MA-UY 2314 | Discrete Mathematics | 4 | Spring 2026 | 3rd |
| 11 | CS-UY 2124 | Object Oriented Programming | 4 | Fall 2026 | 3rd |

## Verified BS Computer Science required courses

Major requirements (Computer Science and Mathematics) from the program page:

| Code | Title | Credits |
|---|---|---|
| CS-UY 1114 | Intro To Programming & Problem Solving | 4 |
| CS-UY 1134 | Data Structures and Algorithms | 4 |
| CS-UY 2124 | Object Oriented Programming | 4 |
| CS-UY 1122 | Introduction to Computer Science | 2 |
| CS-UY 2214 | Computer Architecture and Organization | 4 |
| CS-UY 3224 | Intro to Operating Systm | 4 |
| CS-UY 2413 | Design & Analysis of Algorithms | 3 |
| CS-UY 4513 | Software Engineering | 3 |
| CS-UY 4523 | Design Project | 3 |
| MA-UY 1024 | Calculus I for Engineers | 4 |
| MA-UY 1124 | Calculus II for Engineers | 4 |
| MA-UY 2314 | Discrete Mathematics | 4 |
| MA-UY 2224 | Probability and Statistics for Engineers | 4 |

Common CS electives, from the CS-UY course descriptions:

| Code | Title | Credits |
|---|---|---|
| CS-UY 3083 | Introduction to Databases | 3 |
| CS-UY 3393 | UNIX System Programming | 3 |
| CS-UY 3943 | Special Topics in Computer Science | 3 |
| CS-UY 4793 | Computer Networking | 3 |

Notes against the expected list we started from:

- The bulletin spells the operating systems title "Intro to Operating Systm" (sic)
  and the algorithms title "Design & Analysis of Algorithms".
- Calculus I is "Calculus I for Engineers" (MA-UY 1024).
- CS-UY 2413, CS-UY 4513 and CS-UY 4793 are 3 credits, not 4.
- Software Engineering is CS-UY 4513. CS-UY 3943 is the Special Topics shell,
  not a Software Engineering course.

## Universities 2-10

The other nine seeded universities (Stanford, Harvard and the rest) are not NYU,
so their courses keep the generic codes (`MATH201`, `ECON101-II`, ...).
