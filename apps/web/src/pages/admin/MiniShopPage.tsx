// craftsman-ignore: TS001,TS002
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Divider,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  Upload,
  type UploadFile,
  type UploadProps,
} from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import PageHeader from '../../components/PageHeader';
import StatCard from '../../components/StatCard';
import { message } from '../../utils/feedback';
import { monitorApi } from '../../api/monitor';
import {
  miniAdminApi,
  type MiniBanner,
  type MiniCategoryKey,
  type MiniComplaint,
  type MiniComplaintPage,
  type MiniComplaintResolveStatus,
  type MiniComplaintStatus,
  type MiniCoupon,
  type MiniCouponPayload,
  type MiniCouponType,
  type MiniGameKey,
  type MiniHomeConfig,
  type MiniOrder,
  type MiniOrderPage,
  type MiniOrderStatus,
  type MiniOverview,
  type MiniProduct,
  type MiniProductPayload,
  type MiniRefund,
  type MiniRefundAction,
  type MiniRefundPage,
  type MiniRefundStatus,
  type MiniReview,
  type MiniStats,
  type MiniStatsTopProduct,
  type MiniUserCoupon,
  type MiniUserCouponPage,
  type MiniUserCouponStatus,
} from '../../api/miniAdmin';
import { BG, BORDER, BRAND, MODULE_TINTS, SEMANTIC, TEXT } from '../../styles/tokens';

const { Text } = Typography;
const { RangePicker } = DatePicker;

/**
 * 小程序商城（老板 / 店长后台）。
 *
 * 小店已经在小程序里跑起来了（浏览 → 下单 → 支付 → 查单），老板和店长以前只能进数据库改价目表，
 * 这一页把最常改的事收在一起：
 *   ① 价目表：商品 + 规格（价格、时长、上下架、排序）；
 *   ② 小程序订单：按状态筛、按**允许的迁移**改状态；
 *   ③ 首页配置：公告、客服微信、轮播 banner、热门搜索词；
 *   ④ P2：客户提的退款 / 投诉在这里处理，评价按商品查；
 *   ⑤ 优惠券：券模板的新建 / 编辑 / 停用，以及每张券的领取记录；
 *   ⑥ 数据看板：今日 / 近 N 天的单量与成交额、每日趋势、热销 Top 5。
 *
 * 接口全是 `/api/mini-admin/*`，员工登录态，服务端只放 OWNER / ADMIN。
 */

/* ────────────────────────────── 共用常量 / 小工具 ────────────────────────────── */

const GAME_OPTIONS: { value: MiniGameKey; label: string }[] = [
  { value: 'delta_mobile', label: '三角洲手游' },
  { value: 'delta_pc', label: '三角洲端游' },
];

const CATEGORY_OPTIONS: { value: MiniCategoryKey; label: string }[] = [
  { value: 'huhang', label: '护航' },
  { value: 'peilian', label: '陪练' },
  { value: 'daixin', label: '带新' },
  { value: 'zudui', label: '组队' },
  { value: 'jiaoxue', label: '教学' },
];

const titleOf = <T extends string>(options: { value: T; label: string }[], key: T): string =>
  options.find((item) => item.value === key)?.label || '';

/** 分 → 元（编辑框里显示的数字） */
const centsToYuan = (cents?: number): number => Math.round(Number(cents) || 0) / 100;
/** 元 → 分。必须 Math.round：0.1 + 0.2 那种浮点误差直接进库就会少一分钱 */
const yuanToCents = (yuan?: number | null): number => Math.round((Number(yuan) || 0) * 100);
/** 列表金额统一两位小数，和顾客在小程序里看到的写法一致 */
const money = (yuan?: number): string => `¥${Number(yuan || 0).toFixed(2)}`;

/**
 * 从接口错误里取后端文案：后端抛的 BadRequest 都是人话（「这条退款已经处理过了」这种），
 * 比前端统一兜底一句「操作失败」有用得多。校验失败的 message 是数组，拼起来也别丢。
 */
const apiErrorText = (error: unknown, fallback: string): string => {
  const payload = (error as { response?: { data?: { message?: unknown } } })?.response?.data;
  const text = payload?.message;
  if (typeof text === 'string' && text.trim()) return text;
  if (Array.isArray(text) && text.length > 0) return text.map(String).join('；');
  return fallback;
};

/** antd 表单校验失败抛的是 { errorFields }：这不是接口错误，输入框下面已经有红字了，别再弹一条 */
const isFieldError = (error: unknown): boolean =>
  !!error && typeof error === 'object' && 'errorFields' in error;

/**
 * 封面色号 1-6 → 渐变色块。
 * 色值全部从 design token 取（scripts/_check_ui_tokens.mjs 不允许页面再手写十六进制）；
 * 色号本身是数据（存库的是 1-6），小程序按同一套色号取渐变。
 */
const COVER_GRADIENTS: readonly string[] = [
  `linear-gradient(135deg, ${BRAND.primary}, ${BRAND.primaryBlue})`,
  `linear-gradient(135deg, ${MODULE_TINTS.dispatch}, ${MODULE_TINTS.orders})`,
  `linear-gradient(135deg, ${MODULE_TINTS.customers}, ${MODULE_TINTS.shop})`,
  `linear-gradient(135deg, ${MODULE_TINTS.employees}, ${SEMANTIC.orangeDeeper})`,
  `linear-gradient(135deg, ${MODULE_TINTS.finance}, ${SEMANTIC.teal})`,
  `linear-gradient(135deg, ${SEMANTIC.danger}, ${SEMANTIC.direct})`,
];

const coverGradient = (color: number): string =>
  COVER_GRADIENTS[Math.min(6, Math.max(1, Number(color) || 1)) - 1];

const CoverSwatch: React.FC<{ color: number; size?: number }> = ({ color, size = 38 }) => (
  <div
    title={`封面色号 ${color}`}
    style={{
      width: size,
      height: size,
      borderRadius: 10,
      background: coverGradient(color),
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      color: TEXT.inverse,
      fontSize: 12,
      fontWeight: 700,
      flex: '0 0 auto',
      boxShadow: '0 2px 6px rgba(15,23,42,0.12)',
    }}
  >
    {color}
  </div>
);

/** 色号下拉：左边一个真实渐变块，选的时候不用猜「3 号是什么颜色」 */
const COVER_OPTIONS = [1, 2, 3, 4, 5, 6].map((color) => ({
  value: color,
  label: (
    <Space size={6}>
      <span
        style={{
          display: 'inline-block',
          width: 14,
          height: 14,
          borderRadius: 4,
          background: coverGradient(color),
        }}
      />
      色号 {color}
    </Space>
  ),
}));

const ORDER_STATUS_OPTIONS = [
  { value: 'ALL', label: '全部状态' },
  { value: 'PENDING_PAY', label: '待支付' },
  { value: 'PAID', label: '待接单' },
  { value: 'DISPATCHED', label: '已接单' },
  { value: 'IN_SERVICE', label: '服务中' },
  { value: 'DONE', label: '已完成' },
  { value: 'CANCELLED', label: '已取消' },
  { value: 'REFUNDING', label: '退款中' },
];

const ORDER_STATUS_TEXT: Record<string, string> = {
  PENDING_PAY: '待支付',
  PAID: '待接单',
  DISPATCHED: '已接单',
  IN_SERVICE: '服务中',
  DONE: '已完成',
  CANCELLED: '已取消',
  REFUNDING: '退款中',
};

const ORDER_STATUS_COLOR: Record<string, string> = {
  PENDING_PAY: 'orange',
  PAID: 'blue',
  DISPATCHED: 'geekblue',
  IN_SERVICE: 'processing',
  DONE: 'success',
  CANCELLED: 'default',
  REFUNDING: 'warning',
};

/**
 * 后台允许的状态迁移 —— 和后端 `ADMIN_STATUS_FLOW` 保持一致。
 *
 * 前端也留一份不是「重复代码」，而是**先拦住明显不对的操作**（后端仍然会校验，别指望前端）。
 * 注意「已付款后点取消」后端会转成「退款中」，页面提示要用接口返回的 status_text，
 * 不能拿用户选的那个值直接拼文案。
 */
const ORDER_STATUS_FLOW: Record<MiniOrderStatus, MiniOrderStatus[]> = {
  PENDING_PAY: ['CANCELLED'],
  PAID: ['DISPATCHED', 'CANCELLED', 'REFUNDING'],
  DISPATCHED: ['IN_SERVICE', 'CANCELLED', 'REFUNDING'],
  IN_SERVICE: ['DONE', 'REFUNDING'],
  DONE: ['REFUNDING'],
  CANCELLED: [],
  REFUNDING: ['CANCELLED', 'DONE'],
};

/** 单价必须大于 0：后端会 clamp 成 0，但 0 元商品在小程序里等于白送，编辑时就得拦 */
const positiveYuanRule = {
  validator: async (_: unknown, value: number) => {
    if (!(Number(value) > 0)) throw new Error('单价必须大于 0');
  },
};

/* ────────────────────────────── 商品图片上传 ────────────────────────────── */

/**
 * 商品封面 / 详情图都走员工端现成的截图上传接口（POST /api/upload/screenshot，封装见 api/monitor.ts），
 * 返回 `/uploads/screenshots/xxx.jpg` 这种站内路径。后端把商品图当普通字符串存，
 * 没必要为了商品图另开一个上传入口。
 */
const MAX_PRODUCT_IMAGES = 6;

/** 上传接口回包里的 url（`ApiResponse<{ url }>` 的 data 再往里一层） */
interface UploadedImage {
  url?: string;
}

/** antd onChange 的载荷形状（antd 根出口没导出 UploadChangeParam，只用到这两个字段） */
interface ImageUploadChange {
  file: UploadFile<UploadedImage>;
  fileList: UploadFile<UploadedImage>[];
}

const uploadProductImage: NonNullable<UploadProps['customRequest']> = async (options) => {
  const raw = options.file;
  // rc-upload 的类型是 Blob | string | RcFile，实际从 <input type="file"> 出来的一定是 File
  if (typeof raw === 'string' || !(raw instanceof File)) {
    message.error('没有拿到要上传的图片文件');
    options.onError?.(new Error('没有拿到要上传的图片文件'));
    return;
  }
  try {
    const response = await monitorApi.uploadTransferScreenshot(raw);
    const body = response.data as { data?: { url?: string } } | undefined;
    const url = body?.data?.url;
    if (!url) throw new Error('上传接口没有返回图片地址');
    options.onSuccess?.({ url });
  } catch (error) {
    message.error(apiErrorText(error, '图片上传失败'));
    options.onError?.(error instanceof Error ? error : new Error('图片上传失败'));
  }
};

/** 库里已有的 URL → antd 的 fileList 项（打开抽屉回填用） */
const toUploadFile = (url: string, index: number): UploadFile<UploadedImage> => ({
  uid: `saved-${index}-${url}`,
  name: url.split('/').pop() || `图片 ${index + 1}`,
  status: 'done',
  url,
});

/** 从 fileList 里取「已经传成功」的地址，顺序就是小程序里轮播的顺序 */
const uploadedUrls = (list: UploadFile<UploadedImage>[]): string[] =>
  list
    .filter((file) => file.status === 'done')
    .map((file) => file.response?.url || file.url || '')
    .filter((url) => !!url);

