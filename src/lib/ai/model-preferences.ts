import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { readAiCredentialSecret } from "@/lib/ai/credentials";
import { freeAiSettings, listAvailableFreeModels } from "@/lib/ai/free-model";
import { FREE_MODEL_CHOICE_PREFIX, normalizeChatModelChoice, storedChatModelChoice, type AiModelPreferences } from "@/lib/ai/model-preferences-types";
import { ownKeyModels, aiKeyProviderOrder } from "@/lib/ai/own-key-model";
import { AppConflictError, AppForbiddenError, AppInvalidInputError, appendAudit, assertTrip, inTransaction } from "@/lib/app/repository";
import { lockCurrentTripActor } from "@/lib/app/trip-authorization";
import { GUEST_FREE_MODEL, type KeyedModelProvider } from "@/lib/app/types";
import type { AuthenticatedSession } from "@/lib/auth/repository";

export const aiModelPreferencesInputSchema = z.object({
  expectedRevision: z.number().int().min(0),
  showFreeModels: z.boolean().optional(),
  modelChoice: z.string().max(165).transform((value, context) => {
    const normalized = normalizeChatModelChoice(value);
    if (normalized) return normalized;
    context.addIssue({ code: "custom", message: "Choose an available model." });
    return z.NEVER;
  }).optional(),
}).strict().refine((value) => value.showFreeModels !== undefined || value.modelChoice !== undefined);
type Input = z.infer<typeof aiModelPreferencesInputSchema>;
type Db = Pick<PoolClient, "query">;
type Row = { show_free_models: boolean; last_chat_model: string | null; last_free_model: string | null; picker_revision: number };
const columns = "show_free_models, last_chat_model, last_free_model, picker_revision";
type KeyRow = { provider: KeyedModelProvider; revision: string };
type Dependencies = {
  usable?: (db: Db, userId: string, provider: KeyedModelProvider) => Promise<boolean>;
  freeCatalog?: () => Promise<{ models: { id: string }[] }>;
};
async function lockPickerActor(client: Db, session: AuthenticatedSession) {
  await lockCurrentTripActor(client, session);
  const account = await client.query<{ guest_expires_at: Date | null }>(`SELECT guest_expires_at FROM app_users
    WHERE id = $1 AND suspended_at IS NULL FOR SHARE`, [session.userId]);
  if (!account.rowCount) throw new AppForbiddenError("Sign in again.");
  const active = await client.query<{ expires_at: Date; absolute_expires_at: Date }>(`SELECT expires_at, absolute_expires_at FROM auth_sessions
    WHERE id = $1 AND trip_id = $2 AND member_id = $3 AND user_id = $4 AND generation = $5 AND revoked_at IS NULL FOR SHARE`,
  [session.sessionId, session.tripId, session.memberId, session.userId, session.generation]);
  if (!active.rowCount) throw new AppForbiddenError("Your session changed. Sign in again.");
  // Read the wall clock only after every lock is acquired, not the transaction's start time.
  const now = (await client.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0]!.now.getTime();
  if (active.rows[0]!.expires_at.getTime() <= now || active.rows[0]!.absolute_expires_at.getTime() <= now
    || (account.rows[0]!.guest_expires_at && account.rows[0]!.guest_expires_at.getTime() <= now)) {
    throw new AppForbiddenError("Your session expired. Sign in again.");
  }
}
async function keys(db: Db, userId: string) {
  return (await db.query<KeyRow>("SELECT provider, updated_at::text AS revision FROM user_ai_credentials WHERE user_id = $1 AND validated_at IS NOT NULL ORDER BY provider", [userId])).rows;
}
function view(row: Row | undefined, providers: KeyedModelProvider[]): AiModelPreferences {
  return { showFreeModels: row?.show_free_models ?? false,
    lastModelChoice: storedChatModelChoice(row?.last_chat_model, row?.last_free_model), usableProviders: providers, revision: row?.picker_revision ?? 0 };
}
async function verifiedProviders(pool: Pool, session: AuthenticatedSession, dependencies: Dependencies) {
  const initial = await inTransaction(pool, async (client) => {
    await lockPickerActor(client, session);
    return keys(client, session.userId);
  });
  // KMS/Secret Manager calls happen outside locks; only a boolean leaves this scope.
  const checked = await Promise.all(initial.map(async (key) => ({ ...key,
    usable: await (dependencies.usable ?? (async (db, userId, provider) => Boolean(await readAiCredentialSecret(db, userId, provider))))(pool, session.userId, key.provider) })));
  return checked;
}

