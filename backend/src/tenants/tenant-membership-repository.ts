import type { PoolClient } from "pg";

export type TenantMembershipRole = "owner" | "admin" | "member" | "viewer";

export type ActiveTenantMembership = {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  userId: string;
  role: TenantMembershipRole;
};

export type FindActiveTenantMembershipInput = {
  tenantId: string;
  userId: string;
};

export type TenantMembershipRepository = {
  findActiveMembership(
    client: PoolClient,
    input: FindActiveTenantMembershipInput,
  ): Promise<ActiveTenantMembership | null>;
};

type ActiveTenantMembershipRow = ActiveTenantMembership;

export function createTenantMembershipRepository(): TenantMembershipRepository {
  return {
    async findActiveMembership(client, input) {
      const result = await client.query<ActiveTenantMembershipRow>(
        `
          SELECT
            memberships.tenant_id AS "tenantId",
            tenants.slug AS "tenantSlug",
            tenants.name AS "tenantName",
            memberships.user_id AS "userId",
            memberships.role
          FROM app.tenant_memberships AS memberships
          INNER JOIN app.tenants AS tenants
            ON tenants.id = memberships.tenant_id
          WHERE memberships.tenant_id = $1
            AND memberships.user_id = $2
            AND memberships.status = 'active'
          LIMIT 1
        `,
        [input.tenantId, input.userId],
      );

      return result.rows[0] ?? null;
    },
  };
}
