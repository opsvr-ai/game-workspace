import type { ApiResponse } from '@chunlv/shared';
import http from './client';

/**
 * 小程序商城（老板 / 店长后台）接口。
 *
 * 全部走员工登录态（`/api` 下的 JWT），服务端只放 OWNER / ADMIN 进来；
 * 和客户小程序的 `/api/mini/*` 那套客户令牌是完全隔离的两套账号体系。
 *
 * 金额口径两步走：**接口里是分（整数）**，后台页面按**元**编辑、展示。
 * 页面上一定要用下面的换算函数，别在别处再写一遍 —— 写成 `* 100` 的地方多了，
 * 迟早会出现某处忘了 `Math.round`、`0.1 + 0.2` 把价格少一分的情况。
 */

export type MiniGameKey = 'delta_mobile' | 'delta_pc';
export type MiniCategoryKey = 'huhang' | 'peilian' | 'daixin' | 'zudui' | 'jiaoxue';

/** 与后端 MINI_ORDER_STATUS_TEXT 一一对应；多出来的值前端不认识时按原样显示。 */
export type MiniOrderStatus =
  | 'PENDING_PAY'
  | 'PAID'
  | 'DISPATCHED'
  | 'IN_SERVICE'
  | 'DONE'
  | 'CANCELLED'
  | 'REFUNDING';

export interface MiniOverview {
  /** 商品总数（含已下架） */
  products: number;
  /** 在售商品数 */
  enabledProducts: number;
  /** 待支付订单数 */
  pendingOrders: number;
  /** 今日下单数 */
  todayOrders: number;
}

export interface MiniProductSku {
  id: number;
  name: string;
  durationMin: number;
  priceCents: number;
  /** 后端顺手给的元，列表直接用，不要自己再算 */
  price: number;
  originalPriceCents: number;
  originalPrice: number;
  desc: string;
  sortOrder: number;
  enabled: boolean;
}

export interface MiniProduct {
  id: number;
  gameKey: MiniGameKey;
  gameTitle: string;
  categoryKey: MiniCategoryKey;
  categoryTitle: string;
  title: string;
  describe: string;
  priceCents: number;
  price: number;
  originalPriceCents: number;
  originalPrice: number;
  tag: string;
  coverColor: number;
  /** 封面图地址（`/uploads/...`）；为空时列表和小程序都用 coverColor 渐变占位 */
  coverUrl: string;
  /** 详情轮播图（最多 6 张，后端会截断） */
  images: string[];
  contents: string;
  saleCount: number;
  sortOrder: number;
  enabled: boolean;
  skus: MiniProductSku[];
}

/** 提交给后端的规格。带 id = 更新，不带 id = 新建，后端按「整体替换」处理。 */
export interface MiniProductSkuPayload {
  id?: number;
  name: string;
  durationMin: number;
  priceCents: number;
  originalPriceCents: number;
  desc?: string;
  sortOrder: number;
  enabled: boolean;
}

export interface MiniProductPayload {
  gameKey: MiniGameKey;
  gameTitle: string;
  categoryKey: MiniCategoryKey;
  categoryTitle: string;
  title: string;
  describe: string;
  priceCents: number;
  originalPriceCents: number;
  tag: string;
  coverColor: number;
  /** 空字符串 = 不用封面图（小程序按 coverColor 渐变占位） */
  coverUrl: string;
  /** 详情轮播图，空数组也照传（后端按整体替换处理） */
  images: string[];
  contents: string;
  enabled: boolean;
  sortOrder: number;
  skus: MiniProductSkuPayload[];
}

export interface MiniProductQuery {
  keyword?: string;
  /** 只传 'true' / 'false'；后端只认这两个字面量，传 boolean 会被忽略 */
  enabled?: 'true' | 'false';
}

