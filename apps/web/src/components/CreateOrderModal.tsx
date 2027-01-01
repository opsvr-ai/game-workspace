// craftsman-ignore: TS001,TS002
import React, { memo, useState, useEffect, useRef } from 'react';
import { Modal, Form, Input, Select, InputNumber, Upload, Button, Checkbox, Image } from 'antd';
import { message } from '../utils/feedback';
import { ordersApi } from '../api/orders';
import { companionsApi } from '../api/companions';
import { trafficAccountApi } from '../api/trafficAccount';
import { financeApi } from '../api/finance';
import { DispatchType } from '@chunlv/shared';
import http from '../api/client';
import PasteImageBox from './PasteImageBox';
import { getImageFileFromClipboard } from '../utils/clipboardImage';
import { TransferNote, transferList } from './OrderTransferNote';
import { orderTypeConfig, dispatchTypeConfig, deltaMissionDefaultPrice } from '../constants/orders';
import { clearDraft, loadDraft, saveDraft } from '../utils/draft';
import { clearBusy, setBusy } from '../utils/busyGuard';

import { SEMANTIC, TEXT } from '../styles/tokens';
const { Option } = Select;

const ORDER_TYPES = Object.entries(orderTypeConfig).filter(([k]) => k !== 'TIP');
const gameList = ['王者荣耀', '三角洲行动', '英雄联盟', '永劫无间', '无畏契约', 'CS2', '绝地求生', '金铲铲', '三角洲手游', '和平精英'];

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
  userId?: string;
  directAddMode?: boolean;
  editingOrder?: any;
  initialValues?: any;
  customerPreFill?: {
    customerId?: string;
    customerWechat?: string;
    gameName?: string;
    amount?: number;
    companionId?: string;
    dispatchType?: string;
    notes?: string;
    isCompensation?: boolean;
    type?: string;
  };
}

