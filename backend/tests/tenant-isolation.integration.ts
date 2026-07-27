import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withTenantTransaction } from "../src/database/tenant-context.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error("TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({
  connectionString: testDatabaseUrl,
  max: 1,
});

const tenantAId = randomUUID();
const tenantBId = randomUUID();
const userAId = randomUUID();
const userBId = randomUUID();

const testRunId = randomUUID().slice(0, 8);
const testRuntimeRole = "finmark_test_runtime";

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
          INSERT INTO app.tenants (id, slug, name)
          VALUES ($1, $2, $3)
        `,
        [tenantId, slug, name],
      );
    },
    pool,
  );
}

async function createMembership(
  tenantId: string,
  userId: string,
): Promise<void> {
  await withTenantTransaction(
    tenantId,
    async (client) => {
      await client.query(
        `
          INSERT INTO app.tenant_memberships (
            tenant_id,
            user_id,
            role,
            status
          )
          VALUES ($1, $2, 'owner', 'active')
        `,
        [tenantId, userId],
      );
    },
    pool,
  );
}

describe("PostgreSQL tenant isolation", () => {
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
      INSERT INTO app.users (id, email, display_name)
      VALUES
        ($1, $2, $3),
        ($4, $5, $6)
    `,
      [
        userAId,
        `tenant-a-${testRunId}@example.com`,
        "Tenant A Owner",
        userBId,
        `tenant-b-${testRunId}@example.com`,
        "Tenant B Owner",
      ],
    );

    await createTenant(tenantAId, `tenant-a-${testRunId}`, "Tenant A");

    await createTenant(tenantBId, `tenant-b-${testRunId}`, "Tenant B");

    await createMembership(tenantAId, userAId);
    await createMembership(tenantBId, userBId);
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

      await pool.query("DELETE FROM app.users WHERE id = ANY($1::uuid[])", [
        [userAId, userBId],
      ]);
    } finally {
      await pool.query("RESET ROLE");
      await pool.end();
    }
  });

  it("hides tenant-owned rows when context is missing", async () => {
    const tenants = await pool.query<{ id: string }>(
      "SELECT id FROM app.tenants",
    );

    const memberships = await pool.query<{ tenant_id: string }>(
      "SELECT tenant_id FROM app.tenant_memberships",
    );

    expect(tenants.rows).toEqual([]);
    expect(memberships.rows).toEqual([]);
  });

  it("returns only rows belonging to the active tenant", async () => {
    const result = await withTenantTransaction(
      tenantAId,
      async (client) => {
        const tenants = await client.query<{ id: string }>(
          "SELECT id FROM app.tenants ORDER BY id",
        );

        const memberships = await client.query<{
          tenant_id: string;
          user_id: string;
        }>(
          `
          SELECT tenant_id, user_id
          FROM app.tenant_memberships
          ORDER BY user_id
        `,
        );

        return {
          tenants: tenants.rows,
          memberships: memberships.rows,
        };
      },
      pool,
    );

    expect(result).toEqual({
      tenants: [
        {
          id: tenantAId,
        },
      ],
      memberships: [
        {
          tenant_id: tenantAId,
          user_id: userAId,
        },
      ],
    });
  });

  it("rejects an insert for a different tenant", async () => {
    const unauthorizedTenantId = randomUUID();

    await expect(
      withTenantTransaction(
        tenantAId,
        async (client) => {
          await client.query(
            `
              INSERT INTO app.tenants (id, slug, name)
              VALUES ($1, $2, $3)
            `,
            [
              unauthorizedTenantId,
              `unauthorized-${testRunId}`,
              "Unauthorized Tenant",
            ],
          );
        },
        pool,
      ),
    ).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("hides cross-tenant rows from updates", async () => {
    const updateResult = await withTenantTransaction(
      tenantAId,
      async (client) =>
        client.query(
          `
            UPDATE app.tenants
            SET name = 'Changed by Tenant A'
            WHERE id = $1
          `,
          [tenantBId],
        ),
      pool,
    );

    expect(updateResult.rowCount).toBe(0);

    const tenantB = await withTenantTransaction(
      tenantBId,
      async (client) =>
        client.query<{ name: string }>(
          "SELECT name FROM app.tenants WHERE id = $1",
          [tenantBId],
        ),
      pool,
    );

    expect(tenantB.rows).toEqual([
      {
        name: "Tenant B",
      },
    ]);
  });

  it("clears tenant context before reusing the pooled connection", async () => {
    const tenantScopedResult = await withTenantTransaction(
      tenantAId,
      async (client) =>
        client.query<{ id: string }>("SELECT id FROM app.tenants"),
      pool,
    );

    expect(tenantScopedResult.rows).toEqual([
      {
        id: tenantAId,
      },
    ]);

    const unscopedResult = await pool.query<{ id: string }>(
      "SELECT id FROM app.tenants",
    );

    expect(unscopedResult.rows).toEqual([]);
  });
});
