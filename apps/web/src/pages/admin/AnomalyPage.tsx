import React, { useCallback, useEffect, useState } from 'react';
import { Card, Segmented, Space, Table, Tag, Typography } from 'antd';
import PageHeader from '../../components/PageHeader';
import http from '../../api/client';
import { message } from '../../utils/feedback';

const { Text } = Typography;

/** 陪玩异常：暂停次数 / 到点后超时 10 分钟仍未结束次数。 */
const AnomalyPage: React.FC = () => {
  const [days, setDays] = useState(7);
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await http.get('/orders/anomaly-ranking', { params: { days } });
      setRows(data?.data ?? []);
    } catch {
      message.error('加载异常排行失败');
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => { void load(); }, [load]);

  return (
    <div>
      <PageHeader
        title="陪玩异常"
        subtitle="重点看谁经常点暂停、谁到点后还多打十几分钟"
        extra={
          <Segmented
            value={days}
            onChange={(v) => setDays(Number(v))}
            options={[
              { label: '近 7 天', value: 7 },
              { label: '近 30 天', value: 30 },
            ]}
          />
        }
      />
      <Card size="small">
        <Space style={{ marginBottom: 10 }}>
          <Text type="secondary">点暂停 / 超时都会实时推到管理端通知；下面是累计排行。</Text>
        </Space>
        <Table
          rowKey="companionId"
          size="small"
          loading={loading}
          pagination={{ pageSize: 20 }}
          dataSource={rows}
          columns={[
            { title: '陪玩', dataIndex: 'name', render: (v: string) => <Text strong>{v || '-'}</Text> },
            {
              title: '暂停次数',
              dataIndex: 'pauseCount',
              width: 110,
              render: (v: number) => <Tag color={v >= 5 ? 'red' : v >= 2 ? 'orange' : 'default'}>{v}</Tag>,
            },
            {
              title: '超时 10 分钟',
              dataIndex: 'overtimeAlertCount',
              width: 120,
              render: (v: number) => <Tag color={v >= 3 ? 'red' : v >= 1 ? 'orange' : 'default'}>{v}</Tag>,
            },
            { title: '涉及服务', dataIndex: 'sessions', width: 100 },
            {
              title: '合计异常',
              dataIndex: 'total',
              width: 100,
              sorter: (a: any, b: any) => a.total - b.total,
              render: (v: number) => <Text strong style={{ color: v >= 5 ? '#cf1322' : undefined }}>{v}</Text>,
            },
          ]}
        />
      </Card>
    </div>
  );
};

export default AnomalyPage;