const CreateOrderModal: React.FC<Props> = ({ open, onClose, onCreated, userId, directAddMode, editingOrder, initialValues, customerPreFill }) => {
  const [loading, setLoading] = useState(false);
  const [form] = Form.useForm();
  const [companions, setCompanions] = useState<any[]>([]);
  const [workWechats, setWorkWechats] = useState<any[]>([]);
  const [trafficAccounts, setTrafficAccounts] = useState<any[]>([]);
  const [showInactiveAccounts, setShowInactiveAccounts] = useState(false);
  const [customerWechatQr, setCustomerWechatQr] = useState('');
  // 老板 2026-10-18：「发布订单只填写房间码」—— 房间码单不需要客户微信 / 昵称 / 来源，
  // 只填一个房间码就能发；陪玩抢到后走「进游戏 → 添加成功 / 添加失败」那条既有流程。
  const [roomCodeOnly, setRoomCodeOnly] = useState(false);
  const [uploading, setUploading] = useState(false);
  // 老板 2026-10-08：「发布订单的时候软件经常刷新一下，输入的东西就全没了」——
  // ① 弹窗开着就登记「有人在写东西」，AppLayout 的自动换版刷新会被拦下（见 utils/busyGuard.ts）；
  // ② 填到一半的内容存一份草稿：万一还是被刷掉（客户端主进程硬刷 / 休眠唤醒），重开弹窗自动回填。
  //    编辑既有订单不存（免得把老单数据当草稿回填）；「开始服务」/ 派单页带来的预填也不存 —— 那些
  //    是别处传进来的数据，回填会跟它打架。
  const [restoredDraft, setRestoredDraft] = useState(false);
  const skipDraftSaveRef = useRef(false);
  // 每次打开弹窗 / 切换登记与发单模式，旧的上传回调都失效，避免迟到响应把上一张二维码又塞回来。
  const qrUploadSeqRef = useRef(0);
  const draftKey =
    editingOrder || customerPreFill || initialValues
      ? null
      : `order:${directAddMode ? 'direct' : 'publish'}:${userId || 'anon'}`;

  // 弹窗一开着就登记「在填单」：这期间整页刷新会被拦下来（老板 2026-10-08）。
  useEffect(() => {
    if (!open) return undefined;
    const id = `order-form:${userId || 'anon'}`;
    setBusy(id, true);
    return () => clearBusy(id);
  }, [open, userId]);

  // 每次打开 / 关闭 / 切换「添加到工作微信 ↔ 发布订单」都清空上一轮的二维码。
  // 之前 customerWechatQr 是独立 state，发布成功只 form.resetFields() 没清它，
  // 所以刚登记完的客户二维码会在下一次「发布订单」里继续显示，新单也可能被误以为带着旧码。
  useEffect(() => {
    qrUploadSeqRef.current += 1;
    setUploading(false);
    setCustomerWechatQr('');
    if (!open) {
      setRoomCodeOnly(false);
      setRestoredDraft(false);
    }
  }, [open, draftKey]);

  // 重开弹窗：把上次没发出去的草稿捡回来。只有「被刷新打掉」才会走到这里 ——
  // 主动点取消 / 发布成功都会把草稿清掉，免得把上一单的客户信息带进下一单。
  useEffect(() => {
    skipDraftSaveRef.current = false;
    if (!open || !draftKey) {
      setRestoredDraft(false);
      return;
    }
    const saved = loadDraft<Record<string, any>>(draftKey);
    if (!saved || typeof saved !== 'object') {
      setRestoredDraft(false);
      return;
    }
    form.setFieldsValue(saved);
    setCustomerWechatQr(typeof saved.customerWechatQr === 'string' ? saved.customerWechatQr : '');
    setRestoredDraft(true);
  }, [open, draftKey, form]);

  /**
   * 「先给谁抢」的默认值来自发单客服自己的档位（老板 2026-09-29）：
   * 邵泽慧这类「先本店线下」，孙可馨这类「先桥接 + 线上」。没配过就是先本店线下。
   * 客服 / 店长 / 老板都能读这张表；陪玩读不到就按默认来（catch 掉）。
   */
  useEffect(() => {
    if (!open || editingOrder) return;
    financeApi.commission
      .csProfiles()
      .then(({ data: res }: any) => {
        const me = (res?.data?.items || []).find((it: any) => it.userId === userId);
        if (me?.poolScope && !form.getFieldValue('poolScope')) {
          form.setFieldsValue({ poolScope: me.poolScope });
        }
      })
      .catch(() => {});
  }, [open, userId, editingOrder, form]);

  useEffect(() => {
    if (open)
      companionsApi
        .list()
        .then(({ data }: any) => setCompanions(data.data || []))
        .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (open)
      trafficAccountApi
        .list('studio')
        .then(({ data }: any) => setTrafficAccounts(data.data || []))
        .catch(() => setTrafficAccounts([]));
  }, [open]);

  useEffect(() => {
    if (open && directAddMode) {
      companionsApi
        .listWorkWechats()
        .then(({ data }: any) => setWorkWechats(data?.data || []))
        .catch(() => setWorkWechats([]));
    }
  }, [open, directAddMode]);

  useEffect(() => {
    if (open && customerPreFill) {
      // 预填新单不接受上一轮残留的二维码
      setCustomerWechatQr('');
      form.setFieldsValue({
        type: customerPreFill.type || 'NEW',
        gameName: customerPreFill.gameName || '三角洲行动',
        dispatchType: customerPreFill.dispatchType || DispatchType.DIRECT,
        urgency: 'now',
        billingMode: 'hour',
        duration: 1,
        companionId: customerPreFill.companionId || undefined,

        customerId: customerPreFill.customerId,
        customerWechat: customerPreFill.customerWechat,
        amount: customerPreFill.amount || 0,
        deltaNote: customerPreFill.notes || '',
        isCompensation: customerPreFill.isCompensation || false,
      });
    }
  }, [open, customerPreFill, form]);

  useEffect(() => {
    if (open && initialValues) {
      form.setFieldsValue(initialValues);
      setCustomerWechatQr(initialValues.customerWechatQr || '');
    }
  }, [open, initialValues, form]);

  useEffect(() => {
    if (!open || !editingOrder) return;
    const cf = editingOrder.customFields || {};
    form.setFieldsValue({
      type: editingOrder.type || 'NEW',
      gameName: editingOrder.gameName || '三角洲行动',
      serviceType: editingOrder.serviceType || cf.serviceType || 'PLAY_WITH',
      poolScope: editingOrder.poolScope || 'OFFLINE_FIRST',
      deltaMission: cf.deltaMission,
      deltaCount: cf.deltaCount || '单',
      deltaNote: cf.deltaNote,
      amount: editingOrder.amount,
      urgency: cf.urgency || 'now',
      scheduledTimeText: cf.scheduledTimeText,
      customerSource: cf.customerSource,
      customerSourceAccount: cf.customerSourceAccount,
      customerNickname: cf.customerNickname,
      customerAccountId: cf.customerAccountId,
      customerWechat: cf.customerWechat,
      customerWechatRemark: cf.customerWechatRemark,
      customerYy: cf.customerYy,
      customerPlatformAccount: cf.customerPlatformAccount,
      customerRoomCode: cf.customerRoomCode,
      customerGameId: cf.customerGameId,
      customerWechatQr: cf.customerWechatQr || '',
      billingMode: cf.billingMode || 'hour',
      duration: editingOrder.duration,
    });
    setCustomerWechatQr(cf.customerWechatQr || '');
    // 编辑既有单：带了房间码、又没有客户微信 / 昵称的，按房间码单回显。
    setRoomCodeOnly(
      cf.roomCodeOnly === true ||
        (!!cf.customerRoomCode && !cf.customerWechat && !cf.customerNickname && !cf.customerAccountId),
    );
  }, [open, editingOrder, form]);

  // 新建单时回到普通模式；编辑单由上面的 effect 按订单内容回显。
  useEffect(() => {
    if (!open || editingOrder) return;
    setRoomCodeOnly(false);
  }, [open, editingOrder]);

  const uploadCustomerWechatQr = async (file: File) => {
    const uploadSeq = qrUploadSeqRef.current;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await http.post('/upload/screenshot', fd);
      // 上传途中弹窗已关闭 / 已切到别的单：丢弃迟到结果，绝不把旧二维码画到新单上。
      if (uploadSeq !== qrUploadSeqRef.current) return false;
      const url = res.data?.data?.url || res.data?.url || '';
      setCustomerWechatQr(url);
      form.setFieldsValue({ customerWechatQr: url });
      message.success('二维码已上传');
    } catch {
      if (uploadSeq === qrUploadSeqRef.current) message.error('上传失败');
    } finally {
      if (uploadSeq === qrUploadSeqRef.current) setUploading(false);
    }
    return false;
  };

  const handleQrPaste = (e: React.ClipboardEvent) => {
    if (roomCodeOnly) return;
    const file = getImageFileFromClipboard(e);
    if (!file) return;
    // 焦点经常还在客户微信/昵称输入框里；PasteImageBox 会避开文字输入框，
    // 所以在订单表单这一层统一接图片：不管焦点在哪，粘到图片就传客户二维码。
    e.preventDefault();
    void uploadCustomerWechatQr(file);
  };

  const handleOk = async () => {
    try {
      const v = await form.validateFields();
      setLoading(true);
      const prefill: any = initialValues || {};
      const workWechat = workWechats.find((w: any) => w.id === (v as any).workWechatId);
      const workWechatId = (v as any).workWechatId || prefill.workWechatId || undefined;
      const workWechatName = (v as any).workWechatId ? workWechat?.wechatId : prefill.workWechatName;
      const payload: any = {
        ...v,
        csUserId: userId,
        // 原客户ID必须显式带上：`validateFields()` 只返回「注册过的字段」，而 customerId 只是
        // setFieldsValue 塞进去的隐藏值（弹窗里没有这个 Form.Item），所以 `...v` 里根本没有它 ——
        // 结果每发一次单就新插一条客户档案，「客户管理」里同一个人出现两条
        // （2026-09-29 线上只读核查：sj13771731714 三条、amm070701 两条、slsz899 两条……）。
        customerId: (v as any).customerId || prefill.customerId || undefined,
        isCompensation: (v as any).isCompensation,
        csCultivated: prefill.csCultivated === true ? true : undefined,
        // 客服养好的客户重新派单：记下从哪张单派出去的（流转明细可追溯）
        sourceOrderId: prefill.sourceOrderId || undefined,
        workWechatId,
        workWechatName,
        ...(directAddMode
          ? {
              directAdd: true,
              dispatchType: 'POOL',
              urgency: 'later',
            }
          : {}),
      };
      payload.roomCodeOnly = roomCodeOnly === true;
      if (roomCodeOnly) {
        // 只填房间码：客户来源 / 昵称 / 账号 / 微信 / YY / KOOK / 二维码一律不要求，
        // 服务端会用一个占位客户，等陪玩「进游戏 → 添加成功」后再补真实客户信息。
        payload.roomCodeOnly = true;
        payload.customerRoomCode = String((v as any).customerRoomCode || '').trim();
        payload.customerSource = '其他';
        payload.customerSourceAccount = '';
        payload.customerNickname = '房间码客户';
        payload.customerAccountId = '';
        payload.customerWechat = '';
        payload.customerYy = '';
        payload.customerPlatformAccount = '';
        payload.customerGameId = '';
        payload.customerWechatQr = undefined;
      }
      if (editingOrder?.status === 'DONE') {
        delete payload.amount;
        delete payload.duration;
      }
      if (editingOrder) {
        await ordersApi.updateOrder(editingOrder.id, payload);
        message.success('订单信息已更新');
      } else {
        await ordersApi.create(payload);
        message.success(customerPreFill ? '已开始服务' : directAddMode ? '已登记到工作微信客户（未发单，陪玩端看不到）' : '订单已发布');
      }
      skipDraftSaveRef.current = true;
      clearDraft(draftKey);
      form.resetFields();
      setCustomerWechatQr('');
      setUploading(false);
      onClose();
      onCreated();
    } catch (e: any) {
      if (!e?.errorFields) message.error(e?.response?.data?.message || (editingOrder ? '保存失败' : '创建失败'));
    } finally {
      setLoading(false);
    }
  };

  const sectionTitle = (no: number, title: string, desc?: string) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0 10px' }}>
      <span
        style={{
          width: 22,
          height: 22,
          borderRadius: '50%',
          background: '#eef0ff',
          color: '#5b4bdb',
          fontSize: 12,
          fontWeight: 700,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flex: '0 0 auto',
        }}
      >
        {no}
      </span>
      <span style={{ fontSize: 14, fontWeight: 700, color: TEXT.primary }}>{title}</span>
      {desc ? <span style={{ fontSize: 12, color: TEXT.tertiary }}>{desc}</span> : null}
      <span style={{ height: 1, flex: 1, background: '#f0f1f5' }} />
    </div>
  );

  return (
    <Modal
      title={
        <div>
          <div style={{ fontSize: 18, fontWeight: 750, color: TEXT.primary }}>
            {editingOrder ? '修改订单信息' : directAddMode ? '添加到工作微信（仅登记，不发单）' : '发布订单'}
          </div>
          <div style={{ fontSize: 12, color: directAddMode ? SEMANTIC.warningDeep : TEXT.secondary, fontWeight: 400, marginTop: 3 }}>
            {directAddMode
              ? '只保存到工作微信客户台账，不会生成正式订单，陪玩端看不到；客户要打时请在台账里点「直接派单」，或回去点「发布订单」。'
              : '填写客户信息、派单方式和金额，发布后客服/陪玩会收到通知'}
          </div>
        </div>
      }
      open={open}
      onOk={handleOk}
      onCancel={() => {
        // 主动取消 = 这单不发了：草稿一起清掉，免得下一单把上一位客户的信息带进来。
        skipDraftSaveRef.current = true;
        clearDraft(draftKey);
        form.resetFields();
        setCustomerWechatQr('');
        setUploading(false);
        onClose();
      }}
      confirmLoading={loading}
      okText={editingOrder ? '保存修改' : customerPreFill ? '开始服务' : directAddMode ? '仅登记，不发单' : '发布'}
      cancelText="取消"
      destroyOnClose
      width={820}
    >
      {/* 转让留痕（老板 2026-10-03「400 订单转给王甲振，怎么没看到转让记录」）：
          订单管理里老板点开这一单走的是编辑弹窗，之前这里一个字都没有。 */}
      {transferList(editingOrder?.transfers).length > 0 && (
        <div style={{ marginBottom: 12, padding: '8px 10px', background: SEMANTIC.orangeSoft, border: `1px solid ${SEMANTIC.orangeBorder}`, borderRadius: 6 }}>
          <TransferNote transfers={editingOrder?.transfers} />
        </div>
      )}
      {restoredDraft && (
        <div
          style={{
            marginBottom: 12,
            padding: '6px 10px',
            background: SEMANTIC.orangeSoft,
            border: `1px solid ${SEMANTIC.orangeBorder}`,
            borderRadius: 6,
            fontSize: 12,
            color: SEMANTIC.warningDeep,
          }}
        >
          已恢复你上次没发出去的内容（页面被刷新时自动存下来的）
        </div>
      )}
      <Form
        form={form}
        layout="vertical"
        style={{ marginTop: 8 }}
        size="small"
        onPaste={handleQrPaste}
        // 填一下存一下（写 localStorage，顺手把「我在写」登记到 busyGuard）
        onValuesChange={(_, all) => {
          if (!draftKey || skipDraftSaveRef.current) return;
          saveDraft(draftKey, all);
        }}
        initialValues={{
          type: 'NEW',
          gameName: '三角洲行动',
          // 老板 2026-10-01 起发单弹窗只剩「广播 / 指定」。这里以前写的是 POOL（入池），
          // 而 Form 的 initialValues 优先级高于 Form.Item 的 initialValue ——
          // 下面那个「派单方式」下拉的 initialValue={BROADCAST} 根本没生效，选中的一直是 POOL。
          // 下拉里又已经把「入池」这个选项删了，rc-select 找不到对应选项时会把原始值直接打出来，
          // 于是界面上显示成英文「POOL」，发出去的单也真的按「入池」走（陪玩端不弹窗）。
          dispatchType: DispatchType.BROADCAST,
          urgency: 'now',
          billingMode: 'hour',
          duration: 1,
          serviceType: 'PLAY_WITH',
          customerSource: '小红书',
        }}
      >
        {sectionTitle(1, '基础信息', '订单类型 / 游戏 / 服务')}
        <Form.Item name="type" label="订单类型" initialValue="NEW" rules={[{ required: true }]}>
          <Select>
            {ORDER_TYPES.map(([k, cfg]) => (
              <Option key={k} value={k}>
                {cfg.label}
              </Option>
            ))}
          </Select>
        </Form.Item>
        <Form.Item name="gameName" label="游戏名称" rules={[{ required: true }]}>
          <Select showSearch>
            {gameList.map((g) => (
              <Option key={g} value={g}>
                {g}
              </Option>
            ))}
          </Select>
        </Form.Item>
        <Form.Item name="serviceType" label="服务类型" initialValue="PLAY_WITH">
          <Select>
            <Option value="PLAY_WITH">陪玩</Option>
            <Option value="ESCORT">护航</Option>
            <Option value="DO_TASK">做任务</Option>
          </Select>
        </Form.Item>
        <Form.Item name="deltaMission" label="任务类型">
          <Select
            placeholder="可选"
            allowClear
            onChange={(v: string) => {
              // 老板 2026-10-01：选「机密」金额默认 35、选「绝密」默认 45。
              // 只在金额为空、或还是那两个默认价时自动带出来；已经手动填过别的价就不覆盖。
              const preset = deltaMissionDefaultPrice[v];
              if (preset == null) return;
              const cur = form.getFieldValue('amount');
              const isDefault = Object.values(deltaMissionDefaultPrice).includes(Number(cur));
              if (cur === undefined || cur === null || cur === '' || isDefault) {
                form.setFieldsValue({ amount: preset });
              }
            }}
          >
            <Option value="机密">机密</Option>
            <Option value="绝密">绝密</Option>
          </Select>
        </Form.Item>
        <Form.Item name="deltaCount" label="单/双陪" initialValue="单">
          <Select>
            <Option value="单">单陪</Option>
            <Option value="双">双陪</Option>
          </Select>
        </Form.Item>
        <Form.Item name="deltaNote" label="备注">
          <Input.TextArea rows={2} placeholder="补充说明" />
        </Form.Item>
        {sectionTitle(2, '派单方式', '广播 / 指定')}
        {!directAddMode && !editingOrder && (
          <>
            {/* 老板 2026-10-01：发布订单里去掉「入池」（代码留着），
                默认选「广播」。入池只剩管理端「直添客户」走它自己的隐式路径。 */}
            <Form.Item name="dispatchType" label="派单方式" initialValue={DispatchType.BROADCAST} rules={[{ required: true }]}>
              <Select
                // 兜底：万一还有老值（例如 POOL）被预填进来，这里也一律显示中文名，
                // 不让下拉把英文枚举原文打给客服看（rc-select 找不到选项时会直接显示 value）。
                labelRender={(item: any) => dispatchTypeConfig[String(item.value)]?.label ?? item.label ?? item.value}
              >
                <Option value={DispatchType.BROADCAST}>广播</Option>
                <Option value={DispatchType.DIRECT}>指定</Option>
              </Select>
            </Form.Item>
            <Form.Item noStyle shouldUpdate={(prev, cur) => prev.dispatchType !== cur.dispatchType}>
              {({ getFieldValue }) =>
                getFieldValue('dispatchType') === DispatchType.DIRECT ? (
                  <Form.Item name="companionId" label="主陪" rules={[{ required: true, message: '请选择陪玩' }]}>
                    <Select placeholder="选择主陪" showSearch optionFilterProp="label">
                      {companions.map((c: any) => (
                        <Option key={c.id} value={c.id} label={c.user?.displayName || c.user?.username}>
                          {c.user?.displayName || c.user?.username}
                        </Option>
                      ))}
                    </Select>
                  </Form.Item>
                ) : null
              }
            </Form.Item>
            {/* 入池方式（老板 2026-09-29）：广播单用得到（线上→线下流转），
                “入池”方式只剩管理端直添客户那条隐式路径。默认值自动带发单客服自己的档位。 */}
            <Form.Item noStyle shouldUpdate={(prev, cur) => prev.dispatchType !== cur.dispatchType}>
              {({ getFieldValue }) =>
                getFieldValue('dispatchType') !== DispatchType.DIRECT ? (
                  <Form.Item
                    name="poolScope"
                    label="入池方式"
                    initialValue="OFFLINE_FIRST"
                    extra="线下→线上流转：本店线下先抢，几分钟没人接轮到桥接工作室 + 线上俱乐部。线上→线下流转：桥接工作室 + 线上俱乐部秒看到，几分钟没人接自动放到本店线下（客服也可以随时手动放给线下）。"
                  >
                    <Select>
                      <Option value="OFFLINE_FIRST">线下→线上流转</Option>
                      <Option value="ONLINE_FIRST">线上→线下流转</Option>
                    </Select>
                  </Form.Item>
                ) : null
              }
            </Form.Item>
          </>
        )}
        {editingOrder && (
          <Form.Item name="poolScope" label="入池方式" extra="修改后重新按这个方式排；线上→线下 = 先给桥接/线上，没人接再放本店线下。">
            <Select>
              <Option value="OFFLINE_FIRST">线下→线上流转</Option>
              <Option value="ONLINE_FIRST">线上→线下流转</Option>
            </Select>
          </Form.Item>
        )}
        <Form.Item noStyle shouldUpdate={(p, c) => p.deltaCount !== c.deltaCount}>
          {({ getFieldValue }) => {
            const isDouble = getFieldValue('deltaCount') === '双';
            return (
              <>
                {sectionTitle(3, '金额与打单', '金额 / 打单时间')}
                <Form.Item name="amount" label={isDouble ? '主陪金额' : '金额'} rules={[{ required: true }]}>
                  <InputNumber
                    min={0}
                    style={{ width: '100%' }}
                    placeholder="？/人/h"
                    prefix="¥"
                    disabled={!!editingOrder && editingOrder.status === 'DONE'}
                  />
                </Form.Item>
              </>
            );
          }}
        </Form.Item>
        {!directAddMode && (
          <>
            <Form.Item name="urgency" label="打单时间" initialValue="now">
              <Select>
                <Option value="now">⚡立即打</Option>
                <Option value="later">📅预约</Option>
              </Select>
            </Form.Item>
            <Form.Item noStyle shouldUpdate={(prev, cur) => prev.urgency !== cur.urgency}>
              {({ getFieldValue }) =>
                getFieldValue('urgency') === 'later' ? (
                  <Form.Item name="scheduledTimeText" label="预约时间" style={{ marginBottom: 0 }}>
                    <Input placeholder="自由填写，请带年月日，如：2026/8/20 20:00 或 8月20日晚上8点" />
                  </Form.Item>
                ) : null
              }
            </Form.Item>
          </>
        )}
        {!directAddMode && (
          <Form.Item label=" " colon={false} style={{ marginBottom: 8 }}>
            <Checkbox
              checked={roomCodeOnly}
              onChange={(e) => {
                const checked = e.target.checked;
                setRoomCodeOnly(checked);
                if (checked) {
                  // 房间码单不填客户微信 / 昵称 / 来源；给服务端占位客户一个可读的默认值。
                  form.setFieldsValue({
                    customerSource: '其他',
                    customerNickname: '房间码客户',
                    customerAccountId: '',
                    customerWechat: '',
                    customerYy: '',
                    customerPlatformAccount: '',
                    customerGameId: '',
                    customerWechatQr: '',
                  });
                  setCustomerWechatQr('');
                }
              }}
            >
              🏠 房间码单（客户信息只填房间码）
            </Checkbox>
            <div style={{ color: TEXT.secondary, fontSize: 12, lineHeight: '18px', marginTop: 4 }}>
              不用填客户微信 / 昵称 / 来源。陪玩抢到后在订单管理点「进游戏」；进游戏要到微信就点「添加成功」，
              客户不满意 / 不给微信就点「添加失败」。
            </div>
          </Form.Item>
        )}
        {sectionTitle(4, '客户信息', '来源、微信 / 房间码')}
        {roomCodeOnly ? (
          <Form.Item
            name="customerRoomCode"
            label="房间码"
            rules={[{ required: true, message: '请填写房间码' }]}
          >
            <Input placeholder="客户给的房间码，例如 OLJ9896" />
          </Form.Item>
        ) : (
          <>
            <Form.Item label="来源 / 引流账号" required>
              <Input.Group compact>
                <Form.Item name="customerSource" noStyle rules={[{ required: true, message: '请选择客户来源' }]}>
                  <Select placeholder="来源" style={{ width: '30%' }}>
                    <Option value="小红书">小红书</Option>
                    <Option value="抖音">抖音</Option>
                    <Option value="快手">快手</Option>
                    <Option value="咸鱼">咸鱼</Option>
                    <Option value="B站">B站</Option>
                    <Option value="视频号">视频号</Option>
                    <Option value="转介绍">转介绍</Option>
                    <Option value="其他">其他</Option>
                    {trafficAccounts
                      .map((a) => a.type)
                      .filter((t, i, arr) => t && arr.indexOf(t) === i)
                      .filter((t) => !['小红书', '抖音', '快手', '咸鱼', 'B站', '视频号', '转介绍', '其他'].includes(t))
                      .map((t) => (
                        <Option key={t} value={t}>
                          {t}
                        </Option>
                      ))}
                  </Select>
                </Form.Item>
                <Form.Item name="customerSourceAccount" noStyle>
                  <Select
                    style={{ width: '70%' }}
                    placeholder="引流账号"
                    showSearch
                    optionFilterProp="label"
                    allowClear
                    onChange={(nickname: string) => {
                      const acc = trafficAccounts.find((a) => a.nickname === nickname);
                      if (acc?.type) form.setFieldsValue({ customerSource: acc.type });
                    }}
                    dropdownRender={(menu) => (
                      <>
                        {menu}
                        <div style={{ padding: '6px 8px', borderTop: '1px solid #f0f0f0' }}>
                          <Checkbox checked={showInactiveAccounts} onChange={(e) => setShowInactiveAccounts(e.target.checked)}>
                            显示已弃用账号
                          </Checkbox>
                        </div>
                      </>
                    )}
                  >
                    {trafficAccounts
                      .filter((a) => showInactiveAccounts || a.status !== 'INACTIVE')
                      .map((a) => (
                        <Option key={a.id} value={a.nickname} label={`${a.type} - ${a.nickname}`}>
                          {a.type} - {a.nickname}（{a.user?.displayName || a.user?.username || '未知'}）{a.status === 'INACTIVE' ? ' · 已弃用' : ''}
                        </Option>
                      ))}
                  </Select>
                </Form.Item>
              </Input.Group>
            </Form.Item>
            <Form.Item
              name="customerNickname"
              label="客户昵称"
              rules={!customerPreFill ? [{ required: true, message: '请填写客户昵称' }] : []}
            >
              <Input placeholder="客户昵称（小红书昵称/抖音昵称等）" />
            </Form.Item>
            <Form.Item
              name="customerAccountId"
              label="客户账号ID"
              rules={!customerPreFill ? [{ required: true, message: '请填写客户账号ID' }] : []}
            >
              <Input placeholder="客户自己的小红书ID/抖音号/快手号（具体是哪个客户）" />
            </Form.Item>
            <Form.Item label="客户联系方式">
              <Input.Group compact>
                <Form.Item name="customerWechat" noStyle>
                  <Input style={{ width: '16.66%' }} placeholder="微信 / 手机号" />
                </Form.Item>
                <Form.Item name="customerWechatRemark" noStyle>
                  <Input style={{ width: '16.66%' }} placeholder="微信ID备注" />
                </Form.Item>
                <Form.Item name="customerYy" noStyle>
                  <Input style={{ width: '16.66%' }} placeholder="YY号" />
                </Form.Item>
                <Form.Item name="customerPlatformAccount" noStyle>
                  <Input style={{ width: '16.66%' }} placeholder="KOOK号" />
                </Form.Item>
                <Form.Item name="customerRoomCode" noStyle>
                  <Input style={{ width: '16.66%' }} placeholder="房间码" />
                </Form.Item>
                <Form.Item name="customerGameId" noStyle>
                  <Input style={{ width: '16.66%' }} placeholder="游戏ID" />
                </Form.Item>
              </Input.Group>
            </Form.Item>
          </>
        )}
        {directAddMode && !roomCodeOnly && (
          <Form.Item
            name="workWechatId"
            label="工作微信"
            rules={[{ required: true, message: '请选择添加客户用的工作微信' }]}
          >
            <Select placeholder="用哪个微信添加客户" allowClear>
              {workWechats
                .filter((w: any) => w.type === 'STUDIO')
                .map((w: any) => (
                  <Option key={w.id} value={w.id}>
                    {w.wechatId}{w.nickname ? `（${w.nickname}）` : ''}
                  </Option>
                ))}
            </Select>
          </Form.Item>
        )}
        {!roomCodeOnly && (
          <Form.Item label="客户微信二维码">
            <PasteImageBox onFile={uploadCustomerWechatQr}>
              <Upload beforeUpload={uploadCustomerWechatQr} maxCount={1} accept="image/*">
                <Button loading={uploading}>{customerWechatQr ? '重新上传二维码' : '上传客户微信二维码'}</Button>
              </Upload>
            </PasteImageBox>
            {customerWechatQr ? (
              <div style={{ marginTop: 8 }}>
                <Image
                  src={customerWechatQr}
                  width={140}
                  style={{ objectFit: 'contain', border: '1px solid #f0f0f0', borderRadius: 6, background: '#fff' }}
                />
              </div>
            ) : null}
            <Form.Item name="customerWechatQr" hidden><Input /></Form.Item>
          </Form.Item>
        )}
        {sectionTitle(5, '计费与时长', '按小时 / 按局')}
        <Form.Item name="billingMode" label="计费方式" initialValue="hour">
          <Select>
            <Option value="hour">按小时</Option>
            <Option value="round">按局数</Option>
          </Select>
        </Form.Item>
        <Form.Item noStyle shouldUpdate={(p, c) => p.billingMode !== c.billingMode}>
          {({ getFieldValue }) =>
            getFieldValue('billingMode') === 'round' ? (
              <Form.Item name="duration" label="局数">
                <InputNumber min={1} step={1} style={{ width: '100%' }} disabled={!!editingOrder && editingOrder.status === 'DONE'} />
              </Form.Item>
            ) : (
              <Form.Item name="duration" label="时长" initialValue={1}>
                <InputNumber min={0.5} step={0.5} suffix="小时" style={{ width: '100%' }} disabled={!!editingOrder && editingOrder.status === 'DONE'} />
              </Form.Item>
            )
          }
        </Form.Item>
      </Form>
    </Modal>
  );
};
export default memo(CreateOrderModal);
