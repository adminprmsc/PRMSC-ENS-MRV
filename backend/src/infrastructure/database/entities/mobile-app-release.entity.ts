import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';

@Entity('mobile_app_releases')
export class MobileAppRelease {
  @PrimaryColumn({ type: 'varchar', length: 36, default: () => uuidv4() })
  id!: string;

  @Column({ type: 'varchar', length: 30 })
  version!: string;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @Column({ name: 'file_url', type: 'text' })
  fileUrl!: string;

  @Column({ name: 'file_size', type: 'int' })
  fileSize!: number;

  /** false = withdrawn: kept in the list, never offered for download. */
  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  @Column({
    name: 'published_by',
    type: 'varchar',
    length: 36,
    nullable: true,
  })
  publishedBy!: string | null;

  @Column({
    name: 'published_by_name',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  publishedByName!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt!: Date;
}
