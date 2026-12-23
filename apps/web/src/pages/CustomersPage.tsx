import AutoFilterTable from '../components/AutoFilterTable';
// craftsman-ignore: TS001,TS002
// craftsman-ignore: TS001,TS002
import React, { useEffect, useState, useCallback } from 'react';
import { extractErrorMessage } from '../utils/error-handler';
import { isRowClickIgnored } from '../utils/rowClick';
import { encodeOrderInfo, orderInfoTextOf } from '../utils/chatOrder';
import {
  Table,
  Button,
  Modal,
  Form,
  Input,
  Select,
  InputNumber,
  Space,
  Typography,
  Popconfirm,
  Tag,
  DatePicker,
  ConfigProvider,
  Card,
  Tabs,
  Upload,
  Tooltip,
  Alert,
  Radio,
} from 'antd';
import { message } from '../utils/feedback';
import zhCN from 'antd/locale/zh_CN';
import {
  PlusOutlined,
  ReloadOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { customersApi } from '../api/customers';
import { ordersApi } from '../api/orders';
import { companionsApi } from '../api/companions';
import { trafficAccountApi } from '../api/trafficAccount';
import http from '../api/client';
import PasteImageBox from '../components/PasteImageBox';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { platformOptions, customerStatusConfig, orderTypeConfig } from '../constants';
import CreateOrderModal from '../components/CreateOrderModal';
import StartServiceModal from '../components/StartServiceModal';
import ServiceTimer from '../components/ServiceTimer';
import EndServiceModal from '../components/EndServiceModal';
import ContinueServiceModal from '../components/ContinueServiceModal';
import { CustomerDetailDrawer } from '../components/CustomerDetailDrawer';
import CustomerTrackingCenter from '../components/CustomerTrackingCenter';
import CompanionTrackingPanel from '../components/CompanionTrackingPanel';
import ErrorBanner from '../components/ErrorBanner';
import PageHeader from '../components/PageHeader';
import AnnouncementBar from '../components/AnnouncementBar';
import {
  ACTIONS_COLUMN,
  ACTIONS_COLUMN_COMPANION,
  CELL_MAIN_TEXT,
  CELL_ONE_LINE,
  CELL_SUB_TEXT,
  CUSTOMER_CODE_COLUMN,
  CUSTOMER_TABLE_KEYS,
  CUSTOMER_TABLE_KEYS_COMPANION,
  FIELD_WIDTH,
  TABLE_STYLE,
  canSeeCustomerSource,
  sumWidths,
} from '../constants/datasetColumns';
import { ORDER_FIELD_LABELS, orderFieldText } from '../constants/orderFields';
import TableSkeleton from '../components/TableSkeleton';
import { visibleInterval } from '../hooks/usePolling';
import { currentBusinessDayStart } from '../utils/businessDay';
import { TEXT, SEMANTIC } from '../styles/tokens';

const { Text } = Typography;
const { Option } = Select;

interface Customer {
  id: string;
  customerCode: string;
  wechatId: string;
  platform: string;
  platformAccount: string;
  notes: string;
  totalSpent: number;
  depositBalance?: number;
  status: string;
  isLegacy?: boolean;
  /** 封存（老板 2026-10-04）：非空 = 已封存，收起来等以后再换人加 */
  archivedAt?: string | null;
  archivedReason?: string | null;
  companion?: { id: string; user?: { username: string } };
  scheduledAt?: string | null;
  followUps?: Array<{ content: string; createdAt: string }>;
  orders?: Array<{ id: string; gameName: string; type: string; amount: number; duration: number; createdAt?: string; customFields: any; csUserId?: string; csUser?: { username?: string; displayName?: string; avatar?: string }; contactStatus?: string; screenshotUrl?: string; status?: string; sessions?: Array<{ id: string; startedAt: string | null; endedAt?: string | null; status: string; pausedAt?: string | null; totalPausedSec?: number | null; coCompanionId?: string | null; coAmount?: number | null; claimedMode?: string | null; claimedPrice?: number | null; duration?: number | null; paidByDeposit?: boolean | null }> }>;
}

interface CompanionOption {
  id: string;
  username: string;
  status?: string;
}

// 是否已经“打过首单”：自己录入的老客户视为已打过；系统抢来的要有已完成的首单(NEW/DONE)。
function hasFirstOrder(c: Customer): boolean {
  return !!c.isLegacy || !!(c.orders?.some((o) => o.type === 'NEW' && o.status === 'DONE'));
}

/**
 * 续单按钮只在「同一个营业日（12:00 为界）」里给 —— 老板 2026-10-04：
 * 「客户打了首单，12 点前接着打这叫续单；一单过了中午 12 点就叫复购了」。
 * 判定用这个客户**最近一次服务**的时间：最后一段会话的结束 / 开始时间，没会话就退回订单创建时间。
 */
function canRenewNow(c: Customer): boolean {
  let latest = 0;
  for (const o of c.orders ?? []) {
    const s = o.sessions?.[0];
    const t = s?.endedAt || s?.startedAt || o.createdAt || null;
    if (!t) continue;
    const ms = new Date(t).getTime();
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  if (!latest) return false;
  return (
    currentBusinessDayStart(new Date(latest)).getTime() === currentBusinessDayStart().getTime()
  );
}

/**
 * 这个客户现在是不是「服务中」，是的话返回那一单 / 那一段会话。
 *
 * 老板 2026-10-03：「王昊通过点击客户管理的开始首单邀请王甲振一起打，王昊这个客户显示服务中，
 * 能不能把这个客户整行做个效果，一闪一闪的，并且隐隐约约显示服务中」。
 * 判定口径跟操作列那个「服务中」标签**完全一致**（同一个 CONFIRMED 单、同一个 ACTIVE 会话、
 * 已经点过开始首单还没结束），保证「整行在闪」和「标签写着服务中」永远是同一件事。
 */
function servingSessionOf(c: Customer, onlyCompanionId?: string | null, endedIds?: Set<string>): { orderId: string; sessionId: string; startedAt: string } | null {
  // 双陪主陪先结束后 session.companionId 会变 null、副陪继续打；
  // 主陪不能继续看到「服务中/结束服务」，否则点了就是 403「只能操作自己的会话」。
  const mine = (s: any) => !endedIds?.has(s.id)
    && (!onlyCompanionId || s.companionId === onlyCompanionId || s.coCompanionId === onlyCompanionId);
  const activeOrder =
    c.orders?.find((o) => o.sessions?.some((s) => s.status === 'ACTIVE' && s.startedAt && mine(s))) ||
    c.orders?.find((o) => o.status === 'CONFIRMED') ||
    c.orders?.find(
      (o) =>
        o.status === 'GRABBED' &&
        o.sessions?.some((s) => s.status === 'ACTIVE' && !s.startedAt && s.coCompanionId && mine(s)),
    );
  const s = activeOrder?.sessions?.find((x) => x.status === 'ACTIVE' && x.startedAt && mine(x));
  if (!activeOrder || !s?.startedAt) return null;
  return { orderId: activeOrder.id, sessionId: s.id, startedAt: s.startedAt };
}

// 服务中的客户整行：淡淡的绿色一闪一闪 + 一个隐隐约约的「服务中」水印（老板 2026-10-03）。
if (typeof document !== 'undefined' && !document.getElementById('chunlv-customer-serving-css')) {
  const st = document.createElement('style');
  st.id = 'chunlv-customer-serving-css';
  st.textContent = [
    '@keyframes chunlvServingRowPulse{0%,100%{background-color:rgba(22,163,74,.05)}50%{background-color:rgba(22,163,74,.22)}}',
    'tr.chunlv-row-serving > td{animation:chunlvServingRowPulse 2.4s ease-in-out infinite}',
    '@keyframes chunlvServingMarkBlink{0%,100%{opacity:.4}50%{opacity:1}}',
    '.chunlv-serving-mark{position:absolute;right:0;top:50%;transform:translateY(-50%);font-size:15px;font-weight:800;letter-spacing:2px;color:rgba(22,163,74,.32);pointer-events:none;white-space:nowrap;animation:chunlvServingMarkBlink 2.4s ease-in-out infinite}',
  ].join('');
  document.head.appendChild(st);
}

const CustomersPage: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const role = user?.role;
  const isCompanion = role === 'COMPANION';
  // 双陪主陪先结束后，session 的 companionId 会变 null，不能再让他看到结束服务。
  const myCompanionId = isCompanion ? user?.companionId : undefined;
  // 双陪主陪点结束后，先把这段会话从界面立刻摘掉，别等接口回来才消失、计时还在跑。
  const [endedSessionIds, setEndedSessionIds] = useState<Set<string>>(new Set());
  const sessionIsMine = (s: any) => !endedSessionIds.has(s?.id)
    && (!myCompanionId || s?.companionId === myCompanionId || s?.coCompanionId === myCompanionId);

  // 开始成功后先把本地 ACTIVE 会话塞进客户列表：计时/结束按钮立刻出现，不等整页刷新。
  const applyOptimisticStart = (data: { orderId: string; sessionId: string; customerId?: string; startedAt: string }) => {
    setCustomers((prev) => prev.map((c: any) => {
      const hit = (data.customerId && c.id === data.customerId)
        || (c.orders || []).some((o: any) => o.id === data.orderId);
      if (!hit) return c;
      const order = (c.orders || []).find((o: any) => o.id === data.orderId) || {
        id: data.orderId,
        status: 'CONFIRMED',
        sessions: [],
      };
      const session = {
        id: data.sessionId,
        status: 'ACTIVE',
        startedAt: data.startedAt,
        companionId: user?.companionId || null,
        coCompanionId: null,
        duration: 1,
        amount: 0,
        coAmount: null,
        claimedPrice: null,
        paidByDeposit: false,
        pausedAt: null,
        totalPausedSec: 0,
      };
      return {
        ...c,
        orders: [
          { ...order, status: 'CONFIRMED', sessions: [session, ...(order.sessions || []).filter((s: any) => s.id !== data.sessionId)] },
          ...(c.orders || []).filter((o: any) => o.id !== data.orderId),
        ],
      };
    }));
  };
  const isCs = role === 'CS';
  const isAdmin = role === 'ADMIN' || role === 'OWNER';
  const canManage = isCs || isAdmin;
  const canReassign = isAdmin;

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const [searchCode, setSearchCode] = useState('');
  const [sortBy, setSortBy] = useState<string>('createdAt'); // createdAt | totalSpent
  // 封存（老板 2026-10-04）：默认看活跃客户，切到「已封存」看收起来的那批
  const [archivedScope, setArchivedScope] = useState<'active' | 'archived'>('active');
  const [archiveTarget, setArchiveTarget] = useState<Customer | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [archiving, setArchiving] = useState(false);
  const [unarchiveTarget, setUnarchiveTarget] = useState<Customer | null>(null);
  const [unarchiveCompanionId, setUnarchiveCompanionId] = useState<string | undefined>(undefined);
  const [unarchiving, setUnarchiving] = useState(false);

  // Companion: chat, create order, schedule
  const [chatPartner, setChatPartner] = useState<any>(null);
  // 全站只保留一个聊天窗口（AppLayout 里的全局 ChatModal）：页面这一层不再自己弹窗，
  // 只把「要打开谁」转交给全局那一个 —— 否则「客户页的聊天框」和「左侧消息面板的聊天框」
  // 会同时弹出，同一个人出现两个聊天框、也没法统一最小化（老板 2026-10-05）。
  useEffect(() => {
    if (!chatPartner) return;
    window.dispatchEvent(new CustomEvent('open-chat-modal', { detail: chatPartner }));
    setChatPartner(null);
  }, [chatPartner]);
  const [createOrderOpen, setCreateOrderOpen] = useState(false);
  // 客服养客：客户还没决定打的，先在客户管理这一页直接登记（和派单工作台的「添加到工作微信」同一个弹窗）
  const [directAddOpen, setDirectAddOpen] = useState(false);

  const openChat = (record: Customer) => {
    const o = record.orders?.[0];
    // 「沟通」应和订单发布者（客服）聊天，而不是和自己（companionId）聊。
    const csUserId = o?.csUserId;
    setChatPartner({
      conversationId: csUserId || record.id,
      participant: {
        userId: csUserId || record.id,
        username: o?.csUser?.displayName || o?.csUser?.username || '客服',
        displayName: o?.csUser?.displayName,
        avatar: o?.csUser?.avatar,
        role: 'CS',
      },
      orderInfo: encodeOrderInfo(orderInfoTextOf(o), o?.id),
    });
  };
  const [startServicePreFill, setStartServicePreFill] = useState<any>(null);
  const [startServiceOrder, setStartServiceOrder] = useState<{ id?: string; customerId?: string; gameName?: string; mode?: 'first' | 'renew' | 'repurchase'; initialValues?: any; depositBalance?: number } | null>(null);
  const [endServiceTarget, setEndServiceTarget] = useState<{
    sessionId: string;
    orderId: string;
    paidByDeposit?: boolean;
    depositBalance?: number;
    suggestedDeduct?: number;
  } | null>(null);
  const [continueTarget, setContinueTarget] = useState<{
    orderId: string;
    isDouble: boolean;
    mode: 'RENEW' | 'REPURCHASE';
    mainPrice: number;
    coPrice: number;
  } | null>(null);
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [scheduleCustomer, setScheduleCustomer] = useState<Customer | null>(null);
  const [scheduleTime, setScheduleTime] = useState<any>(null);
  const [deleteCustomer, setDeleteCustomer] = useState<Customer | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteScreenshot, setDeleteScreenshot] = useState('');
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [depositCustomer, setDepositCustomer] = useState<Customer | null>(null);
  const [depositAmount, setDepositAmount] = useState<number | null>(null);
  const [depositScreenshot, setDepositScreenshot] = useState('');
  const [depositNote, setDepositNote] = useState('');
  const [depositSubmitting, setDepositSubmitting] = useState(false);
  const [inactiveAccounts, setInactiveAccounts] = useState<Set<string>>(new Set());

  const uploadDepositScreenshot = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    try {
      const { data } = await http.post('/upload/screenshot', fd);
      setDepositScreenshot(data.data?.url || data.url || '');
      message.success('截图已上传');
    } catch {
      message.error('上传失败');
    }
    return false;
  };

  const uploadDeleteScreenshot = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    try {
      const { data } = await http.post('/upload/screenshot', fd);
      setDeleteScreenshot(data.data?.url || data.url || '');
      message.success('截图已上传');
    } catch {
      message.error('上传失败');
    }
    return false;
  };

  const openScheduleModal = (record: Customer) => {
    setScheduleCustomer(record);
    setScheduleTime(null);
    setScheduleModalOpen(true);
  };
  const handleSchedule = async () => {
    if (!scheduleTime || !scheduleCustomer) {
      message.warning('请选择预约时间');
      return;
    }
    try {
      await customersApi.update(scheduleCustomer.id, { scheduledAt: scheduleTime.toISOString() });
      message.success(`已设置预约: ${scheduleTime.format('YYYY-MM-DD HH:mm')}`);
      setScheduleModalOpen(false);
      fetchCustomers();
    } catch (e: any) {
      message.error(extractErrorMessage(e, '设置失败'));
    }
  };
  const cancelPendingSession = async (sessionId: string, orderId?: string, orderType?: string) => {
    try {
      await ordersApi.endSession(sessionId);
      // 复购（REPURCHASE）是新建订单，搭档没接受时把整单也结束，避免卡在「进行中」
      if (orderId && orderType === 'REPURCHASE') {
        try { await ordersApi.complete(orderId); } catch { /* ignore */ }
      }
      message.success('已取消搭档邀请');
      fetchCustomers();
    } catch (e: any) {
      message.error(e?.response?.data?.message || '取消失败');
    }
  };
  const [notesEditing, setNotesEditing] = useState<Record<string, string>>({});
  const [detailCustomer, setDetailCustomer] = useState<Customer | null>(null);
  const saveNotes = (id: string, notes: string) => {
    customersApi
      .update(id, { notes })
      .then(() => {
        message.success('备注已更新');
        fetchCustomers();
      })
      .catch((e: any) => message.error(extractErrorMessage(e, '更新失败')));
  };

  const [modalOpen, setModalOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();
  // ── 重复客户档案清理（同一个微信号建了多条）：老板 / 店长在这里合并 ──
  const [dupGroups, setDupGroups] = useState<any[]>([]);
  const [dupOpen, setDupOpen] = useState(false);
  const [dupChoice, setDupChoice] = useState<Record<string, string>>({});
  const [dupMerging, setDupMerging] = useState('');

  const fetchDuplicates = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const { data } = await customersApi.duplicates();
      const groups: any[] = data.data || [];
      setDupGroups(groups);
      // 默认选中「保留」的那条（服务端已经按「谁身上有活、否则最早的」算好）
      setDupChoice((prev) => {
        const next: Record<string, string> = {};
        for (const g of groups) next[g.wechatId] = prev[g.wechatId] || g.keepId;
        return next;
      });
    } catch {
      // 查重只是清理入口，拉不到就不提示，别影响客户列表
    }
  }, [isAdmin]);

  useEffect(() => {
    fetchDuplicates();
  }, [fetchDuplicates]);

  const mergeGroup = async (group: any) => {
    const keepId = dupChoice[group.wechatId] || group.keepId;
    const sources = (group.customers || []).filter((c: any) => c.id !== keepId);
    setDupMerging(group.wechatId);
    try {
      for (const source of sources) {
        await customersApi.mergeCustomers(source.id, keepId);
      }
      message.success(`已合并 ${sources.length} 条重复档案`);
      await fetchDuplicates();
      fetchCustomers();
    } catch (e: any) {
      message.error(extractErrorMessage(e, '合并失败'));
    } finally {
      setDupMerging('');
    }
  };

  const [reassignModalOpen, setReassignModalOpen] = useState(false);
  const [reassigningCustomer, setReassigningCustomer] = useState<Customer | null>(null);
  const [reassigning, setReassigning] = useState(false);
  const [companionOptions, setCompanionOptions] = useState<CompanionOption[]>([]);
  const [editingCompanion, setEditingCompanion] = useState<string | null>(null);
  const [companionsLoading, setCompanionsLoading] = useState(false);
  const [reassignForm] = Form.useForm();

  const fetchCustomers = useCallback(async (silent = false, force = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const params: any = { sortBy };
      if (archivedScope === 'archived') params.scope = 'archived';
      if (force) params._ = Date.now();
      const { data } = await customersApi.list(params);
      setCustomers(data.data?.items ?? data.data ?? []);
    } catch (err: any) {
      if (!silent) {
        const errorMsg = extractErrorMessage(err, '加载客户列表失败');
        setError(errorMsg);
        message.error(errorMsg);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [sortBy, archivedScope]);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);
  useEffect(() => {
    const onServiceStarted = () => fetchCustomers(false, true);
    window.addEventListener('chunlv:service-started', onServiceStarted);
    return () => window.removeEventListener('chunlv:service-started', onServiceStarted);
  }, [fetchCustomers]);
  useEffect(() => {
    const t = visibleInterval(() => fetchCustomers(true), 120000);
    return () => clearInterval(t);
  }, [fetchCustomers]);
  useEffect(() => {
    if (canReassign) {
      companionsApi
        .list()
        .then(({ data }: any) =>
          setCompanionOptions((data.data || []).map((c: any) => ({ id: c.id, username: c.user?.username || '未知' }))),
        )
        .catch(() => {});
    }
  }, [canReassign]);

  // 加载已弃用的引流账号昵称，用于客户来源追溯时标注「已弃用」
  useEffect(() => {
    trafficAccountApi
      .list('studio')
      .then(({ data }: any) => {
        const inactive = new Set<string>();
        (data.data || []).forEach((a: any) => {
          if (a.status === 'INACTIVE') inactive.add(a.nickname);
        });
        setInactiveAccounts(inactive);
      })
      .catch(() => {});
  }, []);

  const openCreateModal = () => {
    setEditingCustomer(null);
    form.resetFields();
    form.setFieldsValue({ customerType: 'new' });
    setModalOpen(true);
  };
  const openEditModal = (record: Customer) => {
    setEditingCustomer(record);
    form.setFieldsValue({
      wechatId: record.wechatId,
      platform: record.platform,
      platformAccount: record.platformAccount,
      notes: record.notes,
    });
    setModalOpen(true);
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      setSubmitting(true);
      if (editingCustomer) {
        await customersApi.update(editingCustomer.id, values);
        message.success('客户信息已更新');
      } else {
        const res: any = await customersApi.create({
          ...values,
          // 新客户 = 没打过首单，列表只给「开始首单」；老客户 = 直接走「复购」。
          isLegacy: values.customerType === 'old',
        });
        const createdId = res?.data?.data?.id;
        // 老板 2026-10-04：老客户手里还剩没打完的存单，陪玩录入客户时就能一起填上，
        // 走的是同一个客户存单接口（depositBalance），财务那边「未打存单预留」立刻同步。
        const deposit = Number(values.depositAmount || 0);
        if (createdId && deposit > 0) {
          await customersApi.createDeposit(createdId, {
            amount: deposit,
            note: '陪玩录入客户时登记：老客剩余存单余额',
          });
          message.success(`客户已创建，存单余额 ¥${deposit} 已记入`);
        } else {
          message.success('客户已创建');
        }
      }
      setModalOpen(false);
      form.resetFields();
      fetchCustomers();
    } catch (err: any) {
      if (err?.errorFields) return;
      message.error(extractErrorMessage(err, '操作失败'));
    } finally {
      setSubmitting(false);
    }
  };

  // 封存（老板 2026-10-04）：客户一直没通过、小红书也不回 → 收起来，以后再换人加
  const handleArchive = async () => {
    if (!archiveTarget) return;
    setArchiving(true);
    try {
      await customersApi.archive(archiveTarget.id, archiveReason);
      message.success('已封存，可在「已封存」里解封换人');
      setArchiveTarget(null);
      setArchiveReason('');
      fetchCustomers();
    } catch (err: any) {
      message.error(extractErrorMessage(err, '封存失败'));
    } finally {
      setArchiving(false);
    }
  };

  const handleUnarchive = async () => {
    if (!unarchiveTarget) return;
    setUnarchiving(true);
    try {
      await customersApi.unarchive(unarchiveTarget.id, unarchiveCompanionId);
      message.success('已解封');
      setUnarchiveTarget(null);
      setUnarchiveCompanionId(undefined);
      fetchCustomers();
    } catch (err: any) {
      message.error(extractErrorMessage(err, '解封失败'));
    } finally {
      setUnarchiving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await customersApi.delete(id);
      message.success('客户已删除');
      fetchCustomers();
    } catch (err: any) {
      message.error(extractErrorMessage(err, '删除失败'));
    }
  };

  const openReassignModal = async (record: Customer) => {
    setReassigningCustomer(record);
    reassignForm.resetFields();
    setReassignModalOpen(true);
    setCompanionsLoading(true);
    try {
      const { data } = await companionsApi.list();
      const raw = data.data ?? [];
      setCompanionOptions(raw.map((c: any) => ({ id: c.id, username: c.user?.username ?? '未知' })));
    } catch {
      message.warning('加载陪玩列表失败');
    } finally {
      setCompanionsLoading(false);
    }
  };

  const handleReassign = async () => {
    try {
      const values = await reassignForm.validateFields();
      if (!reassigningCustomer) return;
      setReassigning(true);
      await customersApi.reassign(reassigningCustomer.id, values.companionId);
      if (values.note) await customersApi.update(reassigningCustomer.id, { notes: `[归属调整] ${values.note}` });
      message.success('已重新分配');
      setReassignModalOpen(false);
      reassignForm.resetFields();
      fetchCustomers();
    } catch (err: any) {
      if (err?.errorFields) return;
      message.error(extractErrorMessage(err, '归属调整失败'));
    } finally {
      setReassigning(false);
    }
  };

  // 客户管理表的列。历史：12 列（1770px）→ 合并成 8 列上下两行（1174px）→ 现在**一格一行**（976px）。
  // 老板 2026-09-28：所有信息不要分两层显示、该把字体调小就调小、别花里胡哨 ——
  // 一个格子只放一行（主信息深色，次要信息 11px 灰字用「·」跟在后面），长了自动省略号、
  // 鼠标停上去看完整内容；彩色标签块全部去掉（状态 / 存单 / 预约改成彩色文字），累计消费不再用红色。
  // 客服默认窗口（1320 宽 → 表格可用 991px）一屏放得下、不用左右拖。
  // 客户状态用彩色文字代替彩色标签块（和订单管理的状态列同一种做法）
  const CUSTOMER_STATUS_TEXT_COLOR: Record<string, string> = {
    ACTIVE: SEMANTIC.successDeep,
    FOLLOW_UP: SEMANTIC.infoDeep,
    LOST: SEMANTIC.dangerMid,
    PENDING_DEVELOPMENT: SEMANTIC.warningDeep,
  };

  const columns: any[] = [
    {
      title: '客户编号 / 微信号',
      dataIndex: 'customerCode',
      key: 'customerCode',
      ...CUSTOMER_CODE_COLUMN,
      render: (code: string, record: Customer) => {
        const cf = record.orders?.[0]?.customFields || {};
        const sub = [record.wechatId || '-', !isCompanion && cf.customerNickname ? cf.customerNickname : '']
          .filter(Boolean)
          .join(' · ');
        const deposit =
          Number(record.depositBalance) > 0 ? `存单 ¥${Number(record.depositBalance).toFixed(0)}` : '';
        const scheduled = record.scheduledAt
          ? (() => {
              const d = new Date(record.scheduledAt);
              const pad = (n: number) => String(n).padStart(2, '0');
              return `预约 ${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
            })()
          : '';
        const archived = record.archivedAt
          ? `已封存 ${String(record.archivedAt).slice(5, 10)}`
          : '';
        const tail = [deposit, scheduled, archived].filter(Boolean).join(' · ');
        const serving = !!servingSessionOf(record, myCompanionId, endedSessionIds);
        return (
          <div
            style={{ ...CELL_ONE_LINE, position: 'relative', paddingRight: serving ? 56 : undefined }}
            title={[code, sub, tail].filter(Boolean).join(' · ')}
          >
            <Text strong>{code}</Text>
            <span style={CELL_SUB_TEXT}>· {sub}</span>
            {tail && <span style={{ ...CELL_SUB_TEXT, color: SEMANTIC.infoDeep }}>· {tail}</span>}
            {serving && <span className="chunlv-serving-mark">服务中</span>}
          </div>
        );
      },
    },
    {
      title: '最近订单',
      key: 'lastOrder',
      width: FIELD_WIDTH.lastOrder,
      render: (_: any, r: any) => {
        const o = r.orders?.[0];
        if (!o) return <Text type="secondary">-</Text>;
        const cf = o.customFields || {};
        // 只留「金额 · 类型」两件最要紧的：机密 / 双陪 / 时长在订单管理表和详情弹窗里都能看到，
        // 挤在这里只会把游戏名顶成省略号（老板 2026-09-28：别浪费空间、别乱）
        const bits = [`¥${Number(o.amount).toFixed(0)}`, orderTypeConfig[o.type]?.label || o.type].filter(Boolean);
        return (
          <div style={CELL_ONE_LINE} title={`${o.gameName} · ${bits.join(' · ')}`}>
            <Text strong>{o.gameName}</Text>
            <span style={CELL_SUB_TEXT}>· {bits.join(' · ')}</span>
          </div>
        );
      },
    },
    {
      // 「来源 / 引流账号」：字段名和取值都跟订单管理表、订单详情弹窗、抢单池那一行同一份口径
      // （constants/orderFields.ts）—— 以前这个表头写「来源 / 账号」，订单表里写「引流账号」，
      // 同一个数据两个名字（老板 2026-09-30「每个页面都显示的不一样」）。
      // 来源平台（小红书 / 抖音…）和引流账号都不给陪玩看（老板 2026-09-29「陪玩端 隐藏 客户小红书信息」）。
      title: `${ORDER_FIELD_LABELS.customerSource} / ${ORDER_FIELD_LABELS.customerSourceAccount}`,
      key: 'source',
      width: FIELD_WIDTH.sourceTime,
      render: (_: any, r: any) => {
        if (!canSeeCustomerSource(r, user)) return <Text type="secondary">-</Text>;
        const latest = r.orders?.[0] || {};
        const source = orderFieldText(latest, 'customerSource');
        const account = orderFieldText(latest, 'customerSourceAccount');
        if (!source && !account) return <Text type="secondary">-</Text>;
        const deprecated = !!account && inactiveAccounts.has(account);
        const text = [source, account].filter(Boolean).join(' · ');
        return (
          <div style={CELL_ONE_LINE} title={text + (deprecated ? '（该来源账号已弃用）' : '')}>
            <span>{text}</span>
            {deprecated && <span style={{ ...CELL_SUB_TEXT, color: TEXT.tertiary }}>已弃用</span>}
          </div>
        );
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: FIELD_WIDTH.status,
      render: (s: string) => {
        const cfg = customerStatusConfig[s];
        return (
          <span style={{ color: CUSTOMER_STATUS_TEXT_COLOR[s] || TEXT.heading }}>{cfg?.label || s || '-'}</span>
        );
      },
    },
    {
      // 原来「所用微信」和「陪玩」各占一列（100 + 110px），两条都是短信息，现在并成一行
      title: `${ORDER_FIELD_LABELS.mainCompanion} / ${ORDER_FIELD_LABELS.workWechat}`,
      key: 'companion',
      width: FIELD_WIDTH.companionWechat,
      render: (_: any, r: Customer) => {
        const wo: any = r.orders?.[0]?.customFields;
        const wx = wo?.workWechatName || (wo?.workWechatId ? wo.workWechatId.slice(0, 8) : '');
        const name = r.companion?.user?.username;
        return (
          <div style={CELL_ONE_LINE} title={[name || '未分配', wx].filter(Boolean).join(' · ')}>
            <span style={{ color: name ? undefined : TEXT.tertiary }}>{name || '未分配'}</span>
            {wx && <span style={CELL_SUB_TEXT}>· {wx}</span>}
          </div>
        );
      },
    },
    {
      // 原来「最近跟进」和「累计消费」各占一列（120 + 120px），现在并成一行：
      // 累计消费深色（要一眼看到），后面跟最近一次跟进的时间 + 内容摘要
      title: '跟进 / 累计',
      key: 'followUp',
      width: FIELD_WIDTH.followUpSpent,
      render: (_: any, r: Customer) => {
        const latest = r.followUps?.[0];
        const spent = `¥${Number(r.totalSpent ?? 0).toFixed(1)}`;
        const when = latest
          ? (() => {
              const d = new Date(latest.createdAt);
              return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            })()
          : '';
        const note = latest ? latest.content || '' : '未跟进';
        return (
          <div style={CELL_ONE_LINE} title={[spent, when, note].filter(Boolean).join(' · ')}>
            <span style={CELL_MAIN_TEXT}>{spent}</span>
            <span style={CELL_SUB_TEXT}>· {when ? when + ' ' : ''}{note}</span>
          </div>
        );
      },
    },
    {
      title: '备注',
      key: 'notes',
      width: FIELD_WIDTH.notes,
      render: (_: any, r: Customer) =>
        isCompanion ? (
          <Input
            size="small"
            placeholder="输入备注"
            value={notesEditing[r.id] ?? r.notes ?? ''}
            onChange={(e) => setNotesEditing((prev) => ({ ...prev, [r.id]: e.target.value }))}
            onBlur={() => {
              const v = notesEditing[r.id];
              if (v !== undefined && v !== r.notes) saveNotes(r.id, v);
            }}
            onPressEnter={(e: any) => {
              e.target.blur();
            }}
          />
        ) : (
          <div style={CELL_ONE_LINE} title={r.notes || ''}>{r.notes || '-'}</div>
        ),
    },
  ];

  if (isCompanion) {
    columns.push({
      title: '操作',
      key: 'actions',
      ...ACTIONS_COLUMN_COMPANION,
      render: (_: unknown, record: Customer) => {
        return (
          // 陪玩端操作按钮多（沟通 / 首单 / 发布订单 / 预约 / 存单），原来一行铺开会把表格顶宽、
          // 最右边那个按钮被切掉；这里在固定列宽内自动换行。
          <Space size={4} wrap style={{ maxWidth: '100%' }}>
          {(() => {
            const grabbed = record.orders?.find(
              (o: any) =>
                (o.status === 'GRABBED' || o.status === 'CONFIRMED') &&
                !(o.sessions ?? []).some((s: any) => s.startedAt || s.status === 'ACTIVE'),
            );
            const firstDone = hasFirstOrder(record);
            // 只算「真动过」的单：退款 / 取消掉的单不算（那种情况他还是新客，该给「开始首单」）
            const hasAnyOrder = (record.orders ?? []).some((o: any) => o.status !== 'CANCELLED');
            const hasDeposit = Number(record.depositBalance) > 0;
            const balance = Number(record.depositBalance) || 0;
            // 「有始有终」：续单只有一次，续单打完就进入复购；复购按钮以后一直保留。
            const allOrders = record.orders ?? [];
            const hasRenewed =
              allOrders.some((o: any) => o.type === 'RENEW') ||
              allOrders.some((o: any) => (o.sessions ?? []).some((s: any) => Number(s.seq) >= 2));
            const hasRepurchased = allOrders.some((o: any) => o.type === 'REPURCHASE');
            // 正在计时时只显示「服务中」，不能再点续单 / 复购。
            const activeSession = allOrders
              .flatMap((o: any) => o.sessions ?? [])
              .find((s: any) => s.status === 'ACTIVE' && s.startedAt && sessionIsMine(s));

            // 陪玩自己录入的客户，开场时新客老客他自己知道，所以三条路一起给他：
            //   真新客 → 点「开始首单」；本来就是老客（还有没打完的存单）→ 直接点「续单 / 复购 / 存单」。
            // 只要动过其中一条（开过单 / 记过存单），下面别的分支就会接管，「开始首单」自动收起来。
            const startFresh = (m: 'first' | 'renew' | 'repurchase') => {
              setStartServiceOrder({
                customerId: record.id,
                gameName: record.orders?.[0]?.gameName,
                mode: m,
                depositBalance: balance,
              });
            };

            if (grabbed?.id) {
              return (
                <Button
                  type="primary"
                  size="small"
                  onClick={() =>
                    setStartServiceOrder({
                      id: grabbed.id,
                      gameName: grabbed.gameName,
                      mode: 'first',
                      depositBalance: balance,
                      initialValues: {
                        claimPrice: grabbed.amount || null,
                        claimDuration: grabbed.duration || 1,
                        claimMode: grabbed.customFields?.deltaMission || '机密',
                      },
                    })
                  }
                >
                  开始服务
                </Button>
              );
            }
            // 正在计时：不再显示续单 / 复购，避免一边打一边又开一段。
            if (activeSession) {
              return <Text type="secondary">服务中</Text>;
            }
            // 从没动过这个客户（没单、没存单）→ 新客老客都给，让他自己挑。
            if (!hasAnyOrder && !hasDeposit && !firstDone) {
              return (
                <>
                  <Button type="primary" size="small" onClick={() => startFresh('first')}>
                    开始服务
                  </Button>
                </>
              );
            }
            // 首单打完、同一营业日内、还没续过：只给一次「续单」。
            if (canRenewNow(record) && !hasRenewed && !hasRepurchased) {
              return (
                <Button type="primary" size="small" onClick={() => startFresh('renew')}>
                  开始服务
                </Button>
              );
            }
            // 续单打完 / 过了营业日 / 已经复购过：以后一直只给「复购」。
            return (
              <Button type="primary" size="small" onClick={() => startFresh('repurchase')}>
                开始服务
              </Button>
            );
          })()}
          {(() => {
            const activeOrder =
              record.orders?.find((o: any) => o.sessions?.some((s: any) => s.status === 'ACTIVE' && s.startedAt)) ||
              record.orders?.find((o: any) => o.status === 'CONFIRMED') ||
              record.orders?.find(
                (o: any) =>
                  o.status === 'GRABBED' &&
                  o.sessions?.some((s: any) => s.status === 'ACTIVE' && !s.startedAt && s.coCompanionId),
              );
            const activeSession = (activeOrder?.sessions?.find((s: any) => s.status === 'ACTIVE' && s.startedAt && sessionIsMine(s))
              || activeOrder?.sessions?.find((s: any) => s.status === 'ACTIVE' && sessionIsMine(s)));
            if (!activeOrder || !activeSession) return null;
            if (activeSession.startedAt) {
              return (
                <Space size={4}>
                  {activeSession.pausedAt ? (
                    <Tag color="orange">暂停中</Tag>
                  ) : (
                    <>
                      <Tag color="blue">服务中</Tag>
                      <ServiceTimer startedAt={activeSession.startedAt} />
                    </>
                  )}
                  {activeSession.pausedAt ? (
                    <Button
                      size="small"
                      type="primary"
                      onClick={async () => {
                        try {
                          await ordersApi.resumeSession(activeSession.id);
                          (window as any).electronAPI?.sessionResume?.();
                          message.success('已继续服务');
                          fetchCustomers();
                        } catch (e: any) {
                          message.error(extractErrorMessage(e, '继续失败'));
                        }
                      }}
                    >
                      继续
                    </Button>
                  ) : (
                    <Button
                      size="small"
                      onClick={async () => {
                        try {
                          await ordersApi.pauseSession(activeSession.id);
                          (window as any).electronAPI?.sessionPause?.();
                          message.success('已暂停，暂停期间不计算服务时长');
                          fetchCustomers();
                        } catch (e: any) {
                          message.error(extractErrorMessage(e, '暂停失败'));
                        }
                      }}
                    >
                      暂停
                    </Button>
                  )}
                  {!activeSession.pausedAt && (
                    <Button
                      size="small"
                      onClick={() => setContinueTarget({
                        orderId: activeOrder.id,
                        isDouble: !!activeSession.coCompanionId,
                        mode: 'RENEW',
                        mainPrice: Number(activeSession.claimedPrice || ((activeSession as any).duration ? (activeSession as any).amount / (activeSession as any).duration : 0)) || 0,
                        coPrice: Number(activeSession.coAmount || 0) || 0,
                      })}
                    >
                      继续服务
                    </Button>
                  )}
                  <Button
                    size="small"
                    danger
                    onClick={() => {
                      // 存单付款的：预填「实际时长 × 单价」，陪玩觉得不对可以直接改成自己的数
                      // （老板 2026-10-04：「有时候你统计的并不准，以陪玩自己输入的为准吧」）
                      const startedMs = activeSession.startedAt
                        ? new Date(activeSession.startedAt).getTime()
                        : Date.now();
                      let sec = Math.max(
                        0,
                        (Date.now() - startedMs) / 1000 - (activeSession.totalPausedSec || 0),
                      );
                      if (activeSession.pausedAt) {
                        sec = Math.max(0, sec - (Date.now() - new Date(activeSession.pausedAt).getTime()) / 1000);
                      }
                      const unit = Number(activeSession.claimedPrice) || 0;
                      setEndServiceTarget({
                        sessionId: activeSession.id,
                        orderId: activeOrder.id,
                        paidByDeposit: !!activeSession.paidByDeposit,
                        depositBalance: Number(record.depositBalance) || 0,
                        suggestedDeduct: unit > 0 && sec > 0 ? Math.round((sec / 3600) * unit * 100) / 100 : 0,
                      });
                    }}
                  >
                    结束服务
                  </Button>
                </Space>
              );
            }
            // 双陪：搭档还没接受。不能只显示一句「等待搭档接受」把主陪卡死：
            // 主陪可以重新邀请、直接按单陪开打，或者客户不打了直接结束。
            return (
              <Space size={4} wrap>
                <Tag color="orange">等待搭档接受</Tag>
                <Button
                  size="small"
                  onClick={async () => {
                    try {
                      await ordersApi.broadcastPartnerInvite(activeSession.id);
                      message.success('已重新广播邀请搭档');
                      fetchCustomers();
                    } catch (e: any) {
                      message.error(extractErrorMessage(e, '重新邀请失败'));
                    }
                  }}
                >
                  重新邀请
                </Button>
                <Button
                  size="small"
                  type="primary"
                  onClick={async () => {
                    try {
                      await ordersApi.startSingleSession(activeSession.id, {
                        claimedMode: activeSession.claimedMode || '机密',
                        claimedPrice: Number(activeSession.claimedPrice) || 35,
                        duration: Number(activeSession.duration) || 1,
                        useDeposit: !!activeSession.paidByDeposit,
                      });
                      (window as any).electronAPI?.sessionWatch?.(activeSession.id);
                      message.success('已按单陪开始，计时和结束服务入口已开启');
                      fetchCustomers();
                    } catch (e: any) {
                      message.error(extractErrorMessage(e, '开始单陪失败'));
                    }
                  }}
                >
                  开始单陪
                </Button>
                <Button
                  size="small"
                  danger
                  onClick={() => {
                    setEndServiceTarget({
                      sessionId: activeSession.id,
                      orderId: activeOrder.id,
                      paidByDeposit: !!activeSession.paidByDeposit,
                      depositBalance: Number(record.depositBalance) || 0,
                      suggestedDeduct: 0,
                    });
                  }}
                >
                  结束服务
                </Button>
              </Space>
            );
          })()}
          <Button size="small" onClick={() => {
            setDepositCustomer(record);
            setDepositAmount(null);
            setDepositScreenshot('');
            setDepositNote('');
          }}>
            存单
          </Button>
          </Space>
        );
      },
    });
  } else {
    columns.push({
      title: '操作',
      key: 'actions',
      ...ACTIONS_COLUMN,
      render: (_: unknown, record: Customer) => (
        <Space size={4}>
          {canReassign && (
            <Button type="link" size="small" onClick={() => openReassignModal(record)}>
              归属调整
            </Button>
          )}
          {canManage && (
            <Button type="link" size="small" onClick={() => openEditModal(record)}>
              编辑
            </Button>
          )}
          {isAdmin && !record.archivedAt && (
            <Tooltip title="客户一直没通过、小红书也不回：先收起来，以后在「已封存」里解封换人加（档案订单都留着）">
              <Button
                type="link"
                size="small"
                onClick={() => {
                  setArchiveReason('');
                  setArchiveTarget(record);
                }}
              >
                封存
              </Button>
            </Tooltip>
          )}
          {isAdmin && record.archivedAt && (
            <Tooltip title="回到活跃客户列表，可顺手换一个陪玩再试一次">
              <Button
                type="link"
                size="small"
                onClick={() => {
                  setUnarchiveCompanionId(undefined);
                  setUnarchiveTarget(record);
                }}
              >
                解封
              </Button>
            </Tooltip>
          )}
          {isAdmin && (
            <Popconfirm
              title="确定删除该客户？"
              onConfirm={() => handleDelete(record.id)}
              okText="确定"
              cancelText="取消"
            >
              <Button type="link" size="small" danger>
                删除
              </Button>
            </Popconfirm>
          )}
        </Space>
      ),
    });
  }

  // 陪玩抢到单 / 添加成功后，客户管理最上方直接把「待开始服务」的订单资料摊开：
  // 房间码、客户微信、游戏ID、客服微信、备注都在这里，不用再返回订单页找。
  const pendingStartItems = isCompanion
    ? customers.flatMap((c: Customer) => (c.orders || [])
        .filter((o: any) => (o.status === 'GRABBED' || o.status === 'CONFIRMED')
          && !(o.sessions || []).some((s: any) => s.startedAt || s.status === 'ACTIVE'))
        .map((o: any) => ({ customer: c, order: o })))
    : [];

  return (
    <ConfigProvider locale={zhCN}>
      <div>
        <PageHeader
          title="客户管理"
          subtitle={isCompanion ? '管理我的客户信息' : undefined}
          extra={
            <Space>
              {!isCompanion && (
                <Radio.Group
                  value={archivedScope}
                  onChange={(e) => setArchivedScope(e.target.value)}
                  optionType="button"
                  buttonStyle="solid"
                  options={[
                    { label: '活跃客户', value: 'active' },
                    { label: '已封存', value: 'archived' },
                  ]}
                />
              )}
              <Select
                value={sortBy}
                onChange={(v) => setSortBy(v)}
                style={{ width: 140 }}
                placeholder="排序"
                options={[
                  { label: '添加时间', value: 'createdAt' },
                  { label: '消费高低', value: 'totalSpent' },
                ]}
              />
              <Input.Search
                placeholder={!isCompanion ? '搜索微信号/编号/昵称/来源' : '搜索编号/微信号/昵称/房间码'}
                value={searchCode}
                onChange={(e) => setSearchCode(e.target.value)}
                style={{ width: 200 }}
                allowClear
              />
              <Button icon={React.createElement(ReloadOutlined)} onClick={() => fetchCustomers()} loading={loading}>
                刷新
              </Button>
              {/* 老板 2026-09-29：养客入口在客户管理也要点得到 —— 客户现在不打、先把微信加上的走这里，
                  登记进「工作微信客户」，客服持续跟，谈好了从那一页直接派单。 */}
              {canManage && (
                <Tooltip title="客户还没决定打、先加上微信的走这里：只进工作微信客户，不打扰陪玩">
                  <Button type="primary" icon={React.createElement(PlusOutlined)} onClick={() => setDirectAddOpen(true)}>
                    添加到工作微信
                  </Button>
                </Tooltip>
              )}
              {(canManage || isCompanion) && (
                <Button icon={React.createElement(PlusOutlined)} onClick={openCreateModal}>
                  新建客户
                </Button>
              )}
            </Space>
          }
        />
        <AnnouncementBar slot="customers" />
        {isCompanion && pendingStartItems.length > 0 ? (
          <Card
            size="small"
            style={{ marginBottom: 12, borderColor: '#ffd591', background: '#fffaf2' }}
            title={<span>待开始服务（{pendingStartItems.length} 单）<span style={{ fontWeight: 400, fontSize: 12, color: TEXT.secondary, marginLeft: 8 }}>房间码 / 客户微信 / 游戏ID / 备注都在这里，核对后直接点开始服务</span></span>}
          >
            {pendingStartItems.map(({ customer, order }) => {
              const cf = order.customFields || {};
              const roomCode = String(cf.customerRoomCode || '').trim();
              const custWechat = String(cf.customerWechat || customer.wechatId || '').trim();
              const nickname = String(cf.customerNickname || customer.wechatId || customer.customerCode || '').trim();
              const csWechat = String(cf.csWorkWechatName || cf.workWechatName || '').trim();
              const gameId = String(cf.customerGameId || '').trim();
              const yy = String(cf.customerYy || '').trim();
              const kook = String(cf.customerPlatformAccount || '').trim();
              const note = String(cf.deltaNote || order.notes || '').trim();
              return (
                <div key={order.id} style={{ padding: '10px 0', borderBottom: '1px dashed #ffe2b8' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Tag color="orange" style={{ marginInlineEnd: 0 }}>待开始</Tag>
                    <b style={{ fontSize: 15 }}>{order.gameName || '游戏'}</b>
                    <span>订单 {order.orderCode || order.id?.slice(0, 8) || '-'}</span>
                    <span>客户：{nickname || '—'}</span>
                    <span>金额：¥{Number(order.amount || 0)} · 时长：{order.duration || 1} 小时</span>
                    <span style={{ color: TEXT.secondary }}>来源：{String(cf.customerSource || customer.platform || '—')} / {String(cf.customerSourceAccount || customer.platformAccount || '—')}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 6, fontSize: 13 }}>
                    <span>房间码：<b style={{ color: roomCode ? '#1677ff' : TEXT.tertiary, fontSize: 15 }}>{roomCode || '未填写'}</b></span>
                    <span>客户微信：<b>{custWechat || '—'}</b></span>
                    <span>微信ID备注：{String(cf.customerWechatRemark || '—')}</span>
                    <span>游戏ID：{gameId || '—'}</span>
                    {yy ? <span>YY号：{yy}</span> : null}
                    {kook ? <span>KOOK号：{kook}</span> : null}
                    <span>客服微信：{csWechat || '—'}</span>
                    <span>客户账号ID：{String(cf.customerAccountId || '—')}</span>
                  </div>
                  {note ? <div style={{ marginTop: 6, fontSize: 13 }}>备注：<span style={{ color: SEMANTIC.warningDeep }}>{note}</span></div> : null}
                  <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                    <Button
                      type="primary"
                      size="small"
                      onClick={() => setStartServiceOrder({
                        id: order.id,
                        gameName: order.gameName,
                        mode: 'first',
                        depositBalance: Number(customer.depositBalance) || 0,
                        initialValues: {
                          claimPrice: order.amount || null,
                          claimDuration: order.duration || 1,
                          claimMode: cf.deltaMission || '机密',
                        },
                      })}
                    >
                      开始服务
                    </Button>
                    <Button size="small" onClick={() => navigate(`/companion/orders?orderId=${order.id}`)}>查看订单</Button>
                  </div>
                </div>
              );
            })}
          </Card>
        ) : null}
        <Tabs
          defaultActiveKey="list"
          items={[
            {
              key: 'list',
              label: '客户列表',
              children: (
                <>
                  {error && <ErrorBanner message={error} onRetry={fetchCustomers} />}
                  {/* 重复客户档案：同一个微信号建了多条（发单丢客户ID的老毛病留下的），
                      老板 2026-09-29：这一轮清干净。只有老板 / 店长看得到。 */}
                  {isAdmin && dupGroups.length > 0 && (
                    <Alert
                      type="warning"
                      showIcon
                      style={{ marginBottom: 12 }}
                      message={`发现 ${dupGroups.length} 组重复客户档案（同一个微信号建了多条）`}
                      description="合并只保留一条：这条的订单、跟进、存单、客户资料会转到保留的那条，多余那条删掉（备注拼起来、金额相加，不丢信息）。"
                      action={
                        <Button size="small" type="primary" onClick={() => setDupOpen(true)}>
                          去合并
                        </Button>
                      }
                    />
                  )}
                  {loading && customers.length === 0 ? (
                    <TableSkeleton columns={6} rows={5} />
                  ) : (
                    <Card size="small" style={{ overflow: 'auto' }}>
                      <AutoFilterTable
                        className="data-table"
                        size="small"
                        columns={columns}
                        dataSource={customers.filter(
                          (c: Customer) => {
                            if (!searchCode) return true;
                            const q = searchCode.toLowerCase();
                            if (isCompanion) {
                              // 老板 2026-10-11：「订单管理点了添加成功，在客户管理找不到这个客户」——
                              // 陪玩端的搜索原来只认 客户编号 / 微信号，输昵称或房间码一律搜不到。
                              // 昵称 / 客户账号ID / 房间码 都在那单的 customFields 里，一起算进来。
                              const cf0 = c.orders?.[0]?.customFields || {};
                              return (
                                (c.customerCode || '').toLowerCase().includes(q) ||
                                (c.wechatId || '').toLowerCase().includes(q) ||
                                String(cf0.customerNickname || '').toLowerCase().includes(q) ||
                                String(cf0.customerAccountId || '').toLowerCase().includes(q) ||
                                String(cf0.customerRoomCode || '').toLowerCase().includes(q)
                              );
                            }
                            const cf = c.orders?.[0]?.customFields || {};
                            const hay = [
                              c.customerCode,
                              c.wechatId,
                              c.platformAccount,
                              cf.customerNickname,
                              cf.customerSource,
                              cf.customerSourceAccount,
                              cf.customerAccountId,
                            ]
                              .filter(Boolean)
                              .join(' ')
                              .toLowerCase();
                            return hay.includes(q);
                          },
                        )}
                        rowKey="id"
                        loading={loading}
                        rowClassName={(record: any) => (servingSessionOf(record as Customer, myCompanionId, endedSessionIds) ? 'chunlv-row-serving' : '')}
                        onRow={(record: any) => ({
                          style: { cursor: 'pointer' },
                          onClick: (e: React.MouseEvent) => {
                            if (isRowClickIgnored(e)) return;
                            setDetailCustomer(record);
                          },
                        })}
                        style={TABLE_STYLE}
                        scroll={{
                          x: isCompanion
                            ? sumWidths(CUSTOMER_TABLE_KEYS_COMPANION)
                            : sumWidths(CUSTOMER_TABLE_KEYS),
                        }}
                        locale={{ emptyText: '暂无客户数据' }}
                        pagination={{ pageSize: 20, showSizeChanger: true, showTotal: (t: number) => `共 ${t} 条` }}
                      />
                    </Card>
                  )}
                </>
              ),
            },
            ...(isCompanion
              ? [{ key: 'tracking', label: '我的追踪', children: <CompanionTrackingPanel /> }]
              : [{ key: 'tracking', label: '客户追踪中心', children: <CustomerTrackingCenter /> }]),
          ]}
        />
        <Modal
          title={editingCustomer ? '编辑客户' : '新建客户'}
          open={modalOpen}
          onOk={handleSubmit}
          onCancel={() => {
            setModalOpen(false);
            form.resetFields();
          }}
          confirmLoading={submitting}
          okText="保存"
          cancelText="取消"
          destroyOnClose
        >
          <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
            {!editingCustomer && (
              <Form.Item name="customerType" label="客户类型" initialValue="new">
                <Radio.Group>
                  <Radio value="new">新客户（从开始首单开始）</Radio>
                  <Radio value="old">老客户（直接走复购）</Radio>
                </Radio.Group>
              </Form.Item>
            )}
            <Form.Item name="wechatId" label="微信号" rules={[{ required: true, message: '请输入微信号' }]}>
              <Input placeholder="请输入微信号" />
            </Form.Item>
            <Form.Item name="platform" label="平台" rules={[{ required: true, message: '请选择平台' }]}>
              <Select placeholder="请选择平台">
                {platformOptions.map((opt) => (
                  <Option key={opt.value} value={opt.value}>
                    {opt.label}
                  </Option>
                ))}
              </Select>
            </Form.Item>
            <Form.Item name="platformAccount" label="平台账号">
              <Input placeholder="请输入平台账号" />
            </Form.Item>
            {!editingCustomer && (
              <Form.Item
                name="depositAmount"
                label="客户存单余额（元）"
                tooltip="老客户手里还有没打完的存单就填在这里，以后打单可以直接用存单付款、按实际时长扣；新客户留空。"
              >
                <InputNumber
                  min={0}
                  step={10}
                  suffix="元"
                  style={{ width: '100%' }}
                  placeholder="老客剩下没打完的存单就填，新客户留空"
                />
              </Form.Item>
            )}
            <Form.Item name="notes" label="备注">
              <Input.TextArea rows={3} placeholder="请输入备注信息" />
            </Form.Item>
          </Form>
        </Modal>

        <Modal
          title="封存客户"
          open={!!archiveTarget}
          onOk={handleArchive}
          onCancel={() => {
            setArchiveTarget(null);
            setArchiveReason('');
          }}
          confirmLoading={archiving}
          okText="确认封存"
          cancelText="取消"
          destroyOnClose
        >
          <p style={{ marginTop: 8 }}>
            把 <Text strong>{archiveTarget?.wechatId || archiveTarget?.customerCode}</Text> 收起来？
            档案、订单、业绩、跟进记录全都保留，只是不再出现在活跃客户里；
            以后想再试一次，可以在「已封存」里解封、顺手换一个陪玩加。
          </p>
          <Input.TextArea
            rows={3}
            value={archiveReason}
            onChange={(e) => setArchiveReason(e.target.value)}
            placeholder="封存原因（可不填）：例如 客户一直没通过、小红书也不回"
          />
        </Modal>

        <Modal
          title="解封客户"
          open={!!unarchiveTarget}
          onOk={handleUnarchive}
          onCancel={() => {
            setUnarchiveTarget(null);
            setUnarchiveCompanionId(undefined);
          }}
          confirmLoading={unarchiving}
          okText="确认解封"
          cancelText="取消"
          destroyOnClose
        >
          <p style={{ marginTop: 8 }}>
            把 <Text strong>{unarchiveTarget?.wechatId || unarchiveTarget?.customerCode}</Text> 放回活跃客户列表。
            {unarchiveTarget?.archivedReason ? `（封存原因：${unarchiveTarget.archivedReason}）` : ''}
          </p>
          <p style={{ marginBottom: 8 }}>要不要顺手换一个陪玩再试一次？（不选就还是原来那位）</p>
          <Select
            allowClear
            style={{ width: '100%' }}
            placeholder="保持原陪玩 / 选一个新陪玩"
            loading={companionsLoading}
            value={unarchiveCompanionId}
            onChange={(v) => setUnarchiveCompanionId(v)}
            options={companionOptions.map((c) => ({ label: c.username, value: c.id }))}
          />
        </Modal>

        <Modal
          title="归属调整"
          open={reassignModalOpen}
          onOk={handleReassign}
          onCancel={() => {
            setReassignModalOpen(false);
            reassignForm.resetFields();
          }}
          confirmLoading={reassigning}
          okText="确认调整"
          cancelText="取消"
          destroyOnClose
        >
          <Form form={reassignForm} layout="vertical" style={{ marginTop: 16 }}>
            <p>
              将客户 <Text strong>{reassigningCustomer?.customerCode}</Text> 重新分配给：
            </p>
            <Form.Item name="companionId" rules={[{ required: true, message: '请选择陪玩' }]}>
              <Select
                placeholder="请选择陪玩"
                loading={companionsLoading}
                options={companionOptions.map((c) => ({ label: c.username, value: c.id }))}
              />
            </Form.Item>
            <Form.Item name="note" label="备注">
              <Input.TextArea rows={3} placeholder="请填写归属调整原因" />
            </Form.Item>
          </Form>
        </Modal>
        <CreateOrderModal
          open={createOrderOpen}
          onClose={() => {
            setCreateOrderOpen(false);
            setStartServicePreFill(null);
          }}
          onCreated={() => {
            fetchCustomers();
            setStartServicePreFill(null);
          }}
          userId={user?.id}
          customerPreFill={startServicePreFill}
        />
        {/* 客服在客户管理里直接登记「先加微信、慢慢跟」的客户（和派单工作台同一个弹窗） */}
        <CreateOrderModal
          open={directAddOpen}
          directAddMode
          onClose={() => setDirectAddOpen(false)}
          onCreated={() => {
            setDirectAddOpen(false);
            fetchCustomers();
          }}
          userId={user?.id}
        />
        <StartServiceModal
          open={!!startServiceOrder}
          orderId={startServiceOrder?.id ?? null}
          customerId={startServiceOrder?.customerId ?? null}
          gameName={startServiceOrder?.gameName}
          mode={startServiceOrder?.mode}
          initialValues={startServiceOrder?.initialValues}
          depositBalance={startServiceOrder?.depositBalance ?? 0}
          onClose={() => setStartServiceOrder(null)}
          onStarted={applyOptimisticStart}
          onDone={() => {
            setStartServiceOrder(null);
            fetchCustomers();
          }}
        />
        <EndServiceModal
          open={!!endServiceTarget}
          sessionId={endServiceTarget?.sessionId}
          orderId={endServiceTarget?.orderId}
          paidByDeposit={endServiceTarget?.paidByDeposit}
          depositBalance={endServiceTarget?.depositBalance}
          suggestedDeduct={endServiceTarget?.suggestedDeduct}
          onClose={() => setEndServiceTarget(null)}
          onDone={(result) => {
            if (result?.sessionId) {
              setEndedSessionIds((prev) => {
                const next = new Set(prev);
                next.add(result.sessionId!);
                return next;
              });
            }
            setEndServiceTarget(null);
            fetchCustomers();
          }}
        />
        <ContinueServiceModal
          open={!!continueTarget}
          orderId={continueTarget?.orderId ?? null}
          isDouble={continueTarget?.isDouble}
          mode={continueTarget?.mode}
          mainPrice={continueTarget?.mainPrice}
          coPrice={continueTarget?.coPrice}
          onClose={() => setContinueTarget(null)}
          onDone={() => fetchCustomers()}
        />
        <Modal
          title="💰 客户存单"
          open={!!depositCustomer}
          onOk={async () => {
            if (!depositCustomer) return;
            if (!depositAmount || depositAmount <= 0) {
              message.warning('请填写存单金额');
              return;
            }
            setDepositSubmitting(true);
            try {
              await customersApi.createDeposit(depositCustomer.id, {
                amount: depositAmount,
                screenshotUrl: depositScreenshot || undefined,
                note: depositNote || undefined,
              });
              message.success('存单已记录');
              setDepositCustomer(null);
              fetchCustomers();
            } catch (e: any) {
              message.error(extractErrorMessage(e, '存单失败'));
            } finally {
              setDepositSubmitting(false);
            }
          }}
          onCancel={() => setDepositCustomer(null)}
          okText="确认存单"
          cancelText="取消"
          confirmLoading={depositSubmitting}
          destroyOnClose
        >
          <div>
            <Text strong>客户：{depositCustomer?.wechatId || depositCustomer?.customerCode}</Text>
          </div>
          <div style={{ marginTop: 12 }}>
            <Text>存单金额</Text>
            <InputNumber
              min={0}
              step={10}
              suffix="元"
              style={{ width: '100%', marginTop: 6 }}
              value={depositAmount ?? undefined}
              onChange={(v) => setDepositAmount(v ?? null)}
            />
          </div>
          <div style={{ marginTop: 12 }}>
            <Text>预存截图</Text>
            <PasteImageBox onFile={uploadDepositScreenshot} style={{ marginTop: 6 }}>
              <Upload
                showUploadList={false}
                accept="image/*"
                beforeUpload={uploadDepositScreenshot}
              >
                <Button icon={<UploadOutlined />}>{depositScreenshot ? '重新上传截图' : '上传截图'}</Button>
              </Upload>
              {depositScreenshot && <Tag color="green" style={{ marginLeft: 8 }}>已上传</Tag>}
            </PasteImageBox>
          </div>
          <div style={{ marginTop: 12 }}>
            <Text>备注（可选）</Text>
            <Input.TextArea
              rows={2}
              style={{ marginTop: 6 }}
              value={depositNote}
              onChange={(e) => setDepositNote(e.target.value)}
              placeholder="例如：客户预存 ¥xxx"
            />
          </div>
        </Modal>
        <CustomerDetailDrawer
          customerId={detailCustomer?.id ?? null}
          customerCode={detailCustomer?.customerCode}
          open={!!detailCustomer}
          onClose={() => setDetailCustomer(null)}
        />
        {/* 重复客户档案清理：一组一组来，默认留「有活的那条 / 最早那条」，可以改成留别的 */}
        <Modal
          title="重复客户档案清理"
          open={dupOpen}
          onCancel={() => setDupOpen(false)}
          footer={null}
          width={780}
          destroyOnClose
        >
          <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
            同一个微信号只留一条。选中「保留这条」之后，这一组里其他档案的订单、跟进、存单、客户资料都会转到它身上，
            多余那条删掉（备注会拼起来、累计金额相加，不丢信息）。
          </Text>
          {dupGroups.map((g: any) => {
            const keepId = dupChoice[g.wechatId] || g.keepId;
            const keepCode = (g.customers || []).find((c: any) => c.id === keepId)?.customerCode;
            return (
              <Card key={g.wechatId} size="small" style={{ marginBottom: 12 }} title={`微信号 ${g.wechatId}`}>
                <Radio.Group
                  value={keepId}
                  onChange={(e) =>
                    setDupChoice((prev) => ({ ...prev, [g.wechatId]: e.target.value }))
                  }
                  style={{ display: 'block' }}
                >
                  {(g.customers || []).map((c: any) => (
                    <Radio
                      key={c.id}
                      value={c.id}
                      style={{ display: 'block', marginBottom: 6, whiteSpace: 'normal' }}
                    >
                      # 保留这条 #{c.customerCode} · {c.platform || '来源未知'}{' '}
                      {c.platformAccount || ''} · 建 {String(c.createdAt || '').slice(5, 10)} · 订单{' '}
                      {c._count?.orders ?? 0} / 跟进 {c._count?.followUps ?? 0} / 存单{' '}
                      {c._count?.deposits ?? 0} · 累计 ¥{Number(c.totalSpent || 0).toFixed(0)}
                    </Radio>
                  ))}
                </Radio.Group>
                <div
                  style={{
                    marginTop: 8,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    合并后保留 #{keepCode}，其余 {g.customers.length - 1} 条删掉
                  </Text>
                  <Popconfirm
                    title="确认合并这一组？"
                    description="多余那条会删掉，订单 / 跟进 / 存单 / 客户资料转到保留那条。"
                    okText="合并"
                    cancelText="取消"
                    onConfirm={() => mergeGroup(g)}
                  >
                    <Button type="primary" size="small" loading={dupMerging === g.wechatId}>
                      合并到保留那条
                    </Button>
                  </Popconfirm>
                </div>
              </Card>
            );
          })}
        </Modal>
        <Modal
          title="预约时间"
          open={scheduleModalOpen}
          onOk={handleSchedule}
          onCancel={() => setScheduleModalOpen(false)}
          okText="确认预约"
          cancelText="取消"
          destroyOnClose
        >
          <div style={{ marginTop: 16 }}>
            <p>
              为客户 <Text strong>{scheduleCustomer?.customerCode}</Text> 设置预约提醒：
            </p>
            <DatePicker
              showTime
              format="YYYY年M月D日 HH:mm"
              placeholder="选择预约时间"
              value={scheduleTime}
              onChange={(v) => setScheduleTime(v)}
              style={{ width: '100%' }}
            />
          </div>
        </Modal>
        <Modal
          title="申请删除客户"
          open={!!deleteCustomer}
          onOk={async () => {
            if (!deleteReason.trim()) {
              message.warning('请填写申请删除的原因');
              return Promise.reject();
            }
            if (!deleteScreenshot) {
              message.warning('请上传证据截图');
              return Promise.reject();
            }
            setDeleteSubmitting(true);
            try {
              await http.post('/customer-tracking/delete-requests', {
                customerId: deleteCustomer?.id,
                reason: deleteReason.trim(),
                evidenceUrl: deleteScreenshot,
              });
              message.success('申请已提交，等客服 / 店长通过或驳回');
              setDeleteCustomer(null);
              fetchCustomers();
            } catch (e: any) {
              message.error(extractErrorMessage(e, '申请失败'));
              return Promise.reject();
            } finally {
              setDeleteSubmitting(false);
            }
          }}
          onCancel={() => setDeleteCustomer(null)}
          okText="提交申请"
          cancelText="取消"
          confirmLoading={deleteSubmitting}
          destroyOnClose
        >
          <div style={{ marginTop: 12 }}>
            <Text>
              申请删除客户 <Text strong>{deleteCustomer?.wechatId || deleteCustomer?.customerCode}</Text> ？需填写原因并上传截图，提交后由客服 / 店长 / 老板审核，通过才会删。
            </Text>
          </div>
          <div style={{ marginTop: 12 }}>
            <Text>申请删除原因（必填）：</Text>
            <Input.TextArea
              rows={3}
              value={deleteReason}
              onChange={(e) => setDeleteReason(e.target.value)}
              placeholder="例如：客户已删除我 / 客户拉黑 / 不再合作"
            />
          </div>
          <div style={{ marginTop: 12 }}>
            <Text>证据截图（必传）：</Text>
            <PasteImageBox onFile={uploadDeleteScreenshot} style={{ marginTop: 8 }}>
              <Upload
                showUploadList={false}
                accept="image/*"
                beforeUpload={uploadDeleteScreenshot}
              >
                <Button icon={<UploadOutlined />}>
                  {deleteScreenshot ? '重新上传截图' : '上传截图'}
                </Button>
              </Upload>
              {deleteScreenshot && <Tag color="green" style={{ marginLeft: 8 }}>已上传</Tag>}
            </PasteImageBox>
          </div>
        </Modal>
      </div>
    </ConfigProvider>
  );
};

export default CustomersPage;


