"use strict";

const sqlite = require("node:sqlite");
const Database = sqlite.Database ?? sqlite.DatabaseSync;
const receiptLifetime = 48 * 3600;
const dayMs = 86400000;

function openStore(filename) {
  const db = new Database(filename);
  try {
    db.exec("PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; BEGIN IMMEDIATE;");
    const { user_version: version } = db.prepare("PRAGMA user_version").get();
    if (version > 10) throw new Error("База создана более новой версией Инея.");
    if (!version) db.exec(`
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
    `);
    if (version < 2) db.exec(`
      CREATE TABLE IF NOT EXISTS poll_votes (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        choice INTEGER NOT NULL CHECK (choice BETWEEN 0 AND 2),
        PRIMARY KEY (user_id, day)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS poll_votes_by_day ON poll_votes(day, choice);
      CREATE TABLE IF NOT EXISTS daily_polls (
        day TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        title TEXT NOT NULL,
        choices TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS moderation_settings (
        chat_id INTEGER PRIMARY KEY,
        rules_url TEXT,
        revision INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS rule_acceptance (
        chat_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        PRIMARY KEY (chat_id, user_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS join_requests (
        chat_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        user_chat_id INTEGER NOT NULL,
        requested_at INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        PRIMARY KEY (chat_id, user_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS moderation_exemptions (
        chat_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        PRIMARY KEY (chat_id, user_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS moderation_actions (
        chat_id INTEGER NOT NULL,
        message_id INTEGER NOT NULL,
        target_id INTEGER NOT NULL,
        moderator_id INTEGER NOT NULL,
        action TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, message_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS moderation_actions_by_target
        ON moderation_actions(chat_id, target_id, action);
      PRAGMA user_version = 2;
    `);
    if (version < 3) db.exec(`
      CREATE TABLE IF NOT EXISTS chat_experience (
        chat_id INTEGER NOT NULL,
        message_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        digest TEXT NOT NULL,
        points INTEGER NOT NULL CHECK (points > 0),
        PRIMARY KEY (chat_id, message_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS chat_experience_user_day ON chat_experience(user_id, chat_id, day);
      CREATE INDEX IF NOT EXISTS chat_experience_user_time ON chat_experience(user_id, chat_id, sent_at);
      CREATE TABLE IF NOT EXISTS experience_grants (
        chat_id INTEGER NOT NULL,
        message_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        moderator_id INTEGER NOT NULL,
        points INTEGER NOT NULL CHECK (points > 0),
        reason TEXT NOT NULL,
        PRIMARY KEY (chat_id, message_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS experience_grants_user ON experience_grants(user_id);
      PRAGMA user_version = 3;
    `);
    if (version < 4) db.exec(`
      CREATE TABLE IF NOT EXISTS managed_chats (
        bot_id INTEGER NOT NULL,
        chat_id INTEGER NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        username TEXT NOT NULL,
        PRIMARY KEY (bot_id, chat_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS article_drafts (
        bot_id INTEGER NOT NULL,
        author_id INTEGER NOT NULL,
        message_id INTEGER NOT NULL,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        markdown TEXT NOT NULL,
        topic INTEGER,
        previewed_topic INTEGER,
        PRIMARY KEY (bot_id, author_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS published_articles (
        bot_id INTEGER NOT NULL,
        slug TEXT NOT NULL,
        metadata TEXT NOT NULL,
        PRIMARY KEY (bot_id, slug)
      ) STRICT;
      PRAGMA user_version = 4;
    `);
    if (version < 5) db.exec(`
      CREATE TABLE drafts_v5 (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('suggestion', 'event', 'poll'))
      ) STRICT;
      INSERT INTO drafts_v5 SELECT user_id, kind FROM drafts;
      DROP TABLE drafts;
      ALTER TABLE drafts_v5 RENAME TO drafts;
      CREATE TABLE IF NOT EXISTS community_polls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        creator_id INTEGER NOT NULL,
        source_message INTEGER NOT NULL,
        title TEXT NOT NULL,
        choices TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('draft', 'active', 'closed', 'discarded')),
        opened_at INTEGER,
        closed_at INTEGER,
        UNIQUE (creator_id, source_message)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_poll ON community_polls(state) WHERE state = 'active';
      CREATE UNIQUE INDEX IF NOT EXISTS one_draft_per_editor ON community_polls(creator_id) WHERE state = 'draft';
      CREATE INDEX IF NOT EXISTS recent_closed_polls ON community_polls(closed_at DESC) WHERE state = 'closed';
      CREATE TABLE IF NOT EXISTS community_poll_votes (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        poll_id INTEGER NOT NULL REFERENCES community_polls(id),
        choice INTEGER NOT NULL CHECK (choice BETWEEN 0 AND 5),
        PRIMARY KEY (user_id, poll_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS community_poll_results ON community_poll_votes(poll_id, choice);
      PRAGMA user_version = 5;
    `);
    if (version < 6) db.exec(`
      CREATE TABLE chat_experience_totals (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        messages INTEGER NOT NULL,
        days INTEGER NOT NULL,
        points INTEGER NOT NULL,
        last_day TEXT NOT NULL
      ) STRICT;
      INSERT INTO chat_experience_totals
        SELECT user_id, COUNT(*), COUNT(DISTINCT day), SUM(points), MAX(day)
        FROM chat_experience GROUP BY user_id;
      CREATE INDEX chat_experience_expiry ON chat_experience(sent_at);
      CREATE TABLE poll_participation (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        total INTEGER NOT NULL
      ) STRICT;
      INSERT INTO poll_participation SELECT user_id, COUNT(*) FROM (
        SELECT user_id FROM poll_votes
        UNION ALL
        SELECT v.user_id FROM community_poll_votes v JOIN community_polls p ON p.id = v.poll_id WHERE p.state = 'closed'
      ) GROUP BY user_id;
      CREATE TABLE poll_tallies (
        poll_id INTEGER NOT NULL REFERENCES community_polls(id),
        choice INTEGER NOT NULL,
        votes INTEGER NOT NULL,
        PRIMARY KEY (poll_id, choice)
      ) STRICT;
      INSERT INTO poll_tallies
        SELECT v.poll_id, v.choice, COUNT(*) FROM community_poll_votes v
        JOIN community_polls p ON p.id = v.poll_id WHERE p.state = 'closed' GROUP BY v.poll_id, v.choice;
      DELETE FROM community_poll_votes WHERE poll_id IN (SELECT id FROM community_polls WHERE state = 'closed');
      DROP TABLE poll_votes;
      DROP TABLE daily_polls;
      CREATE INDEX suggestions_pending_by_user ON suggestions(user_id) WHERE reviewed_at IS NULL;
      PRAGMA user_version = 6;
    `);
    if (version < 7) db.exec(`
      CREATE TABLE moderation_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id INTEGER NOT NULL,
        message_id INTEGER NOT NULL,
        thread_id INTEGER,
        complaints INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER,
        UNIQUE (chat_id, message_id)
      ) STRICT;
      CREATE INDEX open_moderation_reports ON moderation_reports(chat_id, id) WHERE resolved_at IS NULL;
      CREATE TABLE report_receipts (
        chat_id INTEGER NOT NULL,
        receipt TEXT NOT NULL,
        actor TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (chat_id, receipt)
      ) STRICT;
      CREATE INDEX report_receipts_by_actor ON report_receipts(chat_id, actor, created_at);
      CREATE INDEX report_receipts_expiry ON report_receipts(created_at);
      PRAGMA user_version = 7;
    `);
    if (version < 8) db.exec(`
      CREATE TABLE mascot_activity (
        actor TEXT PRIMARY KEY,
        day TEXT NOT NULL,
        messages INTEGER NOT NULL,
        last_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX mascot_activity_day ON mascot_activity(day);
      PRAGMA user_version = 8;
    `);
    if (version < 9) {
      db.exec(`
        ALTER TABLE moderation_actions ADD COLUMN warning_expires_at INTEGER;
        ALTER TABLE moderation_actions ADD COLUMN warning_removed_at INTEGER;
        UPDATE moderation_actions SET warning_expires_at = created_at + ${7 * dayMs} WHERE action = 'warn';
        CREATE INDEX moderation_active_warnings ON moderation_actions(chat_id, target_id, warning_expires_at)
          WHERE action = 'warn' AND warning_removed_at IS NULL;
      `);
      // Reconstruct which warning each earlier /unwarn removed before warnings had a deadline.
      const removals = db.prepare(`SELECT chat_id, target_id, created_at, message_id FROM moderation_actions
        WHERE action = 'unwarn' ORDER BY created_at, message_id`).all();
      const remove = db.prepare(`UPDATE moderation_actions SET warning_removed_at = ? WHERE rowid = (
        SELECT rowid FROM moderation_actions WHERE chat_id = ? AND target_id = ? AND action = 'warn'
          AND warning_removed_at IS NULL AND (created_at, message_id) < (?, ?)
        ORDER BY created_at DESC, message_id DESC LIMIT 1)`);
      for (const { chat_id, target_id, created_at, message_id } of removals) {
        remove.run(created_at, chat_id, target_id, created_at, message_id);
      }
      db.exec("PRAGMA user_version = 9;");
    }
    if (version < 10) db.exec(`
      ALTER TABLE moderation_actions ADD COLUMN mute_until INTEGER;
      CREATE INDEX moderation_actions_recent ON moderation_actions(chat_id, target_id, created_at DESC, message_id DESC);
      PRAGMA user_version = 10;
    `);
    db.exec("COMMIT;");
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

  function transaction(save) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const saved = save();
      db.exec("COMMIT");
      return saved;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function completeDraft(user, save) {
    return transaction(() => {
      const saved = save();
      run("DELETE FROM drafts WHERE user_id = ?", user);
      return saved;
    });
  }

  function join(user) {
    run("INSERT OR IGNORE INTO users VALUES (?, ?)", user, Date.now());
  }

  function warningStatus(chat, user, now) {
    return get(`SELECT COUNT(*) AS count, MIN(warning_expires_at) AS nextExpiry
      FROM moderation_actions WHERE chat_id = ? AND target_id = ? AND action = 'warn'
        AND warning_removed_at IS NULL AND warning_expires_at > ?`, chat, user, now);
  }

  return {
    close: () => db.close(),
    join,
    deleteUser(user, activityKey) {
      transaction(() => {
        run("DELETE FROM users WHERE id = ?", user);
        if (activityKey) run("DELETE FROM mascot_activity WHERE actor = ?", activityKey);
        run("DELETE FROM article_drafts WHERE author_id = ?", user);
        run("DELETE FROM community_polls WHERE creator_id = ? AND state IN ('draft', 'discarded')", user);
      });
    },
    rememberChat(bot, chat, enabled) {
      if (!enabled) return run("DELETE FROM managed_chats WHERE bot_id = ? AND chat_id = ?", bot, chat.id);
      run(`INSERT INTO managed_chats VALUES (?, ?, ?, ?, ?) ON CONFLICT(bot_id, chat_id) DO UPDATE SET
        type = excluded.type, title = excluded.title, username = excluded.username`,
        bot, chat.id, chat.type, chat.title ?? String(chat.id), chat.username ?? "");
    },
    managedChats(bot) {
      return all("SELECT chat_id, type, title, username FROM managed_chats WHERE bot_id = ? ORDER BY title, chat_id", bot);
    },
    isManagedChat(bot, chat) {
      return Boolean(get("SELECT 1 FROM managed_chats WHERE bot_id = ? AND chat_id = ?", bot, chat));
    },
    articleDraft(bot, author) {
      return get("SELECT * FROM article_drafts WHERE bot_id = ? AND author_id = ?", bot, author);
    },
    saveArticleDraft(bot, author, message, draft) {
      run(`INSERT INTO article_drafts VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
        ON CONFLICT(bot_id, author_id) DO UPDATE SET message_id = excluded.message_id, slug = excluded.slug,
          title = excluded.title, summary = excluded.summary, markdown = excluded.markdown, topic = NULL, previewed_topic = NULL
        WHERE excluded.message_id > article_drafts.message_id`,
        bot, author, message, draft.slug, draft.title, draft.summary, draft.markdown);
    },
    setArticleTopic(bot, author, slug, topic) {
      run("UPDATE article_drafts SET topic = ?, previewed_topic = NULL WHERE bot_id = ? AND author_id = ? AND slug = ? AND topic IS NOT ?",
        topic, bot, author, slug, topic);
    },
    markArticlePreviewed(bot, author, slug, topic) {
      run("UPDATE article_drafts SET previewed_topic = ? WHERE bot_id = ? AND author_id = ? AND slug = ? AND topic = ?",
        topic, bot, author, slug, topic);
    },
    discardArticleDraft(bot, author, slug) {
      run("DELETE FROM article_drafts WHERE bot_id = ? AND author_id = ? AND slug = ?", bot, author, slug);
    },
    publishArticle(bot, author, metadata) {
      transaction(() => {
        run("INSERT OR IGNORE INTO published_articles VALUES (?, ?, ?)", bot, metadata.id, JSON.stringify(metadata));
        run("DELETE FROM article_drafts WHERE bot_id = ? AND author_id = ? AND slug = ?", bot, author, metadata.id);
      });
    },
    publishedArticles(bot) {
      return all("SELECT metadata FROM published_articles WHERE bot_id = ? ORDER BY rowid DESC", bot)
        .map(row => JSON.parse(row.metadata));
    },
    isPublishedArticle(bot, slug) {
      return Boolean(get("SELECT 1 FROM published_articles WHERE bot_id = ? AND slug = ?", bot, slug));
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
      if (save) return run("INSERT OR IGNORE INTO bookmarks VALUES (?, ?)", user, article).changes > 0;
      return run("DELETE FROM bookmarks WHERE user_id = ? AND article = ?", user, article).changes > 0;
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
        const duplicate = get("SELECT id FROM suggestions WHERE user_id = ? AND source_message = ?", user, message);
        if (duplicate) return duplicate.id;
        if (get("SELECT COUNT(*) AS pending FROM suggestions WHERE user_id = ? AND reviewed_at IS NULL", user).pending >= 3) {
          return undefined;
        }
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
        return run(`INSERT OR IGNORE INTO registrations
          SELECT ?, id FROM events WHERE id = ? AND cancelled_at IS NULL AND starts_at > ?`, user, id, Date.now()).changes > 0;
      }
      return run("DELETE FROM registrations WHERE user_id = ? AND event_id = ?", user, id).changes > 0;
    },
    cancelEvent(id) {
      const now = Date.now();
      run("UPDATE events SET cancelled_at = ? WHERE id = ? AND cancelled_at IS NULL AND starts_at > ?", now, id, now);
    },
    currentPoll() {
      return get("SELECT id, title, choices, state FROM community_polls WHERE state = 'active'");
    },
    latestClosedPoll() {
      return get("SELECT id, title FROM community_polls WHERE state = 'closed' ORDER BY closed_at DESC, id DESC LIMIT 1");
    },
    publishedPoll(id) {
      return get("SELECT id, title, choices, state FROM community_polls WHERE id = ? AND state IN ('active', 'closed')", id);
    },
    pollDraft(user) {
      return get("SELECT id, title, choices FROM community_polls WHERE creator_id = ? AND state = 'draft'", user);
    },
    savePollDraft(user, source, title, choices) {
      return completeDraft(user, () => {
        if (get("SELECT 1 FROM community_polls WHERE creator_id = ? AND source_message = ?", user, source)) return;
        run("UPDATE community_polls SET state = 'discarded' WHERE creator_id = ? AND state = 'draft'", user);
        run(`INSERT INTO community_polls (creator_id, source_message, title, choices, state) VALUES (?, ?, ?, ?, 'draft')`,
          user, source, title, JSON.stringify(choices));
      });
    },
    openPoll(user, id) {
      return run(`UPDATE community_polls SET state = 'active', opened_at = ?
        WHERE id = ? AND creator_id = ? AND state = 'draft'
          AND NOT EXISTS (SELECT 1 FROM community_polls WHERE state = 'active')`, Date.now(), id, user).changes > 0;
    },
    closePoll(id) {
      return transaction(() => {
        const changed = run("UPDATE community_polls SET state = 'closed', closed_at = ? WHERE id = ? AND state = 'active'",
          Date.now(), id).changes;
        if (!changed) return false;
        run("INSERT INTO poll_tallies SELECT poll_id, choice, COUNT(*) FROM community_poll_votes WHERE poll_id = ? GROUP BY choice", id);
        run(`INSERT INTO poll_participation SELECT user_id, 1 FROM community_poll_votes WHERE poll_id = ?
          ON CONFLICT(user_id) DO UPDATE SET total = poll_participation.total + 1`, id);
        run("DELETE FROM community_poll_votes WHERE poll_id = ?", id);
        return true;
      });
    },
    voteInPoll(user, id, choice) {
      return transaction(() => {
        if (!get(`SELECT 1 FROM community_polls WHERE id = ? AND state = 'active'
          AND ? BETWEEN 0 AND json_array_length(choices) - 1`, id, choice)) return false;
        join(user);
        run(`INSERT INTO community_poll_votes VALUES (?, ?, ?)
          ON CONFLICT(user_id, poll_id) DO UPDATE SET choice = excluded.choice
          WHERE community_poll_votes.choice <> excluded.choice`, user, id, choice);
        return true;
      });
    },
    pollResults(user, id) {
      return {
        choice: get("SELECT choice FROM community_poll_votes WHERE user_id = ? AND poll_id = ?", user, id)?.choice ?? null,
        counts: all(`SELECT choice, votes FROM poll_tallies WHERE poll_id = ?
          UNION ALL SELECT choice, COUNT(*) FROM community_poll_votes WHERE poll_id = ? GROUP BY choice`, id, id)
      };
    },
    profile(user) {
      const activity = get(`SELECT
        (SELECT COUNT(*) FROM onboarding WHERE user_id = $user) AS steps,
        (COALESCE((SELECT total FROM poll_participation WHERE user_id = $user), 0) +
         (SELECT COUNT(*) FROM community_poll_votes WHERE user_id = $user)) AS polls,
        (SELECT COUNT(*) FROM bookmarks WHERE user_id = $user) AS bookmarks,
        (SELECT COUNT(*) FROM registrations r JOIN events e ON e.id = r.event_id
          WHERE r.user_id = $user AND e.cancelled_at IS NULL AND e.starts_at > $now) AS meetings,
        (SELECT COUNT(*) FROM registrations r JOIN events e ON e.id = r.event_id
          WHERE r.user_id = $user AND e.cancelled_at IS NULL) AS signups`, { $user: user, $now: Date.now() });
      const chat = get("SELECT messages, days AS chatDays, points AS chatXp FROM chat_experience_totals WHERE user_id = ?", user)
        ?? { messages: 0, chatDays: 0, chatXp: 0 };
      const awards = get(`SELECT COUNT(*) AS grants, COALESCE(SUM(points), 0) AS grantXp
        FROM experience_grants WHERE user_id = ?`, user);
      const recentGrants = all("SELECT points, reason FROM experience_grants WHERE user_id = ? ORDER BY rowid DESC LIMIT 5", user);
      return { ...activity, ...chat, ...awards, recentGrants };
    },
    recordChatExperience({ chat, message, user, day, date, digest, points, dailyLimit, cooldown }) {
      const now = Math.floor(Date.now() / 1000);
      if (date < now - receiptLifetime || date > now + 60) return false;
      return transaction(() => {
        const stats = get(`SELECT COUNT(*) AS total, MAX(digest = ?) AS repeated FROM chat_experience
          WHERE user_id = ? AND chat_id = ? AND day = ?`, digest, user, chat, day);
        const last = get(`SELECT MAX(sent_at) AS time FROM chat_experience WHERE user_id = ? AND chat_id = ?`, user, chat);
        if (stats.total >= dailyLimit || stats.repeated || (last.time !== null && date - last.time < cooldown)) return false;
        join(user);
        const added = run("INSERT OR IGNORE INTO chat_experience VALUES (?, ?, ?, ?, ?, ?, ?)",
          chat, message, user, day, date, digest, points).changes > 0;
        if (added) run(`INSERT INTO chat_experience_totals VALUES (?, 1, 1, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET messages = messages + 1, points = points + excluded.points,
            days = days + (excluded.last_day > last_day), last_day = MAX(last_day, excluded.last_day)`, user, points, day);
        return added;
      });
    },
    pruneChatReceipts(now = Date.now()) {
      const cutoff = Math.floor(now / 1000) - receiptLifetime;
      return run("DELETE FROM chat_experience WHERE sent_at < ?", cutoff).changes;
    },
    recordMascotActivity(actor, day, date) {
      run(`INSERT INTO mascot_activity (actor, day, messages, last_at)
        SELECT ?, ?, 1, ? WHERE EXISTS (SELECT 1 FROM mascot_activity WHERE actor = ?)
          OR (SELECT COUNT(*) FROM mascot_activity WHERE day = ?) < 10000
        ON CONFLICT(actor) DO UPDATE SET day = excluded.day, last_at = excluded.last_at,
          messages = CASE WHEN excluded.day > mascot_activity.day THEN 1 ELSE mascot_activity.messages + 1 END
        WHERE excluded.day > mascot_activity.day OR (
          excluded.day = mascot_activity.day AND mascot_activity.messages < 8 AND excluded.last_at >= mascot_activity.last_at + 90
        )`, actor, day, date, actor, day);
    },
    mascotActivity(actor, day) {
      return get("SELECT messages FROM mascot_activity WHERE actor = ? AND day = ?", actor, day)?.messages ?? 0;
    },
    pruneMascotActivity(day) {
      run("DELETE FROM mascot_activity WHERE day < ?", day);
    },
    grantExperience(chat, message, user, moderator, points, reason) {
      return transaction(() => {
        if (get("SELECT 1 FROM experience_grants WHERE chat_id = ? AND message_id = ?", chat, message)) return false;
        join(user);
        return run("INSERT INTO experience_grants VALUES (?, ?, ?, ?, ?, ?)",
          chat, message, user, moderator, points, reason).changes > 0;
      });
    },
    modSettings(chat) {
      return get("SELECT rules_url, revision FROM moderation_settings WHERE chat_id = ?", chat);
    },
    setRules(chat, url) {
      run(`INSERT INTO moderation_settings VALUES (?, ?, 1) ON CONFLICT(chat_id) DO
        UPDATE SET rules_url = excluded.rules_url, revision = revision + 1`, chat, url);
    },
    exempt(chat, user) {
      return Boolean(get("SELECT 1 FROM moderation_exemptions WHERE chat_id = ? AND user_id = ?", chat, user));
    },
    accepted(chat, user, revision) {
      return Boolean(get("SELECT 1 FROM rule_acceptance WHERE chat_id = ? AND user_id = ? AND revision = ?", chat, user, revision));
    },
    acceptRules(chat, user, revision) {
      run(`INSERT INTO rule_acceptance VALUES (?, ?, ?) ON CONFLICT(chat_id, user_id)
        DO UPDATE SET revision = excluded.revision`, chat, user, revision);
    },
    setJoinRequest(chat, user, userChat, date, revision) {
      run(`INSERT INTO join_requests VALUES (?, ?, ?, ?, ?) ON CONFLICT(chat_id, user_id)
        DO UPDATE SET user_chat_id = excluded.user_chat_id, requested_at = excluded.requested_at,
          revision = excluded.revision WHERE excluded.requested_at >= requested_at`, chat, user, userChat, date, revision);
    },
    joinRequest(chat, user) {
      return get("SELECT * FROM join_requests WHERE chat_id = ? AND user_id = ?", chat, user);
    },
    clearJoinRequest(chat, user) {
      run("DELETE FROM join_requests WHERE chat_id = ? AND user_id = ?", chat, user);
    },
    modAction(chat, message) {
      return get("SELECT action, reason FROM moderation_actions WHERE chat_id = ? AND message_id = ?", chat, message);
    },
    moderationHistory(chat, user, now = Date.now()) {
      const totals = get(`SELECT
          COUNT(*) FILTER (WHERE action = 'warn') AS issued,
          COUNT(*) FILTER (WHERE action = 'ban') AS bans,
          COUNT(*) FILTER (WHERE action = 'kick') AS kicks,
          COUNT(*) FILTER (WHERE action = 'mute' OR (action = 'warn' AND mute_until IS NOT NULL)) AS mutes
        FROM moderation_actions WHERE chat_id = ? AND target_id = ?`, chat, user);
      return {
        totals,
        warnings: warningStatus(chat, user, now),
        recent: all(`SELECT action, reason, moderator_id, created_at, mute_until FROM moderation_actions
          WHERE chat_id = ? AND target_id = ? ORDER BY created_at DESC, message_id DESC LIMIT 5`, chat, user)
      };
    },
    lodgeReport(chat, message, thread, actor, receipt, now = Date.now()) {
      return transaction(() => {
        const cutoff = now - dayMs;
        const report = get("SELECT resolved_at FROM moderation_reports WHERE chat_id = ? AND message_id = ?", chat, message);
        const existing = get("SELECT created_at FROM report_receipts WHERE chat_id = ? AND receipt = ?", chat, receipt);
        if (existing?.created_at >= cutoff) return "duplicate";
        if (get("SELECT COUNT(*) AS n FROM report_receipts WHERE chat_id = ? AND actor = ? AND created_at >= ?", chat, actor, cutoff).n >= 3) {
          return "limited";
        }
        if (!report && get("SELECT COUNT(*) AS n FROM moderation_reports WHERE chat_id = ? AND resolved_at IS NULL", chat).n >= 100) {
          return "full";
        }
        if (get("SELECT COUNT(*) AS n FROM report_receipts WHERE chat_id = ? AND created_at >= ?", chat, cutoff).n >= 1000) {
          return "full";
        }
        run(`INSERT INTO report_receipts VALUES (?, ?, ?, ?) ON CONFLICT(chat_id, receipt)
          DO UPDATE SET created_at = excluded.created_at`, chat, receipt, actor, now);
        run(`INSERT INTO moderation_reports (chat_id, message_id, thread_id, created_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(chat_id, message_id) DO UPDATE SET complaints = complaints + 1 WHERE resolved_at IS NULL`,
          chat, message, thread, now);
        return "accepted";
      });
    },
    pendingReports(chat, limit, offset) {
      return all(`SELECT id, message_id, thread_id, complaints FROM moderation_reports
        WHERE chat_id = ? AND resolved_at IS NULL ORDER BY id LIMIT ? OFFSET ?`, chat, limit, offset);
    },
    resolveReport(chat, id) {
      return run("UPDATE moderation_reports SET resolved_at = ? WHERE chat_id = ? AND id = ? AND resolved_at IS NULL",
        Date.now(), chat, id).changes > 0;
    },
    pruneReports(now = Date.now()) {
      transaction(() => {
        run("DELETE FROM report_receipts WHERE created_at < ?", now - dayMs);
        run("DELETE FROM moderation_reports WHERE created_at < ? OR resolved_at < ?", now - 30 * dayMs, now - 7 * dayMs);
      });
    },
    recordModAction(chat, message, target, moderator, action, reason, now = Date.now(), warningExpiresAt = now + 7 * dayMs,
      muteUntil = null) {
      const record = () => run(`INSERT OR IGNORE INTO moderation_actions
        (chat_id, message_id, target_id, moderator_id, action, reason, created_at, warning_expires_at, mute_until)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      chat, message, target, moderator, action, reason, now, action === "warn" ? warningExpiresAt : null, muteUntil).changes > 0;
      if (action === "modexempt" || action === "modunexempt") {
        return transaction(() => {
          if (!record()) return false;
          if (action === "modexempt") run("INSERT OR IGNORE INTO moderation_exemptions VALUES (?, ?)", chat, target);
          else run("DELETE FROM moderation_exemptions WHERE chat_id = ? AND user_id = ?", chat, target);
          return true;
        });
      }
      if (action !== "unwarn") return record();
      return transaction(() => {
        if (get("SELECT 1 FROM moderation_actions WHERE chat_id = ? AND message_id = ?", chat, message)) return false;
        const removed = run(`UPDATE moderation_actions SET warning_removed_at = ? WHERE rowid = (
          SELECT rowid FROM moderation_actions WHERE chat_id = ? AND target_id = ? AND action = 'warn'
            AND warning_removed_at IS NULL AND warning_expires_at > ?
          ORDER BY created_at DESC, message_id DESC LIMIT 1)`, now, chat, target, now);
        return removed.changes > 0 && record();
      });
    },
    warningStatus(chat, user, now = Date.now()) {
      return warningStatus(chat, user, now);
    },
    warns(chat, user, now = Date.now()) {
      return warningStatus(chat, user, now).count;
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
