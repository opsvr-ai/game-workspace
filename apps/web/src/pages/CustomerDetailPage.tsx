import AutoFilterTable from '../components/AutoFilterTable';
// craftsman-ignore: TS001,TS002
import React, { useEffect, useState, useCallback } from 'react';
import { extractErrorMessage } from '../utils/error-handler';
import {
  Card,
  Descriptions,
  Tag,
  Timeline,
  Table,
  Button,
  Modal,
  Form,
  Input,
  InputNumber,
  Select,
  Switch,
  DatePicker,
  Skeleton,
  Space,
  Tooltip,
  Typography,
  Row,
  Col,
} from 'antd';
import { message } from '../utils/feedback';
import { SaveOutlined, ArrowLeftOutlined, ReloadOutlined, PlusOutlined } from '@ant-design/icons';
import { useParams, useNavigate } from 'react-router-dom';
import { customersApi } from '../api/customers';
import { ordersApi } from '../api/orders';
import { customerTrackingApi } from '../api/customerTracking';
import { useAuthStore } from '../stores/authStore';
import { canSeeCustomerSource } from '../constants/datasetColumns';
import { TransferMark } from '../components/OrderTransferNote';
import PageHeader from '../components/PageHeader';
import { customerStatusConfig, orderStatusConfig, orderTypeConfig } from '../constants';
import { ORDER_FIELD_LABELS } from '../constants/orderFields';

import { SEMANTIC } from '../styles/tokens';
const { Text } = Typography;
const { TextArea } = Input;

// ── Helpers ────────────────────────────────────────────────────

/**
 * 联系方式渠道（微信 / QQ / 电话）—— 和「来源」（小红书 / 抖音…）不是一回事，单独一份。
 *
 * 客户状态 / 订单类型 / 订单状态一律用全站唯一的一份（constants/customers.ts、constants/orders.ts）：
 * 以前这一页自己写了「待跟进 / 续单 / 待接单」这些别名，和订单表里的「跟进 / 续费 / 待派单」
 * 对不上（老板 2026-09-30「每个页面都显示的不一样，数据太乱」）。
 */
const platformLabels: Record<string, string> = {
  WECHAT: '微信',
  QQ: 'QQ',
  PHONE: '电话',
  OTHER: '其他',
};

