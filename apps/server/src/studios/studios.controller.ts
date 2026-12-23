// craftsman-ignore: TS001,TS003
import { Controller, Get, Post, Put, Delete, Body, Query, Param, Req, UseGuards, UseInterceptors, UploadedFile, UploadedFiles } from '@nestjs/common';
import { FileInterceptor, FileFieldsInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { existsSync, mkdirSync, unlinkSync } from 'fs';
import { AuthGuard } from '@nestjs/passport';
import { Throttle } from '@nestjs/throttler';
import { RolesGuard, Roles } from '../auth/roles.guard';
import { StudiosService } from './studios.service';
import { CreateStudioDto } from './dto/create-studio.dto';
import { UpdateStudioDto } from './dto/update-studio.dto';
import { UserRole } from '@chunlv/shared';
import type { ApiResponse } from '@chunlv/shared';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { crossStudioIds, isCrossStudioManager } from '../common/cross-studio';

@Controller()
export class StudiosController {
  constructor(
    private readonly studiosService: StudiosService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('studios')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async findAll(): Promise<ApiResponse<unknown>> {
    const data = await this.studiosService.findAll();
    return { code: 200, message: 'ok', data };
  }

  @Get('studios/public')
  async listPublic(): Promise<ApiResponse<unknown>> {
    const data = await this.studiosService.listPublic();
    return { code: 200, message: 'ok', data };
  }

  // 邀请注册（公开）：合作伙伴/租客通过邀请链接填写工作室信息自助开通
  @Throttle({ short: { limit: 3, ttl: 60000 } })
  @Post('studios/register-invite')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'idCardFront', maxCount: 1 },
        { name: 'idCardBack', maxCount: 1 },
      ],
      {
        storage: diskStorage({
          destination: (_req, _file, cb) => {
            const dir = join(process.cwd(), '../../uploads/idcards');
            if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
            cb(null, dir);
          },
          filename: (_req, file, cb) =>
            cb(null, Date.now() + '-' + Math.round(Math.random() * 1e9) + extname(file.originalname)),
        }),
        limits: { fileSize: 10 * 1024 * 1024 },
      },
    ),
  )
  async registerInvite(
    @Body()
    body: {
      token: string;
      studioName: string;
      username: string;
      password: string;
      displayName?: string;
      address?: string;
    },
    @UploadedFiles()
    files?: { idCardFront?: Express.Multer.File[]; idCardBack?: Express.Multer.File[] },
  ): Promise<ApiResponse<unknown>> {
    if (!body?.token || !body?.studioName?.trim() || !body?.username?.trim() || !body?.password || body.password.length < 6) {
      return { code: 400, message: '请填写完整信息（密码至少6位）', data: null };
    }
    // 店长的身份证正反面也是硬门槛（老板 2026-10-10：「没有就注册不了」，开工作室这边一起收严）。
    // 这条链路以前连照片字段都没有，开出来的店长账号在「实名审核」里是一片空白。
    const front = files?.idCardFront?.[0];
    const back = files?.idCardBack?.[0];
    if (!front || !back) {
      for (const f of [front, back].filter(Boolean) as Express.Multer.File[]) {
        try { unlinkSync(f.path); } catch { /* 清理失败不影响返回 */ }
      }
      return { code: 400, message: '开通工作室需要上传店长的身份证正反面照片，缺一张都不行', data: null };
    }
    // 格式校验口径同注册接口：不在 multer 的 fileFilter 里拒（那会变成「Network Error」），先收完再说人话
    const allowedImage = /^image\/(jpeg|png|webp)$/;
    const badImage = [front, back].find((f) => !allowedImage.test(f.mimetype));
    if (badImage) {
      for (const f of [front, back]) {
        try { unlinkSync(f.path); } catch { /* 清理失败不影响返回 */ }
      }
      return {
        code: 400,
        message: `照片格式不支持（${badImage.originalname}），请用 JPG / PNG / WEBP 图片重新上传`,
        data: null,
      };
    }
    try {
      const data = await this.studiosService.registerViaInvite(
        body.token,
        body.studioName,
        body.username,
        body.password,
        body.displayName,
        body.address,
        front.filename,
        back.filename,
      );
      return { code: 200, message: '开通成功，请登录', data };
    } catch (err: any) {
      if (err?.code === 'P2002') {
        return { code: 409, message: '该登录账号已存在，请换一个', data: null };
      }
      return { code: 400, message: err?.message || '开通失败', data: null };
    }
  }

  @Post('studios')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER)
  @UseInterceptors(FileInterceptor('leaseContract', {
    storage: diskStorage({
      destination: join(process.cwd(), '../../uploads/studios'),
      filename: (_req, file, cb) => {
        if (!existsSync(join(process.cwd(), '../../uploads/studios'))) {
          mkdirSync(join(process.cwd(), '../../uploads/studios'), { recursive: true });
        }
        cb(null, Date.now() + '-' + Math.round(Math.random() * 1e9) + extname(file.originalname));
      },
    }),
  }))
  async create(@Body() dto: CreateStudioDto, @UploadedFile() file?: Express.Multer.File): Promise<ApiResponse<unknown>> {
    const leaseContractUrl = file ? `/uploads/studios/${file.filename}` : undefined;
    const data = await this.studiosService.create(
      dto.name, dto.type, dto.managerUsername, dto.managerPassword, dto.managerDisplayName, dto.splitMode, dto.address, leaseContractUrl,
    );
    return { code: 200, message: '工作室及店长账号已创建', data };
  }

  @Delete('studios/:id')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER)
  async delete(@Param('id') id: string): Promise<ApiResponse<unknown>> {
    await this.studiosService.delete(id);
    return { code: 200, message: '工作室已删除', data: null };
  }

  @Put('studios/:id')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateStudioDto,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    // ADMIN can only edit their own studio
    if (req.user?.role === 'ADMIN' && id !== req.user?.studioId) {
      return { code: 403, message: '无权编辑其他工作室', data: null };
    }
    const data = await this.studiosService.update(id, dto.name, dto.type, dto.splitMode, (dto as any).address, (dto as any).displayName, (dto as any).logoUrl);
    return { code: 200, message: 'ok', data };
  }

  @Get('studios/online-clubs')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async listOnlineClubs(@Query('studioId') studioId: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    // 老板账号没有固定工作室，可以按工作室查看；店长只看自己那家
    const target = req.user.role === UserRole.OWNER ? (studioId || req.user.studioId) : req.user.studioId;
    const data = await this.studiosService.listOnlineClubs(target);
    return { code: 200, message: 'ok', data };
  }

  // 老板生成「邀请注册」链接：转发给合作伙伴/租客，让其自行填写工作室名+账号密码
  @Post('studios/invite')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER)
  async createInvite(@Req() req: any): Promise<ApiResponse<unknown>> {
    const token = randomBytes(16).toString('hex');
    await this.studiosService.createInviteToken(token, req.user.id);
    const host = req.get('host') || '1.117.229.36:3001';
    const proto = req.protocol || 'http';
    const url = `${proto}://${host}/login?invite=${token}`;
    return { code: 200, message: '邀请链接已生成', data: { token, url } };
  }

  @Post('studios/online-clubs')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER)
  async createOnlineClub(@Body() body: { name: string; displayName?: string; studioId?: string }, @Req() req: any): Promise<ApiResponse<unknown>> {
    // 老板账号 studioId 为空，建之前必须先选好桥接到哪家工作室
    const target = req.user.role === UserRole.OWNER ? (body?.studioId || req.user.studioId) : req.user.studioId;
    const data = await this.studiosService.createOnlineClub(target, body?.name, body?.displayName);
    return { code: 200, message: '线上俱乐部已添加并自动桥接', data };
  }

  @Get('employees')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async getEmployees(@Query('studioId') studioId: string, @Query('studioType') studioType?: string, @Query('role') role?: string, @Req() req?: any): Promise<ApiResponse<unknown>> {
    // CS/ADMIN 默认只看自己工作室；OWNER 可看任意工作室。
    // 老板指定的 hanlei1 还能看线上俱乐部，用来把账号归属转给线上客服。
    let effectiveStudioId: string | undefined;
    let filterStudioIds: string[] | undefined;
    if (req?.user?.role === 'OWNER') {
      effectiveStudioId = studioId;
    } else if (isCrossStudioManager(req?.user)) {
      const crossIds = await crossStudioIds(this.prisma, req?.user);
      if (studioId && crossIds.includes(studioId)) {
        // 跨店店长看自己店或线上俱乐部时，下拉里都要能同时选到两边客服
        filterStudioIds = crossIds;
      } else if (!studioId) {
        filterStudioIds = crossIds;
      } else effectiveStudioId = req?.user?.studioId;
    } else {
      effectiveStudioId = req?.user?.studioId || studioId;
    }
    const data = await this.studiosService.getEmployees(effectiveStudioId, studioType, role);
    const filtered = filterStudioIds
      ? (data as any[]).filter((u) => filterStudioIds!.includes(u.studioId))
      : data;
    return { code: 200, message: 'ok', data: filtered };
  }

  @Post('employees')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async createEmployee(
    @Body() dto: { username: string; password: string; role: string; studioId: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    // CS can only create in own studio and cannot create ADMIN/OWNER
    const effectiveStudioId = req.user.role === 'OWNER' ? dto.studioId : req.user.studioId;
    if (req.user.role === 'CS' && dto.role !== UserRole.COMPANION && dto.role !== UserRole.CS) {
      return { code: 403, message: '客服只能创建陪玩或客服账号', data: null };
    }
    if (req.user.role === 'ADMIN' && dto.role === UserRole.OWNER) {
      return { code: 403, message: '管理员无法创建老板账号', data: null };
    }
    const data = await this.studiosService.createEmployee(effectiveStudioId, dto);
    return { code: 200, message: 'ok', data };
  }

  @Put('employees/:id/password')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async resetPassword(
    @Param('id') id: string,
    @Body('password') password: string,
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    await this.studiosService.resetPassword(id, password, req.user?.studioId, req.user?.role);
    return { code: 200, message: 'ok', data: null };
  }

  @Delete('employees/:id')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async deleteEmployee(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    await this.studiosService.deleteEmployee(id, req.user?.studioId, req.user?.role);
    return { code: 200, message: '员工已删除', data: null };
  }

  // 离职 / 复职：陪玩、客服、店长走同一条路，账号停用但历史记录全部保留。
  @Post('employees/:id/resign')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async resignEmployee(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    await this.studiosService.resignEmployee(id, req.user?.studioId, req.user?.role);
    return { code: 200, message: '已办理离职', data: null };
  }

  @Post('employees/:id/restore')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async restoreEmployee(@Param('id') id: string, @Req() req: any): Promise<ApiResponse<unknown>> {
    await this.studiosService.restoreEmployee(id, req.user?.studioId, req.user?.role);
    return { code: 200, message: '已恢复在职', data: null };
  }

  // ── Payment Accounts ──

  @Get('payment-accounts')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async getPaymentAccounts(@Req() req: any): Promise<ApiResponse<unknown>> {
    const data = await this.studiosService.getPaymentAccounts(req.user.studioId);
    return { code: 200, message: 'ok', data };
  }

  @Post('payment-accounts')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async createPaymentAccount(
    @Body() body: { type: string; accountName: string; accountNumber: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const data = await this.studiosService.createPaymentAccount({
      studioId: req.user.studioId,
      type: body.type,
      accountName: body.accountName,
      accountNumber: body.accountNumber,
    });
    return { code: 200, message: 'ok', data };
  }
}
