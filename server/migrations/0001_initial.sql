-- Version 1 of the wxll.hx store. Applied once, inside BEGIN IMMEDIATE, by store.py.
-- Statements are separated by semicolons; no statement contains a semicolon in a string.
CREATE TABLE settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL CHECK (revision >= 1),
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE presets (
    name TEXT PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 40),
    revision INTEGER NOT NULL CHECK (revision >= 1),
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