/**
 * 封面（1 张）/ 详情图（最多 6 张）共用一套上传控件。
 *
 * 值直接交给 Form.Item 管：封面是 URL 字符串、详情图是 URL 数组 ——
 * 打开抽屉时由 form 回填，保存时 formToPayload 直接取，不用再额外同步一份 state。
 */
const ProductImageUpload: React.FC<{
  multiple?: boolean;
  value?: string | string[];
  onChange?: (value: string | string[]) => void;
  onPreview?: (url: string) => void;
  onUploadingChange?: (uploading: boolean) => void;
}> = ({ multiple = false, value, onChange, onPreview, onUploadingChange }) => {
  const maxCount = multiple ? MAX_PRODUCT_IMAGES : 1;
  const [fileList, setFileList] = useState<UploadFile<UploadedImage>[]>([]);

  // 表单值变了（打开抽屉回填 / 上传成功写回表单）就重画列表。
  // 上传中不覆盖：否则正在转圈的那一张会被表单里的旧值抹掉。
  useEffect(() => {
    setFileList((prev) => {
      if (prev.some((file) => file.status === 'uploading')) return prev;
      const urls = Array.isArray(value) ? value : value ? [value] : [];
      return urls.map((url, index) => toUploadFile(url, index));
    });
  }, [value]);

  const uploading = fileList.some((file) => file.status === 'uploading');
  useEffect(() => {
    onUploadingChange?.(uploading);
  }, [uploading, onUploadingChange]);

  const handleChange = ({ file, fileList: next }: ImageUploadChange) => {
    if (file.status === 'error') {
      // 传失败的那张从列表里摘掉（错误提示已经在 customRequest 里弹过），别让它一直挂在预览区
      const kept = next.filter((item) => item.status !== 'error');
      if (kept.length > 0) {
        setFileList(kept);
        return;
      }
      // 整批都失败了（比如换封面时新图没传上去）：列表回退到表单里现有的图，别让旧图凭空消失
      const urls = Array.isArray(value) ? value : value ? [value] : [];
      setFileList(urls.map((url, index) => toUploadFile(url, index)));
      return;
    }
    setFileList(next);
    if (file.status === 'done' || file.status === 'removed') {
      const urls = uploadedUrls(next);
      onChange?.(multiple ? urls : urls[0] || '');
    }
  };

  const beforeUpload: UploadProps['beforeUpload'] = (file, batch) => {
    if (!multiple) return true;
    // antd 的 maxCount 会静默截断，这里明确告诉用户「超了」，别让人以为传上去了
    const used = fileList.filter((item) => item.status !== 'error').length;
    if (used + batch.indexOf(file) + 1 > maxCount) {
      message.warning(`详情图最多 ${maxCount} 张，多出来的没有添加`);
      return Upload.LIST_IGNORE;
    }
    return true;
  };

  return (
    <Upload<UploadedImage>
      listType="picture-card"
      accept="image/*"
      maxCount={maxCount}
      multiple={multiple}
      fileList={fileList}
      customRequest={uploadProductImage}
      beforeUpload={beforeUpload}
      onChange={handleChange}
      onPreview={(file: UploadFile<UploadedImage>) => {
        const url = file.response?.url || file.url;
        if (url) onPreview?.(url);
      }}
    >
      {multiple && fileList.length >= maxCount ? null : (
        <div>
          <PlusOutlined />
          <div style={{ marginTop: 4, fontSize: 12 }}>{multiple ? '上传详情图' : '上传封面'}</div>
        </div>
      )}
    </Upload>
  );
};

/* ────────────────────────────── 价目表 ────────────────────────────── */

interface SkuFormValues {
  /** 有 id = 改老规格；没有 = 新建（后端按整体替换处理） */
  id?: number;
  name: string;
  durationMin: number;
  priceYuan: number;
  originalPriceYuan: number;
  desc?: string;
  enabled: boolean;
}

interface ProductFormValues {
  gameKey: MiniGameKey;
  categoryKey: MiniCategoryKey;
  title: string;
  describe?: string;
  priceYuan: number;
  originalPriceYuan: number;
  tag?: string;
  coverColor: number;
  /** 封面图 URL，空串 = 不用封面图 */
  coverUrl: string;
  /** 详情轮播图 URL 数组，提交时原样带上（空数组也传） */
  images: string[];
  contents?: string;
  enabled: boolean;
  sortOrder: number;
  skus: SkuFormValues[];
}

const emptySku = (): SkuFormValues => ({
  name: '',
  durationMin: 60,
  priceYuan: 0,
  originalPriceYuan: 0,
  desc: '',
  enabled: true,
});

const emptyProductForm = (): ProductFormValues => ({
  gameKey: 'delta_mobile',
  categoryKey: 'huhang',
  title: '',
  describe: '',
  priceYuan: 0,
  originalPriceYuan: 0,
  tag: '',
  coverColor: 1,
  coverUrl: '',
  images: [],
  contents: '',
  enabled: true,
  sortOrder: 0,
  skus: [emptySku()],
});

/** 商品 → 编辑表单（分转元，方便直接改） */
const productToForm = (product: MiniProduct): ProductFormValues => ({
  gameKey: product.gameKey,
  categoryKey: product.categoryKey,
  title: product.title,
  describe: product.describe || '',
  priceYuan: centsToYuan(product.priceCents),
  originalPriceYuan: centsToYuan(product.originalPriceCents),
  tag: product.tag || '',
  coverColor: product.coverColor,
  coverUrl: product.coverUrl || '',
  images: product.images || [],
  contents: product.contents || '',
  enabled: product.enabled,
  sortOrder: product.sortOrder,
  skus: (product.skus || []).map((sku) => ({
    id: sku.id,
    name: sku.name,
    durationMin: sku.durationMin,
    priceYuan: centsToYuan(sku.priceCents),
    originalPriceYuan: centsToYuan(sku.originalPriceCents),
    desc: sku.desc || '',
    enabled: sku.enabled,
  })),
});

/** 表单（元）→ 提交 body（分）。gameTitle / categoryTitle 由 key 反查，避免两处各写一份中文 */
const formToPayload = (values: ProductFormValues): MiniProductPayload => ({
  gameKey: values.gameKey,
  gameTitle: titleOf(GAME_OPTIONS, values.gameKey),
  categoryKey: values.categoryKey,
  categoryTitle: titleOf(CATEGORY_OPTIONS, values.categoryKey),
  title: (values.title || '').trim(),
  describe: values.describe || '',
  priceCents: yuanToCents(values.priceYuan),
  originalPriceCents: yuanToCents(values.originalPriceYuan),
  tag: values.tag || '',
  coverColor: Number(values.coverColor) || 1,
  // 空封面 / 空数组也照传：后端按整体替换处理，漏传会留下上一次的图
  coverUrl: values.coverUrl || '',
  images: (values.images || []).filter((url) => !!url).slice(0, MAX_PRODUCT_IMAGES),
  contents: values.contents || '',
  enabled: values.enabled !== false,
  sortOrder: Number(values.sortOrder) || 0,
  skus: (values.skus || []).map((sku, index) => ({
    ...(sku.id ? { id: sku.id } : {}),
    name: (sku.name || '').trim(),
    durationMin: Math.max(1, Number(sku.durationMin) || 60),
    priceCents: yuanToCents(sku.priceYuan),
    originalPriceCents: yuanToCents(sku.originalPriceYuan),
    desc: sku.desc || '',
    // 页面上没有单独的规格排序输入：按行的先后顺序排，拖到前面就是更靠前
    sortOrder: (index + 1) * 10,
    enabled: sku.enabled !== false,
  })),
});

