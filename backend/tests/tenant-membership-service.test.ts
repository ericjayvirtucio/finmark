import { randomUUID } from "node:crypto";

import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";

import type { ActiveTenantMembership } from "../src/tenants/tenant-membership-repository.js";
import {
  createTenantMembershipService,
  type RunInTenantTransaction,
  type TenantMembershipServiceDependencies,
} from "../src/tenants/tenant-membership-service.js";

const tenantId = randomUUID();
const userId = randomUUID();

const activeMembership: ActiveTenantMembership = {
  tenantId,
  tenantSlug: "example-tenant",
  tenantName: "Example Tenant",
  userId,
  role: "admin",
};

function createHarness(
  membership: ActiveTenantMembership | null = activeMembership,
) {
  const client = {
    query: vi.fn(),
  } as unknown as PoolClient;

  const findActiveMembership = vi.fn(
    async (): Promise<ActiveTenantMembership | null> => membership,
  );

  const transaction = vi.fn(
    async (
      _tenantId: string,
      operation: (transactionClient: PoolClient) => Promise<unknown>,
    ): Promise<unknown> => operation(client),
  );

  const dependencies: TenantMembershipServiceDependencies = {
    findActiveMembership,

    runInTenantTransaction: transaction as RunInTenantTransaction,
  };

  return {
    service: createTenantMembershipService(dependencies),
    client,
    findActiveMembership,
    transaction,
  };
}

describe("tenant membership resolution service", () => {
  it("runs tenant work with a verified active membership", async () => {
    const { service, client, findActiveMembership, transaction } =
      createHarness();

    const operationResult = {
      resourceId: randomUUID(),
    };

    const operation = vi.fn(async () => operationResult);

    const result = await service.runWithActiveMembership(
      {
        tenantId,
        userId,
      },
      operation,
    );

    expect(result).toBe(operationResult);

    expect(transaction).toHaveBeenCalledOnce();
    expect(transaction).toHaveBeenCalledWith(tenantId, expect.any(Function));

    expect(findActiveMembership).toHaveBeenCalledOnce();
    expect(findActiveMembership).toHaveBeenCalledWith(client, {
      tenantId,
      userId,
    });

    expect(operation).toHaveBeenCalledOnce();
    expect(operation).toHaveBeenCalledWith({
      client,
      membership: activeMembership,
    });
  });

  it("denies tenant work when active membership is absent", async () => {
    const { service, findActiveMembership, transaction } = createHarness(null);

    const operation = vi.fn(async () => undefined);

    await expect(
      service.runWithActiveMembership(
        {
          tenantId,
          userId,
        },
        operation,
      ),
    ).rejects.toMatchObject({
      name: "ApiError",
      code: "TENANT_ACCESS_DENIED",
      message: "Tenant access is not permitted.",
      statusCode: 403,
    });

    expect(transaction).toHaveBeenCalledOnce();
    expect(findActiveMembership).toHaveBeenCalledOnce();
    expect(operation).not.toHaveBeenCalled();
  });

  it("propagates membership repository failures", async () => {
    const {
      service,
      findActiveMembership,
      operation: unusedOperation,
    } = {
      ...createHarness(),
      operation: vi.fn(async () => undefined),
    };

    const databaseError = new Error("Tenant membership database unavailable");

    findActiveMembership.mockRejectedValue(databaseError);

    await expect(
      service.runWithActiveMembership(
        {
          tenantId,
          userId,
        },
        unusedOperation,
      ),
    ).rejects.toBe(databaseError);

    expect(unusedOperation).not.toHaveBeenCalled();
  });

  it("propagates tenant transaction failures", async () => {
    const { service, findActiveMembership, transaction } = createHarness();

    const transactionError = new Error("Tenant transaction unavailable");

    transaction.mockRejectedValue(transactionError);

    const operation = vi.fn(async () => undefined);

    await expect(
      service.runWithActiveMembership(
        {
          tenantId,
          userId,
        },
        operation,
      ),
    ).rejects.toBe(transactionError);

    expect(findActiveMembership).not.toHaveBeenCalled();
    expect(operation).not.toHaveBeenCalled();
  });

  it("propagates failures from tenant work", async () => {
    const { service, findActiveMembership } = createHarness();

    const operationError = new Error("Tenant operation failed");

    const operation = vi.fn(async (): Promise<void> => {
      throw operationError;
    });

    await expect(
      service.runWithActiveMembership(
        {
          tenantId,
          userId,
        },
        operation,
      ),
    ).rejects.toBe(operationError);

    expect(findActiveMembership).toHaveBeenCalledOnce();
    expect(operation).toHaveBeenCalledOnce();
  });
});
