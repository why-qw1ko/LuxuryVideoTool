CREATE TABLE android_release_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    published_at INTEGER NOT NULL,
    metadata TEXT NOT NULL
);

CREATE INDEX android_release_history_published ON android_release_history (published_at DESC, id DESC);