const ProductPanel: React.FC = () => {
  const [rows, setRows] = useState<MiniProduct[]>([]);
  const [overview, setOverview] = useState<MiniOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [enabledFilter, setEnabledFilter] = useState<'all' | 'true' | 'false'>('all');

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<MiniProduct | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<ProductFormValues>();
  // 图片预览（封面 / 详情图点眼睛都放大到弹窗里看）
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  // 上传中不让保存：图还没传完就提交，商品会存一条没图的记录
  const [coverUploading, setCoverUploading] = useState(false);
  const [imagesUploading, setImagesUploading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [productRes, overviewRes] = await Promise.all([
        miniAdminApi.listProducts({
          keyword: keyword || undefined,
          enabled: enabledFilter === 'all' ? undefined : enabledFilter,
        }),
        miniAdminApi.overview(),
      ]);
      setRows(productRes.data.data || []);
      setOverview(overviewRes.data.data || null);
    } catch {
      message.error('加载价目表失败');
    } finally {
      setLoading(false);
    }
  }, [keyword, enabledFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  // 打开抽屉时回填：新建给默认值，编辑把分换成元。
  // 放在 effect 里而不是点击时 setFieldsValue —— 抽屉第一次打开时 Form 还没挂载，这时候 set 会丢。
  useEffect(() => {
    if (!open) return;
    form.resetFields();
    form.setFieldsValue(editing ? productToForm(editing) : emptyProductForm());
  }, [open, editing, form]);

  const search = (value: string) => {
    const next = value.trim();
    if (next === keyword) {
      // 关键词没变时 useEffect 不会重跑，手动刷一次
      void load();
      return;
    }
    setKeyword(next);
  };

  const openCreate = () => {
    setEditing(null);
    setOpen(true);
  };

  const openEdit = (product: MiniProduct) => {
    setEditing(product);
    setOpen(true);
  };

  const save = async () => {
    if (coverUploading || imagesUploading) {
      message.warning('图片还在上传，传完再保存');
      return;
    }
    try {
      const values = await form.validateFields();
      // 双保险：Form.List 的校验在「刚删完最后一行马上点保存」时可能还没跑完
      if (!values.skus || values.skus.length === 0) {
        message.warning('至少保留一条规格');
        return;
      }
      setSaving(true);
      const payload = formToPayload(values);
      if (editing) {
        await miniAdminApi.updateProduct(editing.id, payload);
        message.success('商品已保存');
      } else {
        await miniAdminApi.createProduct(payload);
        message.success('商品已创建');
      }
      setOpen(false);
      setEditing(null);
      await load();
    } catch (error: any) {
      // 字段校验失败时 antd 已经把红字标在输入框下面了，不要再弹一条「保存失败」
      if (error?.errorFields) return;
      message.error(error?.response?.data?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (product: MiniProduct, enabled: boolean) => {
    try {
      if (enabled) {
        await miniAdminApi.setProductEnabled(product.id, true);
        message.success('已上架');
      } else {
        // 下架走 DELETE = 软下架，不物理删（老订单里还引用着这个商品）
        await miniAdminApi.removeProduct(product.id);
        message.success('已下架');
      }
      await load();
    } catch (error: any) {
      message.error(error?.response?.data?.message || (enabled ? '上架失败' : '下架失败'));
    }
  };

  const columns = [
    {
      title: '封面',
      dataIndex: 'coverUrl',
      width: 72,
      render: (coverUrl: string, row: MiniProduct) =>
        coverUrl ? (
          // 有封面图就显示真图，没有才退回「色号渐变」占位（和小程序里的取值顺序一致）
          <img
            src={coverUrl}
            alt={`${row.title || '商品'}封面`}
            style={{ width: 40, height: 40, borderRadius: 10, objectFit: 'cover', display: 'block' }}
          />
        ) : (
          <CoverSwatch color={row.coverColor} size={40} />
        ),
    },
    {
      title: '标题',
      dataIndex: 'title',
      width: 240,
      render: (title: string, row: MiniProduct) => (
        <div style={{ minWidth: 0 }}>
          <Space size={6} wrap>
            <Text strong>{title}</Text>
            {row.tag ? <Tag color="magenta">{row.tag}</Tag> : null}
          </Space>
          {row.describe ? (
            <Text type="secondary" style={{ display: 'block', fontSize: 12 }} ellipsis>
              {row.describe}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      title: '游戏 / 分类',
      key: 'gameCategory',
      width: 170,
      render: (_: unknown, row: MiniProduct) => (
        <Space size={4} wrap>
          <Tag>{row.gameTitle}</Tag>
          <Tag color="purple">{row.categoryTitle}</Tag>
        </Space>
      ),
    },
    {
      title: '价格',
      key: 'price',
      width: 140,
      render: (_: unknown, row: MiniProduct) => (
        <div>
          <Text strong style={{ color: SEMANTIC.danger, fontSize: 15 }}>
            {money(row.price)}
          </Text>
          {row.originalPrice > row.price ? (
            <Text delete type="secondary" style={{ display: 'block', fontSize: 12 }}>
              {money(row.originalPrice)}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      title: '规格',
      dataIndex: 'skus',
      width: 80,
      render: (skus: MiniProduct['skus']) => `${(skus || []).length} 条`,
    },
    { title: '销量', dataIndex: 'saleCount', width: 80 },
    {
      title: '状态',
      dataIndex: 'enabled',
      width: 90,
      render: (enabled: boolean) =>
        enabled ? <Tag color="success">在售</Tag> : <Tag>已下架</Tag>,
    },
    { title: '排序', dataIndex: 'sortOrder', width: 70 },
    {
      title: '操作',
      key: 'actions',
      width: 170,
      render: (_: unknown, row: MiniProduct) => (
        <Space size={4}>
          <Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEdit(row)}>
            编辑
          </Button>
          {row.enabled ? (
            <Popconfirm
              title="下架后小程序里就买不到了，确认下架？"
              okText="下架"
              cancelText="取消"
              onConfirm={() => toggleEnabled(row, false)}
            >
              <Button size="small" danger type="text">
                下架
              </Button>
            </Popconfirm>
          ) : (
            <Button size="small" type="text" onClick={() => toggleEnabled(row, true)}>
              上架
            </Button>
          )}
        </Space>
      ),
    },
  ];

  return (
    <>
      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}>
          <StatCard size="sm" label="商品数" value={overview?.products ?? '—'} sub="含已下架" />
        </Col>
        <Col xs={12} md={6}>
          <StatCard
            size="sm"
            label="在售"
            value={overview?.enabledProducts ?? '—'}
            tint={SEMANTIC.successBright}
            sub="小程序里看得到的"
          />
        </Col>
        <Col xs={12} md={6}>
          <StatCard
            size="sm"
            label="待支付"
            value={overview?.pendingOrders ?? '—'}
            tint={SEMANTIC.warning}
            sub="小程序订单"
          />
        </Col>
        <Col xs={12} md={6}>
          <StatCard
            size="sm"
            label="今日单量"
            value={overview?.todayOrders ?? '—'}
            tint={SEMANTIC.infoBright}
            sub="今天新下的单"
          />
        </Col>
      </Row>

      <Card
        size="small"
        title="价目表"
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新建商品
          </Button>
        }
      >
        <Space wrap style={{ marginBottom: 12 }}>
          <Input.Search
            allowClear
            placeholder="搜商品标题 / 描述"
            value={keywordInput}
            onChange={(event) => setKeywordInput(event.target.value)}
            onSearch={search}
            style={{ width: 240 }}
          />
          <Select
            value={enabledFilter}
            onChange={(value) => setEnabledFilter(value)}
            style={{ width: 130 }}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'true', label: '在售' },
              { value: 'false', label: '已下架' },
            ]}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
        </Space>

        <Table
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={rows}
          columns={columns}
          scroll={{ x: 'max-content' }}
          pagination={{
            pageSize: 20,
            showTotal: (total) => `共 ${total} 个商品`,
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="还没有商品，点右上角「新建商品」"
              />
            ),
          }}
        />
      </Card>

      <Drawer
        width={800}
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? `编辑商品 · ${editing.title}` : '新建商品'}
        footer={
          <div style={{ textAlign: 'right' }}>
            <Space>
              <Button onClick={() => setOpen(false)}>取消</Button>
              <Button type="primary" loading={saving} onClick={save}>
                保存
              </Button>
            </Space>
          </div>
        }
      >
        <Form form={form} layout="vertical" requiredMark="optional">
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item
                name="gameKey"
                label="游戏"
                rules={[{ required: true, message: '请选择游戏' }]}
              >
                <Select options={GAME_OPTIONS} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="categoryKey"
                label="分类"
                rules={[{ required: true, message: '请选择分类' }]}
              >
                <Select options={CATEGORY_OPTIONS} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="coverColor" label="封面色号（1-6）">
                <Select options={COVER_OPTIONS} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="title"
            label="标题"
            rules={[{ required: true, message: '请填写商品标题' }]}
          >
            <Input maxLength={40} showCount placeholder="如：烽火地带 · 护航一小时" />
          </Form.Item>
          <Form.Item name="describe" label="一句话卖点">
            <Input maxLength={60} placeholder="列表里标题下面那一行小字" />
          </Form.Item>

          <Row gutter={12}>
            <Col span={6}>
              <Form.Item
                name="priceYuan"
                label="现价（元）"
                rules={[{ required: true, message: '请填写现价' }, positiveYuanRule]}
              >
                <InputNumber min={0} precision={2} prefix="¥" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="originalPriceYuan" label="原价（元，选填）">
                <InputNumber min={0} precision={2} prefix="¥" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="tag" label="角标（选填）">
                <Input maxLength={10} placeholder="如：热卖 / 新客立减" />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="sortOrder" label="排序（越小越靠前）">
                <InputNumber min={0} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={12}>
            <Col span={16}>
              <Form.Item name="contents" label="商品详情 / 服务内容">
                <Input.TextArea
                  rows={3}
                  maxLength={500}
                  showCount
                  placeholder="分点写，每行一条，小程序详情页按行展示"
                />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="enabled" label="上架状态" valuePropName="checked">
                <Switch checkedChildren="在售" unCheckedChildren="已下架" />
              </Form.Item>
              <Text type="secondary" style={{ fontSize: 12 }}>
                下架后小程序里看不到这个商品，但老订单不受影响；想删掉请直接下架，不要删库。
              </Text>
            </Col>
          </Row>

          <Divider orientation="left" plain>
            商品图片（选填，不传封面就用上面的「封面色号」渐变占位）
          </Divider>

          <Row gutter={12}>
            <Col span={7}>
              <Form.Item name="coverUrl" label="封面图（1 张）">
                <ProductImageUpload onPreview={setPreviewUrl} onUploadingChange={setCoverUploading} />
              </Form.Item>
            </Col>
            <Col span={17}>
              <Form.Item
                name="images"
                label={`详情轮播图（最多 ${MAX_PRODUCT_IMAGES} 张，小程序详情页按顺序展示）`}
              >
                <ProductImageUpload
                  multiple
                  onPreview={setPreviewUrl}
                  onUploadingChange={setImagesUploading}
                />
              </Form.Item>
            </Col>
          </Row>

          <Divider orientation="left" plain>
            规格（顾客下单时选的就是这里的一行，至少 1 条）
          </Divider>

          <Form.List
            name="skus"
            rules={[
              {
                validator: async (_: unknown, value: SkuFormValues[]) => {
                  if (!value || value.length === 0) throw new Error('至少保留一条规格');
                },
              },
            ]}
          >
            {(fields, { add, remove }, { errors }) => (
              <>
                {fields.map((field, index) => (
                  <div
                    key={field.key}
                    style={{
                      border: `1px solid ${BORDER.base}`,
                      borderRadius: 10,
                      padding: 12,
                      marginBottom: 10,
                      background: BG.containerSoft,
                    }}
                  >
                    {/* id 必须挂一个隐藏字段：不注册的话 validateFields() 只会回注册过的字段，老规格会被当成「新建」 */}
                    <Form.Item name={[field.name, 'id']} hidden>
                      <Input />
                    </Form.Item>
                    <Row gutter={8}>
                      <Col span={8}>
                        <Form.Item
                          name={[field.name, 'name']}
                          label={index === 0 ? '规格名称' : undefined}
                          rules={[{ required: true, message: '请填写规格名称' }]}
                        >
                          <Input placeholder="如：护航 1 小时" maxLength={30} />
                        </Form.Item>
                      </Col>
                      <Col span={5}>
                        <Form.Item
                          name={[field.name, 'durationMin']}
                          label={index === 0 ? '时长（分钟）' : undefined}
                          rules={[{ required: true, message: '请填写时长' }]}
                        >
                          <InputNumber min={1} precision={0} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                      <Col span={5}>
                        <Form.Item
                          name={[field.name, 'priceYuan']}
                          label={index === 0 ? '价格（元）' : undefined}
                          rules={[{ required: true, message: '请填写价格' }, positiveYuanRule]}
                        >
                          <InputNumber min={0} precision={2} prefix="¥" style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                      <Col span={4}>
                        <Form.Item
                          name={[field.name, 'originalPriceYuan']}
                          label={index === 0 ? '原价（元）' : undefined}
                        >
                          <InputNumber min={0} precision={2} prefix="¥" style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                      <Col span={2}>
                        <Form.Item
                          name={[field.name, 'enabled']}
                          label={index === 0 ? '启用' : undefined}
                          valuePropName="checked"
                        >
                          <Switch size="small" />
                        </Form.Item>
                      </Col>
                    </Row>
                    <Row gutter={8} align="bottom">
                      <Col span={20}>
                        <Form.Item name={[field.name, 'desc']} label="规格说明（选填）" style={{ marginBottom: 0 }}>
                          <Input placeholder="如：包赢 / 双排 / 起送价" maxLength={40} />
                        </Form.Item>
                      </Col>
                      <Col span={4} style={{ textAlign: 'right' }}>
                        <Button
                          danger
                          type="text"
                          icon={<DeleteOutlined />}
                          // 只剩一条时不让删：后端要求至少一条规格，前端先挡住
                          disabled={fields.length <= 1}
                          onClick={() => remove(field.name)}
                        >
                          删除
                        </Button>
                      </Col>
                    </Row>
                  </div>
                ))}
                <Button
                  type="dashed"
                  block
                  icon={<PlusOutlined />}
                  onClick={() => add(emptySku())}
                >
                  添加规格
                </Button>
                <Form.ErrorList errors={errors} />
              </>
            )}
          </Form.List>
        </Form>
      </Drawer>

      <Modal
        open={!!previewUrl}
        footer={null}
        width={640}
        title="图片预览"
        onCancel={() => setPreviewUrl(null)}
      >
        {previewUrl ? (
          <img src={previewUrl} alt="商品图片预览" style={{ width: '100%', borderRadius: 10 }} />
        ) : null}
      </Modal>
    </>
  );
};

/* ────────────────────────────── 小程序订单 ────────────────────────────── */

const OrderPanel: React.FC = () => {
  const [rows, setRows] = useState<MiniOrder[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [status, setStatus] = useState('ALL');
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await miniAdminApi.listOrders({
        status: status === 'ALL' ? undefined : status,
        keyword: keyword || undefined,
        page,
        pageSize,
      });
      const result: MiniOrderPage = data.data || { items: [], total: 0, page, pageSize };
      setRows(result.items || []);
      setTotal(result.total || 0);
    } catch {
      message.error('加载小程序订单失败');
    } finally {
      setLoading(false);
    }
  }, [status, keyword, page, pageSize]);

  useEffect(() => {
    void load();
  }, [load]);

  const search = (value: string) => {
    const next = value.trim();
    if (next === keyword) {
      // 关键词没变时 useEffect 不会重跑：本来就停在第 1 页就手动刷一次，
      // 不在第 1 页则只改页码，交给 load 的 effect 触发（避免同一个请求发两遍）
      if (page === 1) void load();
      else setPage(1);
      return;
    }
    setKeyword(next);
    setPage(1);
  };

  const changeStatus = async (order: MiniOrder, next: MiniOrderStatus) => {
    try {
      const { data } = await miniAdminApi.updateOrderStatus(order.id, next);
      // 用接口返回的 status_text：例如「已付款的单点取消」后端会改成退款中，不能按用户选的文案提示
      const text = data.data?.status_text || ORDER_STATUS_TEXT[next] || next;
      message.success(`订单 ${order.no} 已改为「${text}」`);
      await load();
    } catch (error: any) {
      message.error(error?.response?.data?.message || '改状态失败');
    }
  };

  const columns = [
    {
      title: '单号',
      dataIndex: 'no',
      width: 170,
      render: (no: string) => <Text copyable={{ text: no }}>{no}</Text>,
    },
    {
      // 内部派单系统单号（UUID）：有值 = 已经进派单池，空 = 还没进。
      // 列宽紧凑一点 + 允许换行，别把后面的「操作」列挤出去（表格本身有 scroll x）
      title: '内部单号',
      dataIndex: 'internal_order_id',
      width: 150,
      render: (internalId: string) =>
        internalId ? (
          <Tooltip title="已进入派单池">
            <Text
              copyable={{ text: internalId }}
              style={{ display: 'block', fontSize: 12, wordBreak: 'break-all' }}
            >
              {internalId}
            </Text>
          </Tooltip>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            未进池
          </Text>
        ),
    },
    {
      title: '商品',
      dataIndex: 'product_title',
      width: 220,
      render: (title: string, row: MiniOrder) => (
        <div>
          <Text strong>{title}</Text>
          {row.remark ? (
            <Text type="secondary" style={{ display: 'block', fontSize: 12 }} ellipsis>
              备注：{row.remark}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      title: '规格 × 数量',
      key: 'sku',
      width: 140,
      render: (_: unknown, row: MiniOrder) => `${row.sku_name || '—'} × ${row.count || 1}`,
    },
    {
      title: '金额',
      dataIndex: 'total',
      width: 100,
      render: (value: number) => (
        <Text strong style={{ color: SEMANTIC.danger }}>
          {money(value)}
        </Text>
      ),
    },
    {
      title: '客户',
      key: 'customer',
      width: 150,
      render: (_: unknown, row: MiniOrder) => (
        <div>
          <div>{row.customer_nickname || '—'}</div>
          {row.customer_phone ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {row.customer_phone}
            </Text>
          ) : null}
        </div>
      ),
    },
    { title: '下单时间', dataIndex: 'created_at', width: 150 },
    {
      title: '状态',
      key: 'status',
      width: 90,
      render: (_: unknown, row: MiniOrder) => (
        <Tag color={ORDER_STATUS_COLOR[row.status] || 'default'}>
          {row.status_text || ORDER_STATUS_TEXT[row.status] || row.status}
        </Tag>
      ),
    },
    {
      title: '改状态',
      key: 'actions',
      width: 130,
      render: (_: unknown, row: MiniOrder) => {
        const allow = ORDER_STATUS_FLOW[row.status] || [];
        if (allow.length === 0) return <Text type="secondary">无</Text>;
        return (
          <Select
            key={row.status}
            size="small"
            placeholder="改状态"
            style={{ width: 110 }}
            onChange={(next) => void changeStatus(row, next as MiniOrderStatus)}
            options={allow.map((next) => ({
              value: next,
              label: ORDER_STATUS_TEXT[next] || next,
            }))}
          />
        );
      },
    },
  ];

  return (
    <Card size="small" title="小程序订单">
      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          value={status}
          style={{ width: 140 }}
          onChange={(value) => {
            setStatus(value);
            setPage(1);
          }}
          options={ORDER_STATUS_OPTIONS}
        />
        <Input.Search
          allowClear
          placeholder="单号 / 商品 / 客户昵称"
          value={keywordInput}
          onChange={(event) => setKeywordInput(event.target.value)}
          onSearch={search}
          style={{ width: 260 }}
        />
        <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
          刷新
        </Button>
        <Text type="secondary" style={{ fontSize: 12 }}>
          只能按规则改状态：待支付 → 取消；已付款 → 接单 / 取消（自动转退款中）/ 退款中；
          服务中 → 完成；已完成 → 退款中。
        </Text>
      </Space>

      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        columns={columns}
        scroll={{ x: 'max-content' }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          showTotal: (count) => `共 ${count} 单`,
          onChange: (nextPage, nextSize) => {
            if (nextSize !== pageSize) {
              setPageSize(nextSize);
              setPage(1);
              return;
            }
            setPage(nextPage);
          },
        }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="没有符合条件的小程序订单"
            />
          ),
        }}
      />
    </Card>
  );
};