export interface MiniOrder {
  id: number;
  no: string;
  status: MiniOrderStatus;
  status_text: string;
  product_title: string;
  sku_name: string;
  count: number;
  /** 元（后端算好的），列表直接用 */
  total: number;
  totalCents: number;
  remark: string;
  customer_nickname: string;
  customer_phone: string;
  created_at: string;
  paid_at: string;
  /** 内部派单系统单号；空字符串 = 还没进派单池 */
  internal_order_id: string;
}

export interface MiniOrderQuery {
  status?: string;
  keyword?: string;
  page?: number;
  pageSize?: number;
}

export interface MiniOrderPage {
  items: MiniOrder[];
  total: number;
  page: number;
  pageSize: number;
}

export interface MiniBanner {
  id: number;
  title: string;
  sub: string;
  /** 1-6，小程序里按色号取渐变 */
  color: number;
}

export interface MiniHomeConfig {
  notice: string;
  banners: MiniBanner[];
  kefu_wechat: string;
  search_hot: string[];
}

/* ────────────────────────────── P2：退款 / 投诉 / 评价 ────────────────────────────── */

/** 退款状态；与后端 MiniRefund.status 对应 */
export type MiniRefundStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

/** 后台处理退款只有两个动作：同意 / 驳回（后端按 action 落到 APPROVED / REJECTED） */
export type MiniRefundAction = 'approve' | 'reject';

export interface MiniRefund {
  id: number;
  /** 关联的小程序订单；列表里后端已经把单号 / 商品名带出来了，页面不用再查一次订单 */
  order_id: number;
  order_no: string;
  product_title: string;
  order_status: MiniOrderStatus;
  customer_nickname: string;
  reason: string;
  description: string;
  /** 元（后端算好的），展示直接用 */
  amount: number;
  status: MiniRefundStatus;
  /** 处理备注：同意 / 驳回时填的，客户在小程序里能看到 */
  reply: string;
  created_at: string;
}

export interface MiniRefundQuery {
  /** 不传 = 全部；后端只认 PENDING / APPROVED / REJECTED */
  status?: MiniRefundStatus;
  page?: number;
}

/** 退款 / 投诉列表都由后端固定每页 20 条，回包里只有 page、没有 pageSize */
export interface MiniRefundPage {
  items: MiniRefund[];
  total: number;
  page: number;
}

export type MiniComplaintStatus = 'PENDING' | 'HANDLED' | 'CLOSED';

/** 处理后只允许落到这两个状态；PENDING 是初始状态，不能从后台改回去 */
export type MiniComplaintResolveStatus = Exclude<MiniComplaintStatus, 'PENDING'>;

export interface MiniComplaint {
  id: number;
  /** 可能为空：投诉可以针对平台，不是每一单都有 */
  order_id: number | null;
  /** 客户在小程序里选的就是中文，如「服务态度」「乱收费」 */
  type: string;
  content: string;
  /** 客户留的联系方式（小程序默认带手机号，也可能手填微信） */
  contact: string;
  customer_nickname: string;
  customer_phone: string;
  status: MiniComplaintStatus;
  reply: string;
  created_at: string;
}

export interface MiniComplaintQuery {
  status?: MiniComplaintStatus;
  page?: number;
}

export interface MiniComplaintPage {
  items: MiniComplaint[];
  total: number;
  page: number;
}

export interface MiniReview {
  id: number;
  order_id: number;
  nickname: string;
  /** 1-5 星 */
  rating: number;
  content: string;
  created_at: string;
}

/** 评价接口不分页：按 productId 取最近 50 条 */
export interface MiniReviewList {
  items: MiniReview[];
}

/* ────────────────────────────── 经营数据看板 ────────────────────────────── */

/** 今日概览。金额单位是元（后端算好的），页面直接用 */
export interface MiniStatsToday {
  /** 今日下单总数（含待支付 / 已取消） */
  orders: number;
  /** 今日已支付单数（含已接单 / 服务中 / 已完成） */
  paid_orders: number;
  /** 今日成交额（只算已支付） */
  amount: number;
  pending_pay: number;
  refunding: number;
}

