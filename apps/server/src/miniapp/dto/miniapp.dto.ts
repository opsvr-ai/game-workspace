import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** 微信登录：wx.login 拿到的 code */
export class MiniLoginDto {
  @IsString()
  @IsNotEmpty({ message: '缺少 code' })
  code!: string;
}

/** 下单：商品 + 规格 + 数量（字段名与前端 api.createOrder 的 payload 对齐，snake_case） */
export class MiniCreateOrderDto {
  @Type(() => Number)
  @IsInt({ message: 'convoy_id 必须是整数' })
  convoy_id!: number;

  @Type(() => Number)
  @IsInt({ message: 'spec_id 必须是整数' })
  spec_id!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  count?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100, { message: '备注最多 100 字' })
  remark?: string;

  /** 使用的用户优惠券 id（可选） */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  user_coupon_id?: number;
}

/** 修改个人资料 */
export class MiniUpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(12, { message: '昵称最多 12 个字' })
  nickname?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  avatarUrl?: string;
}

/** 评价 */
export class MiniReviewDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  content?: string;
}

/** 退款申请 */
export class MiniRefundDto {
  @IsString()
  @IsNotEmpty({ message: '请选择退款原因' })
  @MaxLength(50)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}

/** 投诉 */
export class MiniComplaintDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  orderId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  type?: string;

  @IsString()
  @IsNotEmpty({ message: '请填写投诉内容' })
  @MaxLength(500)
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  contact?: string;
}