/* ────────────────────────────── 首页配置 ────────────────────────────── */

const EMPTY_CONFIG: MiniHomeConfig = {
  notice: '',
  banners: [],
  kefu_wechat: '',
  search_hot: [],
};

const MAX_SEARCH_HOT = 10;

const HomeConfigPanel: React.FC = () => {
  const [config, setConfig] = useState<MiniHomeConfig>(EMPTY_CONFIG);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hotInput, setHotInput] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await miniAdminApi.getConfig();
      const next = data.data || EMPTY_CONFIG;
      setConfig({
        notice: next.notice || '',
        banners: Array.isArray(next.banners) ? next.banners : [],
        kefu_wechat: next.kefu_wechat || '',
        search_hot: Array.isArray(next.search_hot) ? next.search_hot : [],
      });
    } catch {
      message.error('加载首页配置失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patch = (next: Partial<MiniHomeConfig>) => {
    setConfig((prev) => ({ ...prev, ...next }));
  };

  const updateBanner = (index: number, next: Partial<MiniBanner>) => {
    setConfig((prev) => ({
      ...prev,
      banners: prev.banners.map((banner, i) => (i === index ? { ...banner, ...next } : banner)),
    }));
  };

  const addBanner = () => {
    setConfig((prev) => {
      // id 是给小程序做 key 用的，取「当前最大值 + 1」，删中间某条也不会撞
      const maxId = prev.banners.reduce((max, banner) => Math.max(max, Number(banner.id) || 0), 0);
      return {
        ...prev,
        banners: [...prev.banners, { id: maxId + 1, title: '', sub: '', color: 1 }],
      };
    });
  };

  const removeBanner = (index: number) => {
    setConfig((prev) => ({ ...prev, banners: prev.banners.filter((_, i) => i !== index) }));
  };

  const addHot = () => {
    const word = hotInput.trim();
    if (!word) return;
    if (config.search_hot.includes(word)) {
      message.warning('这个搜索词已经在了');
      return;
    }
    if (config.search_hot.length >= MAX_SEARCH_HOT) {
      message.warning(`最多 ${MAX_SEARCH_HOT} 个热门搜索词`);
      return;
    }
    patch({ search_hot: [...config.search_hot, word] });
    setHotInput('');
  };

  const removeHot = (index: number) => {
    patch({ search_hot: config.search_hot.filter((_, i) => i !== index) });
  };

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await miniAdminApi.saveConfig(config);
      if (data.data) {
        setConfig(data.data);
      }
      message.success('首页配置已保存，小程序刷新后生效');
    } catch (error: any) {
      message.error(error?.response?.data?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Card
        size="small"
        title="首页公告"
        style={{ marginBottom: 12 }}
        loading={loading}
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            重新加载
          </Button>
        }
      >
        <Input.TextArea
          rows={3}
          maxLength={200}
          showCount
          value={config.notice}
          onChange={(event) => patch({ notice: event.target.value })}
          placeholder="显示在小程序首页顶部的那句话，如：全部陪练已完成实名与录屏考核"
        />
      </Card>

      <Card size="small" title="客服微信" style={{ marginBottom: 12 }}>
        <Input
          value={config.kefu_wechat}
          onChange={(event) => patch({ kefu_wechat: event.target.value })}
          maxLength={40}
          style={{ maxWidth: 340 }}
          placeholder="如：chunlv_kefu（小程序「联系客服」里展示的微信号）"
        />
      </Card>

      <Card size="small" title="热门搜索词" style={{ marginBottom: 12 }}>
        <Space wrap size={[6, 6]}>
          {config.search_hot.length === 0 ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              还没有热门搜索词，小程序搜索框下面会是空的
            </Text>
          ) : (
            config.search_hot.map((word, index) => (
              <Tag key={`${word}-${index}`} closable onClose={() => removeHot(index)}>
                {word}
              </Tag>
            ))
          )}
        </Space>
        <div style={{ marginTop: 10 }}>
          <Space.Compact>
            <Input
              value={hotInput}
              onChange={(event) => setHotInput(event.target.value)}
              onPressEnter={addHot}
              maxLength={12}
              style={{ width: 240 }}
              placeholder="输入后回车添加，如：护航"
            />
            <Button onClick={addHot}>添加</Button>
          </Space.Compact>
          <Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
            最多 {MAX_SEARCH_HOT} 个，重复的会被挡住
          </Text>
        </div>
      </Card>

      <Card
        size="small"
        title="轮播 banner"
        style={{ marginBottom: 12 }}
        extra={
          <Button icon={<PlusOutlined />} onClick={addBanner}>
            添加 banner
          </Button>
        }
      >
        {config.banners.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有 banner" />
        ) : (
          config.banners.map((banner, index) => (
            <Row key={banner.id} gutter={8} style={{ marginBottom: 8 }} align="middle">
              <Col flex="1 1 200px">
                <Input
                  value={banner.title}
                  onChange={(event) => updateBanner(index, { title: event.target.value })}
                  maxLength={20}
                  placeholder={`第 ${index + 1} 张 · 标题`}
                />
              </Col>
              <Col flex="1 1 200px">
                <Input
                  value={banner.sub}
                  onChange={(event) => updateBanner(index, { sub: event.target.value })}
                  maxLength={30}
                  placeholder="副标题（选填）"
                />
              </Col>
              <Col flex="0 0 130px">
                <Select
                  value={banner.color}
                  onChange={(value) => updateBanner(index, { color: value })}
                  options={COVER_OPTIONS}
                  style={{ width: '100%' }}
                />
              </Col>
              <Col flex="0 0 40px" style={{ textAlign: 'right' }}>
                <Button
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  onClick={() => removeBanner(index)}
                />
              </Col>
            </Row>
          ))
        )}
      </Card>

      <Space>
        <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={save}>
          保存首页配置
        </Button>
        <Text type="secondary" style={{ fontSize: 12 }}>
          保存后小程序下拉刷新即可看到新公告 / banner。
        </Text>
      </Space>
    </>
  );
};