const formatDate = (d: string | null | undefined) => {
  if (!d) return '-';
  const date = new Date(d);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

const journeyColor = (type: string) => {
  const map: Record<string, string> = {
    CUSTOMER: 'green',
    DISPATCH: 'blue',
    REDISPATCH: 'orange',
    GRAB: 'cyan',
    DONE: 'green',
    CANCEL: 'gray',
    REFUND: 'red',
    DEPOSIT: 'purple',
    SERVICE_START: 'geekblue',
    SERVICE_END: 'blue',
    MONEY: 'gold',
    CONTACT: 'magenta',
    TRACK: 'default',
  };
  return map[type] || 'gray';
};

// ── Component ──────────────────────────────────────────────────

const CustomerDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  // 客户来源只有**发单工作室**的管理端能看到（老板 2026-09-29 起只对陪玩端隐藏，
  // 2026-10-02 起扩到「除了发单工作室的管理端，其他人一律看不到」）。
  // 订单流程会把客户来源（小红书 / 抖音…）同步进 `customer.platform`，所以这一格
  // 不能无条件显示，否则点开客户又能看见「小红书」三个字。
  const user = useAuthStore((s) => s.user);

  // Data states
  const [customer, setCustomer] = useState<any>(null);
  const [_profile, setProfile] = useState<any>(null);
  const [customerType, setCustomerType] = useState<any>(null);
  const [followUps, setFollowUps] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [journey, setJourney] = useState<any>(null);

  // Loading states
  const [loadingCustomer, setLoadingCustomer] = useState(true);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [loadingFollowUps, setLoadingFollowUps] = useState(true);
  const [loadingJourney, setLoadingJourney] = useState(true);
  // 「补单」（老板 2026-10-08）：原来的「退款」整条删掉（直接退款的口子连同接口一起删）——
  // 这一格改成「补单」：给这张单的陪玩名额 +1，并留一条补单记录。
  const [supplementTarget, setSupplementTarget] = useState<any>(null);
  const [supplementReason, setSupplementReason] = useState('');
  const [cancelTarget, setCancelTarget] = useState<any>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Modal states
  const [submittingProfile, setSubmittingProfile] = useState(false);
  const [profileForm] = Form.useForm();

  // Follow-up form
  const [followUpContent, setFollowUpContent] = useState('');
  const [followUpNextAction, setFollowUpNextAction] = useState('');
  // 下次跟进时间（老板 2026-09-29）：和「工作微信客户」里的「记跟进」写的是同一个字段
  const [followUpNextAt, setFollowUpNextAt] = useState<any>(null);
  const [submittingFollowUp, setSubmittingFollowUp] = useState(false);

  // Error state
  const [error, setError] = useState<string | null>(null);

  // ── Data fetching ──────────────────────────────────────────

  const fetchCustomer = useCallback(async () => {
    if (!id) return;
    setLoadingCustomer(true);
    try {
      const { data } = await customersApi.getById(id);
      setCustomer(data.data);
      setError(null);
    } catch (err: any) {
      setError(extractErrorMessage(err, '加载客户信息失败'));
    } finally {
      setLoadingCustomer(false);
    }
  }, [id]);

  const fetchProfile = useCallback(async () => {
    if (!id) return;
    setLoadingProfile(true);
    try {
      const { data } = await customersApi.getProfile(id);
      setProfile(data.data);
    } catch {
      // profile may not exist yet — non-critical
    } finally {
      setLoadingProfile(false);
    }
  }, [id]);

  const fetchType = useCallback(async () => {
    if (!id) return;
    try {
      const { data } = await customersApi.getType(id);
      setCustomerType(data.data);
    } catch {
      // non-critical
    }
  }, [id]);

  const fetchOrders = useCallback(async () => {
    if (!id) return;
    setLoadingOrders(true);
    try {
      const { data } = await customersApi.getOrders(id);
      setOrders(data.data ?? []);
    } finally {
      setLoadingOrders(false);
    }
  }, [id]);

  const fetchFollowUps = useCallback(async () => {
    if (!id) return;
    setLoadingFollowUps(true);
    try {
      const { data } = await customersApi.getFollowUps(id);
      setFollowUps(data.data ?? []);
    } finally {
      setLoadingFollowUps(false);
    }
  }, [id]);

  const fetchJourney = useCallback(async () => {
    if (!id) return;
    setLoadingJourney(true);
    try {
      const { data } = await customerTrackingApi.journey(id);
      setJourney(data.data ?? null);
    } catch {
      // non-critical
    } finally {
      setLoadingJourney(false);
    }
  }, [id]);

  useEffect(() => {
    fetchCustomer();
    fetchProfile();
    fetchType();
    fetchOrders();
    fetchFollowUps();
    fetchJourney();
  }, [fetchCustomer, fetchProfile, fetchType, fetchOrders, fetchFollowUps, fetchJourney]);

  // ── Profile edit ───────────────────────────────────────────

  const handleProfileSubmit = async () => {
    try {
      const values = await profileForm.validateFields();
      setSubmittingProfile(true);
      await customersApi.updateProfile(id!, values);
      message.success('客户画像已更新');

      fetchProfile();
    } catch (err: any) {
      if (err?.errorFields) return;
      message.error(extractErrorMessage(err, '更新失败'));
    } finally {
      setSubmittingProfile(false);
    }
  };

  // ── Follow-up submit ───────────────────────────────────────

  const handleFollowUpSubmit = async () => {
    if (!followUpContent.trim()) {
      message.warning('请输入跟进内容');
      return;
    }
    setSubmittingFollowUp(true);
    try {
      await customersApi.addFollowUp(id!, {
        content: followUpContent,
        nextAction: followUpNextAction || undefined,
        nextFollowUpAt: followUpNextAt ? followUpNextAt.toISOString() : undefined,
      });
      message.success('跟进记录已添加');
      setFollowUpContent('');
      setFollowUpNextAction('');
      setFollowUpNextAt(null);
      fetchFollowUps();
      fetchCustomer(); // refresh status
    } catch (err: any) {
      message.error(extractErrorMessage(err, '添加失败'));
    } finally {
      setSubmittingFollowUp(false);
    }
  };

  // ── Derived values ─────────────────────────────────────────

  const statusInfo = customerStatusConfig[customer?.status] ?? { label: customer?.status ?? '未知', color: 'default' };
  // `platform` 对陪玩只放行真正的联系方式平台（微信 / QQ / 电话 / 其他）；
  // 小红书 / 抖音 / 快手 这类来源值统一显示 '-'（客服 / 店长 / 老板照常）。
  const rawPlatform = customer?.platform;
  const platformLabel =
    canSeeCustomerSource(customer, user) || !!platformLabels[rawPlatform]
      ? platformLabels[rawPlatform] ?? rawPlatform ?? '-'
      : '-';
  const orderCount = orders.length;
  // 进行中那张单是不是已经补过名额了（老板 2026-10-08：补完的显示「已补」）。
  // 订单接口把整个订单都带回来了，`customFields.supplementApproved` 就是「补单已批」的落点。
  const activeOrder = orders.find((o: any) => o.status === 'GRABBED' || o.status === 'CONFIRMED');
  const activeSupplemented = !!(activeOrder as any)?.customFields?.supplementApproved;

  const handleOrderAction = async (action: 'complete' | 'supplement' | 'deposit') => {
    const active = orders.find((o: any) => o.status === 'GRABBED' || o.status === 'CONFIRMED');
    if (!active) {
      message.warning('当前没有进行中的订单');
      return;
    }
    if (action === 'supplement') {
      setSupplementTarget(active);
      setSupplementReason('');
      return;
    }
    try {
      if (action === 'complete') await ordersApi.complete(active.id);
      else await ordersApi.deposit(active.id);
      message.success(action === 'complete' ? '已完成服务' : '已存单');
      fetchOrders();
    } catch (err: any) {
      message.error(extractErrorMessage(err, '操作失败'));
    }
  };

  const openCancel = () => {
    const active = orders.find((o: any) => o.status === 'GRABBED' || o.status === 'CONFIRMED');
    if (!active) {
      message.warning('当前没有进行中的订单');
      return;
    }
    setCancelTarget(active);
    setCancelReason('');
  };

  const submitCancel = async () => {
    if (!cancelTarget) return;
    if (!cancelReason.trim()) {
      message.warning('请填写取消原因');
      return;
    }
    try {
      await ordersApi.cancel(cancelTarget.id, cancelReason.trim());
      message.success('已取消');
      setCancelTarget(null);
      setCancelReason('');
      fetchOrders();
    } catch (err: any) {
      message.error(extractErrorMessage(err, '取消失败'));
    }
  };

  const submitSupplement = async () => {
    if (!supplementTarget) return;
    if (!supplementReason.trim()) {
      message.warning('请填写补单原因');
      return;
    }
    try {
      await ordersApi.supplementOrder(supplementTarget.id, supplementReason.trim());
      message.success('已补单：这张单的陪玩抢单次数 +1，已记入补单记录');
      setSupplementTarget(null);
      setSupplementReason('');
      fetchOrders();
    } catch (err: any) {
      message.error(extractErrorMessage(err, '补单失败'));
    }
  };

  // Order table columns
  const orderColumns = [
    {
      title: '日期',
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 145,
      render: (v: string) => formatDate(v),
    },
    {
      title: '游戏',
      dataIndex: 'gameName',
      key: 'gameName',
      width: 100,
      render: (v: string) => v || '-',
    },
    {
      title: ORDER_FIELD_LABELS.mainCompanion,
      dataIndex: ['companion', 'user', 'username'],
      key: 'companion',
      width: 90,
      render: (v: string, record: any) => (
        <>
          {v ?? <Text type="secondary">-</Text>}
          {/* 客户管理里也要注明这单什么时候转让给了谁（老板 2026-09-29），悬停看全 */}
          <TransferMark transfers={record.transfers} />
        </>
      ),
    },
    {
      title: ORDER_FIELD_LABELS.coCompanion,
      dataIndex: ['coCompanion', 'user', 'username'],
      key: 'coCompanion',
      width: 90,
      render: (v: string) =>
        v ? <Text style={{ color: '#722ed1' }}>{v}</Text> : <Text type="secondary">-</Text>,
    },
    {
      title: ORDER_FIELD_LABELS.deltaMission,
      dataIndex: ['customFields', 'deltaMission'],
      key: 'mode',
      width: 80,
      render: (v: string) => (v ? <Tag>{v}</Tag> : '-'),
    },
    {
      title: '备注',
      dataIndex: ['customFields', 'deltaNote'],
      key: 'note',
      width: 130,
      render: (v: string) => v || '-',
    },
    {
      title: '时长',
      dataIndex: 'duration',
      key: 'duration',
      width: 80,
      render: (v: number | null) => (v != null ? `${v}h` : '-'),
    },
    {
      title: '会话',
      key: 'sessions',
      width: 70,
      render: (_: unknown, record: any) => (record.sessions?.length ? `${record.sessions.length}段` : '-'),
    },
    {
      title: '金额',
      dataIndex: 'amount',
      key: 'amount',
      width: 100,
      render: (v: number) => <span style={{ color: '#FF4757', fontWeight: 600 }}>¥{v.toFixed(1)}</span>,
    },
    {
      title: ORDER_FIELD_LABELS.orderType,
      dataIndex: 'type',
      key: 'type',
      width: 80,
      render: (v: string) => <Tag>{orderTypeConfig[v]?.label ?? v}</Tag>,
    },
    {
      title: ORDER_FIELD_LABELS.status,
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (v: string) => {
        const s = orderStatusConfig[v] ?? { label: v, color: 'default' };
        return <Tag color={s.color}>{s.label}</Tag>;
      },
    },
  ];

  // ── Render ─────────────────────────────────────────────────

  if (error && !customer) {
    return (
      <div style={{ textAlign: 'center', padding: 60 }}>
        <Text type="danger" style={{ fontSize: 16 }}>
          {error}
        </Text>
        <br />
        <Button style={{ marginTop: 16 }} onClick={() => navigate(-1)}>
          返回
        </Button>
      </div>
    );
  }

  return (
    <div>
      {/* ── Header ──────────────────────────────────────── */}
      <PageHeader
        title="客户详情"
        leading={
          <Button type="text" icon={React.createElement(ArrowLeftOutlined)} onClick={() => navigate(-1)} style={{ marginTop: 2 }}>
            返回
          </Button>
        }
        extra={
        <Space>
          <Button type="primary" size="small" onClick={() => handleOrderAction('complete')}>完成服务</Button>
          <Tooltip
            title={
              activeSupplemented
                ? '这张单已经补过名额了（在订单管理的「🧾 补单审核 → 补单记录」里能查到是谁批的）'
                : '给这张单的陪玩补 1 个抢单次数，并留一条补单记录'
            }
          >
            <Button size="small" disabled={activeSupplemented} onClick={() => handleOrderAction('supplement')}>
              {activeSupplemented ? '已补' : '补单'}
            </Button>
          </Tooltip>
          <Button danger size="small" onClick={openCancel}>取消</Button>
          <Button size="small" onClick={() => handleOrderAction('deposit')}>存单</Button>
          <Button
            icon={React.createElement(ReloadOutlined)}
            onClick={() => {
              fetchCustomer();
              fetchProfile();
              fetchType();
              fetchOrders();
              fetchFollowUps();
            }}
          >
            刷新
          </Button>
        </Space>
        }
      />

      {/* ── Section 1: Basic Info ────────────────────────── */}
      <Card title="基本信息" style={{ marginBottom: 12 }} loading={loadingCustomer}>
        {customer ? (
          <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small" bordered>
            <Descriptions.Item label="客户编号">
              <Text code>{customer.customerCode}</Text>
            </Descriptions.Item>
            <Descriptions.Item label="微信号">{customer.wechatId}</Descriptions.Item>
            <Descriptions.Item label="平台">
              <Tag>{platformLabel}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label="平台账号">{customer.platformAccount || '-'}</Descriptions.Item>
            <Descriptions.Item label="累计消费">
              <span style={{ color: '#FF4757', fontWeight: 700, fontSize: 16 }}>
                ¥{(customer.totalSpent ?? 0).toFixed(1)}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="订单数">
              <Text strong>{orderCount}</Text>
              {customerType && (
                <Tag style={{ marginLeft: 8 }} color={customerType.type === 'FIRST' ? 'blue' : 'purple'}>
                  {customerType.type === 'FIRST' ? '首单客户' : '复购客户'}
                </Tag>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="客户状态">
              <Tag color={statusInfo.color}>{statusInfo.label}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label={ORDER_FIELD_LABELS.mainCompanion}>
              {customer.companion?.user?.username ?? <Text type="secondary">未分配</Text>}
            </Descriptions.Item>
            <Descriptions.Item label="最后服务日期">
              {orders.length > 0 ? formatDate(orders[0].createdAt) : '-'}
            </Descriptions.Item>
            <Descriptions.Item label="封号状态">
              {customer.isAccountBanned ? <Tag color="red">已封号</Tag> : <Tag color="green">正常</Tag>}
            </Descriptions.Item>
            <Descriptions.Item label="被客户删除">
              {customer.isDeletedByCustomer ? <Tag color="orange">是</Tag> : <Tag>否</Tag>}
            </Descriptions.Item>
            <Descriptions.Item label="备注">{customer.notes || '-'}</Descriptions.Item>
          </Descriptions>
        ) : (
          <Skeleton active paragraph={{ rows: 6 }} />
        )}
      </Card>

      {/* ── Section 2: Contact Info ──────────────────────── */}
      <Card title="联系方式" style={{ marginBottom: 12 }} loading={loadingCustomer}>
        {customer ? (
          <Descriptions column={3} size="small" bordered>
            <Descriptions.Item label="微信号">{customer.wechatId}</Descriptions.Item>
            <Descriptions.Item label="QQ">
              {customer.platform === 'QQ' ? customer.platformAccount : '未绑定'}
            </Descriptions.Item>
            <Descriptions.Item label="电话">
              {customer.platform === 'PHONE' ? customer.platformAccount : '未绑定'}
            </Descriptions.Item>
          </Descriptions>
        ) : (
          <Skeleton active paragraph={{ rows: 2 }} />
        )}
      </Card>

      {/* ── Section 3: Profile Card — direct edit ────────── */}
      <Card
        title="客户画像"
        style={{ marginBottom: 12 }}
        loading={loadingProfile}
        extra={
          <Button
            type="primary"
            size="small"
            icon={React.createElement(SaveOutlined)}
            onClick={handleProfileSubmit}
            loading={submittingProfile}
          >
            保存
          </Button>
        }
      >
        <Form form={profileForm} layout="vertical">
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="age" label="年龄">
                <InputNumber min={0} max={150} style={{ width: '100%' }} placeholder="年龄" />
              </Form.Item>
            </Col>
            <Col span={16}>
              <Form.Item name="address" label="地址">
                <Input placeholder="地址" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="occupation" label="职业">
                <Input placeholder="职业" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="preferredGame" label="偏好游戏">
                <Input placeholder="偏好游戏" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="preferredMode" label="偏好模式">
                <Input placeholder="偏好模式" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="preferredSingleDouble" label="单/双人">
                <Select placeholder="选择" allowClear>
                  <Select.Option value="单人">单人</Select.Option>
                  <Select.Option value="双人">双人</Select.Option>
                  <Select.Option value="均可">均可</Select.Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="preferredTime" label="偏好时间">
                <Input placeholder="如: 晚上8-12点" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="playFrequency" label="游戏频率">
                <Select placeholder="选择" allowClear>
                  <Select.Option value="每天">每天</Select.Option>
                  <Select.Option value="每周数次">每周数次</Select.Option>
                  <Select.Option value="偶尔">偶尔</Select.Option>
                </Select>
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="pricePreference" label="价格偏好">
                <Input placeholder="价格偏好" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="relationshipStatus" label="情感状态">
                <Select placeholder="选择" allowClear>
                  <Select.Option value="单身">单身</Select.Option>
                  <Select.Option value="恋爱">恋爱</Select.Option>
                  <Select.Option value="已婚">已婚</Select.Option>
                  <Select.Option value="保密">保密</Select.Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="afraidWechatCheck" label="恐微信查岗" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="likedVoice" label="喜欢的声音">
                <Input placeholder="喜欢的声音" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="myVoice" label="我的声音">
                <Input placeholder="我的声音" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="likesTalkative" label="喜欢话多的" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="likesSkill" label="喜欢技术好的" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="likesBoth" label="两者都喜欢" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="customNotes" label="自定义备注">
            <Input.TextArea rows={3} placeholder="其他备注信息" />
          </Form.Item>
        </Form>
      </Card>

      {/* ── Old profile modal removed ── */}

      {/* ── Section 4: Smart Analysis ──────────────────────── */}
      <Card title="智能分析" style={{ marginBottom: 12 }} loading={loadingCustomer || loadingOrders}>
        {(() => {
          const totalSpent = customer?.totalSpent ?? 0;
          const orderCount = orders.length;
          const lastOrderDate = orders[0]?.createdAt ? new Date(orders[0].createdAt) : null;
          const daysSinceLastOrder = lastOrderDate
            ? Math.floor((Date.now() - lastOrderDate.getTime()) / 86400000)
            : Infinity;

          const tags: string[] = [];
          if (totalSpent > 500) tags.push('高价值客户');
          else if (totalSpent > 100) tags.push('潜力客户');
          if (orderCount > 5) tags.push('忠实客户');
          if (daysSinceLastOrder > 30 && orderCount > 0) tags.push('流失风险');
          if (customer?.status === 'LOST') tags.push('已流失');
          if (customer?.status === 'FOLLOW_UP') tags.push('待跟进');
          if (tags.length === 0) tags.push('新客户');

          const riskLevel =
            customer?.status === 'LOST'
              ? 'high'
              : daysSinceLastOrder > 30 && orderCount > 0
                ? 'high'
                : daysSinceLastOrder > 14 && orderCount > 0
                  ? 'medium'
                  : 'low';

          const suggestion =
            riskLevel === 'high'
              ? '建议尽快主动联系客户，超过30天未消费，存在流失风险'
              : riskLevel === 'medium'
                ? '客户近期活跃度下降，可发送活动优惠或新游戏推荐'
                : orderCount === 0
                  ? '新客户尚未下单，建议完善画像并推送首次优惠'
                  : '客户状态良好，继续保持日常维护和关系经营';

          return (
            <div>
              <div style={{ marginBottom: 12, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {tags.map((t) => (
                  <Tag
                    key={t}
                    color={
                      t.includes('风险') || t.includes('流失')
                        ? 'red'
                        : t.includes('高价值') || t.includes('忠实')
                          ? 'blue'
                          : t.includes('潜力')
                            ? 'green'
                            : 'default'
                    }
                  >
                    {t}
                  </Tag>
                ))}
              </div>
              <div
                style={{
                  padding: '12px 16px',
                  background: riskLevel === 'high' ? SEMANTIC.dangerSoft : riskLevel === 'medium' ? SEMANTIC.warningSoft : '#f6ffed',
                  border: `1px solid ${riskLevel === 'high' ? SEMANTIC.dangerBorder : riskLevel === 'medium' ? '#ffe7ba' : '#b7eb8f'}`,
                  borderRadius: 8,
                }}
              >
                <Text style={{ fontSize: 13 }}>{suggestion}</Text>
              </div>
              <div style={{ marginTop: 10, display: 'flex', gap: 16 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  累计消费：¥{totalSpent.toFixed(1)}
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  订单数：{orderCount}单
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  最近消费：{lastOrderDate ? formatDate(lastOrderDate.toISOString()) : '暂无'}
                </Text>
              </div>
            </div>
          );
        })()}
      </Card>

      {/* ── Section 4.5: 客户轨迹（来龙去脉） ─────────────────── */}
      <Card
        title="客户轨迹（来龙去脉）"
        loading={loadingJourney}
        style={{ marginBottom: 12 }}
        extra={<Text type="secondary">{journey?.events?.length ?? 0} 条</Text>}
      >
        {journey?.events?.length > 0 ? (
          <Timeline
            items={journey.events.map((e: any) => ({
              color: journeyColor(e.type),
              children: (
                <div>
                  <Text strong>{e.label}</Text>
                  {e.detail && (
                    <div>
                      <Text type="secondary" style={{ fontSize: 12 }}>{e.detail}</Text>
                    </div>
                  )}
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>{formatDate(e.at)}</Text>
                  </div>
                </div>
              ),
            }))}
          />
        ) : (
          <Text type="secondary">暂无轨迹</Text>
        )}
      </Card>

      {/* ── Section 5: Service History ────────────────────── */}
      <Card
        title="服务记录"
        style={{ marginBottom: 12 }}
        extra={<Text type="secondary">{loadingOrders ? '加载中...' : `共 ${orders.length} 单`}</Text>}
      >
        <AutoFilterTable
          columns={orderColumns}
          dataSource={orders}
          rowKey="id"
          loading={loadingOrders}
          size="small"
          locale={{ emptyText: '暂无服务记录' }}
          pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (t) => `共 ${t} 单` }}
          scroll={{ x: 1000 }}
        />
      </Card>

      {/* ── Section 6: Follow-up Timeline ─────────────────── */}
      <Card
        title="跟进记录"
        loading={loadingFollowUps}
        extra={<Text type="secondary">{loadingFollowUps ? '加载中...' : `共 ${followUps.length} 条`}</Text>}
      >
        {/* Add follow-up form */}
        <div
          style={{
            marginBottom: 16,
            padding: 16,
            background: '#fafafa',
            borderRadius: 8,
            border: '1px solid #f0f0f0',
          }}
        >
          <Text strong style={{ display: 'block', marginBottom: 12 }}>
            添加跟进记录
          </Text>
          <Form layout="vertical">
            <Form.Item label="跟进内容" required>
              <TextArea
                rows={3}
                value={followUpContent}
                onChange={(e) => setFollowUpContent(e.target.value)}
                placeholder="输入跟进内容..."
              />
            </Form.Item>
            <Form.Item label="下一步行动">
              <Input
                value={followUpNextAction}
                onChange={(e) => setFollowUpNextAction(e.target.value)}
                placeholder="如: 3天后回访、发送优惠券..."
              />
            </Form.Item>
            <Form.Item label="下次跟进时间">
              <DatePicker
                showTime
                format="M月D日 HH:mm"
                value={followUpNextAt}
                onChange={(v) => setFollowUpNextAt(v)}
                placeholder="可选：到点了在「工作微信客户」里提醒客服"
                style={{ width: '100%' }}
              />
            </Form.Item>
            <Button
              type="primary"
              icon={React.createElement(PlusOutlined)}
              loading={submittingFollowUp}
              onClick={handleFollowUpSubmit}
            >
              添加跟进
            </Button>
          </Form>
        </div>

        {/* Timeline */}
        {followUps.length > 0 ? (
          <Timeline
            items={followUps.map((f) => ({
              color: f.nextAction ? 'blue' : 'gray',
              children: (
                <div>
                  <div style={{ marginBottom: 4 }}>
                    <Text>{f.content}</Text>
                  </div>
                  {f.nextAction && (
                    <div style={{ marginBottom: 4 }}>
                      <Tag color="blue">下一步: {f.nextAction}</Tag>
                    </div>
                  )}
                  {(f.nextFollowUpAt || f.workWechatName) && (
                    <div style={{ marginBottom: 4 }}>
                      {f.nextFollowUpAt && (
                        <Tag color="purple">下次跟进: {formatDate(f.nextFollowUpAt)}</Tag>
                      )}
                      {f.workWechatName && <Tag>客服微信: {f.workWechatName}</Tag>}
                    </div>
                  )}
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {formatDate(f.createdAt)}
                    </Text>
                  </div>
                </div>
              ),
            }))}
          />
        ) : (
          <div style={{ textAlign: 'center', padding: 20 }}>
            <Text type="secondary">暂无跟进记录</Text>
          </div>
        )}
      </Card>

      <Modal
        title="补单"
        open={!!supplementTarget}
        onOk={submitSupplement}
        onCancel={() => {
          setSupplementTarget(null);
          setSupplementReason('');
        }}
        okText="确认补单"
        cancelText="取消"
      >
        <div style={{ marginTop: 12 }}>
          <Text strong>补单原因（必填）</Text>
          <Input.TextArea
            rows={3}
            value={supplementReason}
            onChange={(e) => setSupplementReason(e.target.value)}
            placeholder="例如：客户临时改时间 / 不是陪玩的责任"
          />
        </div>
      </Modal>

      <Modal
        title="取消订单"
        open={!!cancelTarget}
        onOk={submitCancel}
        onCancel={() => {
          setCancelTarget(null);
          setCancelReason('');
        }}
        okText="确认取消"
        cancelText="返回"
      >
        <div style={{ marginTop: 12 }}>
          <Text strong>取消原因（必填）</Text>
          <Input.TextArea
            rows={3}
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="例如：客户临时有事 / 客户不打了 / 其他原因"
          />
        </div>
      </Modal>
    </div>
  );
};

export default CustomerDetailPage;

