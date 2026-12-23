import AutoFilterTable from '../../components/AutoFilterTable';
// craftsman-ignore: TS001,TS002,TS003
import React, { useState, useEffect, useCallback } from 'react';
import {
  Card,
  Button,
  Space,
  Typography,
  Table,
  Tag,
  Statistic,
  Row,
  Col,
  Drawer,
  Tooltip,
  Input,
  Segmented,
} from 'antd';
import { message } from '../../utils/feedback';
import { ReloadOutlined, SettingOutlined } from '@ant-design/icons';
import { PieChart, Pie, Cell, ResponsiveContainer } from 'recharts';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import { financeApi } from '../../api/finance';
import { ordersApi } from '../../api/orders';
import { useAuthStore } from '../../stores/authStore';
import PageHeader from '../../components/PageHeader';
import OrderOutcomeModal from '../../components/OrderOutcome';
import StatCard from '../../components/StatCard';
import CsShiftBoard from '../../components/CsShiftBoard';
import { orderTypeConfig } from '../../constants/orders';
import { TEXT, SEMANTIC } from '../../styles/tokens';

const { Text } = Typography;

/**
 * 客服提成 · 今日看板（老板 2026-09-29 重做）。
 *
 * 老板原话：「并不是订单派出去了，被抢走了就计算了……线上不好判定，需要接单者给我反馈，
 * 比如派给桥接俱乐部一个订单，对方对陪玩不满意，那么这单就不成功。」
 * 所以这一页的单数 / 提成只认**成功单**：
 *  - 本店线下单：陪玩点「开始首单」系统就判成功，不用反馈；
 *  - 桥接 / 线上单：等接单方反馈「成功」才算，没反馈就是「待反馈」，先不计提成；
 *  - 不成功要选原因（原因在「选项字典 → 反馈不成功的原因」里能改），原因排行在点开的明细里。
 *
 * 一屏看清每人：发单 / 派出 / 线下·桥接·线上各几单 / 成功·不成功·待反馈 / 成功率 /
 * 应发提成 / 底薪日发 / 今日应发 / 当月累计。老板、店长、客服都看得见。
 *
 * 钱的口径（老板 2026-09-30）只有一套，和月底真正结算、工资生成完全一样：
 *  - 底薪永远全额：桥接没跑到最低单数**不扣底薪**（老板：「别这样了，扣底薪客服会不愿意的」）；
 *  - 桥接提成按**本月单价阶梯**：本月 < 最低单数 1 元/单、≥ 3 元门槛 3 元/单、≥ 5 元门槛 5 元/单；
 *  - 不再有「未达标提成 × 50%」这种罚则（以前只有这一页这么算，月底并不这么算，客服照着看会以为少拿钱）。
 */

/** 入池方式（老板 2026-10-01）：线下→线上流转 / 线上→线下流转。 */
const POOL_SCOPE: Record<string, { label: string; color: string }> = {
  OFFLINE_FIRST: { label: '线下→线上流转', color: 'blue' },
  ONLINE_FIRST: { label: '线上→线下流转', color: 'purple' },
};

const CHANNEL: Record<string, { label: string; color: string }> = {
  offline: { label: '线下', color: 'green' },
  bridge: { label: '桥接', color: 'purple' },
  online: { label: '线上', color: 'geekblue' },
};

const STATE: Record<string, { label: string; color: string }> = {
  SUCCESS: { label: '成功', color: SEMANTIC.successDeep },
  FAILED: { label: '不成功', color: SEMANTIC.dangerMid },
  PENDING: { label: '待反馈', color: SEMANTIC.warningDeep },
  NONE: { label: '未开始', color: TEXT.tertiary },
};

const yuan = (v: any, digits = 1) => `¥${Number(v || 0).toFixed(digits)}`;

/** 表格列排序：按某个数值字段升 / 降序（点表头的小箭头切换）。 */
const byNumber =
  (key: string) =>
  (a: Record<string, unknown>, b: Record<string, unknown>): number =>
    Number(a[key] || 0) - Number(b[key] || 0);

