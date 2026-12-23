import {
// craftsman-ignore: TS001
  Controller, Post, Get, Put, Param, Body, Req, Query, UseGuards, UseInterceptors,
  UploadedFiles,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { IdentityVerifyService } from './identity-verify.service';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { existsSync, mkdirSync, unlinkSync } from 'fs';
import { PrismaService } from '../prisma/prisma.service';
import { notResignedWhere, pendingReviewWhere } from '../common/offboarding';
import { actorOfStudio, scopeWhere } from '../common/scope';
import { crossStudioIds } from '../common/cross-studio';
import { RolesGuard, Roles } from './roles.guard';
import { WsGateway } from '../ws/ws.gateway';
import { UserRole } from '@chunlv/shared';
import type { ApiResponse } from '@chunlv/shared';
import * as bcrypt from 'bcryptjs';

@Controller()
export class RegisterController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identityVerify: IdentityVerifyService,
    private readonly wsGateway: WsGateway,
  ) {}

  @Get('auth/check-username')
  async checkUsername(@Query('q') q: string): Promise<ApiResponse<{ exists: boolean }>> {
    const user = await this.prisma.user.findUnique({ where: { username: q }, select: { id: true } });
    return { code: 200, message: 'ok', data: { exists: !!user } };
  }

  // 陪玩自主注册（无需登录）
  @Post('auth/register')
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'idCardFront', maxCount: 1 },
        { name: 'idCardBack', maxCount: 1 },
        { name: 'leaseContract', maxCount: 1 },
      ],
      {
        storage: diskStorage({
          destination: (_req, _file, cb) => {
            const dir = join(process.cwd(), '../../uploads/idcards');
            if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
            cb(null, dir);
          },
          filename: (_req, file, cb) => {
            const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
            cb(null, unique + extname(file.originalname));
          },
        }),
        limits: { fileSize: 10 * 1024 * 1024 }, // 10MB，避免身份证照片稍大就触发服务器内部错误
        // 这里故意不用 fileFilter 直接拒收：multer 一拒就会把正在上传的连接掐掉，
        // 浏览器那边看到的是「Network Error（请求根本没到服务器）」，而不是一句人话。
        // 改成先把字节收完，再在下面校验格式/大小，用户才能看到真正的提示。
      },
    ),
  )
  async register(
    @Body() body: {
      username: string; password: string; realName: string;
      idNumber: string; phone: string; studioId: string;
      role?: string;
      address?: string;
      studioName?: string;
      registerRole?: string; // Original role from frontend (OFFLINE_ADMIN/ONLINE_ADMIN etc.)
      games?: string;
    },
    @UploadedFiles() files?: { idCardFront?: Express.Multer.File[]; idCardBack?: Express.Multer.File[]; leaseContract?: Express.Multer.File[] },
  ): Promise<ApiResponse<unknown>> {
    // Validate password length
    if (!body.password || body.password.length < 6) {
      return { code: 400, message: '密码至少6位', data: null };
    }
    const allowedRoles = ['ADMIN', 'CS', 'COMPANION'];
    const role = allowedRoles.includes(body.role as string) ? (body.role as string) : 'COMPANION';

    // 校验必填 (ADMIN with studioName doesn't need studioId — auto-creates studio)
    const needsStudioId = false;
    if (!body.username || !body.realName || !body.idNumber || !body.phone) {
      return { code: 400, message: '请填写所有必填字段', data: null };
    }
    if (needsStudioId && !body.studioId) {
      return { code: 400, message: '请选择工作室', data: null };
    }

    // 身份证正反面必须上传（老板 2026-10-10：「没有就注册不了」）。
    // 以前留过「先不带照片提交、店长稍后补传」的口子，结果实名审核那一栏一直是空的，
    // 要核的人核不了、要补的人也不会补回来。现在前端那个入口已经拿掉，
    // 服务端也必须拦一道 —— 否则直接调接口就能绕过，等于没拦。
    // 放在「必填字段」之后执行：上传链路自检（api/diagnostics.ts）靠必填字段这一关返回 400，
    // 不写库；这里排在它后面就不会影响自检。
    const idCardFrontFile = files?.idCardFront?.[0];
    const idCardBackFile = files?.idCardBack?.[0];
    if (!idCardFrontFile || !idCardBackFile) {
      // 只传了一张的情况：把已经收下的那张也删掉，别在磁盘上留半份材料
      for (const f of [idCardFrontFile, idCardBackFile].filter(Boolean) as Express.Multer.File[]) {
        try { unlinkSync(f.path); } catch { /* 清理失败不影响返回 */ }
      }
      return { code: 400, message: '注册需要上传身份证正反面照片', data: null };
    }

    // 检查身份证号唯一（User表 + Companion表）—— 实名可重名，身份证不可重复
    if (body.idNumber) {
      const dupUser = await this.prisma.user.findFirst({ where: { idNumber: body.idNumber } });
      const dupCompanion = await this.prisma.companion.findFirst({ where: { idNumber: body.idNumber } });
      if (dupUser || dupCompanion) {
        return { code: 409, message: '该身份证号已被注册', data: null };
      }
    }

    // 实名认证（如API已配置则验证，未配置则跳过）
    try {
      const vr = await this.identityVerify.verify(body.realName, body.idNumber);
      if (!vr.valid) return { code: 400, message: vr.reason || '身份验证失败', data: null };
    } catch {}

    // 上传格式校验（见上面的说明：不能在 multer 的 fileFilter 里拒，会变成网络错误）
    const allowedImage = /^image\/(jpeg|png|webp)$/;
    const uploadedFiles = [files?.idCardFront?.[0], files?.idCardBack?.[0], files?.leaseContract?.[0]]
      .filter(Boolean) as Express.Multer.File[];
    const badImage = uploadedFiles.find((f) => !allowedImage.test(f.mimetype));
    if (badImage) {
      for (const f of uploadedFiles) {
        try { unlinkSync(f.path); } catch { /* 清理失败不影响返回 */ }
      }
      return {
        code: 400,
        message: `照片格式不支持（${badImage.originalname}），请用 JPG / PNG / WEBP 图片重新上传`,
        data: null,
      };
    }

    const idCardFront = files?.idCardFront?.[0]?.filename ?? null;
    const idCardBack = files?.idCardBack?.[0]?.filename ?? null;
    const leaseContractUrl = files?.leaseContract?.[0]?.filename
      ? `/uploads/idcards/${files.leaseContract[0].filename}`
      : null;

    const passwordHash = await bcrypt.hash(body.password, 10);

    const isCompanion = role === 'COMPANION';

    const studioId = body.studioId;
    if (isCompanion && !studioId) {
      return { code: 400, message: '请选择工作室', data: null };
    }

    let user;
    try {
      user = await this.prisma.user.create({
      data: {
        username: body.username,
        passwordHash,
        role,
        studioId,
        isAuthorized: false,
        address: body.address || null,
        leaseContractUrl,
        realName: (!isCompanion ? body.realName : null) as any,
        idNumber: (!isCompanion ? body.idNumber : null) as any,
        phone: (!isCompanion ? body.phone : null) as any,
        idCardFront: (!isCompanion ? idCardFront : null) as any,
        idCardBack: (!isCompanion ? idCardBack : null) as any,
        ...(isCompanion ? {
          companion: {
            create: {
              studioId,
              realName: body.realName,
              idNumber: body.idNumber,
              phone: body.phone,
              idCardFront,
              idCardBack,
              reviewStatus: 'PENDING',
              // 新注册陪玩起步统一中等马（与重启清零后的全员初始段位一致）；
              // 否则 manualTier 为空时评分兜底会直接落到下等马，0 单新人也变 LOW。
              manualTier: 'MIDDLE',
              games: [],
              billingCode: `Z${Date.now().toString(36).toUpperCase()}`,
            },
          },
        } : {}),
      },
      include: { companion: true },
    });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        return { code: 409, message: '该姓名已被注册，请使用其他姓名', data: null };
      }
      throw err;
    }

    // 有新注册待审核 → 实时告诉对应工作室的管理端（老板 2026-10-04：交互双方都要有提示）
    this.wsGateway.notifyManagers(studioId ?? null, {
      title: '待审核：新注册',
      desc: `${body.realName || body.username} 提交了${role === 'COMPANION' ? '陪玩' : role === 'CS' ? '客服' : '店长'}注册，去「授权 / 审核」通过或拒绝`,
      icon: '🆕',
      kind: 'audit',
      toast: 'warning',
      hrefKey: 'audits',
      dedupeKey: `register-${user.id}`,
      dedupeMs: 5 * 60 * 1000,
    });

    return {
      code: 201,
      message: '注册成功，请等待管理员审核',
      data: { userId: user.id, username: user.username },
    };
  }

  // 待审核列表（所有角色：陪玩+店长+客服）
  @Get('users/pending-review')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN, UserRole.CS)
  async listPendingUsers(@Req() req: any): Promise<ApiResponse<unknown>> {
    // 「待审核」= 未授权且未离职：离职会把 isAuthorized 置 false，不能算待审核
    const where: any = pendingReviewWhere();
    // ADMIN / CS 只看自己工作室；OWNER 看全部（之前 CS 菜单有审核页、接口却 403）
    if ((req.user.role === 'ADMIN' || req.user.role === 'CS') && req.user.studioId) {
      Object.assign(where, scopeWhere(actorOfStudio(req.user.studioId, 'ADMIN')));
    }
    const data = await this.prisma.user.findMany({
      where,
      select: {
        id: true, username: true, role: true, displayName: true, address: true,
        leaseContractUrl: true, realName: true, idNumber: true, phone: true, idCardFront: true, idCardBack: true, createdAt: true,
        studio: { select: { id: true, name: true } },
        companion: { select: { id: true, realName: true, idNumber: true, phone: true, reviewStatus: true, idCardFront: true, idCardBack: true, isResigned: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return { code: 200, message: 'ok', data };
  }

  // 工作室客服列表（用于绑定工作室/客服微信）
  @Get('users/cs')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  async listCsUsers(@Req() req: any): Promise<ApiResponse<unknown>> {
    const crossIds = await crossStudioIds(this.prisma, req.user);
    const data = await this.prisma.user.findMany({
      // 离职的客服不再出现在绑定名单里（否则工作微信会被派给已经走的人）
      where: {
        ...(crossIds.length
          ? { studioId: { in: crossIds } }
          : scopeWhere(actorOfStudio(req.user.studioId, 'ADMIN'))),
        role: 'CS',
        ...notResignedWhere(),
      },
      select: { id: true, username: true, displayName: true, studioId: true, studio: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return { code: 200, message: 'ok', data };
  }

  // @deprecated 待审核陪玩列表（保留兼容）
  @Get('companions/pending-review')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async listPending(@Req() req: any): Promise<ApiResponse<unknown>> {
    const where: any = { reviewStatus: 'PENDING' };
    // ADMIN/CS can only see companions in their own studio; OWNER sees all
    if ((req.user.role === 'ADMIN' || req.user.role === 'CS') && req.user.studioId) {
      Object.assign(where, scopeWhere(actorOfStudio(req.user.studioId, 'ADMIN')));
    }
    const data = await this.prisma.companion.findMany({
      where: { ...where, isResigned: false },
      include: {
        user: { select: { username: true } },
        studio: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return { code: 200, message: 'ok', data };
  }

  // 审核陪玩（通过/拒绝）
  @Put('companions/:id/review')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(UserRole.CS, UserRole.ADMIN, UserRole.OWNER)
  async review(
    @Param('id') id: string,
    @Body() body: { action: 'APPROVED' | 'REJECTED'; note?: string },
    @Req() req: any,
  ): Promise<ApiResponse<unknown>> {
    const companion = await this.prisma.companion.findUnique({ where: { id } });
    if (!companion) {
      return { code: 404, message: '陪玩不存在', data: null };
    }
    if (companion.reviewStatus !== 'PENDING') {
      return { code: 400, message: '该陪玩已审核', data: null };
    }
    // Check role hierarchy + studio scope
    if (req.user.role !== 'OWNER') {
      if (companion.studioId !== req.user.studioId) {
        return { code: 403, message: '无权审核其他工作室的陪玩', data: null };
      }
    }

    const isApproved = body.action === 'APPROVED';

    // 审核状态与账号授权在同一个事务里原子更新，收敛成单一登录门槛（isAuthorized），
    // 通过即授权、拒绝即取消授权，避免出现「审核过了但登录不了」的双系统不一致。
    await this.prisma.$transaction([
      this.prisma.companion.update({
        where: { id },
        data: {
          reviewStatus: body.action,
          reviewedById: req.user.id,
          reviewedAt: new Date(),
          reviewNote: body.note ?? null,
        },
      }),
      this.prisma.user.update({
        where: { id: companion.userId },
        data: { isAuthorized: isApproved },
      }),
    ]);

    // 审核结果也告诉本人（这条路径以前连事件都没有）
    this.wsGateway.notifyUser(companion.userId, 'review:notice', {
      audience: 'COMPANION',
      title: isApproved ? '注册审核已通过' : '注册审核未通过',
      desc: isApproved
        ? '管理员已通过你的审核，现在可以登录了'
        : `管理员未通过你的注册${body.note ? '：' + body.note : ''}`,
      icon: isApproved ? '✅' : '⛔',
      kind: 'audit',
      hrefKey: 'orders',
    });

    return {
      code: 200,
      message: isApproved ? '已通过审核，陪玩可登录' : '已拒绝',
      data: { companionId: id, status: body.action, reviewer: req.user.username },
    };
  }
}
