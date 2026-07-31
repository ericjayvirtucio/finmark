import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { withTenantTransaction } from "../src/database/tenant-context.js";
import { createTenantMembershipModule } from "../src/tenants/tenant-membership-module.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error("TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({
  connectionString: testDatabaseUrl,
  max: 1,
});

const service = createTenantMembershipModule(pool);

const testRuntimeRole = "finmark_test_runtime";
const testRunId = randomUUID().slice(0, 8);

const tenantAId = randomUUID();
const tenantBId = randomUUID();

const activeUserId = randomUUID();
const unrelatedUserId = randomUUID();

const tenantAName = "Resolved Tenant A";
const tenantBName = "Resolved Tenant B";

async function createTenant(
  tenantId: string,
  slug: string,
  name: string,
): Promise<void> {
  await withTenantTransaction(
    tenantId,
    async (client) => {
      await client.query(
        `
          INSERT INTO app.tenants (
            id,
            slug,
            name
          )
          VALUES ($1, $2, $3)
        `,
        [tenantId, slug, name],
      );
    },
    pool,
  );
}

async function readTenantName(tenantId: string): Promise<string> {
  return withTenantTransaction(
    tenantId,
    async (client) => {
      const result = await client.query<{
        name: string;
      }>(
        `
          SELECT name
          FROM app.tenants
          WHERE id = $1
        `,
        [tenantId],
      );

      const tenant = result.rows[0];

      if (!tenant) {
        throw new Error("Tenant membership integration fixture is missing");
      }

      return tenant.name;
    },
    pool,
  );
}

describe("PostgreSQL tenant membership module", () => {
  beforeAll(async () => {
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_roles
          WHERE rolname = '${testRuntimeRole}'
        ) THEN
          CREATE ROLE ${testRuntimeRole}
            NOLOGIN
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT
            NOREPLICATION
            NOBYPASSRLS;
        END IF;
      END
      $$;
    `);

    await pool.query(`
      GRANT USAGE
        ON SCHEMA app
        TO ${testRuntimeRole};

      GRANT SELECT, INSERT, UPDATE, DELETE
        ON ALL TABLES IN SCHEMA app
        TO ${testRuntimeRole};
    `);

    await pool.query(`SET ROLE ${testRuntimeRole}`);

    await pool.query(
      `
        INSERT INTO app.users (
          id,
          email,
          display_name
        )
        VALUES
          ($1, $2, $3),
          ($4, $5, $6)
      `,
      [
        activeUserId,
        `resolved-active-${testRunId}@example.com`,
        "Resolved Active User",
        unrelatedUserId,
        `resolved-unrelated-${testRunId}@example.com`,
        "Resolved Unrelated User",
      ],
    );

    await createTenant(tenantAId, `resolved-a-${testRunId}`, tenantAName);

    await createTenant(tenantBId, `resolved-b-${testRunId}`, tenantBName);

    await withTenantTransaction(
      tenantAId,
      async (client) => {
        await client.query(
          `
            INSERT INTO app.tenant_memberships (
              tenant_id,
              user_id,
              role,
              status
            )
            VALUES ($1, $2, 'admin', 'active')
          `,
          [tenantAId, activeUserId],
        );
      },
      pool,
    );
  });

  afterAll(async () => {
    try {
      await withTenantTransaction(
        tenantAId,
        async (client) => {
          await client.query("DELETE FROM app.tenants WHERE id = $1", [
            tenantAId,
          ]);
        },
        pool,
      );

      await withTenantTransaction(
        tenantBId,
        async (client) => {
          await client.query("DELETE FROM app.tenants WHERE id = $1", [
            tenantBId,
          ]);
        },
        pool,
      );

      await pool.query(
        `
          DELETE FROM app.users
          WHERE id = ANY($1::uuid[])
        `,
        [[activeUserId, unrelatedUserId]],
      );
    } finally {
      await pool.query("RESET ROLE");
      await pool.end();
    }
  });

  it("runs tenant work with the verified active membership", async () => {
    const result = await service.runWithActiveMembership(
      {
        tenantId: tenantAId,
        userId: activeUserId,
      },
      async ({ client, membership }) => {
        const tenants = await client.query<{
          id: string;
          name: string;
        }>(
          `
            SELECT id, name
            FROM app.tenants
            ORDER BY id
          `,
        );

        return {
          membership,
          tenants: tenants.rows,
        };
      },
    );

    expect(result).toEqual({
      membership: {
        tenantId: tenantAId,
        tenantSlug: `resolved-a-${testRunId}`,
        tenantName: tenantAName,
        userId: activeUserId,
        role: "admin",
      },
      tenants: [
        {
          id: tenantAId,
          name: tenantAName,
        },
      ],
    });
  });

  it("denies a user without an active membership", async () => {
    const operation = vi.fn(async () => undefined);

    await expect(
      service.runWithActiveMembership(
        {
          tenantId: tenantAId,
          userId: unrelatedUserId,
        },
        operation,
      ),
    ).rejects.toMatchObject({
      code: "TENANT_ACCESS_DENIED",
      statusCode: 403,
    });

    expect(operation).not.toHaveBeenCalled();
  });

  it("denies access to another tenant", async () => {
    const operation = vi.fn(async () => undefined);

    await expect(
      service.runWithActiveMembership(
        {
          tenantId: tenantBId,
          userId: activeUserId,
        },
        operation,
      ),
    ).rejects.toMatchObject({
      code: "TENANT_ACCESS_DENIED",
      statusCode: 403,
    });

    expect(operation).not.toHaveBeenCalled();
  });

  it("rolls back tenant work when the operation fails", async () => {
    const operationError = new Error("Tenant operation failed");

    await expect(
      service.runWithActiveMembership(
        {
          tenantId: tenantAId,
          userId: activeUserId,
        },
        async ({ client }) => {
          await client.query(
            `
              UPDATE app.tenants
              SET name = $2
              WHERE id = $1
            `,
            [tenantAId, "Name That Must Roll Back"],
          );

          throw operationError;
        },
      ),
    ).rejects.toBe(operationError);

    await expect(readTenantName(tenantAId)).resolves.toBe(tenantAName);
  });
});
