import AutoFilterTable from './AutoFilterTable';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, Col, DatePicker, Input, InputNumber, Modal, Popover, Row, Segmented, Select, Space, Table, Tag, Typography} from 'antd';
import { message } from '../utils/feedback';
import { DownloadOutlined, FileZipOutlined } from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import { ordersApi } from '../api/orders';
import http from '../api/client';
import { extractErrorMessage } from '../utils/error-handler';
import { visibleInterval } from '../hooks/usePolling';
import { createZip, type ZipEntry } from '../utils/zip';
import { buildEscalatedPoolCsv, safeFileName, STATE_MAP } from '../utils/escalated-pool-csv';
import { useAuthStore } from '../stores/authStore';
import { TEXT, SEMANTIC } from '../styles/tokens';
import OrderOutcomeModal from './OrderOutcome';
import OrderDetailModal from './OrderDetailModal';

const { Text } = Typography;

/**
 * 「线下→线上流转」的单，线下没人接、被桥接工作室 / 线上俱乐部接走的统计 + 标注
 * （老板 2026-09-29）。
 *
 * 老板原话：「选择线下+线上入池的时候，线下没人接，被桥接工作室或者线上俱乐部接走你要做好统计，
 * 并做好标注，被桥接工作室接走的是首单不结的模式，记录好机密还是绝密、应收多少，钱在哪里等信息
 * 并做好汇总，被线上俱乐部接走的 是按照抽成的模式」。
 *
 * 这页只做「看」：每张单标出去向、结算模式、机密/绝密、单量、应收、应返还、钱在哪，
 * 顶部给一份按月的汇总。算钱口径全部在后端 `listEscalatedPoolOrders` 里，前端只显示。
 */

const yuan = (n: unknown) => `¥${Number(n || 0).toFixed(2)}`;

const MONTH_FMT = 'YYYY-MM';

/** 表格里直接选转给谁 + 转出金额；金额默认带出，可改。 */
const InlineOutflow: React.FC<{
  orderId: string;
  target?: string;
  amount: number;
  defaultAmount?: number;
  options: { value: string; label: string }[];
  balanceByLabel: Record<string, number>;
  onSaved: () => void;
}> = ({ orderId, target, amount, defaultAmount, options, balanceByLabel, onSaved }) => {
  const [who, setWho] = useState<string>(target || '');
  const [val, setVal] = useState<number>(Number(amount) || Number(defaultAmount) || 0);
  useEffect(() => {
    setWho(target || '');
    setVal(Number(amount) || Number(defaultAmount) || 0);
  }, [target, amount, defaultAmount]);
  const save = async (nextWho = who, nextVal = val) => {
    if (!nextWho) return;
    if (nextWho === (target || '') && Number(nextVal) === Number(amount)) return;
    try {
      await ordersApi.setOutflow(orderId, nextWho, Number(nextVal) || 0);
      onSaved();
    } catch { message.error('保存转出失败'); }
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 2 }} onClick={(e) => e.stopPropagation()}>
      <Select
        size="small"
        variant="borderless"
        style={{ minWidth: 64, maxWidth: 92 }}
        value={who || undefined}
        placeholder="选择"
        showSearch
        optionFilterProp="label"
        popupMatchSelectWidth={false}
        options={options}
        onChange={(name) => {
          setWho(String(name));
          void save(String(name), val);
        }}
      />
      <InputNumber
        size="small"
        variant="borderless"
        min={0}
        prefix="¥"
        style={{ width: 78 }}
        value={val}
        onChange={(v) => setVal(Number(v) || 0)}
        onBlur={() => void save()}
        onPressEnter={() => void save()}
      />
      {who && balanceByLabel[who] != null && (
        <span style={{ fontSize: 11, color: '#16a34a' }}>余 ¥{Number(balanceByLabel[who]).toFixed(2)}</span>
      )}
    </div>
  );
};

const InlineInflow: React.FC<{ orderId: string; value: number; defaultValue?: number; onSaved: () => void }> = ({ orderId, value, defaultValue, onSaved }) => {
  const base = Number(value) || Number(defaultValue) || 0;
  const [val, setVal] = useState<number>(base);
  useEffect(() => { setVal(Number(value) || Number(defaultValue) || 0); }, [value, defaultValue]);
  const save = async () => {
    if (Number(val) === Number(value)) return;
    try {
      await ordersApi.setCustomerInflow(orderId, Number(val) || 0);
      onSaved();
    } catch { message.error('保存客户转入失败'); }
  };
  return (
    <InputNumber
      size="small"
      variant="borderless"
      min={0}
      prefix="收 ¥"
      style={{ width: 92 }}
      value={val}
      onClick={(e) => e.stopPropagation()}
      onChange={(v) => setVal(Number(v) || 0)}
      onBlur={() => void save()}
      onPressEnter={() => void save()}
    />
  );
};