export interface MiniStatsRange {
  days: number;
  orders: number;
  /** 近 N 天成交额（只算已支付） */
  amount: number;
}

/** 趋势里的一天。后端会把没有订单的日期补成 0，日期格式 YYYY-MM-DD */
export interface MiniStatsPoint {
  date: string;
  orders: number;
  amount: number;
}

export interface MiniStatsTopProduct {
  product_id: number;
  title: string;
  orders: number;
  amount: number;
}

export interface MiniStats {
  today: MiniStatsToday;
  range: MiniStatsRange;
  series: MiniStatsPoint[];
  top_products: MiniStatsTopProduct[];
}

/* ────────────────────────────── 优惠券 ────────────────────────────── */

/** AMOUNT = 立减固定金额；PERCENT = 打折（percentOff 是减免百分比，10 表示打 9 折） */
export type MiniCouponType = 'AMOUNT' | 'PERCENT';

export interface MiniCoupon {
  id: number;
  title: string;
  type: MiniCouponType;
  amountCents: number;
  /** 元（后端算好的），立减券的面额 */
  amount: number;
  /** 折扣券的减免百分比：10 = 减 10% = 打 9 折 */
  percentOff: number;
  minAmountCents: number;
  /** 使用门槛（元），0 = 无门槛 */
  minAmount: number;
  /** 发放总量，0 = 不限 */
  totalQty: number;
  claimedQty: number;
  /** 每人限领张数 */
  perUserLimit: number;
  /** 格式 YYYY-MM-DD HH:mm；空字符串 = 永久有效 */
  validFrom: string;
  validTo: string;
  enabled: boolean;
  sortOrder: number;
}

/** 新建 / 编辑提交 body：金额单位是**分**，有效期是 ISO 字符串（null = 永久） */
export interface MiniCouponPayload {
  title: string;
  type: MiniCouponType;
  amountCents: number;
  percentOff: number;
  minAmountCents: number;
  totalQty: number;
  perUserLimit: number;
  validFrom: string | null;
  validTo: string | null;
  enabled: boolean;
  sortOrder: number;
}

export type MiniUserCouponStatus = 'UNUSED' | 'USED' | 'EXPIRED';

/** 客户领到的一张券 */
export interface MiniUserCoupon {
  id: number;
  coupon_id: number;
  title: string;
  customer_nickname: string;
  status: MiniUserCouponStatus;
  /** 用券下的小程序订单 id；'' = 还没用 */
  order_id: number | '';
  claimed_at: string;
  /** 未使用时是空字符串 */
  used_at: string;
}

export interface MiniUserCouponQuery {
  couponId?: number;
  /** 不传 = 全部 */
  status?: MiniUserCouponStatus;
  page?: number;
}

/** 领取记录后端固定每页 20 条，回包里只有 page、没有 pageSize */
export interface MiniUserCouponPage {
  items: MiniUserCoupon[];
  total: number;
  page: number;
}