export async function getAiModelPreferences(pool: Pool, session: AuthenticatedSession, tripId: string, dependencies: Dependencies = {}): Promise<AiModelPreferences> {
  assertTrip(session, tripId);
  const checked = await verifiedProviders(pool, session, dependencies);
  return inTransaction(pool, async (client) => {
    await lockPickerActor(client, session);
    const current = await keys(client, session.userId);
    const providers = aiKeyProviderOrder.filter((provider) => checked.some((key) => key.provider === provider && key.usable
      && current.some((now) => now.provider === provider && now.revision === key.revision)));
    const row = await client.query<Row>(`SELECT ${columns} FROM account_ai_preferences WHERE user_id = $1`, [session.userId]);
    return view(row.rows[0], providers);
  });
}

export async function saveAiModelPreferences(pool: Pool, session: AuthenticatedSession, tripId: string, input: Input, dependencies: Dependencies = {}): Promise<AiModelPreferences> {
  assertTrip(session, tripId);
  const value = aiModelPreferencesInputSchema.parse(input);
  const initialKeys = await keys(pool, session.userId);
  const current = await getAiModelPreferences(pool, session, tripId, dependencies);
  const freeId = value.modelChoice?.startsWith(FREE_MODEL_CHOICE_PREFIX) ? value.modelChoice.slice(FREE_MODEL_CHOICE_PREFIX.length) : null;
  if (value.modelChoice) {
    if (freeId) {
      if (!freeAiSettings().enabled || (current.usableProviders.length && !(value.showFreeModels ?? current.showFreeModels))) {
        throw new AppInvalidInputError("Show free models in Settings before choosing one.");
      }
      const catalog = await (dependencies.freeCatalog ?? (() => listAvailableFreeModels({ settings: freeAiSettings(), signal: AbortSignal.timeout(12_000) })))();
      if (!catalog.models.some((entry) => entry.id === freeId)) throw new AppInvalidInputError("This free model is no longer available.");
    } else if (!(ownKeyModels(current.usableProviders) as readonly string[]).includes(value.modelChoice)) {
      throw new AppInvalidInputError("Add a usable API key for this model first.");
    }
  }
  return inTransaction(pool, async (client) => {
    await lockPickerActor(client, session);
    await client.query("INSERT INTO account_ai_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [session.userId]);
    const row = (await client.query<Row>(`SELECT ${columns} FROM account_ai_preferences WHERE user_id = $1 FOR UPDATE`, [session.userId])).rows[0]!;
    if (row.picker_revision !== value.expectedRevision) throw new AppConflictError("Your model choice changed elsewhere. Reload before saving.");
    const keyProviders = new Set((await keys(client, session.userId)).filter((key) => initialKeys.some((old) => old.provider === key.provider && old.revision === key.revision)).map((key) => key.provider));
    const providers = current.usableProviders.filter((provider) => keyProviders.has(provider));
    if (value.modelChoice && !freeId && !(ownKeyModels(providers) as readonly string[]).includes(value.modelChoice)) {
      throw new AppConflictError("Your API key changed. Choose an available model again.");
    }
    const model = value.modelChoice ? freeId ? GUEST_FREE_MODEL : value.modelChoice : row.last_chat_model;
    const free = value.modelChoice ? freeId : row.last_free_model;
    if (model === row.last_chat_model && free === row.last_free_model && (value.showFreeModels ?? row.show_free_models) === row.show_free_models) return view(row, providers);
    const saved = await client.query<Row>(`UPDATE account_ai_preferences SET show_free_models = $2, last_chat_model = $3,
      last_free_model = $4, picker_revision = picker_revision + 1 WHERE user_id = $1 RETURNING ${columns}`,
    [session.userId, value.showFreeModels ?? row.show_free_models, model, free]);
    await appendAudit(client, { tripId, actorMemberId: session.memberId, entityType: "ai_preferences", action: "ai.model_preferences.updated",
      before: { showFreeModels: row.show_free_models, modelChoice: storedChatModelChoice(row.last_chat_model, row.last_free_model) },
      after: { showFreeModels: saved.rows[0]!.show_free_models, modelChoice: storedChatModelChoice(model, free) }, metadata: { pickerRevision: saved.rows[0]!.picker_revision } });
    return view(saved.rows[0], providers);
  });
}
