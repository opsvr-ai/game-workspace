import AutoFilterTable from '../components/AutoFilterTable';
// craftsman-ignore: TS001,TS002,TS003
import React, { useState, useEffect, useCallback } from 'react';
import { Card, Typography, Button, Row, Col, Space, DatePicker, Select, Input, Table, Tag } from 'antd';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import { statsApi } from '../api/stats';
import DueFollowUpBanner from '../components/DueFollowUpBanner';
import CsShiftBoard from '../components/CsShiftBoard';
import PageHeader from '../components/PageHeader';
import { orderStatusConfig } from '../constants/orders';

import { BG, SEMANTIC } from '../styles/tokens';
const { Text } = Typography;
const { RangePicker } = DatePicker;

const paidToConfig: Record<string, string> = {
  CS_WECHAT: '客服工作微信',
  COMPANION_WECHAT: '陪玩微信',
  STUDIO_ACCOUNT: '工作室账号',
  OTHER: '其他',
};

const StatsPage: React.FC = () => {
  const today = dayjs();
  const [range, setRange] = useState<[Dayjs, Dayjs]>([today, today]);
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [feeStatus, setFeeStatus] = useState<string | undefined>(undefined);
  const [gameName, setGameName] = useState('');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const doLoad = useCallback(async () => {
    setLoading(true);
    try {
      const res = await statsApi.getDaily({
        dateFrom: range[0].format('YYYY-MM-DD'),
        dateTo: range[1].format('YYYY-MM-DD'),
        status,
        feeStatus,
        gameName: gameName || undefined,
        onlyCs: true,
      });
      setData((res.data as any)?.data || null);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [range, status, feeStatus, gameName]);

  useEffect(() => {
    doLoad();
  }, [doLoad]);

  if (loading && !data) {
    return <Card><Text>加载中...</Text></Card>;
  }

  const s = data?.summary || {
    totalOrders: 0, totalAmount: 0, claimedCount: 0, claimedAmount: 0,
    unassignedCount: 0, feePaidCount: 0, feeUnpaidCount: 0,
    wechatCount: 0, alipayCount: 0,
  };
  const csList = data?.csList || [];
  const orders = data?.orders || [];

  // 合并列（老板 2026-09-27：别重叠、别浪费空间）：原来 16 列写死 scroll.x=1600，
  // 1920 的屏只有 1591px，最右边「费账号」被切掉半截；现在同类信息上下两行合成一列，
  // 总量降到 1120px，一屏放得下；更窄的屏才会横向滚。
  const columns = [
    {
      title: '订单',
      key: 'order',
      width: 140,
      render: (_: unknown, o: any) => (
        <div style={{ lineHeight: 1.4 }}>
          <div style={{ whiteSpace: 'nowrap' }}>{o.orderCode || '-'}</div>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {dayjs(o.createdAt).format('MM/DD HH:mm')}
          </Text>
        </div>
      ),
    },
    { title: '游戏', dataIndex: 'gameName', width: 90 },
    { title: '金额', dataIndex: 'amount', width: 90, render: (v: number) => <Text strong style={{ color: SEMANTIC.dangerDeep }}>¥{v?.toFixed(1)}</Text> },
    { title: '状态', dataIndex: 'status', width: 90, render: (v: string) => {
      const cfg = orderStatusConfig[v] ?? { color: 'default', label: v };
      return <Tag color={cfg.color}>{cfg.label}</Tag>;
    } },
    {
      title: '客服',
      key: 'cs',
      width: 130,
      render: (_: unknown, o: any) => (
        <div style={{ lineHeight: 1.4 }}>
          <div style={{ whiteSpace: 'nowrap' }}>{o.csName || '-'}</div>
          <Text type="secondary" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
            认领:{o.claimedCsName || '-'}
          </Text>
        </div>
      ),
    },
    { title: '工作微信', dataIndex: 'csWorkWechatName', width: 110, render: (v: string) => v || '-' },
    {
      title: '收款',
      key: 'payment',
      width: 160,
      render: (_: unknown, o: any) => (
        <div style={{ lineHeight: 1.4 }}>
          <div style={{ whiteSpace: 'nowrap' }}>{paidToConfig[o.customerPaidTo] || o.customerPaidTo || '-'}</div>
          <Text type="secondary" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
            {o.customerPaymentAccountName || '-'}
          </Text>
        </div>
      ),
    },
    {
      title: '陪玩',
      key: 'companion',
      width: 130,
      render: (_: unknown, o: any) => (
        <div style={{ lineHeight: 1.4 }}>
          <div style={{ whiteSpace: 'nowrap' }}>{o.companionName || '-'}</div>
          {o.companionStudio && (
            <Text type="secondary" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
              {o.companionStudio}
            </Text>
          )}
        </div>
      ),
    },
    {
      title: '陪玩费',
      key: 'companionFee',
      width: 180,
      render: (_: unknown, o: any) => (
        <div style={{ lineHeight: 1.4 }}>
          <div style={{ whiteSpace: 'nowrap' }}>
            <Text strong>{o.companionFeeAmount != null ? `¥${o.companionFeeAmount.toFixed(1)}` : '-'}</Text>{' '}
            <Tag color={o.companionFeeStatus === 'PAID' ? 'green' : 'orange'} style={{ margin: 0 }}>
              {o.companionFeeStatus === 'PAID' ? '已付' : '未付'}
            </Tag>
            <Text type="secondary" style={{ fontSize: 11, marginLeft: 4 }}>
              {o.companionFeeMethod === 'WECHAT' ? '微信' : o.companionFeeMethod === 'ALIPAY' ? '支付宝' : '-'}
            </Text>
          </div>
          <Text type="secondary" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
            {o.companionFeeAccount || '-'}
          </Text>
        </div>
      ),
    },
  ];
  // 宽度直接从列定义算，以后加减列不用再手改 scroll.x（就是手改漏了才把最右列压没的）。
  const tableWidth = columns.reduce((total, c) => total + (Number(c.width) || 0), 0);

  return (
    <div>
      <PageHeader
        title="客服派单 / 提成核对"
        subtitle={data?.dateFrom && data?.dateTo ? `${data.dateFrom} ~ ${data.dateTo}` : '按日期区间核对客服的发单、认领与提成'}
        extra={
        <Space wrap>
          <RangePicker value={range} onChange={(v) => v && v[0] && v[1] && setRange([v[0], v[1]])} allowClear={false} />
          <Select placeholder="订单状态" allowClear style={{ width: 120 }} value={status} onChange={(v) => setStatus(v)}>
            {Object.entries(orderStatusConfig).map(([k, c]) => <Select.Option key={k} value={k}>{c.label}</Select.Option>)}
          </Select>
          <Select placeholder="陪玩费状态" allowClear style={{ width: 120 }} value={feeStatus} onChange={(v) => setFeeStatus(v)}>
            <Select.Option value="PAID">已付</Select.Option>
            <Select.Option value="PENDING">未付</Select.Option>
          </Select>
          <Input
            placeholder="游戏名称"
            prefix={<SearchOutlined />}
            allowClear
            style={{ width: 140 }}
            value={gameName}
            onChange={(e) => setGameName(e.target.value)}
            onPressEnter={doLoad}
          />
          <Button type="primary" icon={<ReloadOutlined />} onClick={doLoad} loading={loading}>查询</Button>
        </Space>
        }
      />

      {/* 到点该跟进的客户（客服在跟进台账里记的下次跟进时间）：没有就什么都不显示 */}
      <DueFollowUpBanner />

      {/* 每天 12:00–24:00 每个客服派单数 / 加微信数（客服端、店长端同源） */}
      <CsShiftBoard />

      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={4}><Card size="small"><Text type="secondary">发单总数</Text><div><Text strong style={{ fontSize: 22 }}>{s.totalOrders} 单</Text></div></Card></Col>
        <Col xs={12} sm={4}><Card size="small"><Text type="secondary">总金额</Text><div><Text strong style={{ fontSize: 22, color: SEMANTIC.dangerDeep }}>¥{s.totalAmount.toFixed(0)}</Text></div></Card></Col>
        <Col xs={12} sm={4}><Card size="small"><Text type="secondary">客服认领</Text><div><Text strong style={{ fontSize: 22, color: '#722ed1' }}>{s.claimedCount || 0} 单 / ¥{(s.claimedAmount || 0).toFixed(0)}</Text></div></Card></Col>
        <Col xs={12} sm={4}><Card size="small"><Text type="secondary">未接单</Text><div><Text strong style={{ fontSize: 22, color: s.unassignedCount > 0 ? '#faad14' : '#8c8c8c' }}>{s.unassignedCount} 单</Text></div></Card></Col>
        <Col xs={12} sm={4}><Card size="small"><Text type="secondary">已付 / 未付</Text><div><Text strong style={{ fontSize: 20 }}>{s.feePaidCount} / {s.feeUnpaidCount}</Text></div></Card></Col>
        <Col xs={12} sm={4}><Card size="small"><Text type="secondary">微信 / 支付宝</Text><div><Text strong style={{ fontSize: 18 }}>{s.wechatCount} / {s.alipayCount}</Text></div></Card></Col>
      </Row>

      <Card title={`客服汇总（${csList.length}人）`} size="small" style={{ marginBottom: 16 }}>
        <div style={{ border: '1px solid #f0f0f0', borderRadius: 6, overflow: 'hidden' }}>
          {csList.map((cs: any, i: number) => (
            <div key={cs.csUserId} style={{ padding: '8px 12px', borderBottom: i < csList.length - 1 ? '1px solid #f0f0f0' : 'none', background: i % 2 === 0 ? '#fafafa' : BG.container }}>
              <Row gutter={[12, 4]} align="middle">
                <Col xs={24} sm={3}><Text strong>{cs.csDisplayName || cs.csName}</Text></Col>
                <Col xs={12} sm={2}><Text>发单 {cs.totalOrders}</Text></Col>
                <Col xs={12} sm={2}><Text style={{ color: '#722ed1' }}>认领 {cs.claimedCount || 0}</Text></Col>
                <Col xs={12} sm={2}><Text style={{ color: SEMANTIC.dangerDeep }}>¥{cs.totalAmount.toFixed(0)}</Text></Col>
                <Col xs={24} sm={6}>
                  {(cs.studioBreakdown || []).map((b: any) => (
                    <Text key={b.studioName} style={{ display: 'inline-block', background: b.isOwn ? '#f6ffed' : b.studioType === 'RENTAL' ? '#f9f0ff' : '#e6f4ff', padding: '0 6px', borderRadius: 3, marginRight: 4, fontSize: 12, border: '1px solid ' + (b.isOwn ? '#b7eb8f' : b.studioType === 'RENTAL' ? '#d3adf7' : '#91caff') }}>{b.studioName} {b.count}单 ¥{b.amount.toFixed(0)}</Text>
                  ))}
                </Col>
                <Col xs={8} sm={2}><Text style={{ color: '#52c41a' }}>已付{cs.feePaidCount}</Text><Text style={{ color: '#faad14', marginLeft: 4 }}>未付{cs.feeUnpaidCount}</Text></Col>
                <Col xs={8} sm={2}><Text style={{ color: '#07c160', fontSize: 12 }}>微信{cs.wechatCount} ¥{cs.wechatAmount.toFixed(0)}</Text></Col>
                <Col xs={8} sm={2}><Text style={{ color: '#1677ff', fontSize: 12 }}>支付宝{cs.alipayCount} ¥{cs.alipayAmount.toFixed(0)}</Text></Col>
              </Row>
            </div>
          ))}
        </div>
      </Card>

      <Card title={`订单明细（${orders.length}单）`} size="small">
        <AutoFilterTable
          size="small"
          rowKey="id"
          columns={columns}
          dataSource={orders}
          loading={loading}
          scroll={{ x: tableWidth }}
          pagination={{ pageSize: 20, showSizeChanger: false, showTotal: (t) => `共 ${t} 单` }}
        />
      </Card>
    </div>
  );
};

export default StatsPage;

