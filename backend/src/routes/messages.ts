import { Router } from 'express';
import { query, one } from '../db.js';
import { requireAuth, authUser, bodyOf } from '../middleware.js';

const router = Router();

// Real doctor-to-doctor messaging: 1:1 DMs plus one open channel per
// department. Every doctor can read and post in every department channel —
// the department list itself is the channel list, there's no separate
// "channels" table (see migrations/009_add_messaging.sql).

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

// --- Directory: who can I message? -----------------------------------
router.get('/directory', requireAuth, async (req, res, next) => {
  try {
    const doctors = await query(
      `SELECT d.id, d.full_name, d.title, d.avatar_url, d.department_id, dep.name AS department_name
       FROM doctors d LEFT JOIN departments dep ON dep.id = d.department_id
       WHERE d.id != $1
       ORDER BY d.full_name`,
      [authUser(req).id]
    );
    res.json({ doctors });
  } catch (err) {
    next(err);
  }
});

// --- Direct messages ----------------------------------------------------
router.get('/dm', requireAuth, async (req, res, next) => {
  try {
    const threads = await query(
      `SELECT
         d.id, d.full_name, d.title, d.avatar_url, dep.name AS department_name,
         t.last_content, t.last_created_at, t.last_sender_id,
         COALESCE(u.unread_count, 0)::int AS unread_count
       FROM (
         SELECT DISTINCT ON (other_id) other_id, content AS last_content, created_at AS last_created_at, sender_id AS last_sender_id
         FROM (
           SELECT CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS other_id,
                  content, created_at, sender_id
           FROM direct_messages
           WHERE sender_id = $1 OR recipient_id = $1
         ) x
         ORDER BY other_id, created_at DESC
       ) t
       JOIN doctors d ON d.id = t.other_id
       LEFT JOIN departments dep ON dep.id = d.department_id
       LEFT JOIN (
         SELECT sender_id AS other_id, COUNT(*)::int AS unread_count
         FROM direct_messages
         WHERE recipient_id = $1 AND read_at IS NULL
         GROUP BY sender_id
       ) u ON u.other_id = t.other_id
       ORDER BY t.last_created_at DESC`,
      [authUser(req).id]
    );
    res.json({ threads });
  } catch (err) {
    next(err);
  }
});

router.get('/dm/:doctorId', requireAuth, async (req, res, next) => {
  try {
    const otherId = Number(req.params.doctorId);
    if (!Number.isFinite(otherId)) return res.status(400).json({ error: 'bad_doctor_id' });

    const other = await one(`SELECT id FROM doctors WHERE id = $1`, [otherId]);
    if (!other) return res.status(404).json({ error: 'not_found' });

    const messages = await query(
      `SELECT id, sender_id, recipient_id, content, created_at, read_at
       FROM direct_messages
       WHERE (sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1)
       ORDER BY created_at ASC`,
      [authUser(req).id, otherId]
    );

    await query(
      `UPDATE direct_messages SET read_at = NOW()
       WHERE recipient_id = $1 AND sender_id = $2 AND read_at IS NULL`,
      [authUser(req).id, otherId]
    );

    res.json({ messages });
  } catch (err) {
    next(err);
  }
});

router.post('/dm/:doctorId', requireAuth, async (req, res, next) => {
  try {
    const otherId = Number(req.params.doctorId);
    if (!Number.isFinite(otherId)) return res.status(400).json({ error: 'bad_doctor_id' });
    if (otherId === authUser(req).id) return res.status(400).json({ error: 'cannot_message_self' });

    const { content } = bodyOf<{ content: unknown }>(req);
    if (!isNonEmptyString(content)) return res.status(400).json({ error: 'missing_content' });

    const other = await one(`SELECT id FROM doctors WHERE id = $1`, [otherId]);
    if (!other) return res.status(404).json({ error: 'not_found' });

    const message = await one(
      `INSERT INTO direct_messages (sender_id, recipient_id, content)
       VALUES ($1, $2, $3)
       RETURNING id, sender_id, recipient_id, content, created_at, read_at`,
      [authUser(req).id, otherId, content.trim()]
    );
    res.status(201).json({ message });
  } catch (err) {
    next(err);
  }
});

router.patch('/dm/message/:messageId', requireAuth, async (req, res, next) => {
  try {
    const { content } = bodyOf<{ content: unknown }>(req);
    if (!isNonEmptyString(content)) return res.status(400).json({ error: 'missing_content' });

    const message = await one(
      `UPDATE direct_messages SET content = $1
       WHERE id = $2 AND sender_id = $3
       RETURNING id, sender_id, recipient_id, content, created_at, read_at`,
      [content.trim(), req.params.messageId, authUser(req).id]
    );
    if (!message) return res.status(404).json({ error: 'not_found' });
    res.json({ message });
  } catch (err) {
    next(err);
  }
});

