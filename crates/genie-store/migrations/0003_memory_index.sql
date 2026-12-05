-- Memory index (06 §6): a short title per entry for the prompt index, a use count for
-- ranking, and a pin that keeps an entry in the index. `memory_fts` now covers the title
-- as well as the text.
ALTER TABLE memory ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE memory ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memory ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;

-- Existing entries: the text on one line, cut to 120 characters.
UPDATE memory SET title = CASE
    WHEN length(trim(replace(replace(text, char(13), ' '), char(10), ' '))) <= 120
      THEN trim(replace(replace(text, char(13), ' '), char(10), ' '))
    ELSE substr(trim(replace(replace(text, char(13), ' '), char(10), ' ')), 1, 119) || '…'
  END;

DROP TRIGGER memory_fts_ai;
DROP TRIGGER memory_fts_ad;
DROP TRIGGER memory_fts_au;
DROP TABLE memory_fts;
CREATE VIRTUAL TABLE memory_fts USING fts5 (
  title, text, content = 'memory', content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER memory_fts_ai AFTER INSERT ON memory BEGIN
  INSERT INTO memory_fts (rowid, title, text) VALUES (new.rowid, new.title, new.text);
END;
CREATE TRIGGER memory_fts_ad AFTER DELETE ON memory BEGIN
  INSERT INTO memory_fts (memory_fts, rowid, title, text) VALUES ('delete', old.rowid, old.title, old.text);
END;
CREATE TRIGGER memory_fts_au AFTER UPDATE OF title, text ON memory BEGIN
  INSERT INTO memory_fts (memory_fts, rowid, title, text) VALUES ('delete', old.rowid, old.title, old.text);
  INSERT INTO memory_fts (rowid, title, text) VALUES (new.rowid, new.title, new.text);
END;
INSERT INTO memory_fts (memory_fts) VALUES ('rebuild');
