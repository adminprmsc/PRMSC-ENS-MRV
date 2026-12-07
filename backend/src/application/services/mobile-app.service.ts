import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { open, unlink } from 'node:fs/promises';
import { QueryFailedError, Repository } from 'typeorm';
import { SUPER_ADMIN } from '../../domain/constants/roles';
import { MobileAppRelease } from '../../infrastructure/database/entities/mobile-app-release.entity';
import { User } from '../../infrastructure/database/entities/user.entity';
import { RbacService } from './rbac.service';
import { StorageService } from './storage.service';
import { UserService } from './user.service';

export const MAX_APK_BYTES = 200 * 1024 * 1024;
const APK_MIME = 'application/vnd.android.package-archive';
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]{0,29}$/;
const MAX_NOTES = 2000;

/** Android app versions: Manager Operations publishes, anyone may download. */
@Injectable()
export class MobileAppService {
  private readonly logger = new Logger(MobileAppService.name);

  constructor(
    @InjectRepository(MobileAppRelease)
    private readonly repo: Repository<MobileAppRelease>,
    private readonly storage: StorageService,
    private readonly userService: UserService,
    private readonly rbac: RbacService,
  ) {}

  /** The version the public link serves: the newest that isn't withdrawn. */
  private current(): Promise<MobileAppRelease | null> {
    return this.repo.findOne({
      where: { isActive: true },
      order: { createdAt: 'DESC' },
    });
  }

  /** Public: no uploader details or storage location. */
  async getLatest() {
    const r = await this.current();
    return {
      release: r
        ? {
            version: r.version,
            notes: r.notes,
            file_size: r.fileSize,
            published_at: r.createdAt.toISOString(),
          }
        : null,
    };
  }

  async getDownloadUrl(): Promise<string> {
    const r = await this.current();
    if (!r) {
      throw new NotFoundException({
        message: 'No mobile app version has been published yet',
      });
    }
    // Storage returns the file as an attachment with this name.
    return `${r.fileUrl}?download=MRV-Operator-${encodeURIComponent(r.version)}.apk`;
  }

  async list(userId: string | undefined) {
    await this.requireManagerOps(userId);
    const [rows, current] = await Promise.all([
      this.repo.find({ order: { createdAt: 'DESC' } }),
      this.current(),
    ]);
    return { releases: rows.map((r) => this.serialize(r, current?.id)) };
  }

  async publish(
    userId: string | undefined,
    file: Express.Multer.File | undefined,
    body: { version?: unknown; notes?: unknown },
  ) {
    try {
      const actor = await this.requireManagerOps(userId);
      const version =
        typeof body?.version === 'string' ? body.version.trim() : '';
      if (!VERSION_PATTERN.test(version)) {
        throw new BadRequestException({
          message:
            'Enter a version such as 6.0 (letters, numbers, dots and dashes, up to 30 characters)',
        });
      }
      const notes = typeof body?.notes === 'string' ? body.notes.trim() : '';
      if (notes.length > MAX_NOTES) {
        throw new BadRequestException({
          message: `Notes are too long (max ${MAX_NOTES} characters)`,
        });
      }
      await this.assertApk(file);
      await this.assertVersionFree(version);

      // Phones need the Android type to offer "install"; browsers often send
      // a generic one.
      const { public_url } = await this.storage.uploadFile(
        { ...file!, mimetype: APK_MIME },
        'mobile-app',
      );
      let saved: MobileAppRelease;
      try {
        saved = await this.repo.save(
          this.repo.create({
            version,
            notes: notes || null,
            fileUrl: public_url,
            fileSize: file!.size,
            isActive: true,
            publishedBy: actor.id,
            publishedByName: actor.name ?? null,
          }),
        );
      } catch (e) {
        await this.storage.tryDeletePublicObject(public_url);
        throw this.asConflict(e, version);
      }
      this.logger.log(`Mobile app ${version} published by ${actor.id}`);
      return {
        message: `Version ${version} published`,
        release: this.serialize(saved, saved.id),
      };
    } finally {
      if (file?.path) await unlink(file.path).catch(() => undefined);
    }
  }

  async setActive(userId: string | undefined, id: string, active: boolean) {
    const actor = await this.requireManagerOps(userId);
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw new NotFoundException({ message: 'Version not found' });
    if (row.isActive !== active) {
      if (active) await this.assertVersionFree(row.version);
      row.isActive = active;
      try {
        await this.repo.save(row);
      } catch (e) {
        throw this.asConflict(e, row.version);
      }
      this.logger.log(
        `Mobile app ${row.version} ${active ? 'restored' : 'withdrawn'} by ${actor.id}`,
      );
    }
    return { message: active ? 'Version restored' : 'Version withdrawn' };
  }

  /** Role comes from the DB, so a demoted user's old token is refused. */
  private async requireManagerOps(userId: string | undefined): Promise<User> {
    const actor = userId ? await this.userService.getUserById(userId) : null;
    if (
      !actor ||
      actor.isActive === false ||
      this.rbac.userRoleCode(actor) !== SUPER_ADMIN
    ) {
      throw new ForbiddenException({
        message: 'Only Manager Operations can manage the mobile app',
      });
    }
    return actor;
  }

  private async assertApk(file: Express.Multer.File | undefined) {
    if (!file || !file.size) {
      throw new BadRequestException({ message: 'Choose an APK file' });
    }
    if (!/\.apk$/i.test(file.originalname || '')) {
      throw new BadRequestException({
        message: 'Only Android .apk files can be published',
      });
    }
    // An APK is a zip archive: catches renamed files.
    let head = file.buffer?.subarray(0, 4);
    if (file.path) {
      const fh = await open(file.path, 'r');
      try {
        head = Buffer.alloc(4);
        await fh.read(head, 0, 4, 0);
      } finally {
        await fh.close();
      }
    }
    if (!head?.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
      throw new BadRequestException({
        message: 'This file is not a valid APK. Choose the built app file.',
      });
    }
  }

  private async assertVersionFree(version: string) {
    const taken = await this.repo
      .createQueryBuilder('r')
      .where('r.is_active')
      .andWhere('lower(r.version) = lower(:version)', { version })
      .getExists();
    if (taken) throw this.versionTaken(version);
  }

  private versionTaken(version: string) {
    return new ConflictException({
      message: `Version ${version} is already published. Use a new version number, or withdraw the existing one first.`,
    });
  }

  private asConflict(e: unknown, version: string): unknown {
    const code =
      e instanceof QueryFailedError
        ? (e.driverError as { code?: string }).code
        : undefined;
    return code === '23505' ? this.versionTaken(version) : e;
  }

  private serialize(r: MobileAppRelease, currentId: string | undefined) {
    return {
      id: r.id,
      version: r.version,
      notes: r.notes,
      file_url: r.fileUrl,
      file_size: r.fileSize,
      is_active: r.isActive,
      is_current: r.id === currentId,
      published_by_name: r.publishedByName,
      published_at: r.createdAt.toISOString(),
    };
  }
}
