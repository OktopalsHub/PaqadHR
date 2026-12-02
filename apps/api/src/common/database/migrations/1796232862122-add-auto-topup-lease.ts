import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAutoTopupLease1796232862122 implements MigrationInterface {
  name = 'AddAutoTopupLease1796232862122';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tenant_wallets
        ADD COLUMN IF NOT EXISTS auto_topup_lease_id uuid,
        ADD COLUMN IF NOT EXISTS auto_topup_lease_expires_at timestamp,
        ADD COLUMN IF NOT EXISTS auto_topup_reference varchar(160);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tenant_wallets
        DROP COLUMN IF EXISTS auto_topup_lease_expires_at,
        DROP COLUMN IF EXISTS auto_topup_lease_id,
        DROP COLUMN IF EXISTS auto_topup_reference;
    `);
  }
}
