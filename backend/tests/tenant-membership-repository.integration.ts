import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withTenantTransaction } from "../src/database/tenant-context.js";
import { createTenantMembershipRepository } from "../src/tenants/tenant-membership-repository.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error("TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({
  connectionString: testDatabaseUrl,
  max: 1,
});

const repository = createTenantMembershipRepository();

const testRuntimeRole = "finmark_test_runtime";
const testRunId = randomUUID().slice(0, 8);

const tenantAId = randomUUID();
const tenantBId = randomUUID();

const activeUserId = randomUUID();
const invitedUserId = randomUUID();
const suspendedUserId = randomUUID();
const unrelatedUserId = randomUUID();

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

async function createMembership(
  tenantId: string,
  userId: string,
  role: "owner" | "admin" | "member" | "viewer",
  status: "invited" | "active" | "suspended",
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
          VALUES ($1, $2, $3, $4)
        `,
        [tenantId, userId, role, status],
      );
    },
    pool,
  );
}

describe("PostgreSQL tenant membership repository", () => {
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
          ($4, $5, $6),
          ($7, $8, $9),
          ($10, $11, $12)
      `,
      [
        activeUserId,
        `active-membership-${testRunId}@example.com`,
        "Active Membership User",
        invitedUserId,
        `invited-membership-${testRunId}@example.com`,
        "Invited Membership User",
        suspendedUserId,
        `suspended-membership-${testRunId}@example.com`,
        "Suspended Membership User",
        unrelatedUserId,
        `unrelated-membership-${testRunId}@example.com`,
        "Unrelated Membership User",
      ],
    );

    await createTenant(
      tenantAId,
      `membership-a-${testRunId}`,
      "Membership Tenant A",
    );

    await createTenant(
      tenantBId,
      `membership-b-${testRunId}`,
      "Membership Tenant B",
    );

    await createMembership(tenantAId, activeUserId, "owner", "active");

    await createMembership(tenantBId, activeUserId, "admin", "active");

    await createMembership(tenantAId, invitedUserId, "member", "invited");

    await createMembership(tenantAId, suspendedUserId, "viewer", "suspended");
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
        [[activeUserId, invitedUserId, suspendedUserId, unrelatedUserId]],
      );
    } finally {
      await pool.query("RESET ROLE");
      await pool.end();
    }
  });

  it("returns an active membership inside the matching tenant context", async () => {
    const membership = await withTenantTransaction(
      tenantAId,
      async (client) =>
        repository.findActiveMembership(client, {
          tenantId: tenantAId,
          userId: activeUserId,
        }),
      pool,
    );

    expect(membership).toEqual({
      tenantId: tenantAId,
      tenantSlug: `membership-a-${testRunId}`,
      tenantName: "Membership Tenant A",
      userId: activeUserId,
      role: "owner",
    });
  });

  it("returns null when the user has no membership in the tenant", async () => {
    const membership = await withTenantTransaction(
      tenantAId,
      async (client) =>
        repository.findActiveMembership(client, {
          tenantId: tenantAId,
          userId: unrelatedUserId,
        }),
      pool,
    );

    expect(membership).toBeNull();
  });

  it("does not treat an invited membership as active", async () => {
    const membership = await withTenantTransaction(
      tenantAId,
      async (client) =>
        repository.findActiveMembership(client, {
          tenantId: tenantAId,
          userId: invitedUserId,
        }),
      pool,
    );

    expect(membership).toBeNull();
  });

  it("does not treat a suspended membership as active", async () => {
    const membership = await withTenantTransaction(
      tenantAId,
      async (client) =>
        repository.findActiveMembership(client, {
          tenantId: tenantAId,
          userId: suspendedUserId,
        }),
      pool,
    );

    expect(membership).toBeNull();
  });

  it("cannot resolve another tenant through the wrong tenant context", async () => {
    const membership = await withTenantTransaction(
      tenantAId,
      async (client) =>
        repository.findActiveMembership(client, {
          tenantId: tenantBId,
          userId: activeUserId,
        }),
      pool,
    );

    expect(membership).toBeNull();
  });

  it("cannot resolve a membership without tenant context", async () => {
    const client = await pool.connect();

    try {
      const membership = await repository.findActiveMembership(client, {
        tenantId: tenantAId,
        userId: activeUserId,
      });

      expect(membership).toBeNull();
    } finally {
      client.release();
    }
  });
});
