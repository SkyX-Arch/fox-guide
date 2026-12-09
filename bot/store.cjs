"use strict";

const sqlite = require("node:sqlite");
const Database = sqlite.Database ?? sqlite.DatabaseSync;

function openStore(filename) {
  const db = new Database(filename);
  try {
    db.exec("PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    const { user_version: version } = db.prepare("PRAGMA user_version").get();
    if (version > 1) throw new Error("База создана более новой версией Лиса.");
    if (!version) db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY,
        joined_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS onboarding (
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        step TEXT NOT NULL,
        PRIMARY KEY (user_id, step)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bookmarks (
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        article TEXT NOT NULL,
        PRIMARY KEY (user_id, article)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS drafts (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('suggestion', 'event'))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY,
        request_key TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        starts_at INTEGER NOT NULL,
        description TEXT NOT NULL,
        url TEXT,
        cancelled_at INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_by_date ON events(starts_at);
      CREATE TABLE IF NOT EXISTS registrations (
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, event_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS registrations_by_event ON registrations(event_id);
      CREATE TABLE IF NOT EXISTS suggestions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source_message INTEGER NOT NULL,
        body TEXT NOT NULL,
        reviewed_at INTEGER,
        UNIQUE (user_id, source_message)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS suggestions_by_status ON suggestions(reviewed_at, id);
      PRAGMA user_version = 1;
      COMMIT;
    `);
  } catch (error) {
    db.close();
    throw error;
  }

  const statements = new Map();
  function statement(sql) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  }
  const run = (sql, ...args) => statement(sql).run(...args);
  const get = (sql, ...args) => statement(sql).get(...args);
  const all = (sql, ...args) => statement(sql).all(...args);

  function completeDraft(user, save) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const saved = save();
      run("DELETE FROM drafts WHERE user_id = ?", user);
      db.exec("COMMIT");
      return saved;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    close: () => db.close(),
    join(user) {
      run("INSERT OR IGNORE INTO users VALUES (?, ?)", user, Date.now());
    },
    deleteUser(user) {
      run("DELETE FROM users WHERE id = ?", user);
    },
    completed(user) {
      return all("SELECT step FROM onboarding WHERE user_id = ?", user).map(row => row.step);
    },
    complete(user, step) {
      run("INSERT OR IGNORE INTO onboarding VALUES (?, ?)", user, step);
    },
    bookmarks(user) {
      return all("SELECT article FROM bookmarks WHERE user_id = ?", user).map(row => row.article);
    },
    saveArticle(user, article, save) {
      if (save) run("INSERT OR IGNORE INTO bookmarks VALUES (?, ?)", user, article);
      else run("DELETE FROM bookmarks WHERE user_id = ? AND article = ?", user, article);
    },
    draft(user) {
      return get("SELECT kind FROM drafts WHERE user_id = ?", user)?.kind;
    },
    startDraft(user, kind) {
      run("INSERT INTO drafts VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET kind = excluded.kind", user, kind);
    },
    cancelDraft(user) {
      run("DELETE FROM drafts WHERE user_id = ?", user);
    },
    createSuggestion(user, message, body) {
      return completeDraft(user, () => {
        run("INSERT OR IGNORE INTO suggestions (user_id, source_message, body) VALUES (?, ?, ?)", user, message, body);
        return get("SELECT id FROM suggestions WHERE user_id = ? AND source_message = ?", user, message).id;
      });
    },
    getSuggestion(id) {
      return get("SELECT * FROM suggestions WHERE id = ?", id);
    },
    suggestionFrom(user, message) {
      return get("SELECT id FROM suggestions WHERE user_id = ? AND source_message = ?", user, message);
    },
    mySuggestions(user, offset, limit) {
      return all("SELECT * FROM suggestions WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?", user, limit, offset);
    },
    pendingSuggestions(offset, limit) {
      return all("SELECT * FROM suggestions WHERE reviewed_at IS NULL ORDER BY id LIMIT ? OFFSET ?", limit, offset);
    },
    reviewSuggestion(id) {
      run("UPDATE suggestions SET reviewed_at = ? WHERE id = ? AND reviewed_at IS NULL", Date.now(), id);
    },
    createEvent(user, key, event) {
      return completeDraft(user, () => {
        run(`INSERT OR IGNORE INTO events (request_key, title, starts_at, description, url) VALUES (?, ?, ?, ?, ?)`,
          key, event.title, event.startsAt, event.description, event.url);
        return get("SELECT id FROM events WHERE request_key = ?", key).id;
      });
    },
    eventFrom(key) {
      return get("SELECT id FROM events WHERE request_key = ?", key);
    },
    events(offset, limit) {
      return all(`SELECT * FROM events WHERE cancelled_at IS NULL AND starts_at > ?
        ORDER BY starts_at, id LIMIT ? OFFSET ?`, Date.now(), limit, offset);
    },
    myEvents(user, offset, limit) {
      return all(`SELECT e.* FROM events e JOIN registrations r ON e.id = r.event_id
        WHERE r.user_id = ?
        ORDER BY CASE WHEN e.starts_at > ? AND e.cancelled_at IS NULL THEN 0 ELSE 1 END,
          CASE WHEN e.starts_at > ? AND e.cancelled_at IS NULL THEN e.starts_at ELSE -e.starts_at END, e.id
        LIMIT ? OFFSET ?`, user, Date.now(), Date.now(), limit, offset);
    },
    getEvent(id, user) {
      return get(`SELECT e.*,
        EXISTS (SELECT 1 FROM registrations WHERE event_id = e.id AND user_id = ?) AS joined,
        (SELECT COUNT(*) FROM registrations WHERE event_id = e.id) AS attendees
        FROM events e WHERE e.id = ?`, user, id);
    },
    setRegistration(user, id, join) {
      if (join) {
        run(`INSERT OR IGNORE INTO registrations
          SELECT ?, id FROM events WHERE id = ? AND cancelled_at IS NULL AND starts_at > ?`, user, id, Date.now());
      } else {
        run("DELETE FROM registrations WHERE user_id = ? AND event_id = ?", user, id);
      }
    },
    cancelEvent(id) {
      const now = Date.now();
      run("UPDATE events SET cancelled_at = ? WHERE id = ? AND cancelled_at IS NULL AND starts_at > ?", now, id, now);
    },
    stats(stepCount) {
      return get(`SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM (SELECT user_id FROM onboarding GROUP BY user_id HAVING COUNT(*) = ?)) AS onboarded,
        (SELECT COUNT(*) FROM bookmarks) AS bookmarks,
        (SELECT COUNT(*) FROM registrations r JOIN events e ON e.id = r.event_id
          WHERE e.cancelled_at IS NULL AND e.starts_at > ?) AS registrations,
        (SELECT COUNT(*) FROM suggestions WHERE reviewed_at IS NULL) AS pending,
        (SELECT COUNT(*) FROM suggestions WHERE reviewed_at IS NOT NULL) AS reviewed`, stepCount, Date.now());
    }
  };
}

module.exports = { openStore };
