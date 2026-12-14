import { Router } from 'express';
import { query, one } from '../db.js';
import { requireAuth, authUser, bodyOf } from '../middleware.js';

/** Event body fields, unchecked — each handler validates what it reads. */
interface EventBody {
  title: unknown;
  description: unknown;
  start_ts: unknown;
  end_ts: unknown;
  all_day: unknown;
  color: unknown;
}

interface EventRow {
  id: string; // UUID
  title: string;
  description: string | null;
  start_ts: Date;
  end_ts: Date;
  all_day: boolean;
  color: string;
  created_at: Date;
}

const router = Router();

// Calendar events — plain CRUD, no LLM involvement, scoped to req.user.id.

function isValidDate(v: unknown): v is string {
  return typeof v === 'string' && !Number.isNaN(Date.parse(v));
}

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const { from, to } = req.query;
    if (from && !isValidDate(from)) return res.status(400).json({ error: 'bad_from' });
    if (to && !isValidDate(to)) return res.status(400).json({ error: 'bad_to' });

    const events = await query(
      `SELECT id, title, description, start_ts, end_ts, all_day, color, created_at
       FROM events
       WHERE doctor_id = $1
         AND ($2::timestamptz IS NULL OR end_ts >= $2)
         AND ($3::timestamptz IS NULL OR start_ts <= $3)
       ORDER BY start_ts ASC`,
      [authUser(req).id, from || null, to || null]
    );
    res.json({ events });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, async (req, res, next) => {
  try {
    const { title, description, start_ts, end_ts, all_day, color } = bodyOf<EventBody>(req);
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'missing_title' });
    }
    if (!isValidDate(start_ts)) return res.status(400).json({ error: 'bad_start_ts' });
    if (!isValidDate(end_ts)) return res.status(400).json({ error: 'bad_end_ts' });
    if (new Date(end_ts) < new Date(start_ts)) {
      return res.status(400).json({ error: 'end_before_start' });
    }

    const event = await one(
      `INSERT INTO events (doctor_id, title, description, start_ts, end_ts, all_day, color)
       VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7,'#2304CF'))
       RETURNING id, title, description, start_ts, end_ts, all_day, color, created_at`,
      [authUser(req).id, title.trim(), description || null, start_ts, end_ts, Boolean(all_day), color || null]
    );
    res.status(201).json({ event });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', requireAuth, async (req, res, next) => {
  try {
    const existing = await one(`SELECT id FROM events WHERE id = $1 AND doctor_id = $2`, [req.params.id, authUser(req).id]);
    if (!existing) return res.status(404).json({ error: 'not_found' });

    const { title, description, start_ts, end_ts, all_day, color } = bodyOf<EventBody>(req);
    if (title !== undefined && (typeof title !== 'string' || !title.trim())) {
      return res.status(400).json({ error: 'bad_title' });
    }
    if (start_ts !== undefined && !isValidDate(start_ts)) return res.status(400).json({ error: 'bad_start_ts' });
    if (end_ts !== undefined && !isValidDate(end_ts)) return res.status(400).json({ error: 'bad_end_ts' });

    const event = await one<EventRow>(
      `UPDATE events SET
         title = COALESCE($1, title),
         description = CASE WHEN $2::boolean THEN $3 ELSE description END,
         start_ts = COALESCE($4, start_ts),
         end_ts = COALESCE($5, end_ts),
         all_day = COALESCE($6, all_day),
         color = COALESCE($7, color)
       WHERE id = $8 AND doctor_id = $9
       RETURNING id, title, description, start_ts, end_ts, all_day, color, created_at`,
      [
        title?.trim() ?? null,
        description !== undefined,
        description ?? null,
        start_ts ?? null,
        end_ts ?? null,
        all_day === undefined ? null : Boolean(all_day),
        color ?? null,
        req.params.id,
        authUser(req).id,
      ]
    );
    if (!event) return res.status(404).json({ error: 'not_found' });
    if (new Date(event.end_ts) < new Date(event.start_ts)) {
      return res.status(400).json({ error: 'end_before_start' });
    }
    res.json({ event });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireAuth, async (req, res, next) => {
  try {
    const event = await one(`DELETE FROM events WHERE id = $1 AND doctor_id = $2 RETURNING id`, [req.params.id, authUser(req).id]);
    if (!event) return res.status(404).json({ error: 'not_found' });
    res.json({ id: event.id });
  } catch (err) {
    next(err);
  }
});

export default router;
