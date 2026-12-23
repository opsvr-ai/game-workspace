// craftsman-ignore: TS001,TS002
import React, { useEffect, useState } from 'react';
import { Modal, Descriptions, Image, Tag, Typography, Button, Divider, InputNumber, Select, Radio, Space, Timeline } from 'antd';
import { billingModeConfig } from '../constants';
import {
  canSeeCustomerSource,
  CELL_SUB_TEXT,
  DATA_FONT_SIZE,
  DATA_SUB_FONT_SIZE,
  DETAIL_LABEL_WIDTH,
} from '../constants/datasetColumns';
import {
  ORDER_FIELD_LABELS,
  ORDER_DISPATCH_TEXT_COLOR,
  ORDER_STATUS_TEXT_COLOR,
  orderAmountText,
  orderBillingModeText,
  orderCompanionText,
  orderCustomerContact,
  orderCustomerContactCopyText,
  orderDeltaCountText,
  orderDispatchTypeLabel,
  orderDurationText,
  orderGameText,
  orderServiceTypeText,
  orderStatusLabel,
  orderTypeLabel,
  orderUrgencyText,
} from '../constants/orderFields';
import { useAuthStore } from '../stores/authStore';
import { ordersApi } from '../api/orders';
import { message } from '../utils/feedback';
import { TransferNote, transferList } from './OrderTransferNote';
import { BRAND, TEXT, SEMANTIC } from '../styles/tokens';

const { Text } = Typography;

interface Props {
  order: any | null;
  open: boolean;
  onClose: () => void;
  /** 接单陪玩点「转让订单」时回调（老板 2026-09-29）。不传就不显示这个按钮。 */
  onTransfer?: (order: any) => void;
}

const fmtTime = (v?: string | null) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '-');

/**
 * 订单只读详情。
 *
 * 「广播 / 指定」这类订单按权限不给改，以前整行点不进去、右侧又没有按钮，
 * 客服想核一眼客户微信或备注只能去别处翻。现在整行点开就是这张只读卡。
 */