/* ────────────────────────────── P2：退款 / 投诉 / 评价 ────────────────────────────── */

/**
 * P2 三块都是「客户在小程序里提，老板 / 店长在这里处理」。
 *
 * 退款 / 投诉接口只收 page（后端每页固定 20 条，回包里也没有 pageSize），
 * 所以分页不给「每页条数」选择器 —— 传了不会生效，摆在那儿只会让人以为能改。
 */
const P2_PAGE_SIZE = 20;

const REFUND_STATUS_OPTIONS: { value: 'ALL' | MiniRefundStatus; label: string }[] = [
  { value: 'ALL', label: '全部状态' },
  { value: 'PENDING', label: '待处理' },
  { value: 'APPROVED', label: '已同意' },
  { value: 'REJECTED', label: '已驳回' },
];

const REFUND_STATUS_TEXT: Record<MiniRefundStatus, string> = {
  PENDING: '待处理',
  APPROVED: '已同意',
  REJECTED: '已驳回',
};

const REFUND_STATUS_COLOR: Record<MiniRefundStatus, string> = {
  PENDING: 'orange',
  APPROVED: 'success',
  REJECTED: 'red',
};

const COMPLAINT_STATUS_OPTIONS: { value: 'ALL' | MiniComplaintStatus; label: string }[] = [
  { value: 'ALL', label: '全部状态' },
  { value: 'PENDING', label: '待处理' },
  { value: 'HANDLED', label: '已处理' },
  { value: 'CLOSED', label: '已关闭' },
];

const COMPLAINT_STATUS_TEXT: Record<MiniComplaintStatus, string> = {
  PENDING: '待处理',
  HANDLED: '已处理',
  CLOSED: '已关闭',
};

const COMPLAINT_STATUS_COLOR: Record<MiniComplaintStatus, string> = {
  PENDING: 'orange',
  HANDLED: 'success',
  CLOSED: 'default',
};