const EscalatedPoolPanel: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  /** 店长 / 老板可以按客服筛、看全店；客服只看自己名下（服务端也兜底，见 orders.controller）。 */
  const canPickCs = user?.role === 'ADMIN' || user?.role === 'OWNER';
  const [month, setMonth] = useState<string>(dayjs().format(MONTH_FMT));
  const [csUserId, setCsUserId] = useState<string>('');
  const [csOptions, setCsOptions] = useState<any[]>([]);
  const [rows, setRows] = useState<any[]>([]);
  const [totals, setTotals] = useState<any>({});
  const [loading, setLoading] = useState(false);
  const [exportingAll, setExportingAll] = useState(false);
  // 桥接 / 线上分开看，默认只看桥接，不再掺在一起。
  const [channelView, setChannelView] = useState<'bridge' | 'online' | 'all'>('bridge');
  const [outcomeRow, setOutcomeRow] = useState<any>(null);
  const [detailOrder, setDetailOrder] = useState<any>(null);

  const [quickFlow, setQuickFlow] = useState<any>(null);
  const [quickIn, setQuickIn] = useState(0);
  const [quickOut, setQuickOut] = useState(0);
  const [quickTarget, setQuickTarget] = useState('');
  const [quickSettled, setQuickSettled] = useState(false);
  const [quickSaving, setQuickSaving] = useState(false);
  const [balanceByWechat, setBalanceByWechat] = useState<Record<string, number>>({});
  const [wechatNameById, setWechatNameById] = useState<Record<string, string>>({});
  const [wechatLabelByName, setWechatLabelByName] = useState<Record<string, string>>({});
  const [companionOptions, setCompanionOptions] = useState<{ value: string; label: string }[]>([]);
  const [allWechatOptions, setAllWechatOptions] = useState<{ value: string; label: string }[]>([]);
  const [wechatBalanceByLabel, setWechatBalanceByLabel] = useState<Record<string, number>>({});

  const load = useCallback(async (m: string, cs: string) => {
    setLoading(true);
    try {
      const [{ data }, balRes, compRes, wechatRes] = await Promise.all([
        ordersApi.escalatedPool({ month: m, csUserId: cs || undefined }),
        ordersApi.csWechatBalances().catch(() => null),
        http.get('/companions', { params: { includeBridged: true, includeOnline: true } }).catch(() => null),
        http.get('/companions/all-work-wechats').catch(() => null),
      ]);
      const payload = (data as any)?.data || {};
      setRows(payload.rows || []);
      setTotals(payload.totals || {});
      const map: Record<string, number> = {};
      const nameMap: Record<string, string> = {};
      const labelMap: Record<string, string> = {};
      for (const b of ((balRes?.data as any)?.data || [])) {
        map[b.wechatId] = Number(b.balance || 0);
        nameMap[b.id] = b.wechatId;
        labelMap[b.wechatId] = b.nickname ? `${b.wechatId}（${b.nickname}）` : b.wechatId;
      }
      setBalanceByWechat(map);
      setWechatNameById(nameMap);
      setWechatLabelByName(labelMap);
      setCompanionOptions(
        (((compRes?.data as any)?.data || []) as any[])
          .map((c: any) => ({
            value: c.user?.displayName || c.user?.username || c.id,
            label: c.user?.displayName || c.user?.username || c.id,
          }))
          .filter((x: any) => x.value),
      );
      setAllWechatOptions(
        (((wechatRes?.data as any)?.data || []) as any[]).map((w: any) => {
          return {
            value: w.wechatId,
            label: w.nickname || w.companionName || w.wechatId,
          };
        }),
      );
      const balanceByLabel: Record<string, number> = {};
      for (const w of (((wechatRes?.data as any)?.data || []) as any[])) {
        const label = w.nickname || w.companionName || w.wechatId;
        if (w.type === 'STUDIO' && map[w.wechatId] != null) balanceByLabel[label] = map[w.wechatId];
      }
      setWechatBalanceByLabel(balanceByLabel);
    } catch (e: any) {
      message.error(extractErrorMessage(e, '加载失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(month, csUserId);
    const t = visibleInterval(() => load(month, csUserId), 15000);
    return () => clearInterval(t);
  }, [month, csUserId, load]);

  // 客服名单只有店长 / 老板会拉（客服端不请求这个接口）
  useEffect(() => {
    if (!canPickCs) return;
    http
      .get('/users/cs')
      .then(({ data }) => setCsOptions((data as any)?.data || []))
      .catch(() => {});
  }, [canPickCs]);

  /** 当前这份数据是「谁名下」的 —— 导出文件名和表头用。 */
  const scopeName = useMemo(() => {
    if (canPickCs) {
      if (!csUserId) return '全部客服';
      const hit = csOptions.find((c: any) => c.id === csUserId);
      return hit?.displayName || hit?.username || '指定客服';
    }
    return user?.displayName || user?.username || '我';
  }, [canPickCs, csUserId, csOptions, user]);

  const viewRows = useMemo(() => rows.filter((r: any) => {
    if (channelView === 'all') return true;
    return channelView === 'online' ? r.destination === '线上俱乐部' : r.destination !== '线上俱乐部';
  }), [rows, channelView]);

  const viewTotals = useMemo(() => {
    const t: any = {
      count: 0, units: 0, jimiUnits: 0, juejuUnits: 0,
      bridgeCount: 0, onlineCount: 0,
      grossYuan: 0, bridgeGrossYuan: 0, onlineGrossYuan: 0,
      returnYuan: 0, bridgeReturnYuan: 0, onlineReturnYuan: 0,
      studioNetYuan: 0, moneyInYuan: 0, moneyOutYuan: 0,
    };
    for (const r of viewRows) {
      t.count += 1;
      t.units += Number(r.units || 0);
      if (r.mission === '绝密') t.juejuUnits += Number(r.units || 0);
      else if (r.mission === '机密') t.jimiUnits += Number(r.units || 0);
      t.grossYuan += Number(r.grossYuan || 0);
      t.returnYuan += Number(r.returnYuan || 0);
      t.studioNetYuan += Number(r.studioNetYuan || 0);
      t.moneyInYuan += Number(r.moneyInYuan || 0);
      t.moneyOutYuan += Number(r.moneyOutYuan || 0);
      if (r.destination === '线上俱乐部') {
        t.onlineCount += 1;
        t.onlineGrossYuan += Number(r.grossYuan || 0);
        t.onlineReturnYuan += Number(r.returnYuan || 0);
      } else {
        t.bridgeCount += 1;
        t.bridgeGrossYuan += Number(r.grossYuan || 0);
        t.bridgeReturnYuan += Number(r.returnYuan || 0);
      }
    }
    return t;
  }, [viewRows]);

  /** 一份数据的 CSV 文本（共用工具里那份，界面和导出同源）。 */
  const buildCsvText = (data: { rows?: any[]; totals?: any }, scope: string): string =>
    buildEscalatedPoolCsv(month, scope, data);

  const downloadBlob = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  /** 导出「当前这份」：客服导自己名下的，店长 / 老板导当前选中的那个客服（或全店）。 */
  const exportCsv = () => {
    const csv = buildCsvText({ rows, totals }, scopeName);
    downloadBlob(
      new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }),
      `线下转桥接线上统计_${month}_${safeFileName(scopeName)}_${dayjs().format('YYYYMMDD_HHmm')}.csv`,
    );
    message.success(`已导出 ${rows.length} 单`);
  };

  /**
   * 一键导出全员：每个客服一张月表，打成一个 zip（老板 2026-09-29：「一键导出全体客服（一人一张月表）」）。
   * 每张表都现问服务端（口径跟界面上完全一致），最前面附一张「全店合计」。
   */
  const exportAllCsv = async () => {
    if (!csOptions.length) {
      message.warning('还没拿到客服名单，稍等一下再点');
      return;
    }
    setExportingAll(true);
    try {
      const [allRes, ...perCs] = await Promise.all([
        ordersApi.escalatedPool({ month }),
        ...csOptions.map((c: any) => ordersApi.escalatedPool({ month, csUserId: c.id })),
      ]);
      const files: ZipEntry[] = [
        {
          name: `线下转桥接线上统计_${month}_全店合计.csv`,
          content: buildCsvText(((allRes.data as any)?.data || {}) as any, '全部客服'),
        },
      ];
      csOptions.forEach((c: any, idx: number) => {
        const name = c.displayName || c.username || c.id;
        files.push({
          name: `线下转桥接线上统计_${month}_${safeFileName(name)}.csv`,
          content: buildCsvText(((perCs[idx].data as any)?.data || {}) as any, name),
        });
      });
      downloadBlob(
        createZip(files),
        `线下转桥接线上统计_${month}_全员_${dayjs().format('YYYYMMDD_HHmm')}.zip`,
      );
      message.success(`已打包 ${csOptions.length} 个客服的月表（另附全店合计）`);
    } catch (e: any) {
      message.error(extractErrorMessage(e, '导出失败'));
    } finally {
      setExportingAll(false);
    }
  };

  const openDetail = async (r: any) => {
    try {
      const res = await ordersApi.getOrder(r.orderId);
      setDetailOrder((res.data as any)?.data || null);
    } catch {
      message.error('打开订单详情失败');
    }
  };

  const openQuickFlow = (r: any) => {
    setQuickFlow(r);
    setQuickIn(0);
    setQuickOut(0);
    setQuickTarget(r.players || '');
    setQuickSettled(false);
  };

  const saveQuickFlow = async () => {
    if (!quickFlow) return;
    if (quickIn <= 0 && quickOut <= 0) {
      message.warning('填客户转入或转出金额');
      return;
    }
    setQuickSaving(true);
    try {
      if (quickIn > 0) {
        await ordersApi.addMoneyFlow(quickFlow.orderId, {
          direction: 'IN', amount: quickIn, counterpart: '客户', counterpartType: 'CUSTOMER', note: '客户转入',
        });
      }
      if (quickOut > 0) {
        await ordersApi.addMoneyFlow(quickFlow.orderId, {
          direction: 'OUT', amount: quickOut, counterpart: quickTarget || '对方', counterpartType: 'COMPANION',
          settlementStatus: quickSettled ? 'SETTLED' : 'PENDING', settledAmount: quickSettled ? quickOut : undefined,
          note: '客服转出',
        });
      }
      message.success('已记录');
      setQuickFlow(null);
      await load(month, csUserId);
    } catch (e: any) {
      message.error(extractErrorMessage(e, '保存失败'));
    } finally {
      setQuickSaving(false);
    }
  };

  const columns = [
    {
      title: '时间',
      dataIndex: 'createdAt',
      width: 70,
      render: (v: string) => (v ? dayjs(v).format('MM-DD HH:mm') : '-'),
    },
    {
      title: '客户 / 客服',
      key: 'customer',
      width: 90,
      render: (_: any, r: any) => (
        <div style={{ fontSize: 12, lineHeight: 1.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={`${r.customerCode || r.customerWechat || '—'} · ${r.csName || '—'} 派单`}>
          {r.customerCode || r.customerWechat || '—'}·{r.csName || '—'}
        </div>
      ),
    },
    {
      title: '游戏 / 任务',
      key: 'mission',
      width: 110,
      render: (_: any, r: any) => (
        <div style={{ fontSize: 12, lineHeight: 1.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {r.gameName} <Tag color={r.mission === '绝密' ? 'red' : 'blue'}>{r.mission}</Tag> <Tag>{r.countText}</Tag>
        </div>
      ),
    },
    {
      title: '被谁接走',
      key: 'destination',
      width: 180,
      render: (_: any, r: any) => (
        <div style={{ fontSize: 12, lineHeight: 1.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={`${r.destination || ''} ${r.destinationStudioName || ''} 主陪：${r.mainCompanionName || '—'} 副陪：${r.coCompanionName || '—'}`}>
          {r.destination === '线上俱乐部' ? '线上' : '桥接'}·{r.destinationStudioName || '—'}·
          主陪：{r.mainCompanionName || '—'}·副陪：{r.coCompanionName || '—'}
        </div>
      ),
    },
    {
      title: '结算模式',
      dataIndex: 'settleMode',
      width: 60,
      render: (v: string) => <Tag color={v === '首单不结' ? 'orange' : 'cyan'}>{v}</Tag>,
    },
    {
      title: '单量',
      dataIndex: 'units',
      width: 40,
      align: 'center' as const,
      render: (v: number) => `${v} 单`,
    },
    {
      title: '单价',
      dataIndex: 'unitPriceYuan',
      width: 70,
      align: 'center' as const,
      render: (v: number) => <Text strong>{yuan(v)}</Text>,
    },
    {
      title: '应返还',
      dataIndex: 'returnYuan',
      width: 55,
      align: 'center' as const,
      render: (v: number) => (v > 0 ? <span style={{ color: SEMANTIC.dangerMid }}>{yuan(v)}</span> : '—'),
    },
    {
      title: '工作室应收',
      dataIndex: 'studioNetYuan',
      width: 80,
      align: 'center' as const,
      render: (v: number) => <span style={{ color: SEMANTIC.successDeep }}>{yuan(v)}</span>,
    },
    {
      title: '收款微信',
      key: 'receiveWechat',
      width: 170,
      render: (_: any, r: any) => {
        const wechatOptions = allWechatOptions.length
          ? allWechatOptions
          : Object.keys(balanceByWechat).map((w) => ({ value: w, label: wechatLabelByName[w] || w }));
        return (
          <div
            style={{ fontSize: 12, lineHeight: 1.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
            onClick={(e) => e.stopPropagation()}
          >
            <Select
              size="small"
              variant="borderless"
              style={{ minWidth: 60, maxWidth: 78 }}
              popupMatchSelectWidth={false}
              showSearch
              optionFilterProp="label"
              value={r.csWechatName || undefined}
              placeholder="选"

              options={wechatOptions}
              onClick={(e) => e.stopPropagation()}
              onChange={async (name) => {
                try {
                  await ordersApi.updateOrder(r.orderId, { workWechatName: name });
                  await load(month, csUserId);
                } catch { message.error('保存收款微信失败'); }
              }}
            />
            <InlineInflow orderId={r.orderId} value={r.moneyInYuan} defaultValue={r.defaultInflowYuan} onSaved={() => load(month, csUserId)} />
          </div>
        );
      },
    },
    {
      title: '转给谁',
      key: 'outWechat',
      width: 190,
      render: (_: any, r: any) => {
        const outflows: any[] = r.outflows || [];
        const first = outflows[0];
        const rowNames = [r.mainCompanionName, r.coCompanionName].filter(Boolean) as string[];
        const baseOptions = [
          ...rowNames.map((n) => ({ value: n, label: n })),
          ...allWechatOptions.map((o) => ({ value: o.label, label: o.label })),
          ...companionOptions
            .filter((c) => !allWechatOptions.some((w) => w.label === c.label) && !rowNames.includes(c.label))
            .map((c) => ({ value: c.label, label: c.label })),
        ];
        const targetOptions = baseOptions.filter((o, i) => baseOptions.findIndex((x) => x.value === o.value) === i);
        return (
          <InlineOutflow
            orderId={r.orderId}
            target={first?.counterpart}
            amount={Number(first?.amount || 0)}
            defaultAmount={r.defaultInflowYuan}
            options={targetOptions}
            balanceByLabel={wechatBalanceByLabel}
            onSaved={() => load(month, csUserId)}
          />
        );
      },
    },
    {
      title: '结果',
      dataIndex: 'state',
      width: 50,
      render: (v: string, r: any) => {
        const s = STATE_MAP[v] || { text: v || '—', color: TEXT.heading };
        return (
          <span style={{ color: s.color }} title={r.stateReason || ''}>
            {s.text}
          </span>
        );
      },
    },
    {
      title: '操作',
      key: 'action',
      width: 100,

      fixed: 'right' as const,
      render: (_: any, r: any) => (
        <Space size={4}>
          <Button size="small" onClick={(e) => { e.stopPropagation(); setOutcomeRow(r); }}>
            {r.outcome === 'SUCCESS' || r.outcome === 'FAILED' ? '改结果' : '记结果'}
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <>
      <Card size="small" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Text strong>线下转桥接 / 线上统计</Text>
          <DatePicker
            picker="month"
            allowClear={false}
            value={dayjs(month, MONTH_FMT)}
            onChange={(d: Dayjs | null) => d && setMonth(d.format(MONTH_FMT))}
          />
          <Segmented
            size="small"
            value={channelView}
            onChange={(v) => setChannelView(v as any)}
            options={[
              { label: '桥接工作室', value: 'bridge' },
              { label: '线上俱乐部', value: 'online' },
              { label: '全部', value: 'all' },
            ]}
          />
          {canPickCs ? (
            <Select
              size="small"
              style={{ width: 150 }}
              value={csUserId || undefined}
              onChange={(v) => setCsUserId(v || '')}
              placeholder="全部客服"
              allowClear
              showSearch
              optionFilterProp="label"
              options={csOptions.map((c: any) => ({
                value: c.id,
                label: c.displayName || c.username || c.id,
              }))}
            />
          ) : (
            <Tag color="blue">只看我自己（{scopeName}）</Tag>
          )}
          <Button size="small" icon={<DownloadOutlined />} onClick={exportCsv} disabled={loading}>
            导出 CSV
          </Button>
          {canPickCs && (
            <Button
              size="small"
              icon={<FileZipOutlined />}
              onClick={exportAllCsv}
              loading={exportingAll}
              disabled={loading || !csOptions.length}
            >
              一键导出全员（一人一张）
            </Button>
          )}
          <Text type="secondary" style={{ fontSize: 12 }}>
            只统计被桥接工作室 / 线上俱乐部接走的单（不区分线下入池还是线上入池）；
            导出的 CSV 带上面的汇总，Excel 双击就能开
          </Text>
        </div>
      </Card>

      <Row gutter={12} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}>
          <Card size="small">
            <Text type="secondary">被接走</Text>
            <div style={{ fontSize: 22, fontWeight: 600 }}>
              {viewTotals.count || 0} 单
              <span style={{ fontSize: 13, color: TEXT.secondary, marginLeft: 8 }}>
                桥接 {viewTotals.bridgeCount || 0} / 线上 {viewTotals.onlineCount || 0}
              </span>
            </div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              共 {viewTotals.units || 0} 单量（机密 {viewTotals.jimiUnits || 0} / 绝密 {viewTotals.juejuUnits || 0}）
            </Text>
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Text type="secondary">应收（客户业绩）</Text>
            <div style={{ fontSize: 22, fontWeight: 600 }}>{yuan(viewTotals.grossYuan)}</div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              桥接 {yuan(viewTotals.bridgeGrossYuan)} / 线上 {yuan(viewTotals.onlineGrossYuan)}
            </Text>
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Text type="secondary">应返还（绝密）</Text>
            <div style={{ fontSize: 22, fontWeight: 600, color: SEMANTIC.dangerMid }}>{yuan(viewTotals.returnYuan)}</div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              桥接 {yuan(viewTotals.bridgeReturnYuan)} / 线上 {yuan(viewTotals.onlineReturnYuan)}
            </Text>
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Text type="secondary">工作室应收</Text>
            <div style={{ fontSize: 22, fontWeight: 600, color: SEMANTIC.successDeep }}>{yuan(viewTotals.studioNetYuan)}</div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              已记流入 {yuan(viewTotals.moneyInYuan)} / 流出 {yuan(viewTotals.moneyOutYuan)}
            </Text>
          </Card>
        </Col>
      </Row>

      <Card size="small">
        <AutoFilterTable
          rowKey="orderId"
          size="small"
          loading={loading}
          dataSource={viewRows}
          className="escalated-compact"
          onRow={(record: any) => ({
            onClick: (e: any) => {
              const target = e?.target as HTMLElement | null;
              if (target?.closest?.('.ant-select, .ant-input-number, input, button, a, textarea')) return;
              void openDetail(record);
            },
            style: { cursor: 'pointer' },
          })}
          columns={columns as any}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          tableLayout="fixed"
          locale={{ emptyText: '这个月还没有被桥接工作室 / 线上俱乐部接走的单' }}
        />
      </Card>

      <OrderOutcomeModal
        open={!!outcomeRow}
        order={outcomeRow ? {
          id: outcomeRow.orderId,
          orderCode: outcomeRow.orderCode,
          customFields: {},
          outcome: outcomeRow.outcome || undefined,
          outcomeReason: outcomeRow.outcomeReason || undefined,
        } : {}}
        channel={outcomeRow?.destination === '线上俱乐部' ? 'online' : 'bridge'}
        onClose={() => setOutcomeRow(null)}
        onSaved={() => load(month, csUserId)}
      />

      <OrderDetailModal
        order={detailOrder}
        open={!!detailOrder}
        onClose={() => setDetailOrder(null)}
      />
    </>
  );
};

export default EscalatedPoolPanel;



