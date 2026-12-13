import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module.js';
import { AuthService } from '../src/auth/auth.service.js';
import { registerAuthHandler } from '../src/auth/auth-handler.js';
import { DatabaseService } from '../src/database/database.service.js';

describe('Health API (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication({ bodyParser: false });
    app.setGlobalPrefix('api/v1');
    registerAuthHandler(app, app.get(AuthService).auth);
    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('reports liveness', () => {
    return request(app.getHttpServer())
      .get('/api/v1/health/live')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('does not expose unapproved Better Auth endpoints', () => {
    return request(app.getHttpServer()).get('/api/v1/auth/ok').expect(404);
  });

  it('reports live PostgreSQL and Redis connections', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health/ready')
      .expect(200);

    expect(response.body).toEqual({
      status: 'ok',
      dependencies: { postgres: 'up', redis: 'up' },
    });
  });

  it('uses a restricted runtime role and denies missing tenant context', async () => {
    const database = app.get(DatabaseService);
    const rows = await database.$queryRaw<
      {
        current_user: string;
        is_superuser: boolean;
        bypasses_rls: boolean;
        can_create_public: boolean;
        tenant_id: string | null;
      }[]
    >`
      SELECT
        current_user,
        role.rolsuper AS is_superuser,
        role.rolbypassrls AS bypasses_rls,
        has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public,
        humora_app.current_tenant_id() AS tenant_id
      FROM pg_roles AS role
      WHERE role.rolname = current_user
    `;

    expect(rows).toEqual([
      {
        current_user: 'humora_runtime',
        is_superuser: false,
        bypasses_rls: false,
        can_create_public: false,
        tenant_id: null,
      },
    ]);
  });

  it('uses a separate restricted role for global authentication storage', async () => {
    const authDatabaseUrl = process.env.AUTH_DATABASE_URL;
    if (!authDatabaseUrl) {
      throw new Error('AUTH_DATABASE_URL is required for end-to-end tests.');
    }

    const pool = new Pool({
      connectionString: authDatabaseUrl,
      max: 1,
      connectionTimeoutMillis: 1_000,
    });

    try {
      const { rows } = await pool.query<{
        current_user: string;
        is_superuser: boolean;
        bypasses_rls: boolean;
        can_create_public: boolean;
      }>(`
        SELECT
          current_user,
          role.rolsuper AS is_superuser,
          role.rolbypassrls AS bypasses_rls,
          has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public
        FROM pg_roles AS role
        WHERE role.rolname = current_user
      `);

      expect(rows).toEqual([
        {
          current_user: 'humora_auth_runtime',
          is_superuser: false,
          bypasses_rls: false,
          can_create_public: false,
        },
      ]);
    } finally {
      await pool.end();
    }
  });
});
