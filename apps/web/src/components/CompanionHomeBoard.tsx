// craftsman-ignore: TS001,TS002,TS003
import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Row, Col, Progress, Tag, Typography, Space, Empty } from 'antd';
import { useNavigate } from 'react-router-dom';
import { BRAND, TEXT, SEMANTIC, BORDER } from '../styles/tokens';
import { tierMeta } from '../constants/tiers';
import StatCard from './StatCard';
import { companionsApi } from '../api/companions';

const { Text } = Typography;

/**
 * 陪玩端首页看板（老板 2026-10-04）。
 * 老板原话：「我打开首页，把我想看的全部一目了然多好……包括陪玩端 客服端 老板端 都让他们去首页一目了然」，
 * 而且明确要「进度条样式，从高到低排列」。所以这一块全部用进度条，不用表格：
 *   ① 我的关键数字（今日/本月业绩、单量、名额、客户）
 *   ② 我的 KPI 进度条（首单成功率 / 续单率 / 复购率 / 微信添加率 / 转化率）+ 综合分与距下一级
 *   ③ 我的客户消费榜（金额从高到低，进度条）
 */

const yuan = (v: unknown) => `¥${(Number(v) || 0).toFixed(1)}`;
const pct = (v: unknown) => `${Math.round(Number(v) || 0)}%`;

const ATT_META: Record<string, { label: string; color: string }> = {
  PRESENT: { label: '正常打卡', color: SEMANTIC.success },
  LATE: { label: '迟到', color: SEMANTIC.dangerDeep },
  EARLY_LEAVE: { label: '早退', color: '#FA8C16' },
  LATE_EARLY: { label: '迟到 + 早退', color: SEMANTIC.dangerDeep },
  ABSENT: { label: '未打卡', color: '#8C8C8C' },
  NOT_STARTED: { label: '未到上班时间', color: '#8C8C8C' },
};

