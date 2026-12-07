import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Redirect,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import {
  MAX_APK_BYTES,
  MobileAppService,
} from '../../application/services/mobile-app.service';
import { SUPER_ADMIN } from '../../domain/constants/roles';
import { CurrentUser } from '../../infrastructure/auth/decorators/current-user.decorator';
import type { JwtPayload } from '../../infrastructure/auth/decorators/current-user.decorator';
import { MinRole } from '../../infrastructure/auth/decorators/min-role.decorator';
import { JwtAuthGuard } from '../../infrastructure/auth/jwt-auth.guard';
import { MinRoleGuard } from '../../infrastructure/auth/min-role.guard';

@Controller('api/mobile-app')
export class MobileAppController {
  constructor(private readonly mobileApp: MobileAppService) {}

  // ── Public: operators install the app before they can sign in ────────────

  @Get('latest')
  @Header('Cache-Control', 'no-store')
  getLatest() {
    return this.mobileApp.getLatest();
  }

  @Get('download')
  @Header('Cache-Control', 'no-store')
  @Redirect()
  async download() {
    return { url: await this.mobileApp.getDownloadUrl(), statusCode: 302 };
  }

  // ── Manager Operations ───────────────────────────────────────────────────

  @Get('releases')
  @UseGuards(JwtAuthGuard, MinRoleGuard)
  @MinRole(SUPER_ADMIN)
  list(@CurrentUser('full') user: JwtPayload | undefined) {
    return this.mobileApp.list(user?.sub);
  }

  @Post('releases')
  @HttpCode(201)
  @UseGuards(JwtAuthGuard, MinRoleGuard)
  @MinRole(SUPER_ADMIN)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: tmpdir(),
        filename: (_req, _file, cb) => cb(null, `mobile-app-${randomUUID()}`),
      }),
      limits: { fileSize: MAX_APK_BYTES },
    }),
  )
  publish(
    @CurrentUser('full') user: JwtPayload | undefined,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    return this.mobileApp.publish(user?.sub, file, body);
  }

  @Post('releases/:id/withdraw')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, MinRoleGuard)
  @MinRole(SUPER_ADMIN)
  withdraw(
    @CurrentUser('full') user: JwtPayload | undefined,
    @Param('id') id: string,
  ) {
    return this.mobileApp.setActive(user?.sub, id, false);
  }

  @Post('releases/:id/restore')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, MinRoleGuard)
  @MinRole(SUPER_ADMIN)
  restore(
    @CurrentUser('full') user: JwtPayload | undefined,
    @Param('id') id: string,
  ) {
    return this.mobileApp.setActive(user?.sub, id, true);
  }
}
