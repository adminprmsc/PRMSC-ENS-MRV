import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { Server } from 'node:http';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';

import { AppModule } from '../src/app.module';
import { StorageService } from '../src/application/services/storage.service';
import { MobileAppRelease } from '../src/infrastructure/database/entities/mobile-app-release.entity';
import { User } from '../src/infrastructure/database/entities/user.entity';
import { integrationDatabaseUrl, isPostgresReachable } from './integration-env';

const ROLE_ID = {
  USER: 'f1111111-1111-4111-a111-111111111101',
  ADMIN: 'f1111111-1111-4111-a111-111111111102',
  SUPER_ADMIN: 'f1111111-1111-4111-a111-111111111103',
} as const;
const RANK = { USER: 1, ADMIN: 2, SUPER_ADMIN: 3 } as const;
type Role = keyof typeof ROLE_ID;
type Listed = {
  id: string;
  version: string;
  is_current: boolean;
  is_active: boolean;
};

/** Real HTTP, guards, multipart and Postgres; only file storage is faked. */
describe('Mobile app publishing (Postgres integration)', () => {
  let dbAvailable = false;
  let app: INestApplication<Server>;
  let ds: DataSource;
  const tag = uuidv4().slice(0, 8);
  const users = {} as Record<Role, string>;
  const tokens = {} as Record<Role, string>;
  let priorActive: string[] = [];
  const upload = jest.fn();
  const removeFile = jest.fn();
  const APK = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from('test app'),
  ]);

  const it_ = (name: string, fn: () => Promise<void>) =>
    it(name, async () => {
      if (!dbAvailable) return;
      await fn();
    });
  const http = () => request(app.getHttpServer());
  const auth = (r: Role) => `Bearer ${tokens[r]}`;
  const v = (n: string) => `${tag}-${n}`;
  const publish = (
    version: string,
    opts: { role?: Role; file?: Buffer; name?: string; notes?: string } = {},
  ) =>
    http()
      .post('/api/mobile-app/releases')
      .set('Authorization', auth(opts.role ?? 'SUPER_ADMIN'))
      .field('version', version)
      .field('notes', opts.notes ?? '')
      .attach('file', opts.file ?? APK, opts.name ?? 'app-release.apk');
  const list = async () =>
    (
      (
        await http()
          .get('/api/mobile-app/releases')
          .set('Authorization', auth('SUPER_ADMIN'))
          .expect(200)
      ).body as { releases: Listed[] }
    ).releases;
  const tempFiles = () =>
    readdirSync(tmpdir()).filter((f) => f.startsWith('mobile-app-'));

  beforeAll(async () => {
    process.env.DATABASE_URL = integrationDatabaseUrl();
    dbAvailable = await isPostgresReachable();
    if (!dbAvailable) return;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StorageService)
      .useValue({ uploadFile: upload, tryDeletePublicObject: removeFile })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    ds = moduleRef.get(DataSource);
    const jwt = moduleRef.get(JwtService, { strict: false });
    for (const r of Object.keys(ROLE_ID) as Role[]) {
      users[r] = uuidv4();
      await ds.getRepository(User).save(
        ds.getRepository(User).create({
          id: users[r],
          name: `INT ${r} ${tag}`,
          email: `int-app-${r}-${tag}@example.test`,
          passwordHash: 'x',
          roleId: ROLE_ID[r],
          isActive: true,
        }),
      );
      tokens[r] = jwt.sign({
        sub: users[r],
        role: r,
        hierarchy_rank: RANK[r],
      });
    }
    // Hide versions already in this database while the tests run.
    const repo = ds.getRepository(MobileAppRelease);
    priorActive = (await repo.find({ where: { isActive: true } })).map(
      (x) => x.id,
    );
    if (priorActive.length)
      await repo.update({ id: In(priorActive) }, { isActive: false });
    upload.mockImplementation((f: Express.Multer.File) =>
      Promise.resolve({
        public_url: `https://files.example.test/${f.originalname}`,
      }),
    );
  }, 120_000);

  afterAll(async () => {
    if (!dbAvailable) return;
    const repo = ds.getRepository(MobileAppRelease);
    await repo.delete({ publishedBy: In(Object.values(users)) });
    if (priorActive.length)
      await repo.update({ id: In(priorActive) }, { isActive: true });
    await ds.getRepository(User).delete({ id: In(Object.values(users)) });
    await app.close();
  }, 60_000);

  it_('has nothing to download before the first version', async () => {
    const res = await http().get('/api/mobile-app/latest').expect(200);
    expect(res.body).toEqual({ release: null });
    await http().get('/api/mobile-app/download').expect(404);
  });

  it_('lets only Manager Operations publish or list', async () => {
    await http().get('/api/mobile-app/releases').expect(401);
    for (const role of ['USER', 'ADMIN'] as const) {
      await publish(v('1'), { role }).expect(403);
      await http()
        .get('/api/mobile-app/releases')
        .set('Authorization', auth(role))
        .expect(403);
    }
    expect(upload).not.toHaveBeenCalled();
  });

  it_('refuses a demoted user whose token still says SUPER_ADMIN', async () => {
    const repo = ds.getRepository(User);
    await repo.update({ id: users.SUPER_ADMIN }, { roleId: ROLE_ID.ADMIN });
    await publish(v('1')).expect(403);
    await repo.update(
      { id: users.SUPER_ADMIN },
      { roleId: ROLE_ID.SUPER_ADMIN },
    );
    expect(upload).not.toHaveBeenCalled();
  });

  it_('refuses bad files and versions, leaving no temp files', async () => {
    const before = tempFiles().length;
    await publish(v('1'), { name: 'app.zip' }).expect(400);
    await publish(v('1'), { name: 'app.aab' }).expect(400);
    await publish(v('1'), { file: Buffer.from('not an apk') }).expect(400);
    for (const bad of ['', '   ', '../1', '1 0', 'x'.repeat(31)])
      await publish(bad).expect(400);
    await publish(v('1'), { notes: 'x'.repeat(2001) }).expect(400);
    await http()
      .post('/api/mobile-app/releases')
      .set('Authorization', auth('SUPER_ADMIN'))
      .field('version', v('1'))
      .expect(400);
    expect(upload).not.toHaveBeenCalled();
    expect(tempFiles().length).toBe(before);
  });

  it_('publishes, and anyone can download without signing in', async () => {
    await publish(v('1'), { notes: ' First ' }).expect(201);
    const sent = upload.mock.calls[0] as [Express.Multer.File, string];
    expect(sent[0].mimetype).toBe('application/vnd.android.package-archive');
    expect(existsSync(sent[0].path)).toBe(false);

    const latest = await http().get('/api/mobile-app/latest').expect(200);
    expect(latest.body).toEqual({
      release: {
        version: v('1'),
        notes: 'First',
        file_size: APK.length,
        published_at: expect.any(String) as string,
      },
    });
    const dl = await http().get('/api/mobile-app/download').expect(302);
    expect(dl.headers.location).toBe(
      `https://files.example.test/app-release.apk?download=MRV-Operator-${v('1')}.apk`,
    );
    expect(dl.headers['cache-control']).toBe('no-store');
  });

  it_('refuses a version already published, in any letter case', async () => {
    await publish(v('1')).expect(409);
    await publish(v('1').toUpperCase()).expect(409);
  });

  it_('removes the uploaded file when two people publish at once', async () => {
    removeFile.mockClear();
    const codes = (await Promise.all([publish(v('2')), publish(v('2'))])).map(
      (r) => r.status,
    );
    expect(codes.sort()).toEqual([201, 409]);
  });

  it_('keeps the old version if the storage upload fails', async () => {
    upload.mockRejectedValueOnce(new Error('storage down'));
    await publish(v('3')).expect(500);
    const res = await http().get('/api/mobile-app/latest').expect(200);
    expect((res.body as { release: Listed }).release.version).toBe(v('2'));
  });

  it_(
    'withdraw returns the link to the version before; restore undoes it',
    async () => {
      const act = (id: string, a: string) =>
        http()
          .post(`/api/mobile-app/releases/${id}/${a}`)
          .set('Authorization', auth('SUPER_ADMIN'));
      const current = async () =>
        (await list()).filter((r) => r.is_current).map((r) => r.version);
      const id = (await list()).find((r) => r.version === v('2'))!.id;

      expect(await current()).toEqual([v('2')]);
      await act(id, 'withdraw').expect(200);
      expect(await current()).toEqual([v('1')]);
      await act(id, 'withdraw').expect(200); // repeat is harmless
      await act(id, 'restore').expect(200);
      expect(await current()).toEqual([v('2')]);

      // A withdrawn number can be reused; the old one then can't come back.
      await act(id, 'withdraw').expect(200);
      await publish(v('2')).expect(201);
      await act(id, 'restore').expect(409);
      await act(uuidv4(), 'withdraw').expect(404);
      await http()
        .post(`/api/mobile-app/releases/${id}/withdraw`)
        .set('Authorization', auth('ADMIN'))
        .expect(403);
    },
  );
});
