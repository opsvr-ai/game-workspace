// craftsman-ignore: TS001,TS002,TS003
import React, { useEffect, useState } from 'react';
import { Drawer, List, Tag, DatePicker, Spin, Image, Descriptions, Space, Typography } from 'antd';
import EmptyState from './EmptyState';
import { monitorApi } from '../api/monitor';

const { Text, Title } = Typography;

interface WorkRecord {
  id: string;
  claimedMode?: string;
  claimedPrice?: number;
  transferScreenshotUrl?: string;
  flagged?: string | null;
  compositeUrl?: string | null;
  shotCount?: number;
  blackShotCount?: number;
  validShotCount?: number;
  duration: number;
  startedAt?: string;
  endedAt?: string;
  parentOrder?: { customer?: { customerCode?: string }; amount?: number; gameName?: string };
}

interface Props {
  open: boolean;
  companionId: string | null;
  companionName?: string;
  /** 从「工作抽查异常」跳过来时要高亮 / 滚到中间的那一条工作记录 id。 */
  focusSessionId?: string | null;
  onClose: () => void;
}

const WorkRecordsDrawer: React.FC<Props> = ({ open, companionId, companionName, focusSessionId, onClose }) => {
  const [records, setRecords] = useState<WorkRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [date, setDate] = useState<string | null>(null);

  // 复盘抽查异常时，把「那一条」滚到中间（默认列表可能很长）。
  useEffect(() => {
    if (!open || !focusSessionId || loading) return;
    const t = setTimeout(() => {
      const el = document.querySelector(`[data-work-session="${focusSessionId}"]`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 200);
    return () => clearTimeout(t);
  }, [open, focusSessionId, loading, records]);

  useEffect(() => {
    if (!open || !companionId) return;
    setLoading(true);
    monitorApi
      .workRecords(companionId, date || undefined)
      .then((r: any) => setRecords(r.data?.data || []))
      .catch(() => setRecords([]))
      .finally(() => setLoading(false));
  }, [open, companionId, date]);

  return (
    <Drawer
      title={`工作记录 — ${companionName || companionId || ''}`}
      width={720}
      open={open}
      onClose={onClose}
    >
      <Space style={{ marginBottom: 12 }}>
        <Text>日期：</Text>
        <DatePicker onChange={(d) => setDate(d ? d.format('YYYY-MM-DD') : null)} />
      </Space>

      <Spin spinning={loading}>
        {records.length === 0 && !loading ? (
          <EmptyState description="该日无工作记录" />
        ) : (
          <List
            dataSource={records}
            renderItem={(r) => (
              <List.Item
                key={r.id}
                data-work-session={r.id}
                // 从「工作抽查异常」通知跳过来的那一条：跟订单管理 / 抢单池同一套全局高亮，
                // 不再单独用红框（异常本身还有上面那个「🔴 异常」标签，不会看不清）。
                className={focusSessionId && r.id === focusSessionId ? 'row-jump-focus' : undefined}
                style={{
                  display: 'block',
                  ...(focusSessionId && r.id === focusSessionId ? { padding: 10 } : {}),
                }}
              >
                <Space wrap style={{ marginBottom: 8 }}>
                  <Tag color={r.flagged === 'red' ? 'red' : r.flagged === 'yellow' ? 'gold' : 'default'}>
                    {r.flagged === 'red' ? '🔴 异常' : r.flagged === 'yellow' ? '🟡 可疑' : '正常'}
                  </Tag>
                  {r.shotCount === 0 && <Tag color="red">无工作记录</Tag>}
                  {Number(r.blackShotCount || 0) > 0 && (
                    <Tag color="volcano" title="黑屏/不可用的截图文件保留用于核查，但已从下面的长图中跳过">
                      黑屏/不可用 {r.blackShotCount} 张（长图已跳过）
                    </Tag>
                  )}
                  {r.shotCount != null && (
                    <Text type="secondary">有效截图 {r.validShotCount ?? r.shotCount} / {r.shotCount} 张</Text>
                  )}
                  <Text strong>{r.parentOrder?.gameName}</Text>
                  <Text type="secondary">客户 {r.parentOrder?.customer?.customerCode || '未知'}</Text>
                  <Text type="secondary">
                    {r.startedAt ? new Date(r.startedAt).toLocaleString('zh-CN') : ''} 起
                  </Text>
                </Space>
                <Descriptions size="small" column={3} style={{ marginBottom: 8 }}>
                  <Descriptions.Item label="口供模式">{r.claimedMode || '-'}</Descriptions.Item>
                  <Descriptions.Item label="口供单价">{r.claimedPrice != null ? `${r.claimedPrice}元/h` : '-'}</Descriptions.Item>
                  <Descriptions.Item label="时长">{r.duration}h</Descriptions.Item>
                </Descriptions>
                {r.compositeUrl ? (
                  <Image
                    src={r.compositeUrl}
                    alt="合并长图"
                    style={{ maxWidth: '100%' }}
                  />
                ) : (
                  <Text type="secondary">暂无合并长图（没有可用的清晰截图；黑屏/不可用图已跳过）</Text>
                )}
              </List.Item>
            )}
          />
        )}
      </Spin>
    </Drawer>
  );
};

export default WorkRecordsDrawer;
