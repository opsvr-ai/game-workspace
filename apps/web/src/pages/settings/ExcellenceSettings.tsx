// craftsman-ignore: TS001,TS002
import React, { useCallback, useEffect, useState } from 'react';
import { Button, Card, Col, Divider, InputNumber, Row, Space, Typography } from 'antd';
import { ReloadOutlined, SaveOutlined } from '@ant-design/icons';
import { configApi } from '../../api/config';
import { message } from '../../utils/feedback';

const { Text, Title } = Typography;

/**
 * 2026-10-30：旧的首单/续单/复购四项 KPI 评分整页删除。
 * 现在段位只看「客户利润评分」，这里只保留店长能改的抢单名额。
 */
const ExcellenceSettings: React.FC = () => {
  const [config, setConfig] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const fetchConfig = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await configApi.getAll();
      setConfig(data.data);
    } catch {
      message.error('加载配置失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void fetchConfig(); }, [fetchConfig]);

  const update = (key: string, value: number) =>
    setConfig((c: any) => ({ ...c, [key]: value }));

  const save = async () => {
    setSaving(true);
    try {
      await configApi.update({
        'customer_profit.jimi_baseline': config?.['customer_profit.jimi_baseline'] ?? 35,
        'customer_profit.jueju_baseline': config?.['customer_profit.jueju_baseline'] ?? 30,
        'customer_profit.middle_threshold': config?.['customer_profit.middle_threshold'] ?? 60,
        'customer_profit.top_threshold': config?.['customer_profit.top_threshold'] ?? 80,
        'customer_profit.duration_gap_threshold_hours': config?.['customer_profit.duration_gap_threshold_hours'] ?? 1,
        'customer_profit.duration_gap_deduct_per_hour': config?.['customer_profit.duration_gap_deduct_per_hour'] ?? 5,
        'dispatch.top_tier_daily_new_limit': config?.['dispatch.top_tier_daily_new_limit'] ?? 3,
        'dispatch.middle_tier_daily_new_limit': config?.['dispatch.middle_tier_daily_new_limit'] ?? 2,
        'dispatch.low_tier_daily_new_limit': config?.['dispatch.low_tier_daily_new_limit'] ?? 1,
      });
      message.success('评分标准已保存');
    } catch (e: any) {
      message.error(e?.response?.data?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !config) {
    return <div style={{ textAlign: 'center', padding: 40 }}><Text type="secondary">加载中...</Text></div>;
  }

  return (
    <div>
      <Card
        title="🏆 评分规则与抢单名额"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={fetchConfig} loading={loading}>刷新</Button>
            <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={save}>保存</Button>
          </Space>
        }
      >
        <Title level={5} style={{ marginTop: 0 }}>客户利润评分（365 天）</Title>
        <Text type="secondary" style={{ display: 'block', lineHeight: 1.9 }}>
          只认店长审核通过的扫码业绩总额，不认陪玩自己填的每单金额。
          每客户利润 = 近30天已审核业绩总额 × 工作室比例 ÷ 近30天系统首次出现的新客户数。
          客户数按系统首单自动算，不靠手动点添加成功；故意不点也没用。老客户重新消费只加业绩、不加客户数。
          老员工（已标记老员工）工作室按 30%，新员工按 40%；个人分成比例设了 70% 的也按 30%。
          及格基准：每个客户给工作室至少挣 35 元（绝密按 30 元）。
          达到基准 = 60 分，低于基准按比例降，高于基准按比例涨，最高 100 分。
          60 分以下下等马，60–79 中等马，80 以上上等马。
          系统计时时长和业绩金额折算时长差额超过 1 小时：每差 1 小时扣 5 分（店长可改），扣完再判段位。
          <br />
          战绩图：365 天有效通过张数 ÷ 有服务天数，日均最高 +8，
          <b>只加综合分 / 排行榜，不改段位</b>；所有等级都不强制上传战绩图。
        </Text>

        <Divider />
        <Title level={5} style={{ marginTop: 0 }}>本店客户利润评分标准</Title>
        <Row gutter={16}>
          <Col span={6}>
            <Text type="secondary">机密单基准（元/人/时）</Text>
            <InputNumber
              min={0}
              style={{ width: '100%' }}
              value={config?.['customer_profit.jimi_baseline'] ?? 35}
              onChange={(v) => update('customer_profit.jimi_baseline', Number(v ?? 35))}
            />
          </Col>
          <Col span={6}>
            <Text type="secondary">绝密单基准（元/人/时）</Text>
            <InputNumber
              min={0}
              style={{ width: '100%' }}
              value={config?.['customer_profit.jueju_baseline'] ?? 30}
              onChange={(v) => update('customer_profit.jueju_baseline', Number(v ?? 30))}
            />
          </Col>
          <Col span={6}>
            <Text type="secondary">及格 / 中等马线</Text>
            <InputNumber
              min={0}
              max={100}
              style={{ width: '100%' }}
              value={config?.['customer_profit.middle_threshold'] ?? 60}
              onChange={(v) => update('customer_profit.middle_threshold', Number(v ?? 60))}
            />
          </Col>
          <Col span={6}>
            <Text type="secondary">上等马线</Text>
            <InputNumber
              min={0}
              max={100}
              style={{ width: '100%' }}
              value={config?.['customer_profit.top_threshold'] ?? 80}
              onChange={(v) => update('customer_profit.top_threshold', Number(v ?? 80))}
            />
          </Col>
          <Col span={6}>
            <Text type="secondary">时长差起扣（小时）</Text>
            <InputNumber
              min={0}
              style={{ width: '100%' }}
              value={config?.['customer_profit.duration_gap_threshold_hours'] ?? 1}
              onChange={(v) => update('customer_profit.duration_gap_threshold_hours', Number(v ?? 1))}
            />
          </Col>
          <Col span={6}>
            <Text type="secondary">每差1小时扣分</Text>
            <InputNumber
              min={0}
              style={{ width: '100%' }}
              value={config?.['customer_profit.duration_gap_deduct_per_hour'] ?? 5}
              onChange={(v) => update('customer_profit.duration_gap_deduct_per_hour', Number(v ?? 5))}
            />
          </Col>
        </Row>
        <Text type="secondary" style={{ display: 'block', marginTop: 6, fontSize: 12 }}>
          每个店长只改自己工作室；老板不填则用全站默认。双陪基准按单价的 2 倍自动算。
        </Text>

        <Divider />

        <Title level={5} style={{ marginTop: 0 }}>每日抢单名额</Title>
        <Row gutter={16}>
          <Col span={8}>
            <Text type="secondary">上等马每天</Text>
            <InputNumber
              min={0}
              max={999}
              style={{ width: '100%' }}
              value={config?.['dispatch.top_tier_daily_new_limit'] ?? 3}
              onChange={(v) => update('dispatch.top_tier_daily_new_limit', Number(v ?? 0))}
              suffix="个"
            />
          </Col>
          <Col span={8}>
            <Text type="secondary">中等马每天</Text>
            <InputNumber
              min={0}
              max={999}
              style={{ width: '100%' }}
              value={config?.['dispatch.middle_tier_daily_new_limit'] ?? 2}
              onChange={(v) => update('dispatch.middle_tier_daily_new_limit', Number(v ?? 0))}
              suffix="个"
            />
          </Col>
          <Col span={8}>
            <Text type="secondary">下等马每天</Text>
            <InputNumber
              min={0}
              max={999}
              style={{ width: '100%' }}
              value={config?.['dispatch.low_tier_daily_new_limit'] ?? 1}
              onChange={(v) => update('dispatch.low_tier_daily_new_limit', Number(v ?? 0))}
              suffix="个"
            />
          </Col>
        </Row>

        <Divider />
        <Text type="secondary">
          素材分：战绩图被采纳 6 张 = 6 素材分 = 每天多 1 个抢单名额，每天最多兑换 2 个，月底清零。
        </Text>
      </Card>
    </div>
  );
};

export default ExcellenceSettings;