router.delete('/dm/message/:messageId', requireAuth, async (req, res, next) => {
  try {
    const message = await one(
      `DELETE FROM direct_messages WHERE id = $1 AND sender_id = $2 RETURNING id`,
      [req.params.messageId, authUser(req).id]
    );
    if (!message) return res.status(404).json({ error: 'not_found' });
    res.json({ id: message.id });
  } catch (err) {
    next(err);
  }
});

// --- Department channels -------------------------------------------------
router.get('/channels', requireAuth, async (req, res, next) => {
  try {
    const channels = await query(
      `SELECT dep.id, dep.name, dep.icon_key, last.last_content, last.last_created_at, last.last_author_name
       FROM departments dep
       LEFT JOIN LATERAL (
         SELECT cm.content AS last_content, cm.created_at AS last_created_at, doc.full_name AS last_author_name
         FROM channel_messages cm
         JOIN doctors doc ON doc.id = cm.author_id
         WHERE cm.department_id = dep.id
         ORDER BY cm.created_at DESC
         LIMIT 1
       ) last ON true
       ORDER BY dep.name`
    );
    res.json({ channels });
  } catch (err) {
    next(err);
  }
});

router.get('/channels/:departmentId', requireAuth, async (req, res, next) => {
  try {
    const departmentId = Number(req.params.departmentId);
    if (!Number.isFinite(departmentId)) return res.status(400).json({ error: 'bad_department_id' });

    const department = await one(`SELECT id, name, icon_key FROM departments WHERE id = $1`, [departmentId]);
    if (!department) return res.status(404).json({ error: 'not_found' });

    const messages = await query(
      `SELECT cm.id, cm.author_id, doc.full_name AS author_name, doc.avatar_url AS author_avatar_url,
              cm.content, cm.created_at
       FROM channel_messages cm
       JOIN doctors doc ON doc.id = cm.author_id
       WHERE cm.department_id = $1
       ORDER BY cm.created_at ASC`,
      [departmentId]
    );
    res.json({ department, messages });
  } catch (err) {
    next(err);
  }
});

router.post('/channels/:departmentId', requireAuth, async (req, res, next) => {
  try {
    const departmentId = Number(req.params.departmentId);
    if (!Number.isFinite(departmentId)) return res.status(400).json({ error: 'bad_department_id' });

    const { content } = bodyOf<{ content: unknown }>(req);
    if (!isNonEmptyString(content)) return res.status(400).json({ error: 'missing_content' });

    const department = await one(`SELECT id FROM departments WHERE id = $1`, [departmentId]);
    if (!department) return res.status(404).json({ error: 'not_found' });

    const message = await one(
      `INSERT INTO channel_messages (department_id, author_id, content)
       VALUES ($1, $2, $3)
       RETURNING id, author_id, content, created_at`,
      [departmentId, authUser(req).id, content.trim()]
    );
    const author = await one<{ full_name: string; avatar_url: string | null }>(
      `SELECT full_name, avatar_url FROM doctors WHERE id = $1`,
      [authUser(req).id]
    );

    res.status(201).json({
      message: { ...message, author_name: author?.full_name ?? null, author_avatar_url: author?.avatar_url ?? null },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/channels/message/:messageId', requireAuth, async (req, res, next) => {
  try {
    const { content } = bodyOf<{ content: unknown }>(req);
    if (!isNonEmptyString(content)) return res.status(400).json({ error: 'missing_content' });

    const message = await one(
      `UPDATE channel_messages SET content = $1
       WHERE id = $2 AND author_id = $3
       RETURNING id, department_id, author_id, content, created_at`,
      [content.trim(), req.params.messageId, authUser(req).id]
    );
    if (!message) return res.status(404).json({ error: 'not_found' });
    res.json({ message });
  } catch (err) {
    next(err);
  }
});

router.delete('/channels/message/:messageId', requireAuth, async (req, res, next) => {
  try {
    const message = await one(
      `DELETE FROM channel_messages WHERE id = $1 AND author_id = $2 RETURNING id`,
      [req.params.messageId, authUser(req).id]
    );
    if (!message) return res.status(404).json({ error: 'not_found' });
    res.json({ id: message.id });
  } catch (err) {
    next(err);
  }
});

export default router;
