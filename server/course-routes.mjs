import courseRoutes from '../web/src/local/routes/courses.js';
import {RESPONSE} from '../web/src/local/context.js';

// The Courses tab on the Node server. The browser app answers /api/courses/* from IndexedDB with
// web/src/local/routes/courses.js; this mounts those same handlers on Express over a per-account
// SQLite store, so both builds share one set of course rules and answers.
const COLLECTIONS = {courses: 'id', course_cards: 'id', drill_sessions: 'id'};
const INDEXES = {course_cards: ['courseId'], drill_sessions: ['courseId', 'state']};

export function courseStore(db, userId) {
  const checked = name => {
    if (name !== 'progress' && !COLLECTIONS[name]) throw new Error(`Unknown collection: ${name}`);
    return name;
  };
  // Course progress (line and quiz) shares the account's progress table with lessons and puzzles,
  // as it shares the progress collection in the browser.
  const progressRow = ({kind, item_id}) => ({key: `${kind}:${item_id}`, kind, itemId: item_id});
  const splitKey = key => { const at = key.indexOf(':'); return at < 0 ? null : [key.slice(0, at), key.slice(at + 1)]; };
  return {
    async get(name, key) {
      if (checked(name) === 'progress') {
        const parts = typeof key === 'string' ? splitKey(key) : null;
        const row = parts && db.prepare('SELECT kind,item_id FROM progress WHERE user_id=? AND kind=? AND item_id=?').get(userId, ...parts);
        return row ? progressRow(row) : null;
      }
      const row = db.prepare('SELECT data FROM course_store WHERE user_id=? AND collection=? AND key=?').get(userId, name, String(key));
      return row ? JSON.parse(row.data) : null;
    },
    // First-put order; an update keeps its place, as the browser store does.
    async list(name, {index, value} = {}) {
      if (checked(name) === 'progress') {
        if (index && index !== 'kind') throw new Error(`progress has no index ${index}.`);
        const rows = index ? db.prepare('SELECT kind,item_id FROM progress WHERE user_id=? AND kind=? ORDER BY rowid').all(userId, value) : db.prepare('SELECT kind,item_id FROM progress WHERE user_id=? ORDER BY rowid').all(userId);
        return rows.map(progressRow);
      }
      if (index && !INDEXES[name]?.includes(index)) throw new Error(`${name} has no index ${index}.`);
      const values = db.prepare('SELECT data FROM course_store WHERE user_id=? AND collection=? ORDER BY seq').all(userId, name).map(row => JSON.parse(row.data));
      return index ? values.filter(item => item[index] === value) : values;
    },
    async put(name, value) {
      if (checked(name) === 'progress') {
        db.prepare('INSERT OR IGNORE INTO progress VALUES (?,?,?)').run(userId, value.kind, value.itemId);
        return;
      }
      const key = value?.[COLLECTIONS[name]];
      if (typeof key !== 'string') throw new Error(`${name} needs a string ${COLLECTIONS[name]}.`);
      db.prepare('INSERT INTO course_store (user_id,collection,key,data) VALUES (?,?,?,?) ON CONFLICT(user_id,collection,key) DO UPDATE SET data=excluded.data').run(userId, name, key, JSON.stringify(value));
    },
    async delete(name, key) {
      if (checked(name) === 'progress') {
        const parts = typeof key === 'string' ? splitKey(key) : null;
        return Boolean(parts && db.prepare('DELETE FROM progress WHERE user_id=? AND kind=? AND item_id=?').run(userId, ...parts).changes);
      }
      return Boolean(db.prepare('DELETE FROM course_store WHERE user_id=? AND collection=? AND key=?').run(userId, name, String(key)).changes);
    },
  };
}

export function installCourses(app, db, {nowMs = Date.now, fetchText} = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS course_store (seq INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id), collection TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(user_id,collection,key));`);
  // One read-modify-write step at a time, like the browser's atomic(). Each step is a single SQLite
  // transaction, so a failed step leaves nothing half saved.
  let queue = Promise.resolve();
  const atomic = work => {
    const run = queue.then(async () => {
      db.exec('BEGIN IMMEDIATE');
      try { const result = await work(); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    });
    queue = run.catch(() => {});
    return run;
  };
  const contextFor = userId => {
    const store = courseStore(db, userId);
    return {store, now: nowMs, atomic, fetchText, addProgress: (kind, itemId) => store.put('progress', {kind, itemId})};
  };
  const table = courseRoutes(contextFor(null));
  table.forEach(([method, pattern], index) => {
    app[method.toLowerCase()](pattern, async (req, res) => {
      const handler = courseRoutes(contextFor(req.user.id))[index][2];
      const result = await handler({params: req.params, query: req.query, body: req.body});
      if (result?.[RESPONSE]) res.status(result.status).json(result.body);
      else res.json(result);
    });
  });
}
