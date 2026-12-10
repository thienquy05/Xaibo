-- 045 (V1C-T04, XAIBO-PROD-752; record B r3 [C1-1]): a never-reused project identity for MCP grants. projects.id is an INTEGER
-- PRIMARY KEY without AUTOINCREMENT (a deleted top id is reused) and created_at is not unique, so a grant names a project by uid:
-- 128 random bits, backfilled here, filled by a trigger on every insert (an insert may not supply one), unique, and never
-- changed once set.
ALTER TABLE projects ADD COLUMN uid TEXT CHECK (uid IS NULL OR (length(uid) = 32 AND uid NOT GLOB '*[^0-9a-f]*'));
UPDATE projects SET uid = lower(hex(randomblob(16)));
CREATE UNIQUE INDEX projects_uid ON projects (uid);
CREATE TRIGGER projects_uid_new BEFORE INSERT ON projects WHEN NEW.uid IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'project uid is generated');
END;
CREATE TRIGGER projects_uid_fill AFTER INSERT ON projects WHEN NEW.uid IS NULL
BEGIN
  UPDATE projects SET uid = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;
CREATE TRIGGER projects_uid_once BEFORE UPDATE OF uid ON projects WHEN OLD.uid IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'project uid is immutable');
END;
