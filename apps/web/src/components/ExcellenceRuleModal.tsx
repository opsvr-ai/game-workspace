import React from 'react';
import { Modal, Typography } from 'antd';

const { Paragraph, Text } = Typography;

interface Props {
  open: boolean;
  onClose: () => void;
  initial?: any;
}

/**
 * 2026-10-30：旧的首单率/续单率/复购率评分说明整页删除，改为客户利润评分口径。
 */
const ExcellenceRuleModal: React.FC<Props> = ({ open, onClose }) => (
  <Modal open={open} onCancel={onClose} footer={null} title="评分规则" width={560}>
    <Paragraph>按「店长审核通过的扫码业绩总额 + 近 30 天点击添加成功的去重客户数」计算；不认陪玩自己填的每单金额。</Paragraph>
    <Paragraph>
      <Text strong>每客户利润 = 近30天已审核业绩 × 工作室比例 ÷ 近30天添加成功客户数</Text>
    </Paragraph>
    <Paragraph>客户数按系统首单自动算，不靠手动点添加成功；故意不点也没用。老客户重新消费只加业绩、不加客户数。</Paragraph>
    <Paragraph>及格基准：每个客户给工作室至少挣 35 元（绝密按 30 元）。</Paragraph>
    <Paragraph>达到基准 = 60 分；低于基准按比例降；高于基准按比例涨，最高 100 分。</Paragraph>
    <Paragraph>60 分以下下等马，60–79 中等马，80 以上上等马。</Paragraph>
    <Paragraph>系统计时时长与业绩金额折算时长差额超过 1 小时，每差 1 小时扣 5 分（店长可调），扣完再判段位。</Paragraph>
    <Paragraph>战绩图按 365 天日均通过张数加分，最高 +8，只加综合分，不改段位。</Paragraph>
  </Modal>
);

export default ExcellenceRuleModal;
