import type { Pool } from "pg";

import { databasePool } from "../database/pool.js";
import { withTenantTransaction } from "../database/tenant-context.js";
import { createTenantMembershipRepository } from "./tenant-membership-repository.js";
import {
  createTenantMembershipService,
  type TenantMembershipService,
} from "./tenant-membership-service.js";

export function createTenantMembershipModule(
  pool: Pool = databasePool,
): TenantMembershipService {
  const repository = createTenantMembershipRepository();

  return createTenantMembershipService({
    findActiveMembership: repository.findActiveMembership,

    runInTenantTransaction(tenantId, operation) {
      return withTenantTransaction(tenantId, operation, pool);
    },
  });
}