const Bar: React.FC<{ label: string; percent: number; text: string; color: string }> = ({ label, percent, text, color }) => (
  <div style={{ marginBottom: 6 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
      <Text style={{ color: TEXT.heading }}>{label}</Text>
      <Text strong style={{ color }}>{text}</Text>
    </div>
    <Progress percent={Math.max(0, Math.min(100, Math.round(percent)))} showInfo={false} strokeColor={color} size="small" />
  </div>
);

interface Props {
  /** 「我的工作台」接口（/companions/me/workbench） */
  workbench: any;
  /** 我的综合分 / 段位 / 距下一级（/companions/me/excellence） */
  excellence: any;
  /** 今日抢单名额（/orders/pool/status） */
  quota: any;
  /** 我的客户列表（/customers） */
  customers: any[];
  /** 我今天的考勤（/companions/me/attendance-today） */
  attendance: any;
}

const CompanionHomeBoard: React.FC<Props> = ({ workbench, excellence, quota, customers, attendance }) => {
  const navigate = useNavigate();
  const [customerProfit, setCustomerProfit] = useState<any>(null);
  useEffect(() => {
    companionsApi.customerProfit().then(({ data }) => setCustomerProfit(data?.data ?? null)).catch(() => {});
  }, []);
  const w = workbench || {};
  // 本月业绩：只算他自己那份 —— 当主陪拿主陪金额、当搭档拿搭档金额，「搭档（别人）那份」永远不进这个数。
  // 服务端 workbench 直接给总额，这里只显示它。
  // 以前这里兜底过 excellence.revenueYuan —— 那是「最近 30 天」的数（还把上个月算进来），
  // 跟「本月」不是一回事，也正是老板看着像「把别人的钱加进来了」的原因之一，已删掉。
  //
  // 老板 2026-10-08：「本月业绩 ¥X（只算自己那份）……小字摊开『当主陪 ¥A + 当搭档 ¥B』……
  // 这个小字都不用写，谁还不知道只算自己的那一部分呢？」—— 所以卡片上只留「本月业绩 ¥X」，
  // 小字拆分和那句悬停说明整条删掉（口径一个字没变，只是不再写在脸上）。
  const monthRevenue = Number(w?.monthRevenue ?? w?.tierInfo?.monthlyRevenue ?? 0);
  // 段位分 = 四项 KPI（不含战绩图加分）；段位 / 距下一级都看它。
  const rankScore = Number(customerProfit?.baseScore ?? excellence?.tierScore ?? excellence?.rankScore ?? 0);
  const tier = String(customerProfit?.tier || excellence?.tier || 'MIDDLE');
  const tierInfo = tierMeta(tier);
  const excellentThreshold = 80;
  const middleThreshold = 60;
  const nextGapText = !excellence
    ? '评分加载中…'
    : tier === 'TOP'
      ? '已是最高段位 👑'
      : tier === 'MIDDLE'
        ? `距上等马还差 ${Math.max(0, excellentThreshold - rankScore)} 分（上等马线 ${excellentThreshold} 分）`
        : `距中等马还差 ${Math.max(0, middleThreshold - rankScore)} 分（中等马线 ${middleThreshold} 分）`;
  // 进度条分母取「下一档分数线」：这样条子涨多少 = 离升级还差多少，不拿 999 那种大数当分母。
  const nextLine = rankScore < middleThreshold ? middleThreshold : rankScore < excellentThreshold ? excellentThreshold : 0;
  const scoreMax = Math.max(1, nextLine || rankScore || 100);

  const list = Array.isArray(customers) ? customers : [];
  const sortedCustomers = [...list]
    .map((c: any) => ({ ...c, spent: Number(c?.totalSpent ?? c?.spent ?? 0) }))
    .sort((a: any, b: any) => b.spent - a.spent)
    .slice(0, 10);
  const maxSpent = Math.max(1, ...sortedCustomers.map((c: any) => c.spent));
  const totalSpent = list.reduce((s: number, c: any) => s + Number(c?.totalSpent ?? 0), 0);

  const att = attendance ? ATT_META[String(attendance.status)] : null;
  const attTime = attendance?.loginAt ? new Date(attendance.loginAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : null;

  return (
    <div style={{ marginBottom: 12 }}>
      {customerProfit && (
        <Card size="small" style={{ marginBottom: 12 }} title="客户利润评分（近 30 天）">
          <Space size={18} wrap>
            <Text strong>近30天新客户：{customerProfit.customerCount ?? 0}</Text>
            <Text strong>段位分（决定等级）：{customerProfit.baseScore ?? customerProfit.averageScore ?? 0}</Text>
            <Text>已审核业绩：¥{customerProfit.approvedRevenueYuan ?? 0}</Text>
            <Text>每客户利润：¥{customerProfit.perCustomerProfitYuan ?? 0}</Text>
            <Text>战绩图加分：+{customerProfit.battleBonus ?? 0}</Text>
            <Text strong>综合分（排行榜）：{customerProfit.compositeScore ?? customerProfit.averageScore ?? 0}</Text>
            <Text>总利润：¥{customerProfit.totalProfitYuan ?? 0}</Text>
            {Number(customerProfit.timeDeduction || 0) > 0 && (
              <Text type="danger">时长差 {customerProfit.durationGapHours ?? 0}h 扣 {customerProfit.timeDeduction} 分</Text>
            )}
            <Tag color={customerProfit.tier === 'TOP' ? 'green' : customerProfit.tier === 'MIDDLE' ? 'gold' : 'red'}>
              {customerProfit.tier === 'TOP' ? '上等马' : customerProfit.tier === 'MIDDLE' ? '中等马' : '下等马'}
            </Tag>
          </Space>
        </Card>
      )}
      {/* 老板 2026-10-05：「给陪玩提示一下，不点结束不会计入影响评分增加，让他们主动点」——
          摆在他每天必看的首页最上面，一句话说清「不点结束 = 这一单不算数」。 */}
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 10 }}
        message="打完一定要点「结束服务」！"
        description="系统只认「已经打完（结束过）」的单：不点结束，这一单不计业绩，也不算首单成交 / 续单 / 复购 —— 分数和抢单名额都会少。到点后右下角会每隔一会儿提醒你一次。"
      />
      {/* ① 关键数字 */}
      <Row gutter={[8, 8]} style={{ marginBottom: 10 }}>
        <Col xs={12} md={4}>
          <StatCard
            label="今日业绩"
            value={yuan(w.todayRevenue)}
            sub={`本月业绩 ${yuan(monthRevenue)}`}
            tint={BRAND.primary}
          />
        </Col>
        <Col xs={12} md={4}><StatCard label="今日接单" value={`${w.todayOrderCount ?? 0} 单`} sub={`本月 ${w.monthlyOrderCount ?? 0} 单`} tint={`${SEMANTIC.success}`} /></Col>
        <Col xs={12} md={4}><StatCard label="段位分 · 段位" value={rankScore} sub={<span style={{ color: tierInfo.color }}>{tierInfo.label}</span>} tint={tierInfo.color} /></Col>
        <Col xs={12} md={4}>
          <StatCard
            label="今日剩余抢单名额"
            value={quota ? `${quota.remaining ?? 0} 个` : '—'}
            sub={quota ? `每天发 ${quota.dailyLimit ?? 0} 个 · 今天已用 ${quota.usedToday ?? 0}` : '名额加载中…'}
            tint={Number(quota?.remaining) > 0 ? '#722ED1' : '#FA8C16'}
          />
        </Col>
        <Col xs={12} md={4}><StatCard label="我的客户" value={`${list.length} 个`} sub={`累计消费 ${yuan(totalSpent)}`} tint="#EB2F96" /></Col>
        {/* 今日考勤：本店把「陪玩考勤」关掉时接口返回 null —— 这张卡整张不显示
            （老板 2026-10-04：陪玩是提成制、没必要考勤），不再挂个「未考勤」占地方。 */}
        {attendance && (
          <Col xs={12} md={4}>
            <StatCard
              label="今日考勤"
              value={att ? att.label : '未考勤'}
              sub={attTime ? `${attTime} 打卡 · 上班 ${attendance?.workStart || '—'}` : `上班时间 ${attendance?.workStart || '—'}`}
              tint={att ? att.color : '#8C8C8C'}
            />
          </Col>
        )}
      </Row>

      <Row gutter={[12, 12]}>
        {/* ② 我的 KPI */}
        <Col xs={24} lg={12}>
          <Card size="small" title="📈 我的 KPI（达标自动加分）" style={{ height: '100%' }}>
            <Bar label="微信添加成功率" percent={Number(w.wechatAddRate ?? 0)} text={pct(w.wechatAddRate)} color="#EB2F96" />
            <Bar label="转化率" percent={Number(w.conversionRate ?? 0)} text={pct(w.conversionRate)} color="#FA8C16" />
            <div style={{ marginTop: 8, paddingTop: 8, borderTop: `1px dashed ${BORDER.base}` }}>
              <Bar label="段位分" percent={(rankScore / scoreMax) * 100} text={nextLine > 0 ? `${rankScore} / ${scoreMax}` : `${rankScore} 分`} color={tierInfo.color} />
              <Space size={6} wrap style={{ marginTop: 2 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>{nextGapText}</Text>
                {excellence?.scoreDelta?.hasBaseline && excellence.scoreDelta.delta !== 0 ? (
                  <Tag color={excellence.scoreDelta.delta > 0 ? 'green' : 'red'} style={{ marginInlineEnd: 0 }}>
                    今日 {excellence.scoreDelta.delta > 0 ? '+' : ''}{excellence.scoreDelta.delta} 分
                  </Tag>
                ) : null}
                {/* 老板 2026-10-18：上传战绩图放到等级评分旁边，别埋在另一个菜单里 */}
                <Button size="small" type="primary" ghost onClick={() => navigate('/companion/battle-screenshots')}>
                  📸 上传战绩图
                </Button>
                <Text type="secondary" style={{ fontSize: 11 }}>被采纳 6 张 = 每天多 1 个抢单名额</Text>
              </Space>
            </div>
          </Card>
        </Col>

        {/* ③ 我的客户消费榜 */}
        <Col xs={24} lg={12}>
          <Card size="small" title="💰 我的客户消费榜（从高到低）" style={{ height: '100%' }}>
            {sortedCustomers.length ? (
              sortedCustomers.map((c: any) => (
                <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
                  <span style={{ width: 96, fontSize: 12, color: TEXT.heading, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {c.customerCode || c.wechatId || '客户'}
                  </span>
                  <div style={{ flex: 1 }}>
                    <Progress percent={Math.round((c.spent / maxSpent) * 100)} showInfo={false} strokeColor="#EB2F96" size="small" />
                  </div>
                  <span style={{ width: 72, textAlign: 'right', fontSize: 12, fontWeight: 600, color: '#EB2F96' }}>{yuan(c.spent)}</span>
                </div>
              ))
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有客户，抢到单加上客户微信就会出现在这里" />
            )}
          </Card>
        </Col>
      </Row>

      {/* 每日数据已按老板要求移除首单/续单/复购口径 */}
    </div>
  );
};

export default CompanionHomeBoard;
