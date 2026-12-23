import React, { useCallback, useEffect, useState } from 'react';
import { Card, DatePicker, Button, Space, Table, Typography, Tag, Row, Col } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import { statsApi } from '../api/stats';
import { useAuthStore } from '../stores/authStore';

const { Text } = Typography;

/**
 * 客服当班战报（老板 2026-12-23）：
 * 每天 12:00–24:00（北京时间）本店每个客服派了多少单、加了几个微信。
 * 客服端和店长端用同一个接口、同一份口径，客服自己的行高亮。
 */
const CsShiftBoard: React.FC = () => {
  const user = useAuthStore((s) => s.user);
  const [date, setDate] = useState<Dayjs | null>(null);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await statsApi.getCsShift(date ? date.format('YYYY-MM-DD') : undefined);
      setData((res.data as any)?.data || null);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 30000);
    return () => window.clearInterval(t);
  }, [load]);

  const rows: any[] = data?.rows || [];
  const studioNames = Array.from(new Set(rows.map((r) => r.studioName).filter(Boolean)));
  const showStudio = studioNames.length > 1;
  const isLive = !!data?.isLive;
  const columns = [
    {
      title: '客服', key: 'cs', width: 150,
      render: (_: unknown, r: any) => (
        <Space size={6}>
          <Text strong={r.csUserId === user?.id}>{r.csDisplayName || r.csName}</Text>
          {r.csUserId === user?.id && <Tag color="blue" style={{ margin: 0 }}>我</Tag>}
        </Space>
      ),
    },
    ...(showStudio ? [{ title: '门店', dataIndex: 'studioName', key: 'studio', width: 150 }] : []),
    {
      title: '派单数', dataIndex: 'orderCount', key: 'orderCount', width: 110, align: 'right' as const,
      render: (v: number) => <Text strong style={{ fontSize: 18, color: '#1677ff' }}>{v} 单</Text>,
    },
    {
      title: '加微信数', dataIndex: 'wechatAddCount', key: 'wechatAddCount', width: 120, align: 'right' as const,
      render: (v: number) => <Text strong style={{ fontSize: 18, color: '#07c160' }}>{v} 人</Text>,
    },
  ];

  return (
    <Card
      size="small"
      style={{ marginBottom: 16 }}
      title={(
        <Space wrap>
          <Text strong>客服当班战报</Text>
          <Tag color="blue">12:00–24:00</Tag>
          {data?.date && <Text type="secondary">{data.date} 当班</Text>}
          {isLive && <Tag color="green">当班中</Tag>}
        </Space>
      )}
      extra={(
        <Space wrap>
          <DatePicker
            size="small"
            allowClear
            value={date}
            onChange={(v) => setDate(v)}
            placeholder={data?.isToday ? '今天当班' : '选择当班日期'}
            disabledDate={(d) => d && d.isAfter(dayjs(), 'day')}
          />
          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新</Button>
        </Space>
      )}
    >
      <Row gutter={12} style={{ marginBottom: 10 }}>
        <Col><Text type="secondary">派单合计</Text> <Text strong style={{ fontSize: 20, marginLeft: 4 }}>{data?.totals?.orderCount ?? 0} 单</Text></Col>
        <Col><Text type="secondary" style={{ marginLeft: 16 }}>加微信合计</Text> <Text strong style={{ fontSize: 20, color: '#07c160', marginLeft: 4 }}>{data?.totals?.wechatAddCount ?? 0} 人</Text></Col>
        <Col><Text type="secondary" style={{ marginLeft: 16, fontSize: 12 }}>每天 12:00–24:00 自动统计 · 30 秒刷新</Text></Col>
      </Row>
      <Table
        rowKey="csUserId"
        size="small"
        columns={columns as any}
        dataSource={rows}
        loading={loading}
        pagination={false}
        locale={{ emptyText: '这个当班还没有客服统计' }}
        rowClassName={(r) => (r.csUserId === user?.id ? 'cs-shift-own-row' : '')}
      />
      <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
        派单数 = 当班发出且已经被陪玩抢到 / 线上·桥接标注接走、未取消的正式订单（没派出去的不算）；加微信数 = 当班添加到工作微信的客户数（同一客服同一客户去重）。客服端、店长端同源同口径，每 30 秒自动更新。
      </Text>
    </Card>
  );
};

export default CsShiftBoard;
