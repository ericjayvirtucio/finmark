import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";

import { withTenantTransaction } from "../src/database/tenant-context.js";

const tenantId = "9e172698-fd9e-4ec6-8cf5-2afdd71aa158";

function createPoolDouble() {
  const query = vi.fn().mockResolvedValue(undefined);
  const release = vi.fn();

  const client = {
    query,
    release,
  } as unknown as PoolClient;

  const connect = vi.fn().mockResolvedValue(client);

  const pool = {
    connect,
  } as unknown as Pool;

  return {
    pool,
    client,
    connect,
    query,
    release,
  };
}

describe("tenant transaction context", () => {
  it("sets tenant context and commits a successful operation", async () => {
    const { pool, client, connect, query, release } = createPoolDouble();

    const operation = vi.fn().mockResolvedValue({
      tenantId,
    });

    const result = await withTenantTransaction(tenantId, operation, pool);

    expect(result).toEqual({
      tenantId,
    });

    expect(connect).toHaveBeenCalledOnce();
    expect(operation).toHaveBeenCalledOnce();
    expect(operation).toHaveBeenCalledWith(client);

    expect(query.mock.calls).toEqual([
      ["BEGIN"],
      ["SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]],
      ["COMMIT"],
    ]);

    expect(release).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith();
  });

  it("rejects an invalid tenant ID before acquiring a connection", async () => {
    const { pool, connect, query, release } = createPoolDouble();
    const operation = vi.fn().mockResolvedValue(undefined);

    await expect(
      withTenantTransaction("not-a-uuid", operation, pool),
    ).rejects.toThrow();

    expect(connect).not.toHaveBeenCalled();
    expect(operation).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("rolls back when the tenant operation fails", async () => {
    const { pool, query, release } = createPoolDouble();
    const operationError = new Error("Tenant operation failed");

    const operation = vi.fn().mockRejectedValue(operationError);

    await expect(withTenantTransaction(tenantId, operation, pool)).rejects.toBe(
      operationError,
    );

    expect(query.mock.calls).toEqual([
      ["BEGIN"],
      ["SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]],
      ["ROLLBACK"],
    ]);

    expect(release).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith();
  });

  it("releases the connection without rollback when beginning fails", async () => {
    const { pool, query, release } = createPoolDouble();
    const beginError = new Error("Unable to begin transaction");

    query.mockRejectedValueOnce(beginError);

    const operation = vi.fn().mockResolvedValue(undefined);

    await expect(withTenantTransaction(tenantId, operation, pool)).rejects.toBe(
      beginError,
    );

    expect(query.mock.calls).toEqual([["BEGIN"]]);
    expect(operation).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith();
  });

  it("discards the connection when rollback fails", async () => {
    const { pool, query, release } = createPoolDouble();
    const operationError = new Error("Tenant operation failed");
    const rollbackError = new Error("Rollback failed");

    query.mockImplementation((statement: unknown) => {
      if (statement === "ROLLBACK") {
        return Promise.reject(rollbackError);
      }

      return Promise.resolve(undefined);
    });

    const operation = vi.fn().mockRejectedValue(operationError);

    await expect(withTenantTransaction(tenantId, operation, pool)).rejects.toBe(
      operationError,
    );

    expect(query.mock.calls).toEqual([
      ["BEGIN"],
      ["SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]],
      ["ROLLBACK"],
    ]);

    expect(release).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith(rollbackError);
  });
});
