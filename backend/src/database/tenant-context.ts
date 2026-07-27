import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { databasePool } from "./pool.js";

const tenantIdSchema = z.uuid();

type TenantOperation<T> = (client: PoolClient) => Promise<T>;

export async function withTenantTransaction<T>(
  tenantId: string,
  operation: TenantOperation<T>,
  pool: Pool = databasePool,
): Promise<T> {
  const validatedTenantId = tenantIdSchema.parse(tenantId);
  const client = await pool.connect();

  let transactionStarted = false;
  let releaseError: Error | undefined;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [
      validatedTenantId,
    ]);

    const result = await operation(client);

    await client.query("COMMIT");

    return result;
  } catch (error: unknown) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError: unknown) {
        releaseError =
          rollbackError instanceof Error
            ? rollbackError
            : new Error("Tenant transaction rollback failed");
      }
    }

    throw error;
  } finally {
    if (releaseError) {
      client.release(releaseError);
    } else {
      client.release();
    }
  }
}
