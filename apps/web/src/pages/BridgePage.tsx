import AutoFilterTable from '../components/AutoFilterTable';
// craftsman-ignore: TS002
import React, { useState, useEffect, useCallback } from 'react';
import { Card, Table, Button, Tag, Tabs, Modal, Select, Space, Typography, Checkbox } from 'antd';
import { message } from '../utils/feedback';
import { LinkOutlined, CheckOutlined, CloseOutlined, DisconnectOutlined } from '@ant-design/icons';
import { bridgeApi, BridgeInfo } from '../api/bridge';
import BridgeSettlementPanel from '../components/BridgeSettlementPanel';
import PageHeader from '../components/PageHeader';
import { studiosApi } from '../api/studios';
import { useAuthStore } from '../stores/authStore';

const { Text } = Typography;

const FUNCTION_OPTIONS = [
  { value: 'ORDERS', label: '订单' },
  { value: 'POOL', label: '抢单池' },
  { value: 'CUSTOMERS', label: '客户' },
  { value: 'BILLING', label: '结算' },
  { value: 'KPI', label: '数据/KPI' },
];

export default function BridgePage() {
  const [bridges, setBridges] = useState<{ active: BridgeInfo[]; pending: BridgeInfo[] }>({ active: [], pending: [] });
  const [loading, setLoading] = useState(false);
  const [proposeVisible, setProposeVisible] = useState(false);
  const [targetStudioId, setTargetStudioId] = useState<string | null>(null);
  const [studios, setStudios] = useState<Array<{ id: string; name: string }>>([]);
  const [respondTarget, setRespondTarget] = useState<BridgeInfo | null>(null);
  const [selectedFunctions, setSelectedFunctions] = useState<string[]>([]);
  const [editingBridge, setEditingBridge] = useState<BridgeInfo | null>(null);
  const [editFunctions, setEditFunctions] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState('active');
  const user = useAuthStore((s) => s.user);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [bridgeRes, studioRes] = await Promise.all([bridgeApi.list(), studiosApi.list()]);
      // 接口万一回了个空壳，不能把 active / pending 直接设成 undefined（下面 .flatMap 会炸、整页白屏）
      setBridges(bridgeRes.data.data ?? { active: [], pending: [] });
      setStudios(studioRes.data.data || []);
    } catch {
      message.error('加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handlePropose = async () => {
    if (!targetStudioId) return;
    try {
      await bridgeApi.propose(targetStudioId);
      message.success('桥接申请已发送');
      setProposeVisible(false);
      setTargetStudioId(null);
      fetchData();
    } catch {
      message.error('申请失败');
    }
  };

  const handleRespond = async (bridgeId: string, accept: boolean) => {
    try {
      await bridgeApi.respond(bridgeId, accept);
      message.success(accept ? '已同意桥接' : '已拒绝');
      fetchData();
    } catch {
      message.error('操作失败');
    }
  };

  const openRespond = (r: BridgeInfo) => {
    setRespondTarget(r);
    setSelectedFunctions([]);
  };

  const confirmRespond = async () => {
    if (!respondTarget) return;
    if (selectedFunctions.length === 0) {
      message.warning('请至少选择一项要共享的内容');
      return;
    }
    try {
      await bridgeApi.respond(respondTarget.id, true, selectedFunctions);
      message.success('已同意桥接');
      setRespondTarget(null);
      fetchData();
    } catch {
      message.error('操作失败');
    }
  };

  const currentSharedFunctions = (r: BridgeInfo) => {
    if (!r.permissions) return [];
    const isA = r.studioAId === user?.studioId;
    return r.permissions
      .filter((p) => (isA ? p.acceptedA : p.acceptedB))
      .map((p) => p.function);
  };

  const peerSharedFunctions = (r: BridgeInfo) => {
    if (!r.permissions) return [];
    const isA = r.studioAId === user?.studioId;
    return r.permissions
      .filter((p) => (isA ? p.acceptedB : p.acceptedA))
      .map((p) => p.function);
  };

  const openEdit = (r: BridgeInfo) => {
    setEditingBridge(r);
    setEditFunctions(currentSharedFunctions(r));
  };

  const confirmEdit = async () => {
    if (!editingBridge) return;
    try {
      await bridgeApi.updatePermissions(editingBridge.id, editFunctions);
      message.success('共享内容已更新');
      setEditingBridge(null);
      fetchData();
    } catch {
      message.error('更新失败');
    }
  };

  const handleRemove = async (bridgeId: string) => {
    Modal.confirm({
      title: '断开桥接',
      content: '断开后将不再共享抢单池和聊天，确定继续？',
      onOk: async () => {
        try {
          await bridgeApi.remove(bridgeId);
          message.success('已断开桥接');
          fetchData();
        } catch {
          message.error('操作失败');
        }
      },
    });
  };

  const pendingColumns = [
    {
      title: '申请工作室',
      key: 'studio',
      render: (_: unknown, r: BridgeInfo) => {
        const isIncoming = r.studioBId === user?.studioId || r.studioAId === user?.studioId;
        const otherName = r.studioAId === user?.studioId ? r.studioB.name : r.studioA.name;
        return (
          <Text>
            {otherName}
            {' '}{isIncoming ? <Tag color="blue">待我处理</Tag> : <Tag>已发出</Tag>}
          </Text>
        );
      },
    },
    { title: '时间', dataIndex: 'createdAt', render: (v: string) => new Date(v).toLocaleString() },
    {
      title: '操作',
      key: 'actions',
      render: (_: unknown, r: BridgeInfo) => {
        const isIncoming =
          r.studioBId === user?.studioId || (r.studioAId === user?.studioId && r.proposedBy !== user?.id);
        if (!isIncoming) return <Tag>等待对方</Tag>;
        return (
          <Space>
            <Button
              size="small"
              type="primary"
              icon={React.createElement(CheckOutlined as any)}
              onClick={() => openRespond(r)}
            >
              同意
            </Button>
            <Button
              size="small"
              danger
              icon={React.createElement(CloseOutlined as any)}
              onClick={() => handleRespond(r.id, false)}
            >
              拒绝
            </Button>
          </Space>
        );
      },
    },
  ];

  const activeColumns = [
    {
      title: '桥接工作室',
      key: 'studio',
      render: (_: unknown, r: BridgeInfo) => {
        const otherName = r.studioAId === user?.studioId ? r.studioB.name : r.studioA.name;
        return (
          <Text strong>
            <LinkOutlined /> {otherName}
          </Text>
        );
      },
    },
    { title: '开通时间', dataIndex: 'acceptedAt', render: (v: string) => (v ? new Date(v).toLocaleString() : '-') },
    {
      title: '操作',
      key: 'actions',
      render: (_: unknown, r: BridgeInfo) => (
        <Space size={4}>
          <Button size="small" onClick={() => openEdit(r)}>
            共享设置
          </Button>
          <Button
            size="small"
            danger
            icon={React.createElement(DisconnectOutlined as any)}
            onClick={() => handleRemove(r.id)}
          >
            断开
          </Button>
        </Space>
      ),
    },
  ];

  // Filter out already-bridged studios from proposal list
  const bridgedIds = new Set(bridges.active.flatMap((b) => [b.studioAId, b.studioBId]));
  const pendingIds = new Set(bridges.pending.flatMap((b) => [b.studioAId, b.studioBId]));
  const availableStudios = studios.filter(
    (s) => s.id !== user?.studioId && !bridgedIds.has(s.id) && !pendingIds.has(s.id),
  );

  return (
    <div>
      <PageHeader
        title="工作室桥接"
        subtitle="把线上俱乐部作为最后一级兜底，接到本店的工作室链路上；两边各自决定共享什么"
      />
      <Card>
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        tabBarExtraContent={
          activeTab === 'settlement' ? null : (
            <Button
              type="primary"
              icon={React.createElement(LinkOutlined as any)}
              onClick={() => setProposeVisible(true)}
            >
              申请桥接
            </Button>
          )
        }
        items={[
          {
            key: 'active',
            label: `活跃桥接 (${bridges.active.length})`,
            children: <AutoFilterTable rowKey="id" columns={activeColumns} dataSource={bridges.active} loading={loading} />,
          },
          {
            key: 'pending',
            label: `待处理 (${bridges.pending.length})`,
            children: <AutoFilterTable rowKey="id" columns={pendingColumns} dataSource={bridges.pending} loading={loading} />,
          },
          {
            key: 'settlement',
            label: '桥接往来（对账）',
            children: <BridgeSettlementPanel />,
          },
        ]}
      />
      <Modal
        title="申请工作室桥接"
        open={proposeVisible}
        onOk={handlePropose}
        onCancel={() => setProposeVisible(false)}
      >
        <Select
          style={{ width: '100%' }}
          placeholder="选择目标工作室"
          value={targetStudioId}
          onChange={setTargetStudioId}
          options={availableStudios.map((s: any) => ({ label: `${s.name}${s.type ? ' (' + (s.type==='RENTAL'?'线上':'线下') + ')' : ''}`, value: s.id }))}
        />
      </Modal>
      <Modal
        title="选择要共享的内容"
        open={!!respondTarget}
        onOk={confirmRespond}
        onCancel={() => setRespondTarget(null)}
        okText="同意并共享所选"
        cancelText="取消"
      >
        <Text type="secondary">勾选你愿意与对方工作室共享的内容：</Text>
        <div style={{ marginTop: 12 }}>
          <Checkbox.Group
            options={FUNCTION_OPTIONS}
            value={selectedFunctions}
            onChange={(v) => setSelectedFunctions(v as string[])}
          />
        </div>
      </Modal>
      <Modal
        title="修改共享内容"
        open={!!editingBridge}
        onOk={confirmEdit}
        onCancel={() => setEditingBridge(null)}
        okText="保存"
        cancelText="取消"
      >
        <Text type="secondary">下面的设置是单向的，不会替对方决定共享内容：</Text>
        <div style={{ marginTop: 12 }}>
          <Text strong style={{ display: 'block', marginBottom: 4 }}>我共享给对方</Text>
          <Checkbox.Group
            options={FUNCTION_OPTIONS}
            value={editFunctions}
            onChange={(v) => setEditFunctions(v as string[])}
          />
          <div style={{ marginTop: 16 }}>
            <Text strong style={{ display: 'block', marginBottom: 4 }}>对方共享给我（只读）</Text>
            <Checkbox.Group
              options={FUNCTION_OPTIONS}
              value={editingBridge ? peerSharedFunctions(editingBridge) : []}
              disabled
            />
          </div>
        </div>
      </Modal>
      </Card>
    </div>
  );
}

