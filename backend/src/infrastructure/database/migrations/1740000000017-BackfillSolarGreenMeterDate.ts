import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The web registration form sent the green meter connection date only as
 * the solar meter's installation date, so those sites were saved with no
 * green meter date on the site (logs then allowed either phase).
 *
 * Copy the active solar meter's installation date onto the site when:
 *  - the site is a green meter site with no green meter date yet,
 *  - the date is not in the future (Pakistan day), and
 *  - it does not contradict a single existing monthly log
 *    (pre-green after its month, or green before its month).
 * Sites that would conflict are left alone for a manager to fix by hand.
 */
export class BackfillSolarGreenMeterDate1740000000017 implements MigrationInterface {
  name = 'BackfillSolarGreenMeterDate1740000000017';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      WITH candidate AS (
        SELECT DISTINCT ON (ss.id)
               ss.id AS site_id,
               m.installation_date AS g
          FROM solar_systems ss
          JOIN system_meters m
            ON m.solar_system_id = ss.id
           AND m.meter_type = 'solar'
           AND m.is_active = true
           AND m.installation_date IS NOT NULL
         WHERE ss.has_green_meter = true
           AND ss.green_meter_connection_date IS NULL
           AND m.installation_date <= (now() AT TIME ZONE 'Asia/Karachi')::date
         ORDER BY ss.id, m.created_at DESC
      ),
      safe AS (
        SELECT c.*
          FROM candidate c
         WHERE NOT EXISTS (
           SELECT 1
             FROM solar_energy_logging_monthly l
            WHERE l.solar_system_id = c.site_id
              AND (
                (l.meter_phase = 'pre_green'
                  AND l.year * 12 + l.month >
                      EXTRACT(YEAR FROM c.g)::int * 12 + EXTRACT(MONTH FROM c.g)::int)
                OR
                (l.meter_phase = 'green'
                  AND l.year * 12 + l.month <
                      EXTRACT(YEAR FROM c.g)::int * 12 + EXTRACT(MONTH FROM c.g)::int)
              )
         )
      )
      UPDATE solar_systems ss
         SET green_meter_connection_date = safe.g,
             green_connection_date = COALESCE(ss.green_connection_date, safe.g)
        FROM safe
       WHERE ss.id = safe.site_id
    `);
  }

  public async down(): Promise<void> {
    // Data backfill: the original NULLs are not recoverable (and were a bug).
  }
}
