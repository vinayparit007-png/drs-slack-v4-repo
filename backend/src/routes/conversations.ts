import { Router } from 'express';
import { query, one } from '../db.js';
import { requireAuth, authUser, bodyOf } from '../middleware.js';

const router = Router();

// Everything here is scoped to req.user.id — a doctor only ever sees their
// own AI copilot conversations, never another doctor's.

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const conversations = await query(
      `SELECT id, title, updated_at FROM conversations
       WHERE doctor_id = $1 ORDER BY updated_at DESC`,
      [authUser(req).id]
    );
    res.json({ conversations });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, async (req, res, next) => {
  try {
    const { title } = bodyOf<{ title: string }>(req);
    const conversation = await one(
      `INSERT INTO conversations (doctor_id, title) VALUES ($1, $2)
       RETURNING id, title, created_at, updated_at`,
      [authUser(req).id, title || 'New chat']
    );
    res.status(201).json({ conversation });
  } catch (err) {
    next(err);
  }
});

async function loadOwnedConversation(id: string, doctorId: number): Promise<{ id: string } | null> {
  return one<{ id: string }>(`SELECT id FROM conversations WHERE id = $1 AND doctor_id = $2`, [id, doctorId]);
}

router.get('/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const conversation = await loadOwnedConversation(req.params.id, authUser(req).id);
    if (!conversation) return res.status(404).json({ error: 'not_found' });

    const messages = await query(
      `SELECT id, role, content, created_at FROM messages
       WHERE conversation_id = $1 ORDER BY created_at ASC`,
      [req.params.id]
    );
    res.json({ messages });
  } catch (err) {
    next(err);
  }
});

// If the conversation's title is still the default, adopt the first user
// message as the title (truncated) — same "auto-title from first turn"
// behavior most chat UIs use, so the sidebar doesn't fill up with "New chat".
router.post('/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const conversation = await one<{ id: string; title: string }>(
      `SELECT id, title FROM conversations WHERE id = $1 AND doctor_id = $2`,
      [req.params.id, authUser(req).id]
    );
    if (!conversation) return res.status(404).json({ error: 'not_found' });

    const { role, content } = bodyOf<{ role: unknown; content: unknown }>(req);
    if (role !== 'user' && role !== 'assistant') {
      return res.status(400).json({ error: 'invalid_role', message: 'role must be "user" or "assistant"' });
    }
    if (!content || typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ error: 'missing_content' });
    }

    const message = await one(
      `INSERT INTO messages (conversation_id, role, content) VALUES ($1, $2, $3)
       RETURNING id, role, content, created_at`,
      [req.params.id, role, content]
    );

    const newTitle =
      role === 'user' && conversation.title === 'New chat'
        ? content.trim().slice(0, 60)
        : null;

    await query(
      `UPDATE conversations SET updated_at = NOW(), title = COALESCE($1, title) WHERE id = $2`,
      [newTitle, req.params.id]
    );

    res.status(201).json({ message });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', requireAuth, async (req, res, next) => {
  try {
    const { title } = bodyOf<{ title: unknown }>(req);
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'missing_title' });
    }

    const conversation = await one(
      `UPDATE conversations SET title = $1, updated_at = NOW()
       WHERE id = $2 AND doctor_id = $3
       RETURNING id, title, updated_at`,
      [title.trim().slice(0, 200), req.params.id, authUser(req).id]
    );
    if (!conversation) return res.status(404).json({ error: 'not_found' });

    res.json({ conversation });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireAuth, async (req, res, next) => {
  try {
    const conversation = await one(
      `DELETE FROM conversations WHERE id = $1 AND doctor_id = $2 RETURNING id`,
      [req.params.id, authUser(req).id]
    );
    if (!conversation) return res.status(404).json({ error: 'not_found' });

    res.json({ id: conversation.id });
  } catch (err) {
    next(err);
  }
});

export default router;
