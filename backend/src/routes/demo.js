import { Router } from 'express';
import { resetDemoData } from '../resetDemo.js';

const router = Router();

// Unauthenticated on purpose — the frontend calls this on every page load,
// including the login screen, before any doctor has signed in.
router.post('/reset', async (_req, res, next) => {
  try {
    await resetDemoData();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
