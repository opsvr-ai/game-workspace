// craftsman-ignore: TS001,TS002
import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Row,
  Col,
  Card,
  Button,
  Modal,
  Select,
  Tag,
  Typography,
  Space,
  List,
  Input,
  Badge,
  Tabs,
  Divider,
  Result,
} from 'antd';
import { message } from '../../utils/feedback';
import { PlusOutlined, EditOutlined } from '@ant-design/icons';
import { CompanionStatus, OrderType } from '@chunlv/shared';
import { companionsApi } from '../../api/companions';
import { ordersApi } from '../../api/orders';
import { configApi } from '../../api/config';
import { chatApi } from '../../api/chat';
import { useAuthStore } from '../../stores/authStore';
import { useChatStore } from '../../stores/chatStore';
import { useSocket } from '../../hooks/useSocket';
import UrgentOrdersPanel from '../../components/UrgentOrdersPanel';
import CsConvertedPanel from '../../components/CsConvertedPanel';
import EscalatedPoolPanel from '../../components/EscalatedPoolPanel';
import OrderTable from '../../components/OrderTable';
import CreateOrderModal from '../../components/CreateOrderModal';
import EmptyState from '../../components/EmptyState';
import LoadingState from '../../components/LoadingState';
import TierBadge from '../../components/TierBadge';
import {
  DATA_FONT_SIZE,
  DATA_ROW_PADDING,
  DATA_SUB_FONT_SIZE,
  DATA_TAG_FONT_SIZE,
} from '../../constants/datasetColumns';
import {
  orderTypeConfig,
  personnelGroupRank,
  isPersonnelOnline,
  displayStatus,
  statusDotColor,
  serviceTypeConfig,
  PERSONNEL_COLUMN_WIDTH,
  QUICK_STATS_COLUMN_WIDTH,
  fixedColumnFlex,
  fixedColumnStyle,
} from '../../constants';
import { buildOrderPoolFields, orderMatchesSearch } from '../../utils/orderPool';
import OrderFieldLine from '../../components/OrderFieldLine';
import {
  ORDER_DETAIL_FIELD_ORDER,
  ORDER_FIELD_LABELS,
  ORDER_SEARCH_PLACEHOLDER,
  buildOrderFieldEntries,
} from '../../constants/orderFields';
import { encodeOrderInfo, orderInfoTextOf } from '../../utils/chatOrder';
import { visibleInterval } from '../../hooks/usePolling';
import { BG, BORDER, BRAND, ROLE_TINT, SEMANTIC, TEXT } from '../../styles/tokens';

const { Text } = Typography;

interface Personnel {
  id: string;
  username: string;
  role: 'COMPANION' | 'CS' | 'ADMIN' | 'OWNER';
  displayName?: string;
  avatar?: string;
  studioName?: string | null;
  companionId?: string | null;
  status?: CompanionStatus | null;
  lastHeartbeat?: string | null;
  isExcellent?: boolean;
  tier?: 'TOP' | 'MIDDLE' | 'LOW';
  rankScore?: number;
  games?: any[];
}

const TIER_ORDER: Record<string, number> = { TOP: 0, MIDDLE: 1, LOW: 2 };

interface PoolOrder {
  id: string;
  gameName: string;
  amount: number;
  type: OrderType;
  dispatchType: string;
  duration?: number;
  status: string;
  createdAt: string;
  coCompanionId?: string;
  scheduledAt?: string;
  customFields?: any;
  customer?: { wechatId: string; customerCode?: string };
  csUser?: { id?: string; username: string };
}

const ROLE_TAG: Record<string, { color: string; label: string }> = {
  COMPANION: { color: 'blue', label: '陪玩' },
  CS: { color: 'cyan', label: '客服' },
  ADMIN: { color: 'orange', label: '店长' },
  OWNER: { color: 'purple', label: '老板' },
};


