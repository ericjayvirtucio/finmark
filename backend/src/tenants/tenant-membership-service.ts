import type { PoolClient } from "pg";

import { ApiError, apiErrorCodes } from "../errors/api-error.js";
import type {
  ActiveTenantMembership,
  TenantMembershipRepository,
} from "./tenant-membership-repository.js";

export type ResolveTenantMembershipInput = {
  tenantId: string;
  userId: string;
};

export type TenantOperationContext = {
  client: PoolClient;
  membership: ActiveTenantMembership;
};

export type TenantOperation<T> = (
  context: TenantOperationContext,
) => Promise<T>;

export type RunInTenantTransaction = <T>(
  tenantId: string,
  operation: (client: PoolClient) => Promise<T>,
) => Promise<T>;

export type TenantMembershipServiceDependencies = {
  findActiveMembership: TenantMembershipRepository["findActiveMembership"];

  runInTenantTransaction: RunInTenantTransaction;
};

export type TenantMembershipService = {
  runWithActiveMembership<T>(
    input: ResolveTenantMembershipInput,
    operation: TenantOperation<T>,
  ): Promise<T>;
};

function tenantAccessDeniedError(): ApiError {
  return new ApiError({
    code: apiErrorCodes.tenantAccessDenied,
    message: "Tenant access is not permitted.",
    statusCode: 403,
  });
}

export function createTenantMembershipService(
  dependencies: TenantMembershipServiceDependencies,
): TenantMembershipService {
  return {
    async runWithActiveMembership(input, operation) {
      return dependencies.runInTenantTransaction(
        input.tenantId,
        async (client) => {
          const membership = await dependencies.findActiveMembership(
            client,
            input,
          );

          if (!membership) {
            throw tenantAccessDeniedError();
          }

          return operation({
            client,
            membership,
          });
        },
      );
    },
  };
}
