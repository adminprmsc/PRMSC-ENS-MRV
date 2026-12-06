import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Solar sites may be registered before their green (net) meter is installed.
 * `has_green_meter = false` → monthly logs are "before green meter" only and
 * no green meter date is stored. Existing sites all registered with a green
 * meter, so the column defaults to true.
 */
export class AddSolarHasGreenMeter1740000000016 implements MigrationInterface {
  name = 'AddSolarHasGreenMeter1740000000016';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "solar_systems" ADD COLUMN IF NOT EXISTS "has_green_meter" boolean NOT NULL DEFAULT true`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "solar_systems" DROP COLUMN IF EXISTS "has_green_meter"`,
    );
  }
}
