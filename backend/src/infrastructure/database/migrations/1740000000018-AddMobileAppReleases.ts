import { MigrationInterface, QueryRunner } from 'typeorm';

/** Android app versions published by Manager Operations. Additive only. */
export class AddMobileAppReleases1740000000018 implements MigrationInterface {
  name = 'AddMobileAppReleases1740000000018';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mobile_app_releases" (
        "id" character varying(36) NOT NULL,
        "version" character varying(30) NOT NULL,
        "notes" text,
        "file_url" text NOT NULL,
        "file_size" integer NOT NULL,
        "is_active" boolean NOT NULL DEFAULT true,
        "published_by" character varying(36),
        "published_by_name" character varying(255),
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_mobile_app_releases" PRIMARY KEY ("id"),
        CONSTRAINT "FK_mobile_app_releases_user"
          FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_mobile_app_releases_active_version"
        ON "mobile_app_releases" (lower("version")) WHERE "is_active"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "mobile_app_releases"`);
  }
}
