// `users.can_override_model`: whether a user may choose a model other than the
// firm's default. Admins always may.
import { eq } from 'drizzle-orm';
import { getDb } from '@vibe/db';
import { users } from '@vibe/db/schema';

export async function mayOverrideModel(auth: { user_id: string; role: string }): Promise<boolean> {
  if (auth.role === 'admin') return true;
  const [row] = await getDb()
    .select({ allowed: users.can_override_model })
    .from(users)
    .where(eq(users.id, auth.user_id))
    .limit(1);
  return row?.allowed === true;
}