/** 表格里的长文本只占一行，鼠标停上去看全文（密集表格里塞「展开」按钮反而更乱） */
const EllipsisText: React.FC<{
  value?: string;
  strong?: boolean;
  maxWidth?: number;
  placeholder?: string;
}> = ({ value, strong, maxWidth = 220, placeholder = '—' }) => {
  const text = (value || '').trim();
  if (!text) return <Text type="secondary">{placeholder}</Text>;
  return (
    <Tooltip
      title={
        <span style={{ display: 'inline-block', maxWidth: 320, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
          {text}
        </span>
      }
    >
      <span
        style={{
          display: 'block',
          maxWidth,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {strong ? (
          <Text strong>{text}</Text>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {text}
          </Text>
        )}
      </span>
    </Tooltip>
  );
};

/** 弹窗里的一行「小标题 + 值」 */
const DialogField: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div style={{ marginBottom: 6 }}>
    <Text type="secondary" style={{ fontSize: 12 }}>
      {label}
    </Text>
    <div>{children}</div>
  </div>
);

/** 星级：亮的那几颗用语义黄，空位用弱色 —— 颜色一律从 tokens 取，页面里不写十六进制 */
const StarRating: React.FC<{ rating: number }> = ({ rating }) => {
  const score = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  return (
    <Space size={6}>
      <span style={{ letterSpacing: 2 }} aria-label={`${score} 星`}>
        <span style={{ color: SEMANTIC.warning }}>{'★'.repeat(score)}</span>
        <span style={{ color: TEXT.disabled }}>{'★'.repeat(5 - score)}</span>
      </span>
      <Text type="secondary" style={{ fontSize: 12 }}>
        {score} 星
      </Text>
    </Space>
  );
};

/* ------------------------------ 退款 ------------------------------ */

const RefundPanel: React.FC = () => {
  const [rows, setRows] = useState<MiniRefund[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<'ALL' | MiniRefundStatus>('ALL');
  const [loading, setLoading] = useState(false);

  // 处理弹窗：target = 正在处理的那一条；action = 这次是同意还是驳回
  const [target, setTarget] = useState<MiniRefund | null>(null);
  const [action, setAction] = useState<MiniRefundAction>('approve');
  const [reply, setReply] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await miniAdminApi.listRefunds({
        status: status === 'ALL' ? undefined : status,
        page,
      });
      const result: MiniRefundPage = data.data || { items: [], total: 0, page };
      const items = result.items || [];
      setRows(items);
      setTotal(result.total || 0);
      // 处理完当前页最后一条时这一页会空掉：退回上一页，别让人盯着一片空白
      if (items.length === 0 && page > 1) setPage(page - 1);
    } catch (error) {
      message.error(apiErrorText(error, '加载退款申请失败'));
    } finally {
      setLoading(false);
    }
  }, [status, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDialog = (refund: MiniRefund, next: MiniRefundAction) => {
    setTarget(refund);
    setAction(next);
    setReply('');
  };

  const submit = async () => {
    if (!target) return;
    setSubmitting(true);
    try {
      await miniAdminApi.handleRefund(target.id, action, reply.trim() || undefined);
      if (action === 'approve') {
        message.success(`已同意退款 ${target.order_no || `#${target.order_id}`}：订单已取消，请到微信商户平台人工退款`);
      } else {
        message.success(`已驳回退款 ${target.order_no || `#${target.order_id}`}`);
      }
      setTarget(null);
      await load();
    } catch (error) {
      message.error(apiErrorText(error, '处理退款失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const confirm = () => {
    if (!target) return;
    // 同意不可逆（订单直接落「已取消」，钱还得人工退），所以多问一次再发请求
    if (action === 'approve') {
      Modal.confirm({
        title: '再确认一次：同意这笔退款？',
        content: '同意后订单会变成「已取消」，系统不会自动打款 —— 需要到微信商户平台人工退款。',
        okText: '确认同意',
        okButtonProps: { danger: true },
        cancelText: '再想想',
        onOk: () => submit(),
      });
      return;
    }
    void submit();
  };

  const columns = [
    {
      title: '单号',
      dataIndex: 'order_no',
      width: 170,
      render: (no: string) =>
        no ? <Text copyable={{ text: no }}>{no}</Text> : <Text type="secondary">—</Text>,
    },
    {
      title: '商品',
      dataIndex: 'product_title',
      width: 200,
      render: (title: string) => <EllipsisText value={title} strong />,
    },
    {
      title: '客户',
      dataIndex: 'customer_nickname',
      width: 120,
      render: (nickname: string) =>
        nickname || <Text type="secondary">—</Text>,
    },
    {
      title: '金额',
      dataIndex: 'amount',
      width: 100,
      render: (value: number) => (
        <Text strong style={{ color: SEMANTIC.danger }}>
          {money(value)}
        </Text>
      ),
    },
    {
      title: '原因 / 说明',
      key: 'reason',
      width: 240,
      render: (_: unknown, row: MiniRefund) => (
        <div>
          <EllipsisText value={row.reason} strong maxWidth={220} placeholder="未填原因" />
          {row.description ? <EllipsisText value={row.description} maxWidth={220} /> : null}
        </div>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (value: MiniRefundStatus) => (
        <Tag color={REFUND_STATUS_COLOR[value] || 'default'}>
          {REFUND_STATUS_TEXT[value] || value}
        </Tag>
      ),
    },
    { title: '提交时间', dataIndex: 'created_at', width: 150 },
    {
      title: '操作',
      key: 'actions',
      width: 150,
      render: (_: unknown, row: MiniRefund) => {
        if (row.status === 'PENDING') {
          return (
            <Space size={4}>
              <Button size="small" type="primary" onClick={() => openDialog(row, 'approve')}>
                同意
              </Button>
              <Button size="small" danger onClick={() => openDialog(row, 'reject')}>
                驳回
              </Button>
            </Space>
          );
        }
        return row.reply ? (
          <EllipsisText value={`备注：${row.reply}`} maxWidth={140} />
        ) : (
          <Text type="secondary">{REFUND_STATUS_TEXT[row.status] || '已处理'}</Text>
        );
      },
    },
  ];

  return (
    <Card size="small" title="退款申请">
      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          value={status}
          style={{ width: 140 }}
          onChange={(value: 'ALL' | MiniRefundStatus) => {
            setStatus(value);
            setPage(1);
          }}
          options={REFUND_STATUS_OPTIONS}
        />
        <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
          刷新
        </Button>
        <Text type="secondary" style={{ fontSize: 12 }}>
          同意 = 订单变「已取消」+ 到微信商户平台人工退款；驳回 = 订单回到「已完成」。两种情况都会把备注回给客户。
        </Text>
      </Space>

      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        columns={columns}
        scroll={{ x: 'max-content' }}
        pagination={{
          current: page,
          pageSize: P2_PAGE_SIZE,
          total,
          showSizeChanger: false,
          showTotal: (count) => `共 ${count} 条退款申请`,
          onChange: (nextPage) => setPage(nextPage),
        }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="没有符合条件的退款申请"
            />
          ),
        }}
      />

      <Modal
        open={!!target}
        title={action === 'approve' ? '同意退款' : '驳回退款'}
        okText={action === 'approve' ? '同意退款' : '确认驳回'}
        okButtonProps={{ danger: action === 'approve' }}
        cancelText="取消"
        confirmLoading={submitting}
        onOk={confirm}
        onCancel={() => setTarget(null)}
      >
        {target ? (
          <div>
            {action === 'approve' ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                message="同意后订单会变成「已取消」"
                description="系统不会自动打款，这笔钱需要到微信商户平台人工退款。"
              />
            ) : (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 12 }}
                message="驳回后订单会回到「已完成」"
                description="客户在小程序里能看到你填的处理备注，写清楚原因能少一轮追问。"
              />
            )}
            <DialogField label="单号">
              {target.order_no ? <Text copyable={{ text: target.order_no }}>{target.order_no}</Text> : `#${target.order_id}`}
            </DialogField>
            <DialogField label="商品">{target.product_title || '—'}</DialogField>
            <DialogField label="退款金额">
              <Text strong style={{ color: SEMANTIC.danger }}>
                {money(target.amount)}
              </Text>
            </DialogField>
            <DialogField label="客户">{target.customer_nickname || '—'}</DialogField>
            <DialogField label="申请原因">
              {target.reason || '—'}
              {target.description ? (
                <Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
                  {target.description}
                </Text>
              ) : null}
            </DialogField>
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                处理备注（选填，客户可见）
              </Text>
              <Input.TextArea
                rows={3}
                maxLength={300}
                showCount
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                placeholder={
                  action === 'approve'
                    ? '如：已同意，款项 1-3 个工作日退回原支付账户'
                    : '如：服务已按约定完成，暂不支持退款'
                }
              />
            </div>
          </div>
        ) : null}
      </Modal>
    </Card>
  );
};

/* ------------------------------ 投诉 ------------------------------ */

const ComplaintPanel: React.FC = () => {
  const [rows, setRows] = useState<MiniComplaint[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<'ALL' | MiniComplaintStatus>('ALL');
  const [loading, setLoading] = useState(false);

  const [target, setTarget] = useState<MiniComplaint | null>(null);
  const [nextStatus, setNextStatus] = useState<MiniComplaintResolveStatus>('HANDLED');
  const [reply, setReply] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await miniAdminApi.listComplaints({
        status: status === 'ALL' ? undefined : status,
        page,
      });
      const result: MiniComplaintPage = data.data || { items: [], total: 0, page };
      const items = result.items || [];
      setRows(items);
      setTotal(result.total || 0);
      if (items.length === 0 && page > 1) setPage(page - 1);
    } catch (error) {
      message.error(apiErrorText(error, '加载投诉失败'));
    } finally {
      setLoading(false);
    }
  }, [status, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDialog = (complaint: MiniComplaint) => {
    setTarget(complaint);
    setNextStatus('HANDLED');
    setReply('');
  };

  const submit = async () => {
    if (!target) return;
    setSubmitting(true);
    try {
      await miniAdminApi.handleComplaint(target.id, nextStatus, reply.trim() || undefined);
      message.success(nextStatus === 'HANDLED' ? '投诉已标记为已处理' : '投诉已关闭');
      setTarget(null);
      await load();
    } catch (error) {
      message.error(apiErrorText(error, '处理投诉失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const columns = [
    {
      title: '投诉类型',
      dataIndex: 'type',
      width: 120,
      render: (type: string) => <Tag color="purple">{type || '未分类'}</Tag>,
    },
    {
      title: '内容',
      dataIndex: 'content',
      width: 260,
      render: (content: string) => <EllipsisText value={content} strong maxWidth={240} />,
    },
    {
      title: '关联订单',
      dataIndex: 'order_id',
      width: 120,
      render: (orderId: number | null) =>
        orderId ? (
          <Text copyable={{ text: String(orderId) }}>#{orderId}</Text>
        ) : (
          <Text type="secondary">平台投诉</Text>
        ),
    },
    {
      title: '客户',
      key: 'customer',
      width: 160,
      render: (_: unknown, row: MiniComplaint) => (
        <div>
          <div>{row.customer_nickname || '—'}</div>
          {row.customer_phone ? (
            <Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
              {row.customer_phone}
            </Text>
          ) : null}
          {row.contact && row.contact !== row.customer_phone ? (
            <Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
              联系：{row.contact}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (value: MiniComplaintStatus) => (
        <Tag color={COMPLAINT_STATUS_COLOR[value] || 'default'}>
          {COMPLAINT_STATUS_TEXT[value] || value}
        </Tag>
      ),
    },
    { title: '时间', dataIndex: 'created_at', width: 150 },
    {
      title: '操作',
      key: 'actions',
      width: 120,
      render: (_: unknown, row: MiniComplaint) => {
        if (row.status === 'PENDING') {
          return (
            <Button size="small" type="primary" onClick={() => openDialog(row)}>
              处理
            </Button>
          );
        }
        return row.reply ? (
          <EllipsisText value={`回复：${row.reply}`} maxWidth={110} />
        ) : (
          <Text type="secondary">{COMPLAINT_STATUS_TEXT[row.status] || '已处理'}</Text>
        );
      },
    },
  ];

  return (
    <Card size="small" title="投诉">
      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          value={status}
          style={{ width: 140 }}
          onChange={(value: 'ALL' | MiniComplaintStatus) => {
            setStatus(value);
            setPage(1);
          }}
          options={COMPLAINT_STATUS_OPTIONS}
        />
        <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
          刷新
        </Button>
        <Text type="secondary" style={{ fontSize: 12 }}>
          处理 = 已联系客户 / 已给出方案；关闭 = 重复投诉、无效投诉或客户已撤诉。回复会回到小程序里给客户看。
        </Text>
      </Space>

      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        columns={columns}
        scroll={{ x: 'max-content' }}
        pagination={{
          current: page,
          pageSize: P2_PAGE_SIZE,
          total,
          showSizeChanger: false,
          showTotal: (count) => `共 ${count} 条投诉`,
          onChange: (nextPage) => setPage(nextPage),
        }}
        locale={{
          emptyText: (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有符合条件的投诉" />
          ),
        }}
      />

      <Modal
        open={!!target}
        title="处理投诉"
        okText="保存处理结果"
        cancelText="取消"
        confirmLoading={submitting}
        onOk={() => void submit()}
        onCancel={() => setTarget(null)}
      >
        {target ? (
          <div>
            <DialogField label="投诉类型">
              <Tag color="purple">{target.type || '未分类'}</Tag>
            </DialogField>
            <DialogField label="投诉内容">{target.content || '—'}</DialogField>
            <DialogField label="关联订单">
              {target.order_id ? `#${target.order_id}` : '平台投诉（未关联订单）'}
            </DialogField>
            <DialogField label="客户">
              {target.customer_nickname || '—'}
              {target.customer_phone ? (
                <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
                  {target.customer_phone}
                </Text>
              ) : null}
            </DialogField>
            <DialogField label="处理结果">
              <Radio.Group
                value={nextStatus}
                onChange={(event) => setNextStatus(event.target.value as MiniComplaintResolveStatus)}
              >
                <Space direction="vertical">
                  <Radio value="HANDLED">已处理（已联系客户 / 已给出解决方案）</Radio>
                  <Radio value="CLOSED">已关闭（重复投诉、无效投诉或客户已撤诉）</Radio>
                </Space>
              </Radio.Group>
            </DialogField>
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                回复客户（选填，客户可见）
              </Text>
              <Input.TextArea
                rows={3}
                maxLength={300}
                showCount
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                placeholder="如：已联系您核实，本单服务时长已按约定补足，如有问题可继续反馈"
              />
            </div>
          </div>
        ) : null}
      </Modal>
    </Card>
  );
};

/* ------------------------------ 评价 ------------------------------ */

const ReviewPanel: React.FC = () => {
  const [idInput, setIdInput] = useState<number | null>(null);
  // 已经查过的商品 ID：列表就是「这个商品的最近 50 条评价」
  const [productId, setProductId] = useState<number | null>(null);
  const [rows, setRows] = useState<MiniReview[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (id: number) => {
    setLoading(true);
    try {
      const { data } = await miniAdminApi.listReviews(id);
      setRows(data.data?.items || []);
    } catch (error) {
      message.error(apiErrorText(error, '加载评价失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  const query = () => {
    const id = Math.floor(Number(idInput));
    // 接口是按 productId 精确过滤的：传 0 拿到的是空列表（不是「全部评价」），所以必须先填 ID
    if (!(id > 0)) {
      message.warning('先填商品 ID 再查询（传 0 拿到的是空列表，不是全部评价）');
      return;
    }
    setProductId(id);
    void load(id);
  };

  const columns = [
    {
      title: '商品 ID',
      key: 'productId',
      width: 110,
      render: (_: unknown, row: MiniReview) =>
        productId ? (
          <Text copyable={{ text: String(productId) }}>#{productId}</Text>
        ) : (
          <Text type="secondary">订单 {row.order_id}</Text>
        ),
    },
    {
      title: '昵称',
      dataIndex: 'nickname',
      width: 140,
      render: (nickname: string) => nickname || <Text type="secondary">匿名</Text>,
    },
    {
      title: '星级',
      dataIndex: 'rating',
      width: 150,
      render: (rating: number) => <StarRating rating={rating} />,
    },
    {
      title: '内容',
      dataIndex: 'content',
      width: 320,
      render: (content: string) => <EllipsisText value={content} maxWidth={300} placeholder="未填写文字评价" />,
    },
    { title: '时间', dataIndex: 'created_at', width: 150 },
  ];

  return (
    <Card size="small" title="评价">
      <Space wrap style={{ marginBottom: 12 }}>
        <InputNumber
          min={1}
          precision={0}
          value={idInput}
          onChange={(value) => setIdInput(typeof value === 'number' ? value : null)}
          onPressEnter={query}
          placeholder="商品 ID"
          style={{ width: 140 }}
        />
        <Button type="primary" icon={<SearchOutlined />} loading={loading} onClick={query}>
          查询
        </Button>
        <Text type="secondary" style={{ fontSize: 12 }}>
          按商品查最近 50 条评价（商品 ID 在「价目表」里看）；不填 ID 不会去查，接口传 0 只会拿到空列表。
        </Text>
      </Space>

      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        columns={columns}
        scroll={{ x: 'max-content' }}
        pagination={{ pageSize: P2_PAGE_SIZE, showSizeChanger: false, showTotal: (count) => `共 ${count} 条评价` }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={productId ? '这个商品还没有评价' : '先在上面填商品 ID，再点「查询」'}
            />
          ),
        }}
      />
    </Card>
  );
};

/* ────────────────────────────── 优惠券 ────────────────────────────── */

/**
 * 优惠券模板管理。
 *
 * 两套「金额口径」别弄混：
 *   - 页面上全部按**元**输入，提交时 ×100 变**分**（后端只认分）；
 *   - 折扣券不存「折」，存的是**减免百分比** percentOff：填 10 = 减 10% = 打 9 折，
 *     展示时再反算成「打 X 折」，输入框旁边一定写清楚，不然十个有九个填反。
 */
const COUPON_TYPE_OPTIONS: { value: MiniCouponType; label: string }[] = [
  { value: 'AMOUNT', label: '立减金额' },
  { value: 'PERCENT', label: '折扣' },
];

const COUPON_TYPE_TEXT: Record<MiniCouponType, string> = {
  AMOUNT: '立减',
  PERCENT: '折扣',
};

const USER_COUPON_STATUS_OPTIONS: { value: 'ALL' | MiniUserCouponStatus; label: string }[] = [
  { value: 'ALL', label: '全部状态' },
  { value: 'UNUSED', label: '未使用' },
  { value: 'USED', label: '已使用' },
  { value: 'EXPIRED', label: '已过期' },
];

const USER_COUPON_STATUS_TEXT: Record<MiniUserCouponStatus, string> = {
  UNUSED: '未使用',
  USED: '已使用',
  EXPIRED: '已过期',
};

const USER_COUPON_STATUS_COLOR: Record<MiniUserCouponStatus, string> = {
  UNUSED: 'blue',
  USED: 'success',
  EXPIRED: 'default',
};

/** 领取记录和退款 / 投诉一样：后端固定每页 20 条 */
const COUPON_RECORD_PAGE_SIZE = 20;

/** 后端的 validFrom / validTo 是 'YYYY-MM-DD HH:mm' 本地串，空串 = 永久；两边都有才当成一段有效期 */
const couponRangeOf = (coupon: MiniCoupon): [Dayjs, Dayjs] | null =>
  coupon.validFrom && coupon.validTo
    ? [dayjs(coupon.validFrom), dayjs(coupon.validTo)]
    : null;

/** 减免百分比 → 「打 X 折」：percentOff=10 → 9 折；33 → 6.7 折 */
const couponDiscountText = (percentOff: number): string => {
  const percent = Math.min(99, Math.max(0, Math.round(Number(percentOff) || 0)));
  return `打 ${Number(((100 - percent) / 10).toFixed(1))} 折`;
};

interface CouponFormValues {
  title: string;
  type: MiniCouponType;
  /** 立减金额（元），只有 AMOUNT 用 */
  amountYuan: number;
  /** 减免百分比（10 = 打 9 折），只有 PERCENT 用 */
  percentOff: number;
  /** 使用门槛（元，0 = 无门槛） */
  minAmountYuan: number;
  /** 发放总量，0 = 不限 */
  totalQty: number;
  perUserLimit: number;
  sortOrder: number;
  /** 有效期，空 = 永久（RangePicker 点「清除」时给的是 null，读取时按空处理） */
  validRange?: [Dayjs, Dayjs];
  enabled: boolean;
}

const couponToForm = (coupon?: MiniCoupon | null): CouponFormValues => ({
  title: coupon?.title || '',
  type: coupon?.type === 'PERCENT' ? 'PERCENT' : 'AMOUNT',
  amountYuan: centsToYuan(coupon?.amountCents),
  percentOff: Math.round(Number(coupon?.percentOff) || 0),
  minAmountYuan: centsToYuan(coupon?.minAmountCents),
  totalQty: Number(coupon?.totalQty) || 0,
  perUserLimit: Number(coupon?.perUserLimit) || 1,
  sortOrder: Number(coupon?.sortOrder) || 0,
  validRange: coupon ? couponRangeOf(coupon) || undefined : undefined,
  enabled: coupon?.enabled !== false,
});

/** 表单（元）→ 提交 body（分 + ISO 时间）。当前类型用不到的那个金额字段一律归 0，别把上次填的残留带过去 */
const formToCouponPayload = (values: CouponFormValues): MiniCouponPayload => {
  const type: MiniCouponType = values.type === 'PERCENT' ? 'PERCENT' : 'AMOUNT';
  const range = values.validRange;
  return {
    title: (values.title || '').trim(),
    type,
    amountCents: type === 'AMOUNT' ? yuanToCents(values.amountYuan) : 0,
    percentOff: type === 'PERCENT' ? Math.round(Number(values.percentOff) || 0) : 0,
    minAmountCents: yuanToCents(values.minAmountYuan),
    totalQty: Math.max(0, Math.round(Number(values.totalQty) || 0)),
    perUserLimit: Math.max(1, Math.round(Number(values.perUserLimit) || 1)),
    // 只选日期不选时间：生效日从当天 00:00 起算，结束日算到 23:59:59，最后一天也能用
    validFrom: range?.[0] ? range[0].startOf('day').toISOString() : null,
    validTo: range?.[1] ? range[1].endOf('day').toISOString() : null,
    enabled: values.enabled !== false,
    sortOrder: Math.round(Number(values.sortOrder) || 0),
  };
};

const CouponPanel: React.FC = () => {
  const [rows, setRows] = useState<MiniCoupon[]>([]);
  const [loading, setLoading] = useState(false);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<MiniCoupon | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<CouponFormValues>();

  // 「领取记录」抽屉：target = 哪张券；分页 / 状态筛在抽屉里各自维护
  const [recordTarget, setRecordTarget] = useState<MiniCoupon | null>(null);
  const [records, setRecords] = useState<MiniUserCoupon[]>([]);
  const [recordTotal, setRecordTotal] = useState(0);
  const [recordPage, setRecordPage] = useState(1);
  const [recordStatus, setRecordStatus] = useState<'ALL' | MiniUserCouponStatus>('ALL');
  const [recordLoading, setRecordLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await miniAdminApi.listCoupons();
      setRows(data.data || []);
    } catch (error) {
      message.error(apiErrorText(error, '加载优惠券失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 打开弹窗时回填：新建给默认值，编辑把分换成元、'YYYY-MM-DD HH:mm' 转成 RangePicker 的值
  useEffect(() => {
    if (!open) return;
    form.resetFields();
    form.setFieldsValue(couponToForm(editing));
  }, [open, editing, form]);

  const openCreate = () => {
    setEditing(null);
    setOpen(true);
  };

  const openEdit = (coupon: MiniCoupon) => {
    setEditing(coupon);
    setOpen(true);
  };

  const save = async () => {
    try {
      const values = await form.validateFields();
      setSaving(true);
      const payload = formToCouponPayload(values);
      if (editing) {
        await miniAdminApi.updateCoupon(editing.id, payload);
        message.success('优惠券已保存');
      } else {
        await miniAdminApi.createCoupon(payload);
        message.success('优惠券已创建');
      }
      setOpen(false);
      setEditing(null);
      await load();
    } catch (error) {
      if (isFieldError(error)) return;
      message.error(apiErrorText(error, '保存优惠券失败'));
    } finally {
      setSaving(false);
    }
  };

  const disable = async (coupon: MiniCoupon) => {
    try {
      await miniAdminApi.removeCoupon(coupon.id);
      message.success(`「${coupon.title}」已停用`);
      await load();
    } catch (error) {
      message.error(apiErrorText(error, '停用优惠券失败'));
    }
  };

  const loadRecords = useCallback(async () => {
    if (!recordTarget) return;
    setRecordLoading(true);
    try {
      const { data } = await miniAdminApi.listUserCoupons({
        couponId: recordTarget.id,
        status: recordStatus === 'ALL' ? undefined : recordStatus,
        page: recordPage,
      });
      const result: MiniUserCouponPage = data.data || { items: [], total: 0, page: recordPage };
      const items = result.items || [];
      setRecords(items);
      setRecordTotal(result.total || 0);
      // 筛完某一页空掉时退回上一页，别让人盯着一片空白
      if (items.length === 0 && recordPage > 1) setRecordPage(recordPage - 1);
    } catch (error) {
      message.error(apiErrorText(error, '加载领取记录失败'));
    } finally {
      setRecordLoading(false);
    }
  }, [recordTarget, recordStatus, recordPage]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const openRecords = (coupon: MiniCoupon) => {
    // 先清掉上一张券的记录，避免加载新券时闪一下别人的数据
    setRecords([]);
    setRecordTotal(0);
    setRecordTarget(coupon);
    setRecordPage(1);
    setRecordStatus('ALL');
  };

  const columns = [
    {
      title: '券名',
      dataIndex: 'title',
      width: 220,
      render: (title: string) => <EllipsisText value={title} strong maxWidth={200} />,
    },
    {
      title: '类型',
      dataIndex: 'type',
      width: 90,
      render: (type: MiniCouponType) => (
        <Tag color={type === 'PERCENT' ? 'purple' : 'blue'}>{COUPON_TYPE_TEXT[type] || type}</Tag>
      ),
    },
    {
      title: '面额 / 折扣',
      key: 'value',
      width: 130,
      render: (_: unknown, row: MiniCoupon) =>
        row.type === 'PERCENT' ? (
          <div>
            <Text strong style={{ color: SEMANTIC.danger }}>
              {couponDiscountText(row.percentOff)}
            </Text>
            <Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
              减 {row.percentOff}%
            </Text>
          </div>
        ) : (
          <Text strong style={{ color: SEMANTIC.danger }}>
            {money(row.amount)}
          </Text>
        ),
    },
    {
      title: '门槛',
      dataIndex: 'minAmount',
      width: 120,
      render: (value: number) =>
        value > 0 ? `满 ${money(value)}` : <Text type="secondary">无门槛</Text>,
    },
    {
      title: '已领 / 总量',
      key: 'qty',
      width: 110,
      render: (_: unknown, row: MiniCoupon) => (
        <span>
          {row.claimedQty} / {row.totalQty === 0 ? <Text type="secondary">不限</Text> : row.totalQty}
        </span>
      ),
    },
    {
      title: '每人限领',
      dataIndex: 'perUserLimit',
      width: 90,
      render: (value: number) => `${Number(value) || 1} 张`,
    },
    {
      title: '有效期',
      key: 'validity',
      width: 180,
      render: (_: unknown, row: MiniCoupon) =>
        row.validFrom && row.validTo ? (
          <div style={{ fontSize: 12 }}>
            <div>{row.validFrom}</div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              至 {row.validTo}
            </Text>
          </div>
        ) : (
          <Text type="secondary">永久有效</Text>
        ),
    },
    {
      title: '状态',
      dataIndex: 'enabled',
      width: 90,
      render: (enabled: boolean) =>
        enabled ? <Tag color="success">启用</Tag> : <Tag>停用</Tag>,
    },
    {
      title: '操作',
      key: 'actions',
      width: 220,
      render: (_: unknown, row: MiniCoupon) => (
        <Space size={2}>
          <Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEdit(row)}>
            编辑
          </Button>
          <Button size="small" type="text" onClick={() => openRecords(row)}>
            领取记录
          </Button>
          {row.enabled ? (
            <Popconfirm
              title="停用后小程序里就领不到这张券了，已经领到的不受影响。确认停用？"
              okText="停用"
              cancelText="取消"
              onConfirm={() => disable(row)}
            >
              <Button size="small" danger type="text">
                停用
              </Button>
            </Popconfirm>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>
              已停用
            </Text>
          )}
        </Space>
      ),
    },
  ];

  const recordColumns = [
    {
      title: '券名',
      dataIndex: 'title',
      width: 200,
      render: (title: string) => <EllipsisText value={title} strong maxWidth={180} />,
    },
    {
      title: '客户昵称',
      dataIndex: 'customer_nickname',
      width: 140,
      render: (nickname: string) => nickname || <Text type="secondary">—</Text>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (value: MiniUserCouponStatus) => (
        <Tag color={USER_COUPON_STATUS_COLOR[value] || 'default'}>
          {USER_COUPON_STATUS_TEXT[value] || value}
        </Tag>
      ),
    },
    {
      title: '下单号',
      dataIndex: 'order_id',
      width: 160,
      render: (orderId: number | '') =>
        orderId ? (
          <Text copyable={{ text: String(orderId) }}>#{orderId}</Text>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    { title: '领取时间', dataIndex: 'claimed_at', width: 150 },
    {
      title: '使用时间',
      dataIndex: 'used_at',
      width: 150,
      render: (usedAt: string) => usedAt || <Text type="secondary">—</Text>,
    },
  ];

  return (
    <Card
      size="small"
      title="优惠券"
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          新建优惠券
        </Button>
      }
    >
      <Space wrap style={{ marginBottom: 12 }}>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
          刷新
        </Button>
        <Text type="secondary" style={{ fontSize: 12 }}>
          金额按「元」填，提交自动换算成分；折扣填的是「减免百分比」（填 10 = 打 9 折）。
          停用只是不再发新券，客户已经领到的还能继续用。
        </Text>
      </Space>

      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        columns={columns}
        scroll={{ x: 'max-content' }}
        pagination={{
          pageSize: 20,
          showTotal: (count) => `共 ${count} 张券`,
        }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="还没有优惠券，点右上角「新建优惠券」"
            />
          ),
        }}
      />

      <Modal
        open={open}
        width={640}
        title={editing ? `编辑优惠券 · ${editing.title}` : '新建优惠券'}
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
        onOk={save}
        onCancel={() => setOpen(false)}
      >
        <Form form={form} layout="vertical" requiredMark="optional">
          <Form.Item
            name="title"
            label="券名"
            rules={[{ required: true, message: '请填写优惠券名称' }]}
          >
            <Input maxLength={30} showCount placeholder="如：新客立减 10 元" />
          </Form.Item>

          <Form.Item name="type" label="类型">
            <Radio.Group options={COUPON_TYPE_OPTIONS} optionType="button" buttonStyle="solid" />
          </Form.Item>

          {/* 立减 / 折扣二选一：切换类型时只渲染对应的那个输入框，另一个值留在表单里但提交时归 0 */}
          <Form.Item noStyle shouldUpdate={(prev, cur) => prev.type !== cur.type}>
            {({ getFieldValue }) =>
              getFieldValue('type') === 'PERCENT' ? (
                <Form.Item
                  name="percentOff"
                  label="折扣百分比（填 10 = 打 9 折，即减 10%）"
                  rules={[
                    { required: true, message: '请填写折扣百分比' },
                    {
                      validator: async (_: unknown, value: number) => {
                        const percent = Number(value);
                        if (!(percent >= 0 && percent <= 99)) {
                          throw new Error('折扣百分比需在 0~99 之间（填 10 = 打 9 折）');
                        }
                      },
                    },
                  ]}
                >
                  <InputNumber
                    min={0}
                    max={99}
                    precision={0}
                    suffix="%"
                    style={{ width: '100%' }}
                  />
                </Form.Item>
              ) : (
                <Form.Item
                  name="amountYuan"
                  label="立减金额（元）"
                  rules={[
                    { required: true, message: '请填写立减金额' },
                    {
                      validator: async (_: unknown, value: number) => {
                        if (!(Number(value) > 0)) throw new Error('立减金额必须大于 0');
                      },
                    },
                  ]}
                >
                  <InputNumber min={0} precision={2} prefix="¥" style={{ width: '100%' }} />
                </Form.Item>
              )
            }
          </Form.Item>

          <Row gutter={12}>
            <Col span={8}>
              <Form.Item
                name="minAmountYuan"
                label="使用门槛（元，0 = 无门槛）"
                rules={[
                  {
                    validator: async (_: unknown, value: number) => {
                      if (!(Number(value) >= 0)) throw new Error('使用门槛不能小于 0');
                    },
                  },
                ]}
              >
                <InputNumber min={0} precision={2} prefix="¥" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="totalQty" label="发放总量（0 = 不限）">
                <InputNumber min={0} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="perUserLimit" label="每人限领">
                <InputNumber min={1} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={12}>
            <Col span={16}>
              <Form.Item name="validRange" label="有效期（留空 = 永久有效）">
                <RangePicker
                  style={{ width: '100%' }}
                  allowClear
                  placeholder={['开始日期', '结束日期']}
                />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="sortOrder" label="排序（越小越靠前）">
                <InputNumber min={0} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch checkedChildren="启用" unCheckedChildren="停用" />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        width={760}
        open={!!recordTarget}
        onClose={() => setRecordTarget(null)}
        title={recordTarget ? `领取记录 · ${recordTarget.title}` : '领取记录'}
      >
        <Space wrap style={{ marginBottom: 12 }}>
          <Select
            value={recordStatus}
            style={{ width: 140 }}
            onChange={(value: 'ALL' | MiniUserCouponStatus) => {
              setRecordStatus(value);
              setRecordPage(1);
            }}
            options={USER_COUPON_STATUS_OPTIONS}
          />
          <Button icon={<ReloadOutlined />} loading={recordLoading} onClick={() => void loadRecords()}>
            刷新
          </Button>
          <Text type="secondary" style={{ fontSize: 12 }}>
            按领取时间倒序，每页 {COUPON_RECORD_PAGE_SIZE} 条
          </Text>
        </Space>

        <Table
          rowKey="id"
          size="small"
          loading={recordLoading}
          dataSource={records}
          columns={recordColumns}
          scroll={{ x: 'max-content' }}
          pagination={{
            current: recordPage,
            pageSize: COUPON_RECORD_PAGE_SIZE,
            total: recordTotal,
            showSizeChanger: false,
            showTotal: (count) => `共 ${count} 条领取记录`,
            onChange: (nextPage) => setRecordPage(nextPage),
          }}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有人领这张券" />
            ),
          }}
        />
      </Drawer>
    </Card>
  );
};

/* ────────────────────────────── 数据看板 ────────────────────────────── */

/** 看板可选天数（后端支持 1-90，这里只给常用的三档） */
const DASHBOARD_DAY_OPTIONS: { value: number; label: string }[] = [
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
];

/**
 * 经营数据看板。
 *
 * 口径以接口为准：「订单」= 当天下单总数（含待支付 / 已取消），
 * 「成交额」只算已支付（PAID / DISPATCHED / IN_SERVICE / DONE），待支付和已取消不进钱。
 * 趋势条按单量占比画（纯 div 宽度，不引图表库 —— 这一页没必要为一张小图多拉一个 echarts 分块）。
 */
const DashboardPanel: React.FC = () => {
  const [days, setDays] = useState(7);
  const [stats, setStats] = useState<MiniStats | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await miniAdminApi.stats(days);
      setStats(data.data || null);
    } catch (error) {
      message.error(apiErrorText(error, '加载数据看板失败'));
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    void load();
  }, [load]);

  const today = stats?.today;
  const range = stats?.range;
  // 后端按日期升序返回（没单的日期补 0）；看板上把最近一天放最上面更好读
  const series = [...(stats?.series || [])].reverse();
  const topProducts = stats?.top_products || [];
  // 柱状条按「单量占最大单量的比例」画；全是 0 时用 1 兜底，避免除 0
  const maxOrders = Math.max(1, ...series.map((point) => point.orders));
  const emptyHint = loading ? '加载中' : '暂无数据';

  const topColumns = [
    {
      title: '排名',
      key: 'rank',
      width: 64,
      render: (_: unknown, __: MiniStatsTopProduct, index: number) => (
        <Tag color={index === 0 ? 'red' : index === 1 ? 'orange' : index === 2 ? 'gold' : 'default'}>
          {index + 1}
        </Tag>
      ),
    },
    {
      title: '商品',
      dataIndex: 'title',
      width: 300,
      render: (title: string) => <EllipsisText value={title} strong maxWidth={280} />,
    },
    { title: '单量', dataIndex: 'orders', width: 80 },
    {
      title: '成交额',
      dataIndex: 'amount',
      width: 120,
      render: (value: number) => (
        <Text strong style={{ color: SEMANTIC.danger }}>
          {money(value)}
        </Text>
      ),
    },
  ];

  return (
    <div>
      <Space wrap style={{ marginBottom: 12 }}>
        <Radio.Group
          value={days}
          optionType="button"
          buttonStyle="solid"
          options={DASHBOARD_DAY_OPTIONS}
          onChange={(event) => setDays(Number(event.target.value))}
        />
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
          刷新
        </Button>
        <Text type="secondary" style={{ fontSize: 12 }}>
          只统计小程序订单；成交额只算已支付（含已接单 / 服务中 / 已完成），待支付 / 已取消不算。
        </Text>
      </Space>

      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}>
          <StatCard
            size="sm"
            label="今日订单"
            value={today ? today.orders : '—'}
            sub={today ? `已支付 ${today.paid_orders} 单` : emptyHint}
          />
        </Col>
        <Col xs={12} md={6}>
          <StatCard
            size="sm"
            label="今日成交额"
            value={today ? money(today.amount) : '—'}
            tint={SEMANTIC.successBright}
            sub={today ? `待支付 ${today.pending_pay} 单 · 退款中 ${today.refunding} 单` : emptyHint}
          />
        </Col>
        <Col xs={12} md={6}>
          <StatCard
            size="sm"
            label={`近 ${days} 天订单`}
            value={range ? range.orders : '—'}
            tint={SEMANTIC.infoBright}
            sub={range ? `近 ${range.days} 天累计下单` : emptyHint}
          />
        </Col>
        <Col xs={12} md={6}>
          <StatCard
            size="sm"
            label={`近 ${days} 天成交额`}
            value={range ? money(range.amount) : '—'}
            tint={SEMANTIC.warning}
            sub="只算已支付订单"
          />
        </Col>
      </Row>

      <Card
        size="small"
        title={`近 ${days} 天趋势`}
        style={{ marginBottom: 12 }}
        extra={
          <Text type="secondary" style={{ fontSize: 12 }}>
            条形长度 = 当天单量占最多的那天的比例
          </Text>
        }
      >
        {series.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这段时间还没有订单" />
        ) : (
          <div style={{ maxHeight: 360, overflowY: 'auto', paddingRight: 4 }}>
            {series.map((point) => {
              const ratio = Math.max(0, Math.min(1, point.orders / maxOrders));
              return (
                <div
                  key={point.date}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '3px 0',
                  }}
                >
                  <Tooltip title={point.date}>
                    <Text type="secondary" style={{ width: 52, flex: '0 0 auto', fontSize: 12 }}>
                      {point.date.slice(5)}
                    </Text>
                  </Tooltip>
                  <div
                    style={{
                      flex: 1,
                      height: 10,
                      borderRadius: 999,
                      background: BORDER.track,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.round(ratio * 100)}%`,
                        // 有单但太少的日期至少留一条细痕，不然看着像没有
                        minWidth: point.orders > 0 ? 4 : 0,
                        height: '100%',
                        borderRadius: 999,
                        background: BRAND.primary,
                      }}
                    />
                  </div>
                  <Text style={{ width: 56, flex: '0 0 auto', textAlign: 'right', fontSize: 12 }}>
                    {point.orders} 单
                  </Text>
                  <Text
                    strong
                    style={{
                      width: 90,
                      flex: '0 0 auto',
                      textAlign: 'right',
                      fontSize: 12,
                      color: SEMANTIC.danger,
                    }}
                  >
                    {money(point.amount)}
                  </Text>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card size="small" title="热门商品 Top 5">
        <Table
          rowKey="product_id"
          size="small"
          loading={loading}
          dataSource={topProducts}
          columns={topColumns}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这段时间还没有成交" />
            ),
          }}
        />
      </Card>
    </div>
  );
};

/* ────────────────────────────── 页面入口 ────────────────────────────── */

const MiniShopPage: React.FC = () => {
  const [tab, setTab] = useState('products');

  return (
    <div>
      <PageHeader
        title="小程序商城"
        subtitle="小程序（顾客端）的价目表、订单、退款 / 投诉 / 评价、优惠券、首页配置与数据看板都在这一页；金额按「元」填，系统自动换算成分"
      />
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: 'products', label: '价目表', children: <ProductPanel /> },
          { key: 'orders', label: '小程序订单', children: <OrderPanel /> },
          { key: 'refunds', label: '退款', children: <RefundPanel /> },
          { key: 'complaints', label: '投诉', children: <ComplaintPanel /> },
          { key: 'reviews', label: '评价', children: <ReviewPanel /> },
          { key: 'home', label: '首页配置', children: <HomeConfigPanel /> },
          { key: 'coupons', label: '优惠券', children: <CouponPanel /> },
          { key: 'dashboard', label: '数据看板', children: <DashboardPanel /> },
        ]}
      />
    </div>
  );
};

export default MiniShopPage;