const CsCommissionTodayPage: React.FC = () => {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  // 点开某一行：这个客服今天发出的单 + 每张单的结果
  const [drill, setDrill] = useState<any>(null);
  const [drillLoading, setDrillLoading] = useState(false);
  const [outcomeTarget, setOutcomeTarget] = useState<any>(null);
  // 「今天我们店接的单」（老板 2026-09-30）：桥接店 / 线上俱乐部看自己今天接的单和结果
  const [received, setReceived] = useState<any>(null);
  const [receivedLoading, setReceivedLoading] = useState(false);
  // 客服明细的筛选（老板 2026-10-07：「不能筛选？」）。
  // 全店合计在上面那排卡里，这张表是「一个人一行」——以前有 0 单的人也在表里，
  // 想单独看谁都只能拿眼睛找。现在能按名字搜、也能把 0 单的人收起来（默认还是全看）。
  const [csSearch, setCsSearch] = useState('');
  const [csOnlyActive, setCsOnlyActive] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data: res } = await financeApi.commission.today();
      setData((res as any)?.data || null);
    } catch (err: any) {
      message.error(err?.response?.data?.message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadReceived = useCallback(async () => {
    setReceivedLoading(true);
    try {
      const { data: res } = await financeApi.commission.receivedToday();
      setReceived((res as any)?.data || null);
    } catch {
      // 接单看板拉不到（老服务端 / 断网）不该把提成看板一起弄崩
      setReceived(null);
    } finally {
      setReceivedLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    loadReceived();
  }, [load, loadReceived]);

  // 对方客服「催一下」时，接单方正开着的这一页立刻刷新
  useEffect(() => {
    const onChased = () => loadReceived();
    window.addEventListener('chunlv:received-board-updated', onChased);
    return () => window.removeEventListener('chunlv:received-board-updated', onChased);
  }, [loadReceived]);

  // 客服只能点开自己那一行（后端也只返回自己的明细）；店长 / 老板点谁都行
  const isCs = user?.role === 'CS';
  const canOpenRow = (row: any) => !isCs || row.userId === user?.id;

  const openRow = async (row: any) => {
    if (!canOpenRow(row)) return;
    setDrill({ row, orders: null });
    setDrillLoading(true);
    try {
      const { data: res } = await financeApi.commission.csTodayOrders(row.userId);
      setDrill({ row, orders: (res as any)?.data || [] });
    } catch (err: any) {
      message.error(err?.response?.data?.message || '加载明细失败');
      setDrill({ row, orders: [] });
    } finally {
      setDrillLoading(false);
    }
  };

  /** 「催一下」：线上 / 桥接单还挂着「待反馈」时，催接单工作室（桥接店 / 线上俱乐部）给个说法。 */
  const chaseFeedback = async (r: any) => {
    const id = r?.orderId || r?.id;
    if (!id) return;
    try {
      await ordersApi.chaseFeedback(id);
      message.success('已催接单工作室反馈结果');
      load();
      if (drill?.row) openRow(drill.row);
    } catch (err: any) {
      message.error(err?.response?.data?.message || '催失败');
    }
  };

  const s = data?.summary || null;
  const csList: any[] = data?.csList || [];
  // 筛过的表（「全店今日应发」那张卡用的还是未筛的 todayPayTotal，不受影响）
  const csFiltersOn = csSearch.trim() !== '' || csOnlyActive;
  const csShown = !csFiltersOn
    ? csList
    : csList.filter((r) => {
        if (csOnlyActive && !(Number(r.published) > 0) && !(Number(r.wechatAdds) > 0)) return false;
        const kw = csSearch.trim().toLowerCase();
        if (!kw) return true;
        return `${r.displayName || ''} ${r.username || ''}`.toLowerCase().includes(kw);
      });
  const todayPayTotal = csList.reduce((sum, r) => sum + Number(r.todayPay || 0), 0);
  const failReasons: Array<[string, number]> = Object.entries(s?.failReasons || {}).sort(
    (a: any, b: any) => b[1] - a[1],
  ) as Array<[string, number]>;

  /**
   * 「我的今日」（老板 2026-10-06）：「最好也给客服弄一个今日图，跟陪玩那样的 ——
   * 知道今天接了多少、挣了多少、多少成功、多少失败那样。」
   *
   * 客服看自己那一行；店长 / 老板看全店合计（同一份数据，不另算一套口径）。
   * 数字全部来自 `/finance/commission/today`，跟提成、跟月底结算同源。
   */
  const isCsRole = user?.role === 'CS';
  const myRow = isCsRole ? csList.find((r) => r.userId === user?.id) : null;
  const board = isCsRole ? myRow : s;
  const boardPay = isCsRole ? Number(myRow?.todayPay || 0) : todayPayTotal;
  const boardCards: Array<{
    title: string;
    value: number;
    suffix?: string;
    prefix?: string;
    precision?: number;
    hint?: string;
    color?: string;
    pay?: boolean;
  }> = [
    { title: isCsRole ? '今天发单' : '全店发单', value: board?.published ?? 0, suffix: '单', hint: '客服今天发出的正式订单（不含加微信登记、不含陪玩/店长自发单、不含取消单）' },
    { title: isCsRole ? '今天加微信' : '全店加微信', value: board?.wechatAdds ?? 0, suffix: '人', hint: '当班登记到客服工作微信的客户数（同一客服同一客户去重）；这不算派单' },
    { title: '成功', value: board?.success ?? 0, suffix: '单', hint: '线下陪玩点「开始首单」/ 桥接·线上反馈成功' },
    { title: '不成功', value: board?.failed ?? 0, suffix: '单', hint: '没打成的，不计提成', color: SEMANTIC.dangerDeep },
    { title: '待反馈', value: board?.pending ?? 0, suffix: '单', hint: '桥接 / 线上还没给结果' },
    {
      title: '成功率',
      value: board?.successRate ?? 0,
      suffix: '%',
      hint: '成功 ÷（成功 + 不成功）；待反馈的不算分母',
    },
    {
      title: isCsRole ? '今天挣了' : '全店今日应发',
      value: boardPay,
      prefix: '¥',
      precision: 1,
      // 老板 2026-10-06：「点提成也可以看到今日 +多少提成 + 明细」—— 这张卡点一下开明细抽屉。
      hint: isCsRole
        ? '底薪按天折算 + 提成（只有成功单才算提成）—— 点一下看今日 +多少提成 + 每一单明细'
        : '底薪按天折算 + 提成（只有成功单才算提成）',
      color: SEMANTIC.dangerDeep,
      pay: true,
    },
  ];

  /** 客服点「今天挣了」那张卡 → 直接开自己的今日明细（和表格里那一列同一个抽屉）。 */
  const openMyDetail = () => {
    if (!isCsRole) return;
    const row =
      myRow ||
      ({ userId: user?.id, displayName: user?.displayName || user?.username, todayPay: boardPay } as any);
    void openRow(row);
  };
  const boardPie: Array<{ name: string; value: number; color: string }> = [
    { name: '成功', value: Number(board?.success || 0), color: SEMANTIC.successDeep },
    { name: '不成功', value: Number(board?.failed || 0), color: SEMANTIC.dangerMid },
    { name: '待反馈', value: Number(board?.pending || 0), color: SEMANTIC.warningDeep },
    { name: '未开始', value: Number(board?.unstarted || 0), color: TEXT.tertiary },
  ].filter((d) => d.value > 0);

  const summaryCards = [
    { title: '今日发单（客服正式单）', value: s?.published ?? 0, suffix: '单', hint: '客服今天发出的正式订单：不含加客服微信登记、不含陪玩/店长自发单、不含取消单' },
    { title: '派出去了', value: s?.dispatched ?? 0, suffix: '单', hint: '客服正式单里已经被陪玩抢到 / 线上·桥接已标注接走并进入单量统计的（没派出去的不算）' },
    { title: '今日加客服微信', value: s?.wechatAdds ?? 0, suffix: '人', hint: '当班加到客服工作微信的客户数（同一客服同一客户去重）；单独统计，不算进发单数' },
    {
      title: '还没开始首单',
      value: s?.unstarted ?? 0,
      suffix: '单',
      hint: '陪玩已经抢到手、但一直没点「开始首单」也没报结果的单（既不算成功也不算不成功，到期会提醒陪玩报结果）',
    },
    { title: '待反馈', value: s?.pending ?? 0, suffix: '单', hint: '桥接 / 线上还没反馈结果' },
    { title: '不成功', value: s?.failed ?? 0, suffix: '单', hint: '接单方反馈不成功，不计提成' },
    { title: '成功', value: s?.success ?? 0, suffix: '单', hint: '线下开始首单 / 桥接线上反馈成功' },
  ];

  const columns: any[] = [
    {
      title: '客服',
      dataIndex: 'displayName',
      fixed: 'left' as const,
      width: 128,
      render: (v: string, r: any) => (
        <div>
          <Text strong>{v || r.username || '-'}</Text>
          <div style={{ marginTop: 2 }}>
            <Tag style={{ marginInlineEnd: 0 }} color={POOL_SCOPE[r.poolScope]?.color || 'default'}>
              {POOL_SCOPE[r.poolScope]?.label || '先本店线下'}
            </Tag>
          </div>
        </div>
      ),
    },
    { title: '发单', dataIndex: 'published', width: 74, sorter: byNumber('published'), render: (v: number) => <Text strong>{v ?? 0}</Text> },
    { title: '加微信', dataIndex: 'wechatAdds', width: 78, sorter: byNumber('wechatAdds'), render: (v: number) => <Text strong style={{ color: '#07c160' }}>{v ?? 0}</Text> },
    { title: '派出', dataIndex: 'dispatched', width: 74, sorter: byNumber('dispatched'), render: (v: number) => <Text strong>{v ?? 0}</Text> },
    {
      title: '线下',
      key: 'offlineOrders',
      width: 92,
      sorter: byNumber('offlineOrders'),
      render: (_: unknown, r: any) => (
        <div>
          <Text strong>{r.offlineOrders ?? 0} 单</Text>
          <div style={{ fontSize: 11, color: TEXT.tertiary }}>业绩 {yuan(r.offlineFlow)}</div>
          <div style={{ fontSize: 11, color: SEMANTIC.dangerDeep }}>提成 {yuan(r.offlineCommission)}</div>
        </div>
      ),
    },
    {
      // 桥接这块**按本月口径**显示（真正算钱的是本月单价阶梯）：
      // 以前这一列写的是「今天达标没有」，钱却按月度阶梯算，客服会看错。
      title: '桥接（本月）',
      key: 'monthBridgeUnits',
      width: 168,
      sorter: byNumber('monthBridgeUnits'),
      render: (_: unknown, r: any) => (
        <div>
          <Text strong>本月 {r.monthBridgeUnits ?? 0} 单</Text>
          <div style={{ marginTop: 2 }}>
            <Tag color={r.bridgeMetMonth ? 'green' : 'default'}>{yuan(r.bridgeUnitYuan ?? 0)}/单</Tag>
            {r.nextTierUnits == null ? (
              <Text type="secondary" style={{ fontSize: 11 }}>
                已到最高档
              </Text>
            ) : (
              <Text type="secondary" style={{ fontSize: 11 }}>
                再 {Math.max(0, Number(r.nextTierUnits) - Number(r.monthBridgeUnits ?? 0))} 单 → {yuan(r.nextTierYuan ?? 0)}/单
              </Text>
            )}
          </div>
          <div style={{ fontSize: 11, color: SEMANTIC.dangerDeep }}>提成 {yuan(r.bridgeCommission)}</div>
          <div style={{ fontSize: 11 }} className="text-secondary">
            <Text type="secondary" style={{ fontSize: 11 }}>
              今日 {r.bridgeOrders ?? 0}/{r.bridgeTarget ?? 0}
              {r.bridgeMet ? '（够了）' : '（还没够）'}·仅统计
            </Text>
          </div>
        </div>
      ),
    },
    {
      title: '线上',
      key: 'onlineOrders',
      width: 92,
      sorter: byNumber('onlineOrders'),
      render: (_: unknown, r: any) => (
        <div>
          <Text strong>{r.onlineOrders ?? 0} 单</Text>
          <div style={{ fontSize: 11, color: SEMANTIC.dangerDeep }}>提成 {yuan(r.onlineCommission)}</div>
        </div>
      ),
    },
    {
      title: '成功 / 不成功 / 待反馈',
      key: 'success',
      width: 190,
      sorter: byNumber('success'),
      render: (_: unknown, r: any) => (
        <div>
          <span style={{ color: STATE.SUCCESS.color, fontWeight: 600 }}>{r.success ?? 0}</span>
          <span style={{ color: TEXT.disabled }}> / </span>
          <span style={{ color: STATE.FAILED.color, fontWeight: 600 }}>{r.failed ?? 0}</span>
          <span style={{ color: TEXT.disabled }}> / </span>
          <span style={{ color: STATE.PENDING.color, fontWeight: 600 }}>{r.pending ?? 0}</span>
        </div>
      ),
    },
    {
      title: '成功率',
      dataIndex: 'successRate',
      width: 86,
      sorter: byNumber('successRate'),
      render: (v: number | null) => (v == null ? <Text type="secondary">-</Text> : `${v.toFixed(0)}%`),
    },
    {
      title: '应发提成',
      dataIndex: 'totalCommission',
      width: 94,
      sorter: byNumber('totalCommission'),
      render: (v: number) => yuan(v),
    },
    {
      title: '底薪(日)',
      dataIndex: 'salaryDaily',
      width: 82,
      render: (v: number, r: any) => (
        <Tooltip title={`月薪 ${yuan(r.baseSalaryYuan)} ÷ 出勤天数 ${data?.config?.fullAttendance ?? '-'}`}>
          <span>{yuan(v)}</span>
        </Tooltip>
      ),
    },
    {
      title: '今日应发',
      dataIndex: 'todayPay',
      width: 96,
      sorter: byNumber('todayPay'),
      render: (v: number) => (
        <Text strong style={{ color: SEMANTIC.dangerDeep, fontSize: 15 }}>
          {yuan(v)}
        </Text>
      ),
    },
    {
      title: '当月累计',
      dataIndex: 'monthTotalYuan',
      width: 96,
      sorter: byNumber('monthTotalYuan'),
      render: (v: number) => <Text type="secondary">{yuan(v)}</Text>,
    },
    {
      title: '明细',
      width: 66,
      fixed: 'right' as const,
      render: (_: unknown, r: any) =>
        canOpenRow(r) ? (
          <Button size="small" type="link" style={{ padding: 0 }} onClick={() => openRow(r)}>
            看单子
          </Button>
        ) : (
          <Tooltip title="客服只能看自己的明细">
            <Text type="secondary" style={{ fontSize: 12 }}>
              -
            </Text>
          </Tooltip>
        ),
    },
  ];

  const drillOrders: any[] = drill?.orders || [];
  const receivedRows: any[] = received?.rows || [];
  const rc = received?.summary || null;

  return (
    <div>
      <PageHeader
        title="客服业绩"
        subtitle={`今日（营业日 ${data?.date || dayjs().format('YYYY-MM-DD')}，12:00 起算）。正式派单、加微信单独统计；提成只认成功单：线下陪玩点「开始首单」即成功，桥接 / 线上要接单方反馈成功才算。`}
        extra={
          <Space>
            {(user?.role === 'OWNER' || user?.role === 'ADMIN') && (
              <Button icon={<SettingOutlined />} onClick={() => navigate('/admin/cs-settings')}>
                去设置
              </Button>
            )}
            <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>
              刷新
            </Button>
          </Space>
        }
      />

      {board && (
        <Card
          size="small"
          style={{ marginBottom: 12, borderColor: '#722ed1' }}
          title={
            <span>
              📅 {isCsRole ? '我的今日' : '全店今日'}（营业日 {data?.date || dayjs().format('YYYY-MM-DD')}）
            </span>
          }
        >
          <Row gutter={[12, 12]} align="middle">
            <Col xs={24} md={16}>
              <Row gutter={[12, 12]}>
                {boardCards.map((c) => {
                  const clickable = !!c.pay && isCsRole;
                  return (
                    <Col xs={8} sm={4} key={c.title}>
                      <Tooltip title={c.hint}>
                        <div
                          style={clickable ? { cursor: 'pointer' } : undefined}
                          onClick={clickable ? openMyDetail : undefined}
                        >
                          <Statistic
                            title={c.title}
                            value={c.value}
                            precision={c.precision}
                            prefix={c.prefix}
                            suffix={c.suffix}
                            valueStyle={c.color ? { color: c.color } : undefined}
                          />
                        </div>
                      </Tooltip>
                      {clickable ? (
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          点击看明细 ›
                        </Text>
                      ) : null}
                    </Col>
                  );
                })}
              </Row>
            </Col>
            <Col xs={24} md={8}>
              {boardPie.length > 0 ? (
                <ResponsiveContainer width="100%" height={170}>
                  <PieChart>
                    <Pie
                      data={boardPie}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      outerRadius={52}
                      innerRadius={26}
                      label={({ name, value }) => `${name} ${value}单`}
                    >
                      {boardPie.map((d, i) => (
                        <Cell key={i} fill={d.color} />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
              ) : (
                <Text type="secondary">今天还没有发单</Text>
              )}
            </Col>
          </Row>
          {/*
            老板 2026-10-07：「成功 不成功 待反馈 的数量都不对把？」
            —— 单看那三个数会觉得对不上（发单 48，怎么只有 8 成功 + 0 不成功 + 5 待反馈），
            因为「发单了没人接」和「抢了单还没点开始首单」这两档根本没有地方显示。
            这里把账直接算给老板看：五档加起来必须等于发单数，对不上就是真出错了。
          */}
          {!isCsRole && (
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 10, lineHeight: 1.9 }}>
              发单 {board?.published ?? 0} 单（客服正式单，不含加微信登记） ＝ 没人接 {s?.notDispatched ?? 0} ＋ 还没开始首单{' '}
              {s?.unstarted ?? 0} ＋ 待反馈 {s?.pending ?? 0} ＋ 不成功 {s?.failed ?? 0} ＋ 成功 {s?.success ?? 0}；另有加客服微信 {s?.wechatAdds ?? 0} 人，单独统计，不算派单。
              <br />
              其中「还没开始首单」＝ 陪玩已经抢到手、但一直没点「开始首单」也没报结果的单；「没人接」＝ 发出去还没人抢。
              {(s?.otherPublisherOrders ?? 0) > 0 && (
                <>
                  <br />
                  另有 {s?.otherPublisherOrders ?? 0} 单（成功 {s?.otherPublisherSuccess ?? 0} 单）是陪玩 / 店长自己在客户管理里建的，只作全店参考，不计入上面客服发单、不进下面的客服明细、也不算客服提成。
                </>
              )}
            </Text>
          )}
        </Card>
      )}

      {/* 每天 12:00–24:00 每个客服派单数 / 加微信数（客服端、店长端同源） */}
      <CsShiftBoard />

      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        {summaryCards.map((c) => (
          <Col xs={12} sm={8} md={4} key={c.title}>
            <Tooltip title={c.hint}>
              <StatCard
                label={c.title}
                value={c.suffix === '%' ? `${c.value}%` : `${c.value} ${c.suffix}`}
                tint={c.title === '不成功' ? SEMANTIC.dangerDeep : undefined}
              />
            </Tooltip>
          </Col>
        ))}
      </Row>

      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={6}>
          <StatCard
            label="线下（本店陪玩）"
            value={`${s?.offlineOrders ?? 0} 单`}
            sub={`业绩 ${yuan(s?.offlineFlow)} · 提成 ${yuan(s?.offlineCommission)}`}
            tint={SEMANTIC.dangerDeep}
          />
        </Col>
        <Col xs={12} sm={6}>
          <StatCard
            label="桥接（别家工作室）"
            value={`${s?.bridgeOrders ?? 0} 单`}
            sub={`提成 ${yuan(s?.bridgeCommission)}`}
            tint={SEMANTIC.dangerDeep}
          />
        </Col>
        <Col xs={12} sm={6}>
          <StatCard
            label="线上（租赁俱乐部）"
            value={`${s?.onlineOrders ?? 0} 单`}
            sub={`提成 ${yuan(s?.onlineCommission)}`}
            tint={SEMANTIC.dangerDeep}
          />
        </Col>
        <Col xs={12} sm={6}>
          <StatCard
            label="桥接达标（本月）"
            value={`${s?.bridgeMetMonthCount ?? 0} / ${s?.csCount ?? 0} 人`}
            tint={
              (s?.bridgeMetMonthCount ?? 0) === (s?.csCount ?? 0) && (s?.csCount ?? 0) > 0
                ? SEMANTIC.success
                : SEMANTIC.warning
            }
            sub={
              <>
                本月跑到 {data?.config?.bridgeLadder?.minUnits ?? 130} 单 → 单价升到{' '}
                {yuan(data?.config?.bridgeLadder?.tier3Yuan ?? 3)}/单，{data?.config?.bridgeLadder?.tier5Units ?? 260} 单 →{' '}
                {yuan(data?.config?.bridgeLadder?.tier5Yuan ?? 5)}/单。没跑到只是单价停在{' '}
                {yuan(data?.config?.bridgeLadder?.baseUnitYuan ?? 1)}/单，不扣底薪、不扣提成；每天{' '}
                {s?.bridgeTarget ?? 10} 单只是看板上的进度，线上按
                {data?.config?.onlineMode === 'PER_ORDER'
                  ? `每单 ¥${data?.config?.onlinePerOrderYuan ?? 1}`
                  : `业绩 ${data?.config?.onlineRatePercent ?? 1}%`}
                算
              </>
            }
          />
        </Col>
      </Row>

      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={24} sm={12} md={8}>
          <StatCard
            label="今日应发合计（全体客服）"
            value={`¥${Number(todayPayTotal || 0).toFixed(1)}`}
            tint={SEMANTIC.dangerDeep}
            sub="= 底薪按天折算 + 提成（一套口径：桥接只按本月单价阶梯算，不扣底薪、不打折提成）"
          />
        </Col>
        <Col xs={24} sm={12} md={16}>
          <Card size="small" title="不成功的原因（今天）">
            {failReasons.length === 0 ? (
              <Text type="secondary">今天还没有「不成功」的单</Text>
            ) : (
              <Space size={[6, 6]} wrap>
                {failReasons.map(([reason, count]) => (
                  <Tag key={reason} color="red">
                    {reason} × {count}
                  </Tag>
                ))}
              </Space>
            )}
          </Card>
        </Col>
      </Row>

      <Card
        size="small"
        title={
          csFiltersOn
            ? `客服明细（筛出 ${csShown.length} / 共 ${csList.length} 人）`
            : `客服明细（${csList.length}人）`
        }
        extra={
          <Space size={8} wrap>
            <Input.Search
              placeholder="搜索客服姓名 / 账号"
              allowClear
              size="small"
              style={{ width: 190 }}
              value={csSearch}
              onChange={(e) => setCsSearch(e.target.value)}
            />
            <Segmented
              size="small"
              value={csOnlyActive ? 'active' : 'all'}
              onChange={(v) => setCsOnlyActive(v === 'active')}
              options={[
                { label: '全部', value: 'all' },
                { label: '只看有发单的', value: 'active' },
              ]}
            />
          </Space>
        }
      >
        <AutoFilterTable
          rowKey="userId"
          size="small"
          loading={loading}
          pagination={false}
          dataSource={csShown}
          locale={{ emptyText: csFiltersOn ? '没有符合筛选条件的客服' : '今日暂无客服提成数据' }}
          // 横滚宽度 = 各列 width 之和（128+74+74+92+168+92+190+86+94+82+96+96+66=1338）。
          // 写小了 antd 会把表头按比例压扁，「成功 / 不成功 / 待反馈」被挤成三条竖着念。
          scroll={{ x: 1338 }}
          onRow={(r: any) => ({
            onClick: () => openRow(r),
            style: { cursor: canOpenRow(r) ? 'pointer' : 'default' },
          })}
          columns={columns}
        />
      </Card>

      <Card
        size="small"
        style={{ marginTop: 12 }}
        title="今天我们店接的单（别的店发来、我们陪玩接的）"
        extra={
          <Text type="secondary" style={{ fontSize: 12 }}>
            桥接工作室 / 线上俱乐部看这里：今天接了多少、成功多少、不成功多少
          </Text>
        }
      >
        <Space size={[6, 6]} wrap style={{ marginBottom: 10 }}>
          <Tag color="blue">接单 {rc?.total ?? 0}</Tag>
          {Number(rc?.units || 0) !== Number(rc?.total || 0) && <Tag color="blue">算 {rc?.units ?? 0} 份</Tag>}
          <Tag color="green">成功 {rc?.success ?? 0}</Tag>
          <Tag color="red">不成功 {rc?.failed ?? 0}</Tag>
          <Tag color="orange">待反馈 {rc?.pending ?? 0}</Tag>
          <Tag color="purple">成功率 {rc?.successRate == null ? '-' : rc.successRate.toFixed(0) + '%'}</Tag>
          <Tag>桥接 {rc?.bridge ?? 0}</Tag>
          <Tag>线上 {rc?.online ?? 0}</Tag>
          {(rc?.chased ?? 0) > 0 && <Tag color="volcano">被催过 {rc.chased} 单</Tag>}
        </Space>
        <AutoFilterTable
          rowKey="orderId"
          size="small"
          loading={receivedLoading}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          dataSource={receivedRows}
          locale={{ emptyText: '今天还没有接到别的店的单' }}
          scroll={{ x: 900 }}
          columns={[
            {
              title: '订单',
              dataIndex: 'orderCode',
              width: 104,
              render: (v: string, r: any) => (
                <div>
                  <Text strong>{v || r.orderId?.slice(0, 8)}</Text>
                  <div style={{ fontSize: 11, color: TEXT.tertiary }}>{r.gameName || '—'}</div>
                </div>
              ),
            },
            {
              title: '渠道 / 发单店',
              width: 132,
              render: (_: unknown, r: any) => (
                <div>
                  <Tag color={CHANNEL[r.channel]?.color || 'default'} style={{ marginInlineEnd: 0 }}>
                    {CHANNEL[r.channel]?.label || r.channel}
                  </Tag>
                  <div style={{ fontSize: 11, color: TEXT.tertiary, marginTop: 2 }}>{r.issuerStudio || '—'}</div>
                </div>
              ),
            },
            { title: '接单陪玩', dataIndex: 'companionName', width: 100, render: (v: string) => v || '—' },
            {
              title: '客户',
              width: 120,
              render: (_: unknown, r: any) => (
                <Text style={{ fontSize: 12 }}>{r.customerCode || r.customerWechat || '—'}</Text>
              ),
            },
            { title: '金额', dataIndex: 'amount', width: 70, render: (v: number) => yuan(v, 0) },
            {
              title: '结果',
              width: 138,
              render: (_: unknown, r: any) => {
                const st = STATE[r.state] || STATE.NONE;
                return (
                  <div>
                    <Text strong style={{ color: st.color }}>
                      {st.label}
                    </Text>
                    {r.state === 'FAILED' && r.outcomeReason && (
                      <div style={{ fontSize: 11, color: SEMANTIC.dangerMid }}>{r.outcomeReason}</div>
                    )}
                    {r.outcomeBy && <div style={{ fontSize: 11, color: TEXT.tertiary }}>{r.outcomeBy} 记</div>}
                    {r.refundedAt && <div style={{ fontSize: 11, color: TEXT.tertiary }}>已退款</div>}
                  </div>
                );
              },
            },
            {
              title: '催',
              width: 86,
              render: (_: unknown, r: any) =>
                r.chaseCount > 0 ? (
                  <Tooltip title={'对方最后催于 ' + dayjs(r.chasedAt).format('MM-DD HH:mm')}>
                    <Tag color="volcano" style={{ marginInlineEnd: 0 }}>
                      催过 {r.chaseCount} 次
                    </Tag>
                  </Tooltip>
                ) : (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    -
                  </Text>
                ),
            },
            {
              title: '操作',
              width: 88,
              fixed: 'right' as const,
              render: (_: unknown, r: any) =>
                r.state === 'PENDING' ? (
                  <Button size="small" onClick={() => setOutcomeTarget(r)}>
                    记结果
                  </Button>
                ) : (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    已反馈
                  </Text>
                ),
            },
          ]}
        />
      </Card>

      <Drawer
        open={!!drill}
        onClose={() => setDrill(null)}
        width={720}
        title={drill ? `${drill.row?.displayName || drill.row?.username || '客服'} 今天发出的单` : ''}
      >
        {drill?.row && (
          <Space size={[6, 6]} wrap style={{ marginBottom: 12 }}>
            <Tag color="blue">发单 {drill.row.published ?? 0}</Tag>
            <Tag color="green">成功 {drill.row.success ?? 0}</Tag>
            <Tag color="red">不成功 {drill.row.failed ?? 0}</Tag>
            <Tag color="orange">待反馈 {drill.row.pending ?? 0}</Tag>
            <Tag color="purple">今日应发 {yuan(drill.row.todayPay)}</Tag>
          </Space>
        )}
        <AutoFilterTable
          rowKey="orderId"
          size="small"
          loading={drillLoading}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          dataSource={drillOrders}
          locale={{ emptyText: '今天还没有发出去的单' }}
          scroll={{ x: 640 }}
          columns={[
            {
              title: '订单',
              dataIndex: 'orderCode',
              width: 96,
              render: (v: string, r: any) => (
                <div>
                  <Text strong>{v || r.orderId?.slice(0, 8)}</Text>
                  <div style={{ fontSize: 11, color: TEXT.tertiary }}>
                    {orderTypeConfig[r.type]?.label || r.type || '首单'}
                  </div>
                </div>
              ),
            },
            {
              title: '渠道',
              dataIndex: 'channel',
              width: 108,
              render: (v: string, r: any) => (
                <div>
                  <Tag color={CHANNEL[v]?.color || 'default'} style={{ marginInlineEnd: 0 }}>
                    {CHANNEL[v]?.label || v}
                  </Tag>
                  {r.units === 2 && (
                    <div style={{ fontSize: 11, color: TEXT.tertiary, marginTop: 2 }}>主+副 2 份</div>
                  )}
                </div>
              ),
            },
            {
              title: '客户 / 陪玩',
              width: 190,
              render: (_: unknown, r: any) => (
                <div>
                  <div>
                    <Text>{r.customerCode || r.customerWechat || '—'}</Text>
                  </div>
                  <div style={{ fontSize: 11, color: TEXT.tertiary }}>
                    {r.companionName || '还没人接'}
                    {r.companionStudio ? ` · ${r.companionStudio}` : ''}
                  </div>
                </div>
              ),
            },
            { title: '金额', dataIndex: 'amount', width: 74, render: (v: number) => yuan(v, 0) },
            {
              title: '结果',
              width: 132,
              render: (_: unknown, r: any) => {
                const st = STATE[r.state] || STATE.NONE;
                return (
                  <div>
                    <Text strong style={{ color: st.color }}>
                      {st.label}
                    </Text>
                    {r.state === 'FAILED' && r.outcomeReason && (
                      <div style={{ fontSize: 11, color: SEMANTIC.dangerMid }}>{r.outcomeReason}</div>
                    )}
                    {r.outcomeBy && <div style={{ fontSize: 11, color: TEXT.tertiary }}>{r.outcomeBy} 记</div>}
                    {r.state === 'PENDING' && r.chaseCount > 0 && (
                      <div style={{ fontSize: 11, color: '#fa541c' }}>已催 {r.chaseCount} 次</div>
                    )}
                    {r.refundedAt && <div style={{ fontSize: 11, color: TEXT.tertiary }}>已退款</div>}
                  </div>
                );
              },
            },
            {
              title: '操作',
              width: 140,
              fixed: 'right' as const,
              render: (_: unknown, r: any) =>
                r.channel !== 'offline' ? (
                  <Space size={4}>
                    <Button size="small" onClick={() => setOutcomeTarget(r)}>
                      记结果
                    </Button>
                    {r.state === 'PENDING' && (
                      <Button size="small" type="link" style={{ padding: 0 }} onClick={() => chaseFeedback(r)}>
                        催一下
                      </Button>
                    )}
                  </Space>
                ) : (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    线下自动判
                  </Text>
                ),
            },
          ]}
        />
      </Drawer>

      <OrderOutcomeModal
        open={!!outcomeTarget}
        order={outcomeTarget ? { ...outcomeTarget, id: outcomeTarget.orderId } : {}}
        channel={outcomeTarget?.channel}
        onClose={() => setOutcomeTarget(null)}
        onSaved={() => {
          load();
          if (drill?.row) openRow(drill.row);
        }}
      />
    </div>
  );
};

export default CsCommissionTodayPage;

