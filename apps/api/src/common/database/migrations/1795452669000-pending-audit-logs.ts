import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PendingAuditLogs1795452669000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE pending_audit_logs (
          id uuid DEFAULT gen_random_uuid() NOT NULL,
          payload jsonb NOT NULL,
          attempts integer DEFAULT 0 NOT NULL,
          created_at timestamp with time zone DEFAULT now() NOT NULL,
          CONSTRAINT pending_audit_logs_pkey PRIMARY KEY (id)
      );
    `);
    await queryRunner.query(
      `CREATE INDEX idx_pending_audit_logs_created_at ON pending_audit_logs USING btree (created_at);`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "pending_audit_logs";`);
  }
}