const CSDispatchView: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  // 客服分组只对线上俱乐部（Studio.type=RENTAL）生效；线下工作室保持原流程。
  const csGroup = (user as any)?.csGroup;
  const isOnlineClub = (user as any)?.studioType === 'RENTAL';
  const isLeadGroup = isOnlineClub && csGroup === 'LEAD';
  // 两组都能用：既能采集客户/发单，也能接单派给陪玩
  const canLead = isOnlineClub ? csGroup === 'LEAD' || csGroup === 'BOTH' : true;
  const needsGroup = isOnlineClub && !csGroup;
  const navigate = useNavigate();
  const ordersPath =
    user?.role === 'COMPANION'
      ? '/companion/orders'
      : user?.role === 'CS'
        ? '/cs/orders'
        : user?.role === 'ADMIN'
          ? '/admin/orders'
          : '/owner/orders';
  const [companions, setCompanions] = useState<Personnel[]>([]);
  const [poolOrders, setPoolOrders] = useState<PoolOrder[]>([]);
  const [dispatchRecords, setDispatchRecords] = useState<any[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [poolError, setPoolError] = useState('');
  const [todayNew, setTodayNew] = useState(0);
  const [todayGrabbed, setTodayGrabbed] = useState(0);
  const [loadingCompanions, setLoadingCompanions] = useState(false);
  const [loadingPool, setLoadingPool] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<any>(null);
  const [dispatchPrefill, setDispatchPrefill] = useState<any>(null);
  const [directAddMode, setDirectAddMode] = useState(false);
  const [dispatchSourceOrderId, setDispatchSourceOrderId] = useState<string | null>(null);

  // 2026-12-24 小红书自动获客线索：带资料跳派单 → 自动打开弹窗并预填客户信息（游戏/时长/模式/金额由客服自己填）
  useEffect(() => {
    const applyLeadDraft = () => {
      try {
        const raw = localStorage.getItem('xhsLeadDraft');
        if (!raw) return;
        const d = JSON.parse(raw);
        if (!d || !d.customerId) return;
        localStorage.removeItem('xhsLeadDraft');
        const mode = d.__mode === 'wechat';
        delete d.__mode;
        setEditingOrder(null);
        setDispatchPrefill(d);
        setDirectAddMode(mode);
        setModalOpen(true);
      } catch (_) {
        /* 草稿坏了就忽略 */
      }
    };
    if (String(window.location.pathname).endsWith('/dispatch')) applyLeadDraft();
    window.addEventListener('xhs-lead-draft-ready', applyLeadDraft);
    return () => window.removeEventListener('xhs-lead-draft-ready', applyLeadDraft);
  }, []);
  const [selectedCompanion, setSelectedCompanion] = useState<Personnel | null>(null);
  // 派单池的搜索：客户微信 / 小红书账号 / 来源平台 / 昵称 / 客户编号 / 游戏名……一个框全搜
  // （老板 2026-09-27 要求）。
  const [poolSearch, setPoolSearch] = useState('');
  const [companionSearch, setCompanionSearch] = useState('');
  // 左侧人员列表默认收起，需要看人员/聊天时再展开（老板 2026-12-04：太占地方）
  const [personnelCollapsed, setPersonnelCollapsed] = useState(() => {
    try {
      return localStorage.getItem('chunlv.csPersonnelCollapsed') !== '0';
    } catch {
      return true;
    }
  });
  const togglePersonnel = () => {
    setPersonnelCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('chunlv.csPersonnelCollapsed', next ? '1' : '0');
      } catch { /* ignore */ }
      return next;
    });
  };
  const [now, setNow] = useState(Date.now());
  const [disappearMinutes, setDisappearMinutes] = useState(10);
  const [scheduledDisappearMinutes, setScheduledDisappearMinutes] = useState(60);
  const [searchParams] = useSearchParams();
  // 「客服跟进台账」已经并进「工作微信客户」（老板 2026-09-30），
  // 首页「到点该跟进」那条红条和侧边栏的待跟进角标都往 ?tab=followup 跳，
  // 老链接一律落到「工作微信客户」那一页，不用改大家收藏的地址。
  const tabParam = searchParams.get('tab');
  const initialTab = tabParam === 'converted' || tabParam === 'followup' ? 'converted' : 'dispatch';
  const [activeTab, setActiveTab] = useState(initialTab);
  const [customerRefresh, setCustomerRefresh] = useState(0);
  const [failedOrderCount, setFailedOrderCount] = useState(0);
  // 失败单提醒不能等用户点进「订单池流转失败明细」才出现：父级单独轮询一次数量。
  useEffect(() => {
    let alive = true;
    const loadFailedCount = async () => {
      try {
        const { data } = await ordersApi.urgent();
        if (alive) setFailedOrderCount((data?.data || []).length);
      } catch { /* 失败不打扰 */ }
    };
    void loadFailedCount();
    const timer = setInterval(loadFailedCount, 60000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    const t = searchParams.get('tab');
    if (t === 'converted' || t === 'followup') setActiveTab('converted');
  }, [searchParams]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    configApi
      .get(['pool.immediate_disappear_minutes', 'pool.scheduled_disappear_minutes'])
      .then(({ data }) => {
        const v = Number(data?.data?.['pool.immediate_disappear_minutes']);
        if (Number.isFinite(v) && v > 0) setDisappearMinutes(v);
        const sv = Number(data?.data?.['pool.scheduled_disappear_minutes']);
        if (Number.isFinite(sv) && sv > 0) setScheduledDisappearMinutes(sv);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    chatApi
      .getStudioGroup()
      .then(({ data }) => {
        if (data?.data?.id) {
          setStudioGroup({ id: data.data.id, groupName: data.data.groupName || '工作室群聊' });
        }
      })
      .catch(() => {});
  }, []);
  const [grabbing, setGrabbing] = useState<string | null>(null);
  const [grabbedOrder, setGrabbedOrder] = useState<any>(null);
  const [poolStatus, setPoolStatus] = useState<any>(
    null,
  );
  // 派单工作台搜索时，把「工作微信客户」也一起搜出来；以前只能在另一个页签单独搜。
  const [workWechatItems, setWorkWechatItems] = useState<any[]>([]);
  const [studioGroup, setStudioGroup] = useState<{ id: string; groupName: string } | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchCompanions = useCallback(async () => {
    setLoadingCompanions(true);
    try {
      const { data } = await companionsApi.listPersonnel({ includeBridged: true });
      setCompanions(data.data ?? []);
    } catch {
      // silent fail on auto-refresh
    } finally {
      setLoadingCompanions(false);
    }
  }, []);

  const fetchPool = useCallback(async () => {
    setLoadingPool(true);
    try {
      setPoolError('');
      // 用 allSettled，避免「今日概览」偶发超时把整个订单池一起拉崩；
      // 订单池请求成功就保留数据，失败也只提示一次，不丢上一次已加载的内容。
      //
      // 顶上那两个数字走 dispatchSummary（服务端 count，几百字节）。
      // 2026-10-17 以前这里拉的是 ordersApi.list()——整份订单列表（606 张单原始 2.5MB），
      // 只为在前端 filter 出两个数字。老板报「孙可馨那台派单管理没反应」，
      // 服务端日志里就是它在那条窄带上一路顶到 25 秒超时。
      const [poolRes, sumRes] = await Promise.allSettled([
        ordersApi.pool(),
        ordersApi.dispatchSummary(),
      ]);

      if (poolRes.status === 'fulfilled') {
        setPoolOrders(poolRes.value.data.data ?? []);
      } else {
        const reason: any = poolRes.reason;
        const msg = reason?.response?.data?.message || reason?.message || '网络波动';
        setPoolError(`订单池暂时加载失败：${msg}（${new Date().toLocaleTimeString()}），正在自动重试`);
      }

      if (sumRes.status === 'fulfilled') {
        const summary = sumRes.value.data.data ?? {};
        setTodayNew(Number(summary.todayNew) || 0);
        setTodayGrabbed(Number(summary.todayGrabbed) || 0);
      }
    } finally {
      setLoadingPool(false);
    }
  }, []);

  const fetchPoolStatus = useCallback(async () => {
    try {
      const { data } = await ordersApi.poolStatus();
      setPoolStatus(data.data);
    } catch {
      /* silent */
    }
  }, []);

  const loadWorkWechatItems = useCallback(async () => {
    try {
      const [convRes, followRes] = await Promise.all([
        ordersApi.csConverted(),
        ordersApi.csFollowup(),
      ]);
      const byId = new Map<string, any>();
      for (const r of convRes.data.data || []) byId.set(r.id, { ...r, _converted: true });
      for (const r of followRes.data.data || []) {
        const prev = byId.get(r.id);
        byId.set(r.id, prev ? { ...prev, ...r, _converted: true } : { ...r, _converted: false });
      }
      setWorkWechatItems(Array.from(byId.values()));
    } catch {
      setWorkWechatItems([]);
    }
  }, []);

  const handleGrab = async (orderId: string) => {
    setGrabbing(orderId);
    try {
      const res = await ordersApi.grab(orderId);
      setGrabbedOrder(res.data.data);
      fetchPool();
      fetchPoolStatus();
    } catch (e: any) {
      message.error(e?.response?.data?.message || '抢单失败');
    } finally {
      setGrabbing(null);
    }
  };

  const openStudioGroupChat = async () => {
    // 群聊和点人一样，统一走同一个聊天窗口：入口永远可点，点了就把窗口切到群聊。
    let group = studioGroup;
    if (!group?.id) {
      // 首屏拉取失败（超时/被限流）时兜底重拉一次，避免入口点了没反应。
      try {
        const { data } = await chatApi.getStudioGroup();
        if (data?.data?.id) {
          group = { id: data.data.id, groupName: data.data.groupName || '工作室群聊' };
          setStudioGroup(group);
        }
      } catch {}
    }
    if (!group?.id) {
      message.warning('工作室群聊暂时打不开，请稍后重试');
      return;
    }
    window.dispatchEvent(
      new CustomEvent('open-chat-modal', {
        detail: {
          conversationId: group.id,
          participant: {
            userId: '',
            username: group.groupName,
            displayName: group.groupName,
            role: 'GROUP',
          },
          orderInfo: null,
        },
      }),
    );
  };

  // opts.cultivated：从「工作微信客户」点「直接派单」时传 true ——
  // 这张新单要记成「客服养好的客户」（流转明细据此统计），并带上原单号 + 原客户ID。
  const handleDispatch = (item: any, opts?: { cultivated?: boolean }) => {
    const cf = item.customFields || {};
    const cultivated = opts?.cultivated === true || cf.csCultivated === true;
    setDispatchPrefill({
      customerId: item.customerId,
      sourceOrderId: cultivated ? item.id : undefined,
      gameName: item.gameName,
      amount: item.amount,
      duration: item.duration,
      serviceType: cf.serviceType,
      deltaMission: cf.deltaMission,
      deltaNote: cf.deltaNote,
      deltaCount: cf.deltaCount,
      billingMode: cf.billingMode,
      customerSource: cf.customerSource,
      customerSourceAccount: cf.customerSourceAccount,
      customerNickname: cf.customerNickname,
      customerAccountId: cf.customerAccountId,
      customerWechat: item.customerWechat || cf.customerWechat,
      customerYy: cf.customerYy,
      customerPlatformAccount: cf.customerPlatformAccount,
      customerRoomCode: cf.customerRoomCode,
      customerWechatQr: cf.customerWechatQr,
      csCultivated: cultivated,
      workWechatId: cf.csWorkWechatId,
      workWechatName: cf.csWorkWechatName,
      urgency: item.isScheduled ? 'later' : 'now',
      scheduledTimeText: cf.scheduledTimeText,
    });
    setDispatchSourceOrderId(item.id);
    setEditingOrder(null);
    setModalOpen(true);
  };

  const canEditOrder = (order: any) => {
    if (!user || user.role === 'COMPANION' || order.dispatchType !== 'POOL') return false;
    if (user.role === 'CS') return order.csUserId === user.id;
    if (user.role === 'ADMIN') return order.studioId === user.studioId;
    return user.role === 'OWNER';
  };

  // Initial load
  useEffect(() => {
    fetchCompanions();
    fetchPool();
    loadWorkWechatItems();
  }, [fetchCompanions, fetchPool, loadWorkWechatItems]);

  useEffect(() => {
    if (user?.role === 'COMPANION') fetchPoolStatus();
  }, [user?.role, fetchPoolStatus]);

  // WebSocket real-time: refresh pool on order updates
  useSocket({
    onOrderPoolUpdated: () => fetchPool(),
    onOrderGrabbed: (data: any) => {
      message.info(data?.message || '有陪玩抢了订单');
      fetchPool();
    },
    onChatNotify: () => {},
  });

  // 兜底轮询：WS 不通时靠它兜住订单池和人员列表（最小化时不发请求）
  useEffect(() => {
    intervalRef.current = visibleInterval(() => {
      fetchPool();
      fetchCompanions();
      loadWorkWechatItems();
    }, 60000);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [fetchPool, fetchCompanions, loadWorkWechatItems]);

  // Chat notification tracking
  const conversations = useChatStore((s) => s.conversations);
  // 当前聊天窗口开着谁的会话：用于人员列表里的选中高亮。
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const activeChatUserId = activeConversationId
    ? conversations[activeConversationId]?.participant?.userId
    : undefined;
  const unreadByParticipant = useMemo(() => {
    const map: Record<string, number> = {};
    for (const conv of Object.values(conversations)) {
      const participantId = conv.participant?.userId;
      if (!participantId || conv.unreadCount <= 0) continue;
      map[participantId] = (map[participantId] || 0) + conv.unreadCount;
    }
    return map;
  }, [conversations]);

  const groupConversation = studioGroup ? conversations[studioGroup.id] : undefined;
  const groupUnread = groupConversation?.unreadCount || 0;
  const groupLastMessage = groupConversation?.lastMessage || '';
  const groupLastMentions = groupConversation?.lastMentions || [];

  // 人员列表顺序：有未读的**一律置顶**（老板 2026-10-05：「未读根本就不会置顶，有时候会看不到」），
  // 其余按 客服 → 店长 → 在线空闲陪玩 → 在线接单中陪玩 → 在线娱乐中陪玩 → 离线人员；
  // 同一组内再按等级 / 评分 / 昵称。
  const sortedCompanions = useMemo(
    () =>
      [...companions].sort((a, b) => {
        const aMsg = unreadByParticipant[a.id] > 0 ? 1 : 0;
        const bMsg = unreadByParticipant[b.id] > 0 ? 1 : 0;
        if (aMsg !== bMsg) return bMsg - aMsg;
        const aGroup = personnelGroupRank(a);
        const bGroup = personnelGroupRank(b);
        if (aGroup !== bGroup) return aGroup - bGroup;
        const aTier = TIER_ORDER[a.tier ?? 'MIDDLE'] ?? 1;
        const bTier = TIER_ORDER[b.tier ?? 'MIDDLE'] ?? 1;
        if (aTier !== bTier) return aTier - bTier;
        const aScore = a.rankScore ?? 0;
        const bScore = b.rankScore ?? 0;
        if (aScore !== bScore) return bScore - aScore;
        return (a.displayName || a.username || '').localeCompare(b.displayName || b.username || '', 'zh-CN');
      }),
    [companions, unreadByParticipant],
  );

  // Filter companions by name search
  const filteredCompanions = useMemo(
    () => {
      return companionSearch
        ? sortedCompanions.filter((c) => {
            const name = c.displayName || c.username || '';
            return name.toLowerCase().includes(companionSearch.toLowerCase());
          })
        : sortedCompanions;
    },
    [sortedCompanions, companionSearch],
  );

  const onlineCompanions = companions.filter((c) => isPersonnelOnline(c));
  const idleCount = onlineCompanions.filter((c) => c.status === CompanionStatus.AVAILABLE).length;
  const busyCount = onlineCompanions.filter((c) => c.status === CompanionStatus.BUSY).length;
  const entertainCount = onlineCompanions.filter((c) => c.status === CompanionStatus.ENTERTAINMENT).length;
  const restingCount = onlineCompanions.filter((c) => c.status === CompanionStatus.RESTING).length;
  const offlineCount = companions.length - onlineCompanions.length;
  const poolCount = poolOrders.length;

  // Apply filters
  const filteredOrders = useMemo(() => {
    let result = poolOrders;
    if (poolSearch) result = result.filter((o) => orderMatchesSearch(o, poolSearch));
    // 抢单池永远是「新单在最上面」。服务端已经按发布时间倒序返回，
    // 这里再排一次是为了不依赖接口顺序：以前这页直接用服务端顺序（最老的在前），
    // 结果客服在派单工作台看到自己刚发的单掉到列表最底部。
    return [...result].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  }, [poolOrders, poolSearch]);

  // 同一个搜索框也搜工作微信客户：订单池 + 工作微信客户一起出结果。
  const workWechatMatches = useMemo(() => {
    if (!poolSearch.trim()) return [];
    return workWechatItems.filter((r) => orderMatchesSearch(r, poolSearch));
  }, [workWechatItems, poolSearch]);

  const loadDispatchRecords = useCallback(async () => {
    setLoadingRecords(true);
    try {
      // 老板口径的「当天」是营业日：12:00 到次日 12:00，不是 0 点。
      const start = new Date();
      start.setHours(12, 0, 0, 0);
      if (start.getTime() > Date.now()) start.setDate(start.getDate() - 1);
      const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
      const { data } = await ordersApi.list({ page: 1, pageSize: 200 });
      const payload = data?.data;
      const all = Array.isArray(payload) ? payload : payload?.items || [];
      const seen = new Set<string>();
      setDispatchRecords(
        all.filter((o: any) => {
          // 「抢单记录」只能放已经被陪玩接走的单；待派单 / 没人接 / 取消未接的单属于上面的
          // 订单池或流转失败明细，不能混进历史记录（否则刚发布的单会显示成「待派单」历史）。
          if (!o.companionId && !o.coCompanionId) return false;
          const at = new Date(o.grabbedAt || o.createdAt).getTime();
          if (at < start.getTime() || at >= end.getTime()) return false;
          // 抢单记录只留“抢首单”：续单/复购不在这里重复刷屏。
          if (o.type !== 'NEW') return false;
          const key = `${o.companionId || ''}-${o.customerId || ''}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }),
      );
    } catch {
      setDispatchRecords([]);
    } finally {
      setLoadingRecords(false);
    }
  }, []);

  useEffect(() => {
    void loadDispatchRecords();
  }, [loadDispatchRecords]);


  if (needsGroup) {
    return (
      <Result
        status="info"
        title="等待店长分配客服组"
        subTitle="账号已通过审核。请店长在「设置 → 客服设置 → 客服分组」里分配：截流组 或 派单组。分配后重新登录即可使用。"
      />
    );
  }

  if (isLeadGroup) {
    return (
      <div>
        <Space align="start" wrap style={{ marginBottom: 12 }}>
          <div>
            <Button
              type="primary"
              icon={React.createElement(PlusOutlined)}
              onClick={() => {
                setDirectAddMode(false);
                setEditingOrder(null);
                setModalOpen(true);
              }}
            >
              发布订单
            </Button>
            <div style={{ fontSize: 11, color: TEXT.tertiary, marginTop: 4 }}>
              发给陪玩的正式订单走这里：发布后进入抢单池 / 派给指定陪玩
            </div>
          </div>
          <div>
            <Button
              icon={React.createElement(PlusOutlined)}
              onClick={() => {
                setDirectAddMode(true);
                setEditingOrder(null);
                setModalOpen(true);
              }}
            >
              添加到工作微信（不发单）
            </Button>
            <div style={{ fontSize: 11, color: SEMANTIC.warningDeep, marginTop: 4 }}>
              仅登记到工作微信客户，不会生成订单，陪玩端看不到
            </div>
          </div>
        </Space>
        <CsConvertedPanel
          refreshSignal={customerRefresh}
          onDispatch={(r: any) => handleDispatch(r, { cultivated: true })}
        />
        <CreateOrderModal
          open={modalOpen || !!editingOrder}
          directAddMode={directAddMode}
          onClose={() => {
            setModalOpen(false);
            setDispatchPrefill(null);
            setDispatchSourceOrderId(null);
            setDirectAddMode(false);
            setEditingOrder(null);
          }}
          onCreated={() => {
            setEditingOrder(null);
            setCustomerRefresh((v) => v + 1);
          }}
          userId={useAuthStore.getState().user?.id}
          editingOrder={editingOrder || undefined}
          initialValues={dispatchPrefill || undefined}
        />
      </div>
    );
  }

  return (
    <div>
      <Tabs
        activeKey={activeTab}
        animated={false}
        onChange={(key) => {
          setActiveTab(key);
          if (key === 'followup' || key === 'converted') {
            setCustomerRefresh((v) => v + 1);
          }
        }}
        items={[
          {
            key: 'dispatch',
            label: <span style={{ color: BRAND.primary, fontWeight: 600 }}>派单工作台</span>,
            children: (
              <>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 12,
                  }}
                >
                  <Space align="start">
                    {canLead && (
                      <>
                    <div>
                      <Button type="primary" icon={React.createElement(PlusOutlined)} onClick={() => { setDirectAddMode(false); setEditingOrder(null); setModalOpen(true); }}>
                        发布订单
                      </Button>
                      <div style={{ fontSize: 11, color: TEXT.tertiary, marginTop: 4 }}>
                        发给陪玩的正式订单走这里：发布后进入抢单池 / 派给指定陪玩
                      </div>
                    </div>
                    {/* 客户现在不打、先加微信的走这里：只进「工作微信客户」，不发单、不打扰陪玩 */}
                    <div>
                      <Button icon={React.createElement(PlusOutlined)} onClick={() => { setDirectAddMode(true); setEditingOrder(null); setModalOpen(true); }}>
                        添加到工作微信（不发单）
                      </Button>
                      <div style={{ fontSize: 11, color: SEMANTIC.warningDeep, marginTop: 4 }}>
                        仅登记到工作微信客户，不会生成订单，陪玩端看不到
                      </div>
                    </div>
                      </>
                    )}
                  </Space>
                </div>

      <Row
        gutter={6}
        style={{ background: BG.base, borderRadius: 10, padding: 8, minHeight: 0 }}
      >
        {personnelCollapsed && (
          <Col flex="0 0 38px" style={{ display: 'flex', justifyContent: 'center', paddingTop: 8 }}>
            <button
              type="button"
              onClick={togglePersonnel}
              title="展开人员列表"
              style={{
                width: 30,
                height: 92,
                borderRadius: 10,
                border: '1px solid #e7e9f2',
                background: '#fff',
                color: '#5b6478',
                fontSize: 12,
                letterSpacing: 2,
                writingMode: 'vertical-rl',
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(20,24,40,.06)',
              }}
            >
              人员
            </button>
          </Col>
        )}
        {/* Left: Companion sidebar（默认收起，点左侧「人员」标签再显示） */}
        {!personnelCollapsed && (
        <Col flex={fixedColumnFlex(PERSONNEL_COLUMN_WIDTH)} style={fixedColumnStyle(PERSONNEL_COLUMN_WIDTH)}>
          <Card
            title={<span style={{ fontSize: DATA_FONT_SIZE, fontWeight: 600 }}>人员</span>}
            extra={
              <Button size="small" type="text" onClick={togglePersonnel} style={{ color: TEXT.tertiary }}>
                收起
              </Button>
            }
            size="small"
            className="personnel-list-card"
            style={{ borderRadius: 8 }}
            bodyStyle={{ padding: '8px 4px', maxHeight: 'calc(100vh - 220px)', overflowY: 'auto' }}
          >
            {/* Companion search filter */}
            <Input
              size="small"
              placeholder="搜索人员..."
              value={companionSearch}
              onChange={(e) => setCompanionSearch(e.target.value)}
              allowClear
              style={{ marginBottom: 8 }}
            />
            <div
              onClick={openStudioGroupChat}
              style={{
                padding: '8px 10px',
                margin: '2px 3px 8px',
                borderRadius: 8,
                cursor: 'pointer',
                background: groupUnread > 0 ? SEMANTIC.infoSoft : BG.base,
                border: groupUnread > 0 ? '1px solid ' + SEMANTIC.infoBorder : '1px solid transparent',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <span style={{ fontSize: 18 }}>🏠</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Text strong style={{ fontSize: DATA_FONT_SIZE, color: TEXT.primary }}>
                    {studioGroup?.groupName || '工作室群聊'}
                  </Text>
                  {groupLastMentions.includes(user?.id || '') && (
                    <Tag color="red" style={{ margin: 0, fontSize: DATA_TAG_FONT_SIZE, lineHeight: '16px' }}>@</Tag>
                  )}
                  {groupUnread > 0 && (
                    <Badge count={groupUnread} size="small" overflowCount={99} style={{ marginLeft: 'auto' }} />
                  )}
                </div>
                <Text
                  style={{
                    display: 'block',
                    marginTop: 2,
                    fontSize: DATA_SUB_FONT_SIZE,
                    color: groupUnread > 0 ? TEXT.heading : TEXT.tertiary,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {groupLastMessage || '暂无消息'}
                </Text>
              </div>
            </div>
            {loadingCompanions && companions.length === 0 ? (
              <LoadingState minHeight={120} />
            ) : filteredCompanions.length === 0 && companionSearch ? (
              <Text type="secondary">未找到匹配的人员</Text>
            ) : companions.length === 0 ? (
              <Text type="secondary">暂无人员</Text>
            ) : (
              <List
                size="small"
                dataSource={filteredCompanions}
                renderItem={(c) => {
                  const isSelected = !!c.id && activeChatUserId === c.id;
                  const companionConvUnread = unreadByParticipant[c.id] || 0;
                  const hasUnread = companionConvUnread > 0;
                  return (
                    <List.Item
                      style={{
                        padding: '8px 10px',
                        display: 'block',
                        cursor: 'pointer',
                        margin: '2px 3px',
                        borderRadius: 8,
                        background: isSelected ? SEMANTIC.infoSoft : 'transparent',
                        border: isSelected ? '1px solid ' + SEMANTIC.infoBorder : '1px solid transparent',
                        transition: 'background 0.15s ease, border-color 0.15s ease',
                      }}
                      onMouseEnter={(e) => {
                        if (!isSelected) e.currentTarget.style.background = BG.base;
                      }}
                      onMouseLeave={(e) => {
                        if (!isSelected) e.currentTarget.style.background = 'transparent';
                      }}
                      onClick={() => {
                        // Mark read via chatStore instead of localStorage
                        const store = useChatStore.getState();
                        Object.values(store.conversations).forEach((conv) => {
                          if (conv.participant?.userId === c.id) {
                            store.markRead(conv.id);
                          }
                        });
                        window.dispatchEvent(
                          new CustomEvent('open-chat-modal', {
                            detail: {
                              conversationId: c.id,
                              participant: {
                                userId: c.id,
                                username: c.username || c.id,
                                displayName: c.displayName,
                                avatar: c.avatar,
                                role: c.role,
                              },
                            },
                          }),
                        );
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                        <div style={{ position: 'relative', flexShrink: 0 }}>
                          {(() => {
                            const avatarUrl = c.avatar ? `/uploads/avatars/${c.avatar}?v=${c.avatar}` : null;
                            const initial = (c.displayName || c.username || '?').slice(0, 1).toUpperCase();
                            return (
                              <div
                                style={{
                                  width: 36,
                                  height: 36,
                                  borderRadius: '50%',
                                  background: avatarUrl ? `url(${avatarUrl}) center/cover` : BRAND.primary,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  flexShrink: 0,
                                }}
                              >
                                {!avatarUrl && (
                                  <span style={{ color: TEXT.inverse, fontSize: 15, fontWeight: 700 }}>{initial}</span>
                                )}
                              </div>
                            );
                          })()}
                          <span
                            style={{
                              position: 'absolute',
                              right: -1,
                              bottom: -1,
                              width: 11,
                              height: 11,
                              borderRadius: '50%',
                              background: statusDotColor(c),
                              border: '2px solid ' + TEXT.inverse,
                              boxShadow: isPersonnelOnline(c) ? `0 0 0 3px ${statusDotColor(c)}22` : 'none',
                            }}
                          />
                        </div>

                        <div style={{ flex: 1, minWidth: 0 }}>
                          {/* 第 1 行只放「段位 + 名字 + 聊天按钮」：
                              名字以前和状态挤一行，246px 的列里段位（50px）+ 状态（36px）
                              + 按钮（22px）把名字压到只剩 25px，「陈佳祺」被截成「陈…」。
                              状态挪到第 2 行（那里本来就有角色/工作室），名字独占剩余宽度。 */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                            {c.role === 'COMPANION' && c.tier && (
                              <TierBadge tier={c.tier} showLabel />
                            )}
                            <span
                              title={c.displayName || c.username || c.id}
                              style={{
                                fontWeight: 600,
                                fontSize: DATA_FONT_SIZE,
                                color: TEXT.primary,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                flex: '1 1 auto',
                                minWidth: 0,
                              }}
                            >
                              {c.displayName || c.username || c.id}
                            </span>
                            {hasUnread && (
                              // 显示未读消息**条数**（不是简单点个红点）—— 老板 2026-10-05。
                              <Badge
                                count={companionConvUnread}
                                size="small"
                                overflowCount={99}
                                title={`${companionConvUnread} 条未读消息`}
                                style={{ flexShrink: 0 }}
                              />
                            )}
                            <Button
                              size="small"
                              type="text"
                              style={{ padding: 0, fontSize: DATA_FONT_SIZE, color: BRAND.primary, height: 22, width: 22, flexShrink: 0 }}
                              onClick={async (e) => {
                                e.stopPropagation();
                                await useChatStore.getState().openConversation(c.id, {
                                  userId: c.id,
                                  username: c.username || '未知',
                                  displayName: c.displayName || c.username || '未知',
                                  avatar: c.avatar,
                                  role: c.role,
                                });
                                window.dispatchEvent(
                                  new CustomEvent('open-chat-modal', {
                                    detail: {
                                      conversationId: c.id,
                                      participant: {
                                        userId: c.id,
                                        username: c.username || '未知',
                                        displayName: c.displayName || c.username || '未知',
                                        avatar: c.avatar,
                                        role: c.role,
                                      },
                                    },
                                  }),
                                );
                              }}
                            >
                              💬
                            </Button>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 2, flexWrap: 'wrap' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                              <span style={{ fontSize: DATA_TAG_FONT_SIZE, color: statusDotColor(c) }}>●</span>
                              <span style={{ fontSize: DATA_SUB_FONT_SIZE, color: TEXT.heading }}>{displayStatus(c).label}</span>
                            </span>
                            <span style={{ fontSize: DATA_SUB_FONT_SIZE, fontWeight: 600, color: ROLE_TINT[c.role] || TEXT.secondary }}>
                              {ROLE_TAG[c.role]?.label || c.role}
                            </span>
                            {c.studioName && (
                              <span
                                style={{
                                  fontSize: DATA_SUB_FONT_SIZE,
                                  color: TEXT.tertiary,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  maxWidth: 96,
                                }}
                              >
                                {c.studioName}
                              </span>
                            )}
                            {(c as any).processStatus === 'BLOCKED' && (
                              <span style={{ fontSize: DATA_SUB_FONT_SIZE, color: SEMANTIC.danger, fontWeight: 600 }}>已限制</span>
                            )}
                            {(c as any).processStatus === 'WARNING' && (
                              <span style={{ fontSize: DATA_SUB_FONT_SIZE, color: SEMANTIC.warning, fontWeight: 600 }}>⚠️进程异常</span>
                            )}
                          </div>

                        </div>

                      </div>

                      {/* Game profile */}
                      {c.games && c.games.length > 0 && typeof c.games[0] === 'object' && (
                        <div style={{ marginTop: 7, marginLeft: 44, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {c.games.slice(0, 2).map((g: any, i: number) => (
                            <span
                              key={i}
                              style={{
                                fontSize: DATA_SUB_FONT_SIZE,
                                color: TEXT.secondary,
                                background: BORDER.secondary,
                                borderRadius: 4,
                                padding: '1px 6px',
                                lineHeight: '17px',
                              }}
                            >
                              {g.game}
                            </span>
                          ))}
                          {c.games.length > 2 && (
                            <span style={{ fontSize: DATA_SUB_FONT_SIZE, color: TEXT.tertiary, lineHeight: '17px' }}>+{c.games.length - 2}</span>
                          )}
                        </div>
                      )}
                    </List.Item>
                  );
                }}
              />
            )}
          </Card>
        </Col>
        )}

        {/* Center: Order Pool */}
        {/* basis 必须是 0：行内容（订单信息那一长串）比列宽还宽时，flex-basis:auto
            会把这一列顶到 Row 的下一行，「订单池」整块就掉到人员列表下面去了。
            锁成 0 + minWidth:0，让它老老实实占右边剩余宽度，内容自己在内部换行。 */}
        <Col flex="1 1 0%" style={{ minWidth: 0, maxHeight: 'calc(100vh - 180px)', overflowY: 'auto' }}>
          <div style={{ position: 'relative', marginBottom: 12 }}>
            {/* Order pool header */}
            <div
              style={{
                background: BG.container,
                borderRadius: '8px 8px 0 0',
                padding: '10px 14px',
                borderBottom: '1px solid ' + BORDER.base,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Space>
                  <Text strong style={{ color: TEXT.primary, fontSize: 16 }}>
                    订单池
                  </Text>
                  <Tag color="purple" style={{ borderRadius: 10, fontWeight: 700 }}>
                    {poolCount} 单待派
                  </Tag>
                </Space>
                <Space size={16}>
                  <span style={{ color: TEXT.secondary, fontSize: 12 }}>
                    今日新增 <b style={{ color: SEMANTIC.infoBright }}>{todayNew}</b>
                  </span>
                  <span style={{ color: TEXT.secondary, fontSize: 12 }}>
                    已抢 <b style={{ color: SEMANTIC.successBright }}>{todayGrabbed}</b>
                  </span>
                  <span style={{ color: TEXT.secondary, fontSize: 12 }}>
                    待抢 <b style={{ color: SEMANTIC.warning }}>{poolCount}</b>
                  </span>
                </Space>
              </div>
              {poolError && (
                <div style={{ marginTop: 8, padding: '4px 8px', color: SEMANTIC.danger, fontSize: 12, background: BG.error, borderRadius: 6 }}>
                  {poolError}
                </div>
              )}
            </div>
            {/* Pool body */}
            <div
              style={{
                background: BG.container,
                borderRadius: '0 0 16px 16px',
                padding: '10px 12px',
                minHeight: 0,
                boxShadow: '0 2px 8px rgba(0,0,0,0.04)',
              }}
            >
              {/* Filter bar */}
              <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <Input.Search
                  placeholder={ORDER_SEARCH_PLACEHOLDER}
                  value={poolSearch}
                  onChange={(e) => setPoolSearch(e.target.value)}
                  allowClear
                  style={{ width: 260 }}
                  size="small"
                />
                {(poolSearch) && (
                  <Text type="secondary" style={{ fontSize: 12, lineHeight: '24px' }}>
                    筛选结果: {filteredOrders.length}/{poolCount}
                  </Text>
                )}
              </div>
              {loadingPool && poolOrders.length === 0 ? (
                <LoadingState size="large" minHeight={160} />
              ) : poolOrders.length === 0 ? (
                <EmptyState compact description="暂无待派订单 · 有新单会自动出现在这里（最新发布的排最上面）" />
              ) : (
                <List
                  grid={{ gutter: [0, 8], column: 1 }}
                  dataSource={filteredOrders}
                  renderItem={(order, idx) => {
                    const fields = buildOrderPoolFields(order, now, disappearMinutes, scheduledDisappearMinutes, {
                      isCompanion: user?.role === 'COMPANION',
                      companionId: user?.companionId,
                    });

                    return (
                      <List.Item style={{ marginBottom: 0 }}>
                        <div
                          className="order-pool-row"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            padding: DATA_ROW_PADDING,
                            background: BG.container,
                            borderBottom: '1px solid ' + BORDER.secondary,
                            fontSize: DATA_FONT_SIZE,
                            color: TEXT.primary,
                          }}
                        >
                          {/* 字段区：标签口径跟订单管理表 / 订单详情 / 客户管理是同一份
                              （constants/orderFields.ts）；一行放不下就换行，
                              不要靠 nowrap 把行撑宽（撑宽会把整列挤到下一行） */}
                          <OrderFieldLine items={fields} wrap style={{ flex: '1 1 auto' }} />
                          <div style={{ flexShrink: 0 }}>
                          {user?.role === 'COMPANION' ? (
                            <Space size={8}>
                              <Button
                                size="small"
                                type="primary"
                                loading={grabbing === order.id}
                                onClick={() => handleGrab(order.id)}
                              >
                                抢单
                              </Button>
                              {order.csUser?.id && (
                                <Button
                                  size="small"
                                  onClick={async () => {
                                    const csId = order.csUser!.id!;
                                    const convId = await useChatStore
                                      .getState()
                                      .openConversation(
                                        csId,
                                        {
                                          userId: csId,
                                          username: order.csUser?.username || '客服',
                                          role: 'CS',
                                        },
                                        encodeOrderInfo(orderInfoTextOf(order), order.id),
                                      );
                                    window.dispatchEvent(
                                      new CustomEvent('open-chat-modal', {
                                        detail: {
                                          conversationId: convId,
                                          participant: {
                                            userId: csId,
                                            username: order.csUser?.username || '客服',
                                            role: 'CS',
                                          },
                                          orderInfo: encodeOrderInfo(orderInfoTextOf(order), order.id),
                                        },
                                      }),
                                    );
                                  }}
                                >
                                  沟通
                                </Button>
                              )}
                            </Space>
                          ) : (
                            canEditOrder(order) && (
                              <Space size={8}>
                                <Button
                                  size="small"
                                  icon={React.createElement(EditOutlined)}
                                  onClick={() => {
                                    setEditingOrder(order);
                                    setDispatchPrefill(null);
                                    setDirectAddMode(false);
                                    setModalOpen(false);
                                  }}
                                >
                                  修改
                                </Button>
                              </Space>
                            )
                          )}
                          </div>
                        </div>
                      </List.Item>
                    );
                  }}
                />
              )}
            </div>
            {poolSearch && workWechatMatches.length > 0 && (
              <div style={{ marginTop: 12, borderTop: '1px solid ' + BORDER.secondary, paddingTop: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <Text strong>工作微信客户</Text>
                  <Tag color="blue">匹配 {workWechatMatches.length} 条</Tag>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    搜索同时覆盖已添加到工作微信的客户
                  </Text>
                </div>
                <OrderTable
                  orders={workWechatMatches}
                  hideStudio
                  pageSize={10}
                  emptyText={`工作微信客户里没有匹配「${poolSearch}」的记录。`}
                />
              </div>
            )}
          </div>

          <Card
            size="small"
            title={<span style={{ fontSize: 14, fontWeight: 600 }}>抢单记录</span>}
            extra={<Button size="small" onClick={loadDispatchRecords} loading={loadingRecords}>刷新</Button>}
            style={{ marginTop: 12, borderRadius: 8 }}
          >
            <OrderTable
              orders={dispatchRecords}
              loading={loadingRecords}
              emptyText="暂无抢单记录"
              hideCustomerSource
              pageSize={20}
            />
          </Card>
        </Col>

      </Row>
              </>
            ),
          },
          {
            key: 'pending',
            label: (
              <span
                style={{
                  color: failedOrderCount > 0 ? SEMANTIC.danger : BRAND.primary,
                  fontWeight: 600,
                }}
              >
                订单池流转失败明细
                {failedOrderCount > 0 ? (
                  <span className="failed-count-pulse">（{failedOrderCount}）</span>
                ) : null}
              </span>
            ),
            children: (
              <UrgentOrdersPanel
                onDispatch={handleDispatch}
                onGotoFollowup={() => setActiveTab('converted')}
                onCountChange={setFailedOrderCount}
              />
            ),
          },
          {
            key: 'converted',
            label: <span style={{ color: SEMANTIC.success, fontWeight: 600 }}>工作微信客户</span>,
            children: (
              <CsConvertedPanel
                refreshSignal={customerRefresh}
                onDispatch={(r: any) => handleDispatch(r, { cultivated: true })}
              />
            ),
          },
          {
            key: 'escalated',
            label: <span style={{ color: SEMANTIC.direct, fontWeight: 600 }}>线下转桥接/线上统计</span>,
            children: <EscalatedPoolPanel />,
          },
        ]}
      />

      <CreateOrderModal
        open={modalOpen || !!editingOrder}
        directAddMode={directAddMode}
        onClose={() => {
          setModalOpen(false);
          setDispatchPrefill(null);
          setDispatchSourceOrderId(null);
          setDirectAddMode(false);
          setEditingOrder(null);
        }}
        onCreated={() => {
          fetchPool();
          setEditingOrder(null);
          if (dispatchSourceOrderId) {
            ordersApi.markPoolHandled(dispatchSourceOrderId).catch(() => {});
            setDispatchSourceOrderId(null);
          }
        }}
        userId={useAuthStore.getState().user?.id}
        editingOrder={editingOrder || undefined}
        initialValues={dispatchPrefill || undefined}
      />

      {/* Companion detail modal */}
      <Modal
        title={null}
        open={!!selectedCompanion}
        onCancel={() => setSelectedCompanion(null)}
        footer={null}
        width={420}
        style={{ top: 60 }}
      >
        {selectedCompanion && (
          <div style={{ textAlign: 'center' }}>
            <span
              style={{
                width: 40,
                height: 40,
                borderRadius: '50%',
                display: 'inline-block',
                marginBottom: 8,
                background:
                  selectedCompanion.status === CompanionStatus.BUSY
                    ? SEMANTIC.danger
                    : selectedCompanion.status === CompanionStatus.ENTERTAINMENT
                      ? SEMANTIC.online
                      : selectedCompanion.status === CompanionStatus.AVAILABLE
                        ? SEMANTIC.idle
                        : TEXT.tertiary,
                boxShadow:
                  isPersonnelOnline(selectedCompanion) ? `0 0 16px ${SEMANTIC.online}` : 'none',
                animation:
                  isPersonnelOnline(selectedCompanion) ? 'pulse-glow 2s ease-in-out infinite' : 'none',
              }}
            />
            <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>
              {selectedCompanion.displayName || selectedCompanion.username || selectedCompanion.id}
            </div>
            <Space size={4}>
              <Tag color={ROLE_TAG[selectedCompanion.role]?.color || 'default'}>
                {ROLE_TAG[selectedCompanion.role]?.label || selectedCompanion.role}
              </Tag>
              <Tag color={displayStatus(selectedCompanion).color}>{displayStatus(selectedCompanion).label}</Tag>
            </Space>
            <div style={{ marginTop: 16, textAlign: 'left', background: BG.base, borderRadius: 10, padding: 14 }}>
              {selectedCompanion.games &&
              selectedCompanion.games.length > 0 &&
              typeof selectedCompanion.games[0] === 'object' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {selectedCompanion.games.map((g: any, i: number) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                      <span>🎮 {g.game}</span>
                      <span style={{ color: SEMANTIC.direct, fontWeight: 600 }}>{g.rank || '?'}</span>
                      <span style={{ color: g.hasAccount ? SEMANTIC.success : TEXT.tertiary }}>
                        {g.hasAccount ? '有号' : '无号'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <Text type="secondary">未设置游戏资料</Text>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Grab Success Modal */}
      <Modal
        title="🎉 抢单成功"
        open={!!grabbedOrder}
        onCancel={() => {
          setGrabbedOrder(null);
          navigate(ordersPath);
        }}
        footer={null}
        width={480}
      >
        {grabbedOrder && (
          <div style={{ fontSize: DATA_FONT_SIZE }}>
            {/* 字段名一律取 constants/orderFields.ts 的唯一一份口径（老板 2026-09-30）——
                跟订单管理表头、订单详情弹窗、抢单池那一行是同一套字。
                陪玩端照旧少显示「来源 / 引流账号 / 客户昵称 / 客户账号ID」那几项。 */}
            <OrderFieldLine
              items={buildOrderFieldEntries(grabbedOrder, {
                keys: ORDER_DETAIL_FIELD_ORDER,
                isCompanion: user?.role === 'COMPANION',
              })}
              wrap
            />
            <Divider style={{ margin: '10px 0' }} />
            {(grabbedOrder.customFields?.customerWechat ||
              grabbedOrder.customFields?.customerYy ||
              grabbedOrder.customFields?.customerPlatformAccount ||
              grabbedOrder.customFields?.customerRoomCode) && (
              <>
                <div style={{ marginBottom: 6 }}>
                  <Text strong>{ORDER_FIELD_LABELS.customerContact}（点一下可复制）：</Text>
                </div>
                <OrderFieldLine
                  items={buildOrderFieldEntries(grabbedOrder, {
                    keys: ['wechatId', 'yy', 'kook', 'roomCode'],
                  }).map((e) => ({ ...e, copyable: true }))}
                  wrap
                />
              </>
            )}
            {grabbedOrder.customFields?.customerWechatQr && (
              <div style={{ marginTop: 6 }}>
                <div style={{ fontSize: DATA_SUB_FONT_SIZE, color: TEXT.tertiary }}>
                  {ORDER_FIELD_LABELS.customerWechatQr}
                </div>
                <img
                  src={grabbedOrder.customFields.customerWechatQr}
                  alt={ORDER_FIELD_LABELS.customerWechatQr}
                  style={{ maxWidth: 180, borderRadius: 8, display: 'block', marginTop: 4 }}
                />
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default CSDispatchView;
