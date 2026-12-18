import type { PoolClient } from "pg";
import { z } from "zod";
import { AppConflictError, AppForbiddenError } from "@/lib/app/repository";
import { checkActor } from "./events";
import type { WorkspaceActor } from "./types";

export type HomeSetting = { address: string | null; revision: number };
const command = z.strictObject({
  action: z.literal("home"),
  address: z.string().trim().min(1).max(500).regex(/^[^\p{Cc}]+$/u).nullable(),
  revision: z.int().nonnegative().max(2147483647),
});

// Kept out of readAgenda: calendars, AI and trip readers do not need a home address.
export async function readHome(db: PoolClient, actor: WorkspaceActor): Promise<HomeSetting> {
  if (!actor.pilot) throw new AppForbiddenError("Home unavailable.");
  await checkActor(db,actor);
  const result = await db.query<HomeSetting>("SELECT address,revision FROM workspace_home WHERE user_id=$1", [actor.userId]);
  return result.rows[0] ?? {address:null,revision:0};
}

export async function changeHome(db: PoolClient, actor: WorkspaceActor, input: unknown): Promise<HomeSetting> {
  if (!actor.pilot) throw new AppForbiddenError("Home unavailable.");
  const {address, revision} = command.parse(input);
  await checkActor(db,actor,true);
  const result = revision === 0
    ? await db.query<HomeSetting>(`INSERT INTO workspace_home (user_id, address) VALUES ($1,$2)
        ON CONFLICT DO NOTHING RETURNING address, revision`,[actor.userId,address])
    : await db.query<HomeSetting>(`UPDATE workspace_home SET address=$2,revision=revision+1
        WHERE user_id=$1 AND revision=$3 RETURNING address,revision`,[actor.userId,address,revision]);
  if (!result.rowCount) throw new AppConflictError("Address changed. Refresh before saving again.");
  return result.rows[0];
}
