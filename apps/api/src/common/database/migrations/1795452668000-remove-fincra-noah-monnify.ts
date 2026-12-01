import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveFincraNoahMonnify1795452668000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE tenant_subscriptions DROP COLUMN IF EXISTS noah_customer_id;`,
    );
    await queryRunner.query(`
      UPDATE tenant_subscriptions
      SET usage_metrics = usage_metrics - 'monnifyWalletCardToken' - 'monnifyWalletCardEmail'
      WHERE usage_metrics ?| ARRAY['monnifyWalletCardToken', 'monnifyWalletCardEmail'];
    `);
    await queryRunner.query(`
      UPDATE tenant_subscriptions
      SET billing_provider = 'nomba'
      WHERE billing_provider = 'monnify';
    `);
    await queryRunner.query(`
      UPDATE payment_methods
      SET metadata = (
        CASE WHEN metadata::jsonb ? 'bachsBankAddress'
          THEN metadata::jsonb - 'noahHolderAddress'
          ELSE (metadata::jsonb - 'noahHolderAddress')
            || jsonb_build_object('bachsBankAddress', metadata::jsonb -> 'noahHolderAddress')
        END
      )::json
      WHERE metadata::jsonb ? 'noahHolderAddress';
    `);
    await queryRunner.query(`
      UPDATE tenant_settings
      SET settings = jsonb_set(
        settings, '{billing}',
        (settings -> 'billing')
          || CASE WHEN settings -> 'billing' ? 'identityBvn' OR NOT settings -> 'billing' ? 'monnifyBvn'
               THEN '{}'::jsonb ELSE jsonb_build_object('identityBvn', settings -> 'billing' -> 'monnifyBvn') END
          || CASE WHEN settings -> 'billing' ? 'identityNin' OR NOT settings -> 'billing' ? 'monnifyNin'
               THEN '{}'::jsonb ELSE jsonb_build_object('identityNin', settings -> 'billing' -> 'monnifyNin') END
          - 'monnifyBvn' - 'monnifyNin'
      )
      WHERE settings -> 'billing' ?| ARRAY['monnifyBvn', 'monnifyNin'];
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Restores the dropped column only. The cleared provider data cannot be recovered.
    await queryRunner.query(
      `ALTER TABLE tenant_subscriptions ADD COLUMN IF NOT EXISTS noah_customer_id character varying(100);`,
    );
  }
}
