import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

import type { CreateAuditLogPayload } from '../../../../common/interfaces/create-audit-log-payload.interface';

/** Audit entries whose direct insert failed; drained into `audit_logs` by a timer. */
@Entity('pending_audit_logs')
export class PendingAuditLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'jsonb' })
  payload: CreateAuditLogPayload;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