const OrderDetailModal: React.FC<Props> = ({ order, open, onClose, onTransfer }) => {
  // 陪玩点整行也会开到这张卡（OrdersPage 的 onRow 是「能改的进编辑、不能改的进详情」），
  // 所以「客户昵称 / 客户来源 / 来源账号」这三行也要按角色藏：老板 2026-09-29「陪玩端 隐藏客户小红书信息」。
  // 昵称也是小红书昵称（建单时那个框写的就是「小红书昵称/抖音昵称等」），订单列表对陪玩本来就不显示，
  // 这里不一起藏掉的话，点开整行又能看见。
  // hook 必须放在下面的 `if (!order) return null` 之前。
  const user = useAuthStore((s) => s.user);
  const myCompanionId = user?.companionId;
  const [moneyFlows, setMoneyFlows] = useState<any[]>([]);
  const [wechatNameById, setWechatNameById] = useState<Record<string, string>>({});
  const [wechatList, setWechatList] = useState<any[]>([]);
  const [flowOpen, setFlowOpen] = useState(false);
  const [flowIn, setFlowIn] = useState(0);
  const [flowOut, setFlowOut] = useState(0);
  const [flowTarget, setFlowTarget] = useState('');
  const [flowWechatId, setFlowWechatId] = useState<string | undefined>();
  const [flowSettlement, setFlowSettlement] = useState<'PENDING' | 'SETTLED'>('PENDING');
  const [flowSettled, setFlowSettled] = useState(0);
  const [flowSaving, setFlowSaving] = useState(false);
  useEffect(() => {
    if (!open || !order?.id) return;
    let alive = true;
    Promise.all([
      ordersApi.listMoneyFlows(order.id).catch(() => null),
      ordersApi.csWechatBalances().catch(() => null),
    ]).then(([f, b]) => {
      if (!alive) return;
      setMoneyFlows(((f?.data as any)?.data || []) as any[]);
      const map: Record<string, string> = {};
      const list = ((b?.data as any)?.data || []);
      for (const x of list) map[x.id] = x.wechatId;
      setWechatNameById(map);
      setWechatList(list);
      const csName = (order.customFields as any)?.csWorkWechatName || '';
      const hit = list.find((x: any) => x.wechatId === csName);
      setFlowWechatId(hit?.id);
    });
    return () => { alive = false; };
  }, [open, order?.id]);
  // 老板 2026-10-02：来源那几行只有**发单工作室**的管理端能看到
  const saveFlow = async () => {
    if (!order?.id) return;
    if (flowIn <= 0 && flowOut <= 0) {
      message.warning('请填写客户转入或转出金额');
      return;
    }
    if (flowOut > 0 && !flowTarget.trim()) {
      message.warning('转出要写清楚转给谁');
      return;
    }
    setFlowSaving(true);
    try {
      if (flowIn > 0) {
        await ordersApi.addMoneyFlow(order.id, {
          direction: 'IN',
          amount: flowIn,
          counterpart: '客户',
          counterpartType: 'CUSTOMER',
          workWechatId: flowWechatId,
          note: '客户转入',
        });
      }
      if (flowOut > 0) {
        await ordersApi.addMoneyFlow(order.id, {
          direction: 'OUT',
          amount: flowOut,
          counterpart: flowTarget.trim(),
          counterpartType: 'COMPANION',
          workWechatId: flowWechatId,
          settlementStatus: flowSettlement,
          settledAmount: flowSettlement === 'SETTLED' ? (flowSettled || flowOut) : undefined,
          note: '客服转出',
        });
      }
      const res = await ordersApi.listMoneyFlows(order.id);
      setMoneyFlows(((res.data as any)?.data || []) as any[]);
      setFlowOpen(false);
      setFlowIn(0); setFlowOut(0); setFlowTarget(''); setFlowSettled(0);
      message.success('已记录钱款走向');
    } catch (e: any) {
      message.error(e?.response?.data?.message || '保存失败');
    } finally {
      setFlowSaving(false);
    }
  };

  if (!order) return null;
  // 老板 2026-10-02：来源那几行只有**发单工作室**的管理端能看到
  const showSource = canSeeCustomerSource(order, user);
  // 转让入口（老板 2026-09-29）：只有「我抢到、还没开始服务」的单能自己转给别人，
  // 和 OrdersPage 的 canTransfer、服务端 orders.transferOrder 是同一套口径。
  const canTransfer =
    !!onTransfer &&
    !!myCompanionId &&
    order.companionId === myCompanionId &&
    (order.status === 'GRABBED' || order.status === 'CONFIRMED') &&
    !(order.sessions?.length && order.sessions[0]?.startedAt);
  const cf = order.customFields || {};
  // 联系方式整行取同一个函数，保证跟抢单池那一行、订单管理表显示的是同一段文字
  const contactText = orderCustomerContact(order);
  // 复制只给值，不带「微信 / YY / KOOK / 房间码」这些中文标签（老板 2026-10-18）
  const contactCopyText = orderCustomerContactCopyText(order);
  const companionStudio = order.companion?.studio;
  const coStudio = order.coCompanion?.studio;
  const externalStudio = coStudio && (coStudio.id !== order.studioId || coStudio.type === 'RENTAL')
    ? coStudio
    : companionStudio;
  const isBridged = !!externalStudio?.id && !!order.studioId && order.studioId !== externalStudio.id;
  const mainCompanionName = order.companion?.user?.displayName || order.companion?.user?.username || '';
  const coCompanionName = order.coCompanion?.user?.displayName || order.coCompanion?.user?.username || '';
  const publisherName = order.csUser?.displayName || order.csUser?.username || '';
  const timeline: Array<{ at: string; label: string; detail?: string; color?: string }> = [];
  const pushEvent = (at: any, label: string, detail?: string, color?: string) => {
    if (!at || Number.isNaN(new Date(at).getTime())) return;
    timeline.push({ at, label, detail, color });
  };
  pushEvent(order.createdAt, cf.directAdd ? '客户录入工作微信' : '订单发布', [publisherName, cf.csWorkWechatName ? `工作微信 ${cf.csWorkWechatName}` : ''].filter(Boolean).join(' · '), 'blue');
  if (cf.csContactAt) {
    const map: Record<string, string> = { added: '添加成功', failed: '添加失败', pending: '待添加', dispatched: '已派单' };
    pushEvent(cf.csContactAt, map[String(order.contactStatus)] || '记录添加情况', '', order.contactStatus === 'failed' ? 'red' : 'green');
  }
  pushEvent(order.grabbedAt, '被抢单', mainCompanionName ? `主陪：${mainCompanionName}` : '', 'purple');
  for (const s of order.sessions || []) {
    if (s.startedAt) pushEvent(s.startedAt, '开始服务', `${s.duration || 1}h · ${s.companion?.user?.username || mainCompanionName}`, 'green');
    if (s.endedAt) pushEvent(s.endedAt, '结束服务', '', 'gray');
  }
  pushEvent(order.outcomeAt || (order.outcome ? order.updatedAt : null), order.outcome === 'SUCCESS' ? '客户满意 / 成功' : order.outcome === 'FAILED' ? '客户不满意 / 不成功' : '结果确认', order.outcomeNote || order.outcomeReason || '', order.outcome === 'FAILED' ? 'red' : 'green');
  pushEvent(order.refundedAt, '退单', order.refundReason || '', 'red');
  timeline.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());

  return (
    <Modal
      title={`订单详情 · ${order.orderCode || order.id?.slice(0, 8)}`}
      open={open}
      onCancel={onClose}
      footer={
        canTransfer ? (
          <Button type="primary" danger onClick={() => onTransfer!(order)}>
            转让订单
          </Button>
        ) : null
      }
      width={720}
      destroyOnClose
    >
      {/* 标签一律取 constants/orderFields.ts 的唯一一份口径（老板 2026-09-30：同一个数据在所有页面
          用同一套字段名，陪玩端只是少显示几个字段）—— 和订单管理表的表头、抢单池那一行、
          客户管理 / 客户详情是同一套字。 */}
      <Descriptions
        column={2}
        size="small"
        bordered
        style={{ fontSize: DATA_FONT_SIZE }}
        labelStyle={{ width: DETAIL_LABEL_WIDTH }}
      >
        <Descriptions.Item label={ORDER_FIELD_LABELS.orderCode}>
          <Text strong>{order.orderCode || order.id?.slice(0, 8)}</Text>
          <span style={CELL_SUB_TEXT}>· {orderTypeLabel(order)}</span>
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.status}>
          <span style={{ color: ORDER_STATUS_TEXT_COLOR[order.status] || TEXT.heading }}>{orderStatusLabel(order)}</span>
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.dispatchType}>
          <span style={{ color: ORDER_DISPATCH_TEXT_COLOR[order.dispatchType] || TEXT.heading }}>
            {orderDispatchTypeLabel(order) || '-'}
          </span>
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.game}>{orderGameText(order)}</Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.amount}>
          <Text strong>{orderAmountText(order)}</Text>
          <span style={{ ...CELL_SUB_TEXT, color: cf.urgency === 'later' ? SEMANTIC.infoDeep : TEXT.tertiary }}>
            {orderUrgencyText(order)}
          </span>
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.serviceType}>
          {orderServiceTypeText(order)}
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.deltaMission}>{cf.deltaMission || '-'}</Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.deltaCount}>{orderDeltaCountText(order)}</Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.duration}>{orderDurationText(order)}</Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.billingMode}>
          {orderBillingModeText(order)}
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.urgency}>
          {orderUrgencyText(order)}
          {cf.urgency === 'later' && cf.scheduledTimeText ? (
            <Text type="secondary" style={{ marginLeft: 6, fontSize: DATA_SUB_FONT_SIZE }}>
              {cf.scheduledTimeText}
            </Text>
          ) : null}
        </Descriptions.Item>
        {showSource && (
          <>
            <Descriptions.Item label={ORDER_FIELD_LABELS.customerSource}>
              {cf.customerSource || order.customer?.platform || '-'}
            </Descriptions.Item>
            <Descriptions.Item label={ORDER_FIELD_LABELS.customerSourceAccount}>
              {cf.customerSourceAccount || '-'}
            </Descriptions.Item>
            <Descriptions.Item label={ORDER_FIELD_LABELS.customerNickname}>
              {cf.customerNickname || '-'}
            </Descriptions.Item>
            <Descriptions.Item label={ORDER_FIELD_LABELS.customerAccountId}>
              {cf.customerAccountId || '-'}
            </Descriptions.Item>
          </>
        )}
        <Descriptions.Item label={ORDER_FIELD_LABELS.customerContact} span={2}>
          {contactText ? (
            <Text copyable={{ text: contactCopyText }} style={{ color: BRAND.primary }}>
              {contactText}
            </Text>
          ) : (
            '-'
          )}
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.customerWechatQr}>
          {cf.customerWechatQr ? (
            <Image src={cf.customerWechatQr} width={96} style={{ borderRadius: 4 }} preview={{ mask: '二维码' }} />
          ) : (
            '-'
          )}
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.companion}>
          {[mainCompanionName, coCompanionName].filter(Boolean).join(' + ') || orderCompanionText(order) || '-'}
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.companionStudio}>
          {externalStudio?.name ? (
            <Tag color={isBridged ? 'purple' : 'default'} style={{ margin: 0 }}>
              {isBridged ? `桥接·${externalStudio.name}` : externalStudio.name}
            </Tag>
          ) : (
            '-'
          )}
        </Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.csUser}>{order.csUser?.username || '-'}</Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.createdAt}>{fmtTime(order.createdAt)}</Descriptions.Item>
        <Descriptions.Item label={ORDER_FIELD_LABELS.grabbedAt}>{fmtTime(order.grabbedAt)}</Descriptions.Item>
        {transferList(order.transfers).length > 0 && (
          <Descriptions.Item label={ORDER_FIELD_LABELS.transfers} span={2}>
            <TransferNote transfers={order.transfers} />
          </Descriptions.Item>
        )}
        <Descriptions.Item label={ORDER_FIELD_LABELS.orderNote} span={2}>
          {cf.deltaNote || order.notes || '-'}
        </Descriptions.Item>
      </Descriptions>

      <Divider orientation="left" style={{ margin: '14px 0 8px' }}>订单轨迹</Divider>
      {timeline.length ? (
        <Timeline
          items={timeline.map((e) => ({
            color: e.color || 'blue',
            children: (
              <div>
                <Text strong>{e.label}</Text>
                {e.detail ? <div><Text type="secondary" style={{ fontSize: 12 }}>{e.detail}</Text></div> : null}
                <Text type="secondary" style={{ fontSize: 12 }}>{fmtTime(e.at)}</Text>
              </div>
            ),
          }))}
        />
      ) : <Text type="secondary">暂无轨迹</Text>}

      <Divider orientation="left" style={{ margin: '14px 0 8px' }}>钱款走向</Divider>
      <div style={{ marginBottom: 6 }}>
        <Button size="small" type="primary" onClick={() => setFlowOpen(true)}>记一笔业绩</Button>
      </div>
      {moneyFlows.length === 0 ? (
        <Text type="secondary" style={{ fontSize: DATA_SUB_FONT_SIZE }}>还没记录收款 / 转出业绩</Text>
      ) : (
        <div style={{ fontSize: DATA_SUB_FONT_SIZE, lineHeight: 1.9 }}>
          {moneyFlows.map((f: any) => (
            <div key={f.id}>
              {f.direction === 'IN' ? '客户转入' : '转出'}
              {' ¥'}
              {Number(f.amount || 0).toFixed(2)}
              {f.workWechatId ? ` · 客服微信 ${wechatNameById[f.workWechatId] || f.workWechatId}` : ''}
              {f.direction === 'OUT' ? ` · 给对方 ${f.counterpart || '-'}` : ''}
              {f.settlementStatus ? ` · ${f.settlementStatus === 'SETTLED' ? `已结算 ¥${Number(f.settledAmount || 0).toFixed(2)}` : '未结算'}` : ''}
            </div>
          ))}
        </div>
      )}
      {order.customerPaidTo ? (
        <Text type="secondary" style={{ display: 'block', fontSize: DATA_SUB_FONT_SIZE, marginTop: 4 }}>
          收款去向：{order.customerPaidTo}
          {order.customerPaymentAccountName ? ` · ${order.customerPaymentAccountName}` : ''}
        </Text>
      ) : null}

      <Text type="secondary" style={{ fontSize: DATA_SUB_FONT_SIZE }}>
        该订单没有修改入口（按权限规则，只有你发布的入池订单可以修改）；需要改动请找发布人处理。
      </Text>

      <Modal
        title="记一笔钱款走向"
        open={flowOpen}
        onOk={saveFlow}
        onCancel={() => setFlowOpen(false)}
        okText="保存"
        cancelText="取消"
        confirmLoading={flowSaving}
        destroyOnClose={false}
      >
        <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end', whiteSpace: 'nowrap' }}>
          <div>
            <Text style={{ fontSize: 11 }}>客服微信</Text>
            <Select
              style={{ width: 130, display: 'block' }}
              value={flowWechatId}
              onChange={setFlowWechatId}
              placeholder="选"
              popupMatchSelectWidth={false}
              options={wechatList.map((x: any) => ({ value: x.id, label: x.nickname ? `${x.wechatId}（${x.nickname}）` : x.wechatId }))}
            />
          </div>
          <div>
            <Text style={{ fontSize: 11 }}>客户转入</Text>
            <InputNumber min={0} prefix="¥" style={{ width: 80, display: 'block' }} value={flowIn} onChange={(v) => setFlowIn(v || 0)} />
          </div>
          <div>
            <Text style={{ fontSize: 11 }}>转给谁</Text>
            <input
              value={flowTarget}
              onChange={(e) => setFlowTarget(e.target.value)}
              placeholder="陪玩/桥接/线上"
              style={{ width: 100, display: 'block', height: 32, padding: '4px 8px', border: '1px solid #d9d9d9', borderRadius: 6 }}
            />
          </div>
          <div>
            <Text style={{ fontSize: 11 }}>转出</Text>
            <InputNumber min={0} prefix="¥" style={{ width: 80, display: 'block' }} value={flowOut} onChange={(v) => setFlowOut(v || 0)} />
          </div>
          <div>
            <Text style={{ fontSize: 11 }}>结算</Text>
            <Select
              style={{ width: 78, display: 'block' }}
              value={flowSettlement}
              onChange={(v) => setFlowSettlement(v as any)}
              options={[{ value: 'PENDING', label: '未结算' }, { value: 'SETTLED', label: '已结算' }]}
            />
          </div>
          {flowSettlement === 'SETTLED' && (
            <div>
              <Text style={{ fontSize: 11 }}>结算金额</Text>
              <InputNumber min={0} prefix="¥" style={{ width: 85, display: 'block' }} value={flowSettled} onChange={(v) => setFlowSettled(v || 0)} />
            </div>
          )}
        </div>
      </Modal>
    </Modal>
  );
};

export default OrderDetailModal;
