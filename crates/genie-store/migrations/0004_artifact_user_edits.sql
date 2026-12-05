-- Artifacts the user edits (Docs, Sheets, Slides): a version is written by the model or by
-- the user (`author`). A user version is anchored to the message that was the active leaf
-- when it was saved, or to no message (`message_id` NULL) when the chat had none yet; a
-- version with no message is on every branch.
--
-- SQLite can't relax NOT NULL in place, so the table is rebuilt. Rows are copied before the
-- blob-refcount triggers exist on the new table and the old triggers are dropped first, so
-- refcounts are unchanged (DROP TABLE's implicit delete fires no triggers either).
CREATE TABLE artifact_version_new (
  artifact_id TEXT NOT NULL REFERENCES artifact (id) ON DELETE CASCADE,
  n           INTEGER NOT NULL,
  message_id  TEXT REFERENCES message (id) ON DELETE CASCADE,
  content     TEXT,
  blob_id     TEXT REFERENCES blob (id),
  created     INTEGER NOT NULL,
  author      TEXT NOT NULL DEFAULT 'model' CHECK (author IN ('model', 'user')),
  PRIMARY KEY (artifact_id, n)
);
INSERT INTO artifact_version_new (artifact_id, n, message_id, content, blob_id, created, author)
  SELECT artifact_id, n, message_id, content, blob_id, created, 'model' FROM artifact_version;

DROP TRIGGER artifact_version_blob_id_ai;
DROP TRIGGER artifact_version_blob_id_ad;
DROP TRIGGER artifact_version_blob_id_au;
DROP INDEX artifact_version_message;
DROP TABLE artifact_version;
ALTER TABLE artifact_version_new RENAME TO artifact_version;

CREATE INDEX artifact_version_message ON artifact_version (message_id);
CREATE TRIGGER artifact_version_blob_id_ai AFTER INSERT ON artifact_version WHEN new.blob_id IS NOT NULL BEGIN
  UPDATE blob SET refcount = refcount + 1 WHERE id = new.blob_id;
END;
CREATE TRIGGER artifact_version_blob_id_ad AFTER DELETE ON artifact_version WHEN old.blob_id IS NOT NULL BEGIN
  UPDATE blob SET refcount = refcount - 1 WHERE id = old.blob_id;
END;
CREATE TRIGGER artifact_version_blob_id_au AFTER UPDATE OF blob_id ON artifact_version WHEN old.blob_id IS NOT new.blob_id BEGIN
  UPDATE blob SET refcount = refcount - 1 WHERE id = old.blob_id;
  UPDATE blob SET refcount = refcount + 1 WHERE id = new.blob_id;
END;
