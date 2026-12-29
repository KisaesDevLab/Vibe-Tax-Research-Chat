// "Licensed to <firm name>" (license/index.ts). createApp mounts these only when
// the version trusts a signing key; until then the paths answer like any unknown
// one. The name goes to every signed-in user and to nobody else: never to the
// sign-in or set-up pages, signed-link downloads or /api/health.
import { Router } from 'express';
import { z } from 'zod';
import { SETTING_KEYS } from '@vibe/db/schema';
import { env } from '../config/env.js';
import { audit } from '../lib/audit.js';
import { logger } from '../lib/logger.js';
import { deleteSetting, getSetting, setSetting } from '../lib/settings-store.js';
import { checkKey, licenseState, type Licensing, type SavedKey } from '../license/index.js';
import { newerKey } from '../license/vmf/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

export function licenseRouters(l: Licensing): { user: Router; admin: Router } {
  const state = () =>
    licenseState(l, () => getSetting(SETTING_KEYS.LICENSE_KEY), env.VIBE_LICENSE_FILE);

  // For the foot of the menu. Whatever is wrong, the answer is only "no name".
  const user = Router();
  user.use(requireAuth);
  user.get('/', async (_req, res) => {
    let firm_name: string | null = null;
    try {
      firm_name = (await state()).in_use?.firm.name ?? null;
    } catch {
      logger.warn('the license key could not be read');
    }
    res.json({ firm_name });
  });

  // Admin → Settings → License.
  const view = async () => {
    const s = await state();
    return {
      firm_name: s.in_use?.firm.name ?? null,
      key_id: s.in_use?.key_id ?? null,
      saved: s.saved,
      file: s.file,
    };
  };
  const admin = Router();
  admin.use(requireAuth, requireRole('admin'));
  admin.get('/', async (_req, res) => {
    res.json(await view());
  });

  const bodySchema = z.object({ key: z.string().min(1).max(20_000) }).strict();
  admin.put('/', async (req, res) => {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'bad_request' });
      return;
    }
    // An email often breaks a key over several lines.
    const key = parsed.data.key.replace(/\s+/g, '');
    const checked = checkKey(l, key);
    if (!checked.ok) {
      res.status(400).json({ error: 'license_key_refused', message: checked.problem });
      return;
    }
    const { in_use } = await state();
    if (in_use && newerKey(in_use, checked.payload)) {
      res.status(409).json({
        error: 'license_key_older',
        message: `This license key is older than the one in use (${in_use.key_id}). Use your firm's newest key.`,
      });
      return;
    }
    const value: SavedKey = { key, key_id: checked.payload.key_id };
    try {
      await setSetting(SETTING_KEYS.LICENSE_KEY, value, { updated_by: req.auth!.user_id });
    } catch {
      // A database error can carry the values of the query, so it is not passed on.
      logger.error('the license key could not be saved');
      res.status(500).json({
        error: 'license_key_not_saved',
        message: 'The license key could not be saved. Try again.',
      });
      return;
    }
    await audit({
      actor_user_id: req.auth!.user_id,
      action: 'admin.settings.license.set',
      metadata: { key_id: value.key_id },
      ip: req.ip,
    });
    res.json(await view());
  });

  admin.delete('/', async (req, res) => {
    const { saved } = await state();
    await deleteSetting(SETTING_KEYS.LICENSE_KEY);
    if (saved) {
      await audit({
        actor_user_id: req.auth!.user_id,
        action: 'admin.settings.license.delete',
        metadata: { key_id: saved.key_id },
        ip: req.ip,
      });
    }
    res.json(await view());
  });
  return { user, admin };
}
