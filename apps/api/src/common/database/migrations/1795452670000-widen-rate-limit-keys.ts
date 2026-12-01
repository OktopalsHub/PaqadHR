import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Keys embed caller-supplied values such as email addresses, so a 255-character cap can overflow. */
export class WidenRateLimitKeys1795452670000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE rate_limit_counters ALTER COLUMN key TYPE text;`);
    await queryRunner.query(`ALTER TABLE rate_limit_lockouts ALTER COLUMN key TYPE text;`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE rate_limit_lockouts ALTER COLUMN key TYPE character varying(255);`,
    );
    await queryRunner.query(
      `ALTER TABLE rate_limit_counters ALTER COLUMN key TYPE character varying(255);`,
    );
  }
}
