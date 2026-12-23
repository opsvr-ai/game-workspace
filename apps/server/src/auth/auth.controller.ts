import {
  Controller,
  Post,
  Get,
  Put,
  Param,
  Body,
  Request,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '@nestjs/passport';
import { Throttle } from '@nestjs/throttler';
import { RolesGuard, Roles } from './roles.guard';
import { AuthService } from './auth.service';
import { LoginDto, RefreshDto, VerifySecondDto } from './dto/login.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UserRole, type ApiResponse, type LoginResponse, type UserInfo } from '@chunlv/shared';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { existsSync, mkdirSync } from 'fs';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('login')
  async login(@Body() dto: LoginDto): Promise<ApiResponse<LoginResponse>> {
    const data = await this.authService.login(dto);
    return { code: 200, message: 'ok', data };
  }

  @Throttle({ short: { limit: 5, ttl: 60000 } })
  @Post('forgot-password')
  async forgotPassword(
    @Body() body: { username: string; idNumber: string; newPassword: string },
  ): Promise<ApiResponse<null>> {
    await this.authService.resetPasswordByIdNumber(body?.username, body?.idNumber, body?.newPassword);
    return { code: 200, message: '密码已重置，请使用新密码登录', data: null };
  }

  @Post('refresh')
  async refresh(@Body() dto: RefreshDto): Promise<ApiResponse<{ accessToken: string; refreshToken: string }>> {
    const data = await this.authService.refresh(dto.refreshToken);
    return { code: 200, message: 'ok', data };
  }

  @UseGuards(AuthGuard('jwt'))
  @Post('verify-2nd')
  async verifySecond(@Request() req: any, @Body() dto: VerifySecondDto): Promise<ApiResponse<{ secondToken: string }>> {
    const data = await this.authService.verifySecondPassword(req.user.id, dto.password);
    return { code: 200, message: 'ok', data };
  }

  @UseGuards(AuthGuard('jwt'))
  @Get('client-admin-password')
  async getClientAdminPassword(@Request() req: any): Promise<ApiResponse<{ hash: string }>> {
    const hash = await this.authService.getClientAdminPasswordHash(req.user?.studioId ?? null);
    return { code: 200, message: 'ok', data: { hash } };
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Put('client-admin-password')
  async setClientAdminPassword(@Body() body: { oldPassword?: string; newPassword?: string }, @Request() req: any): Promise<ApiResponse<null>> {
    await this.authService.setClientAdminPassword(req.user?.studioId ?? null, body?.oldPassword || '', body?.newPassword || '');
    return { code: 200, message: '客户端管理员密码已更新，全店生效', data: null };
  }

  /** 店长 / 老板忘了旧密码时，直接设置新的客户端管理员密码。 */
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Post('client-admin-password/reset')
  async resetClientAdminPassword(@Body() body: { newPassword?: string }, @Request() req: any): Promise<ApiResponse<null>> {
    await this.authService.resetClientAdminPassword(req.user?.studioId ?? null, body?.newPassword || '');
    return { code: 200, message: '客户端管理员密码已重设，全店生效', data: null };
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER)
  @Post('impersonate/:id')
  async impersonate(@Param('id') id: string, @Request() req: any): Promise<ApiResponse<any>> {
    const data = await this.authService.impersonate(id, req.user);
    return { code: 200, message: 'ok', data };
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Put('users/:id/authorize')
  async authorizeUser(@Param('id') id: string, @Request() req: any): Promise<ApiResponse<null>> {
    await this.authService.authorizeUser(id, req.user.studioId, req.user.role);
    return { code: 200, message: '审核通过', data: null };
  }

  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @Put('users/:id/reject')
  async rejectUser(@Param('id') id: string, @Body() body: { reason: string }, @Request() req: any): Promise<ApiResponse<null>> {
    await this.authService.rejectUser(id, body.reason, req.user.studioId, req.user.role, req.user.id);
    return { code: 200, message: '已拒绝', data: null };
  }

  @UseGuards(AuthGuard('jwt'))
  @Get('me')
  async me(@Request() req: any): Promise<ApiResponse<UserInfo>> {
    const data = await this.authService.getMe(req.user.id);
    return { code: 200, message: 'ok', data };
  }

  @UseGuards(AuthGuard('jwt'))
  @Put('me/password')
  async changePassword(@Request() req: any, @Body() dto: ChangePasswordDto): Promise<ApiResponse<null>> {
    await this.authService.changePassword(req.user.id, dto.oldPassword, dto.newPassword);
    return { code: 200, message: '密码已修改', data: null };
  }

  @UseGuards(AuthGuard('jwt'))
  @Put('me')
  async updateProfile(@Request() req: any, @Body() body: { displayName?: string }): Promise<ApiResponse<UserInfo>> {
    await this.authService.updateProfile(req.user.id, body?.displayName);
    const data = await this.authService.getMe(req.user.id);
    return { code: 200, message: '资料已更新', data };
  }

  @UseGuards(AuthGuard('jwt'))
  @Get('me/emojis')
  async getEmojis(@Request() req: any): Promise<ApiResponse<string[]>> {
    const data = await this.authService.getCustomEmojis(req.user.id);
    return { code: 200, message: 'ok', data };
  }

  @UseGuards(AuthGuard('jwt'))
  @Put('me/emojis')
  async updateEmojis(@Request() req: any, @Body() body: { emojis: string[] }): Promise<ApiResponse<null>> {
    await this.authService.updateCustomEmojis(req.user.id, body.emojis ?? []);
    return { code: 200, message: '表情已保存', data: null };
  }

  @UseGuards(AuthGuard('jwt'))
  @Post('me/avatar')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dir = join(process.cwd(), '../../uploads/avatars');
          if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
          cb(null, dir);
        },
        filename: (_req, file, cb) => {
          const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
          cb(null, `${unique}${extname(file.originalname)}`);
        },
      }),
      limits: { fileSize: 2 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        if (!file.mimetype.match(/^image\/(jpeg|png|webp)$/)) {
          cb(new Error('仅支持 JPG/PNG/WEBP 格式'), false);
        } else {
          cb(null, true);
        }
      },
    }),
  )
  async uploadAvatar(
    @Request() req: any,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<ApiResponse<{ filename: string } | null>> {
    if (!file) return { code: 400, message: '请选择图片文件', data: null };
    await this.authService.updateAvatar(req.user.id, file.filename);
    return { code: 200, message: '头像已更新', data: { filename: file.filename } };
  }
}