export const miniAdminApi = {
  overview: () => http.get<ApiResponse<MiniOverview>>('/mini-admin/overview'),

  /** 返回的是数组不是 { items }，别按分页结构解包 */
  listProducts: (params: MiniProductQuery = {}) =>
    http.get<ApiResponse<MiniProduct[]>>('/mini-admin/products', { params }),

  createProduct: (payload: MiniProductPayload) =>
    http.post<ApiResponse<MiniProduct>>('/mini-admin/products', payload),

  updateProduct: (id: number, payload: MiniProductPayload) =>
    http.put<ApiResponse<MiniProduct>>(`/mini-admin/products/${id}`, payload),

  /**
   * 上架：PUT 只带 enabled，后端只更新传了的字段。
   * 下架统一走 removeProduct（DELETE 是软下架），两个动作在页面上是两套语义。
   */
  setProductEnabled: (id: number, enabled: boolean) =>
    http.put<ApiResponse<MiniProduct>>(`/mini-admin/products/${id}`, { enabled }),

  /** 软下架（enabled=false），不是物理删除：老订单里还引用着商品 */
  removeProduct: (id: number) => http.delete<ApiResponse<{ ok: boolean }>>(`/mini-admin/products/${id}`),

  listOrders: (params: MiniOrderQuery = {}) =>
    http.get<ApiResponse<MiniOrderPage>>('/mini-admin/orders', { params }),

  updateOrderStatus: (id: number, status: MiniOrderStatus) =>
    http.put<ApiResponse<{ id: number; status: MiniOrderStatus; status_text: string }>>(
      `/mini-admin/orders/${id}/status`,
      { status },
    ),

  getConfig: () => http.get<ApiResponse<MiniHomeConfig>>('/mini-admin/config'),

  saveConfig: (payload: MiniHomeConfig) =>
    http.put<ApiResponse<MiniHomeConfig>>('/mini-admin/config', payload),

  /* ---------------- P2：退款 / 投诉 / 评价 ---------------- */

  /** 退款列表：后端只认 status（不传 = 全部）与 page，每页固定 20 条 */
  listRefunds: (params: MiniRefundQuery = {}) =>
    http.get<ApiResponse<MiniRefundPage>>('/mini-admin/refunds', { params }),

  /**
   * 同意 = 订单落「已取消」（钱要在微信商户平台人工退，接口不会自动打款）；
   * 驳回 = 订单回到「已完成」。两条路径都只对 PENDING 的单有效。
   */
  handleRefund: (id: number, action: MiniRefundAction, reply?: string) =>
    http.put<ApiResponse<{ id: number; status: MiniRefundStatus }>>(`/mini-admin/refunds/${id}`, {
      action,
      reply,
    }),

  listComplaints: (params: MiniComplaintQuery = {}) =>
    http.get<ApiResponse<MiniComplaintPage>>('/mini-admin/complaints', { params }),

  /** 处理后只允许「已处理 / 已关闭」 */
  handleComplaint: (id: number, status: MiniComplaintResolveStatus, reply?: string) =>
    http.put<ApiResponse<{ id: number; status: MiniComplaintStatus }>>(
      `/mini-admin/complaints/${id}`,
      { status, reply },
    ),

  /** 按商品查评价；productId 传 0 后端返回空列表（不是「全部」），页面先要求填 ID */
  listReviews: (productId: number) =>
    http.get<ApiResponse<MiniReviewList>>('/mini-admin/reviews', { params: { productId } }),

  /* ---------------- 经营数据看板 ---------------- */

  /** 今日 / 近 N 天 / 每日趋势 / 热销 Top 5；days 后端会 clamp 到 1-90 */
  stats: (days = 7) =>
    http.get<ApiResponse<MiniStats>>('/mini-admin/stats', { params: { days } }),

  /* ---------------- 优惠券 ---------------- */

  /** 券模板列表：后端返回数组（不分页），已按 sortOrder 排好 */
  listCoupons: () => http.get<ApiResponse<MiniCoupon[]>>('/mini-admin/coupons'),

  /** 新建：金额传分（页面按元输入 ×100），有效期传 ISO 或 null */
  createCoupon: (payload: MiniCouponPayload) =>
    http.post<ApiResponse<{ id: number }>>('/mini-admin/coupons', payload),

  updateCoupon: (id: number, payload: MiniCouponPayload) =>
    http.put<ApiResponse<{ id: number }>>(`/mini-admin/coupons/${id}`, payload),

  /** DELETE 是软停用（enabled=false），不物理删：客户已领的券还引用着模板 */
  removeCoupon: (id: number) =>
    http.delete<ApiResponse<{ ok: boolean }>>(`/mini-admin/coupons/${id}`),

  /** 领取记录：后端固定每页 20 条，只收 couponId / status / page */
  listUserCoupons: (params: MiniUserCouponQuery = {}) =>
    http.get<ApiResponse<MiniUserCouponPage>>('/mini-admin/user-coupons', { params }),
};
