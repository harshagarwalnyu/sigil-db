-- Only the original seed directory has known public provenance on a legacy database.
UPDATE VERIFIER SET directory_visible = TRUE
WHERE owner_student_id IS NULL
  AND (verifier_id, BINARY organization_name, BINARY contact_email) IN (
    (1,  'Google',              'hiring@google.com'),
    (2,  'Microsoft',           'recruiting@microsoft.com'),
    (3,  'Amazon',              'talent@amazon.com'),
    (4,  'Goldman Sachs',       'careers@gs.com'),
    (5,  'Deloitte',            'verify@deloitte.com'),
    (6,  'Meta',                'recruiting@meta.com'),
    (7,  'Apple',               'jobs@apple.com'),
    (8,  'JPMorgan Chase',      'campus@jpmorgan.com'),
    (9,  'IBM',                 'hr@ibm.com'),
    (10, 'NYU Graduate School', 'admissions@nyu.edu')
  );
