import AutoFilterTable from '../../components/AutoFilterTable';
import React, { useEffect, useState, useCallback } from 'react';
import {
  Table,
  Button,
  Modal,
  Form,
  Input,
  Space,
  Typography,
  Tag,
  Segmented,
  Radio,
  Select,
  Popconfirm,
} from 'antd';
import { message } from '../../utils/feedback';
import {
  ReloadOutlined,
  EditOutlined,
  DeleteOutlined,
  PlusOutlined,
  LinkOutlined,
} from '@ant-design/icons';
import { studiosApi } from '../../api/studios';
import http from '../../api/client';
import { useAuthStore } from '../../stores/authStore';
import PageHeader from '../../components/PageHeader';

import { BG, BORDER, SEMANTIC } from '../../styles/tokens';
const { Text } = Typography;

const STUDIO_TYPE_LABELS: Record<string, string> = {
  DIRECT: '线下工作室',
  RENTAL: '线上俱乐部',
};

const STUDIO_TYPE_COLORS: Record<string, string> = {
  DIRECT: 'blue',
  RENTAL: 'green',
};

interface Studio {
  id: string;
  name: string;
  type: string;
  splitMode?: string;
  address?: string;
  displayName?: string;
  logoUrl?: string;
  createdAt: string;
  _count?: { users: number; companions: number };
  users?: Array<{ id: string; username: string; role: string; displayName?: string; realName?: string; phone?: string; idNumber?: string; createdAt: string }>;
}

const StudiosPage: React.FC = () => {
  const [studios, setStudios] = useState<Studio[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingStudio, setEditingStudio] = useState<Studio | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();
  // Pending review
  const [pendingUsers, setPendingUsers] = useState<any[]>([]);
  const [loadingPending, setLoadingPending] = useState(false);
  const [onlineClubs, setOnlineClubs] = useState<any[]>([]);
  const [clubName, setClubName] = useState('');
  const [addingClub, setAddingClub] = useState(false);
  // 老板账号没有固定工作室，添加线上俱乐部前要先选桥接到哪家线下工作室
  const isOwner = useAuthStore((s) => s.user?.role) === 'OWNER';
  const [bridgeStudioId, setBridgeStudioId] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm] = Form.useForm();
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [inviteUrl, setInviteUrl] = useState('');
  const [inviteVisible, setInviteVisible] = useState(false);
  const [inviting, setInviting] = useState(false);

  const fetchPendingUsers = useCallback(async () => {
    setLoadingPending(true);
    try {
      const { data } = await http.get('/users/pending-review');
      setPendingUsers(data.data ?? []);
    } catch { /* non-critical */ }
    finally { setLoadingPending(false); }
  }, []);

  useEffect(() => {
    fetchPendingUsers();
  }, [fetchPendingUsers]);

  const [rejectModal, setRejectModal] = useState<{ userId: string; username: string } | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [detailUser, setDetailUser] = useState<any>(null);

  const handleApprove = async (userId: string) => {
    try {
      await http.put(`/auth/users/${userId}/authorize`, {});
      message.success('已通过审核');
      setPendingUsers((prev: any[]) => prev.filter((u: any) => u.id !== userId));
      setTimeout(() => { fetchPendingUsers(); fetchStudios(); }, 1000);
      useAuthStore.getState().fetchUser(); // refresh sidebar badge
    } catch (err: any) {
      message.error(err?.response?.data?.message || '操作失败');
    }
  };

  const handleReject = async () => {
    if (!rejectModal) return;
    setSubmitting(true);
    try {
      await http.put(`/auth/users/${rejectModal.userId}/reject`, { reason: rejectReason || '未填写原因' });
      message.success('已拒绝');
      setRejectModal(null);
      setRejectReason('');
      // Force immediate refetch — don't rely on local filter
      fetchPendingUsers();
      fetchStudios();
    } catch (err: any) {
      Modal.error({ title: '拒绝失败', content: err?.response?.data?.message || err?.message || '操作失败' });
    } finally {
      setSubmitting(false);
    }
  };

  const ROLE_LABELS: Record<string, string> = { COMPANION: '陪玩', CS: '客服', ADMIN: '店长' };

  const fetchStudios = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await studiosApi.list();
      setStudios(data.data ?? []);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || '加载工作室列表失败';
      setError(msg);
      message.error(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStudios();
    // Refresh sidebar badge on page load
    useAuthStore.getState().fetchUser();
  }, [fetchStudios]);

  const fetchOnlineClubs = useCallback(async () => {
    // 老板必须先在页面上选好桥接目标，否则后端不知道挂到哪家工作室
    if (isOwner && !bridgeStudioId) { setOnlineClubs([]); return; }
    try {
      const { data } = await studiosApi.listOnlineClubs(isOwner ? bridgeStudioId : undefined);
      setOnlineClubs(data?.data ?? []);
    } catch {
      /* ignore */
    }
  }, [isOwner, bridgeStudioId]);

  useEffect(() => {
    fetchOnlineClubs();
  }, [fetchOnlineClubs]);

  // 老板默认选中第一家线下工作室，避免每次都要手动挑
  useEffect(() => {
    if (!isOwner || bridgeStudioId || studios.length === 0) return;
    const firstDirect = studios.find((s) => s.type === 'DIRECT');
    if (firstDirect) setBridgeStudioId(firstDirect.id);
  }, [isOwner, bridgeStudioId, studios]);

  const addOnlineClub = async () => {
    if (!clubName.trim()) {
      message.warning('请输入线上俱乐部名称');
      return;
    }
    if (isOwner && !bridgeStudioId) {
      message.warning('请先选择要桥接的工作室');
      return;
    }
    setAddingClub(true);
    try {
      await studiosApi.createOnlineClub(clubName.trim(), undefined, isOwner ? bridgeStudioId : undefined);
      message.success('线上俱乐部已添加并自动桥接');
      setClubName('');
      fetchOnlineClubs();
    } catch (e: any) {
      message.error(e?.response?.data?.message || '添加失败');
    } finally {
      setAddingClub(false);
    }
  };

  const openEditModal = (record: Studio) => {
    setEditingStudio(record);
    form.setFieldsValue({ name: record.name, type: record.type, splitMode: record.splitMode ?? 'TIERED', address: record.address || '', displayName: record.displayName || '', logoUrl: record.logoUrl || '' });
    setModalOpen(true);
  };

  const handleEditSubmit = async () => {
    try {
      const values = await form.validateFields();
      setSubmitting(true);
      await studiosApi.update(editingStudio!.id, values.name, values.type, values.splitMode, values.address, values.displayName, values.logoUrl);
      message.success('工作室已更新');
      setModalOpen(false);
      form.resetFields();
      fetchStudios();
    } catch (err: any) {
      if (err?.errorFields) return;
      const msg = err?.response?.data?.message || err?.message || '更新失败';
      message.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateSubmit = async () => {
    try {
      const values = await createForm.validateFields();
      setCreateSubmitting(true);
      const fd = new FormData();
      fd.append('name', values.name);
      fd.append('type', values.type || 'DIRECT');
      fd.append('managerUsername', values.managerUsername);
      fd.append('managerPassword', values.managerPassword);
      if (values.managerDisplayName) fd.append('managerDisplayName', values.managerDisplayName);
      if (values.splitMode) fd.append('splitMode', values.splitMode);
      if (values.address) fd.append('address', values.address);
      await studiosApi.create(fd);
      message.success('工作室及店长账号已创建');
      setCreateOpen(false);
      createForm.resetFields();
      fetchStudios();
    } catch (err: any) {
      if (err?.errorFields) return;
      message.error(err?.response?.data?.message || err?.message || '创建失败');
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleGenerateInvite = async () => {
    setInviting(true);
    try {
      const { data } = await http.post('/studios/invite');
      setInviteUrl(data?.data?.url || '');
      setInviteVisible(true);
    } catch (err: any) {
      message.error(err?.response?.data?.message || '生成失败');
    } finally {
      setInviting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="工作室管理"
        subtitle={isOwner ? '全站的工作室 / 线上俱乐部，以及它们之间的桥接关系' : '本店工作室信息'}
        extra={<Button icon={<ReloadOutlined />} onClick={fetchStudios} loading={loading}>刷新</Button>}
      />
      <div style={{ marginBottom: 16, padding: 12, background: BG.container, borderRadius: 10, border: `1px solid ${BORDER.base}` }}>
        <Text strong style={{ fontSize: 14 }}>🌐 线上俱乐部桥接</Text>
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          {isOwner && (
            <Select
              placeholder='桥接到哪家工作室'
              value={bridgeStudioId || undefined}
              onChange={setBridgeStudioId}
              options={studios.filter((s) => s.type === 'DIRECT').map((s) => ({ label: s.name, value: s.id }))}
              style={{ minWidth: 200 }}
            />
          )}
          <Input
            placeholder="线上俱乐部名称（自动创建并桥接为最后一级兜底）"
            value={clubName}
            onChange={(e) => setClubName(e.target.value)}
            onPressEnter={addOnlineClub}
            style={{ maxWidth: 360 }}
          />
          <Button type="primary" loading={addingClub} onClick={addOnlineClub}>添加线上俱乐部</Button>
        </div>
        {onlineClubs.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>已桥接：</Text>
            <Space size={6} wrap style={{ marginTop: 4 }}>
              {onlineClubs.map((c) => (
                <Tag key={c.id} color="green">{c.displayName || c.name}</Tag>
              ))}
            </Space>
          </div>
        )}
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 12,
        }}
      >
        <Text strong style={{ fontSize: 16 }}>
          工作室管理
        </Text>
        <Space>
          <Button
            icon={React.createElement(LinkOutlined)}
            loading={inviting}
            onClick={handleGenerateInvite}
          >
            生成邀请链接
          </Button>
          <Button
            type="primary"
            icon={React.createElement(PlusOutlined)}
            onClick={() => setCreateOpen(true)}
          >
            添加工作室
          </Button>
          <Button
            icon={React.createElement(ReloadOutlined)}
            onClick={fetchStudios}
            loading={loading}
          >
            刷新
          </Button>
        </Space>
      </div>

      {error && (
        <div
          style={{
            color: '#ff4d4f',
            background: SEMANTIC.dangerSoft,
            border: `1px solid ${SEMANTIC.dangerBorder}`,
            borderRadius: 6,
            padding: '8px 12px',
            marginBottom: 12,
          }}
        >
          {error}
        </div>
      )}

      {/* Single unified table: pending applications + approved studios */}
      <AutoFilterTable
        scroll={{ x: 1180 }}
        dataSource={[
          ...pendingUsers.map((u: any) => ({ ...u, _type: 'pending' })),
          // Filter: don't show studios that have pending users (avoid duplicate)
          ...studios.filter((s) => !pendingUsers.some((u: any) => u.studio?.id === s.id)).map((s) => ({ ...s, _type: 'studio' })),
        ]}
        rowKey={(r: any) => r._type === 'pending' ? `p-${r.id}` : r.id}
        loading={loading || loadingPending}
        locale={{ emptyText: '暂无工作室数据' }}
        pagination={{ pageSize: 20, showSizeChanger: true, showTotal: (t) => `共 ${t} 条` }}
        columns={[
          {
            title: '状态',
            key: 'status',
            width: 80,
            render: (_: unknown, r: any) => r._type === 'pending'
              ? <Tag color="orange">待审核</Tag>
              : <Tag color="green">已通过</Tag>,
          },
          {
            title: '工作室名称',
            key: 'name',
            width: 140,
            render: (_: unknown, r: any) => r._type === 'pending' ? (
              <a onClick={() => setDetailUser(r)} style={{ cursor: 'pointer' }}>
                {r.studio?.name || '-'}
              </a>
            ) : r.name,
          },
          {
            title: '类型',
            key: 'type',
            width: 100,
            render: (_: unknown, r: any) => r._type === 'pending'
              ? <Tag>{ROLE_LABELS[r.role] || r.role}</Tag>
              : <Tag color={STUDIO_TYPE_COLORS[r.type] || 'default'}>{STUDIO_TYPE_LABELS[r.type] || r.type}</Tag>,
          },
          {
            title: '员工数',
            key: 'staff',
            width: 80,
            render: (_: unknown, r: any) => r._type === 'studio' ? ((r._count?.users ?? 0) + (r._count?.companions ?? 0)) : 1,
          },
          {
            title: '店长',
            key: 'manager',
            width: 90,
            render: (_: unknown, r: any) => {
              if (r._type === 'pending') return ROLE_LABELS[r.role] || r.role;
              const admin = (r.users || []).find((u: any) => u.role === 'ADMIN');
              return admin?.realName || admin?.displayName || admin?.username || '-';
            },
          },
          {
            title: '手机号',
            key: 'phone',
            width: 120,
            render: (_: unknown, r: any) => {
              if (r._type === 'pending') return r.phone || '-';
              const admin = (r.users || []).find((u: any) => u.role === 'ADMIN');
              return admin?.phone || '-';
            },
          },
          {
            title: '身份证号',
            key: 'idNumber',
            width: 180,
            render: (_: unknown, r: any) => {
              if (r._type === 'pending') return r.idNumber || r.companion?.idNumber || '-';
              const admin = (r.users || []).find((u: any) => u.role === 'ADMIN');
              return admin?.idNumber || '-';
            },
          },
          {
            title: '地址',
            dataIndex: 'address',
            width: 120,
            ellipsis: true,
            render: (v: string) => v || '-',
          },
          {
            title: '创建时间',
            key: 'createdAt',
            width: 130,
            render: (_: unknown, r: any) => r.createdAt ? new Date(r.createdAt).toLocaleString('zh-CN') : '-',
          },
          {
            title: '操作',
            key: 'actions',
            width: 140,
            render: (_: unknown, r: any) => r._type === 'pending' ? (
              <Space size={4}>
                <Button type="primary" size="small" onClick={() => handleApprove(r.id)}>通过</Button>
                <Button size="small" danger onClick={() => { setRejectModal({ userId: r.id, username: r.username }); setRejectReason(''); }}>拒绝</Button>
              </Space>
            ) : (
              <Space size="small">
                <Button type="link" size="small" icon={React.createElement(EditOutlined)} onClick={() => openEditModal(r)}>编辑</Button>
                <Popconfirm title="确定删除该工作室？此操作不可恢复！" onConfirm={async () => { try { await studiosApi.delete(r.id); message.success('工作室已删除'); fetchStudios(); } catch (err: any) { message.error(err?.response?.data?.message || '删除失败'); } }} okText="确定" cancelText="取消">
                  <Button type="link" size="small" danger icon={React.createElement(DeleteOutlined)}>删除</Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      {/* Invite Link Modal */}
      <Modal
        title="邀请注册链接"
        open={inviteVisible}
        onCancel={() => { setInviteVisible(false); setInviteUrl(''); }}
        footer={null}
        width={520}
      >
        <div style={{ marginTop: 8 }}>
          <Text type="secondary">把下面这个链接发给对方，他点开自己填「工作室名称、登录账号、密码」即可自助开通。开通后你再到「桥接管理」发起桥接，由对方选择要共享的功能。</Text>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <Input value={inviteUrl} readOnly />
            <Button
              type="primary"
              onClick={() => {
                navigator.clipboard?.writeText(inviteUrl).then(() => message.success('已复制'));
              }}
            >
              复制
            </Button>
          </div>
        </div>
      </Modal>

      {/* Create Studio Modal */}
      <Modal
        title="添加工作室"
        open={createOpen}
        onOk={handleCreateSubmit}
        onCancel={() => { setCreateOpen(false); createForm.resetFields(); }}
        confirmLoading={createSubmitting}
        okText="创建"
        cancelText="取消"
        destroyOnClose
        width={480}
      >
        <Form form={createForm} layout="vertical" style={{ marginTop: 16 }}>
          <Form.Item name="type" label="工作室类型" initialValue="DIRECT">
            <Segmented
              block
              options={[
                { label: '🏢 线下工作室', value: 'DIRECT' },
                { label: '🌐 租赁工作室', value: 'RENTAL' },
              ]}
            />
          </Form.Item>
          <Form.Item name="name" label="工作室名称" rules={[{ required: true, message: '请输入工作室名称' }]}>
            <Input placeholder="如：蠢驴电竞二店" />
          </Form.Item>
          <Form.Item name="managerUsername" label="店长登录账号" rules={[{ required: true, message: '请输入店长账号' }]}>
            <Input placeholder="如：dianzhang02" />
          </Form.Item>
          <Form.Item name="managerPassword" label="店长密码" rules={[{ required: true, min: 6, message: '密码至少6位' }]}>
            <Input.Password placeholder="至少6位" />
          </Form.Item>
          <Form.Item name="managerDisplayName" label="店长姓名（选填）">
            <Input placeholder="如：张店长" />
          </Form.Item>
          <Form.Item name="splitMode" label="分账模式" initialValue="TIERED">
            <Radio.Group>
              <Radio.Button value="TIERED">阶梯分成</Radio.Button>
              <Radio.Button value="FIXED">固定比例</Radio.Button>
            </Radio.Group>
          </Form.Item>
          <Form.Item name="address" label="工作室地址（选填）">
            <Input placeholder="请输入详细地址" />
          </Form.Item>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {`创建后可到「桥接管理」发起桥接，由对方选择要共享的功能。`}
          </Text>
        </Form>
      </Modal>

      {/* Edit Modal */}
      <Modal
        title="编辑工作室"
        open={modalOpen}
        onOk={handleEditSubmit}
        onCancel={() => { setModalOpen(false); form.resetFields(); }}
        confirmLoading={submitting}
        okText="保存"
        cancelText="取消"
        destroyOnClose
        width={480}
      >
        {editingStudio && (
          <Form form={form} key={editingStudio.id} layout="vertical" style={{ marginTop: 16 }}>
            {/* Members info (read-only) */}
            {editingStudio.users && editingStudio.users.length > 0 && editingStudio.users.map((u: any) => (
              <div key={u.id} style={{ background: '#f6f8fa', borderRadius: 8, padding: 12, marginBottom: 8 }}>
                <Text strong style={{ fontSize: 13 }}>👤 申请人信息</Text>
                <div style={{ marginTop: 8, lineHeight: 2 }}>
                  <div><Text type="secondary">角色：</Text><Tag>{u.role === 'ADMIN' ? '店长' : u.role === 'CS' ? '客服' : '陪玩'}</Tag></div>
                  <div><Text type="secondary">用户名：</Text>{u.username}</div>
                  <div><Text type="secondary">姓名：</Text>{u.displayName || u.realName || '-'}</div>
                  <div><Text type="secondary">手机号：</Text>{u.phone || '-'}</div>
                  <div><Text type="secondary">身份证号：</Text>{u.idNumber || '-'}</div>
                  {u.address && <div><Text type="secondary">地址：</Text>{u.address}</div>}
                  {u.leaseContractUrl && <div><Text type="secondary">合同：</Text><a href={u.leaseContractUrl} target="_blank" rel="noreferrer">查看</a></div>}
                  <div><Text type="secondary">注册时间：</Text>{u.createdAt ? new Date(u.createdAt).toLocaleString('zh-CN') : '-'}</div>
                </div>
              </div>
            ))}
            <Form.Item
              name="name"
              label="工作室名称"
              rules={[{ required: true, message: '请输入工作室名称' }]}
            >
              <Input placeholder="请输入工作室名称" />
            </Form.Item>
            <Form.Item
              name="type"
              label="工作室类型"
              rules={[{ required: true, message: '请选择工作室类型' }]}
            >
              <Segmented
                options={[
                  { label: '🏢 线下工作室', value: 'DIRECT' },
                  { label: '🌐 线上俱乐部', value: 'RENTAL' },
                ]}
                block
              />
            </Form.Item>
            <Form.Item name="splitMode" label="分账模式">
              <Radio.Group>
                <Radio.Button value="TIERED">阶梯分成</Radio.Button>
                <Radio.Button value="FIXED">固定比例</Radio.Button>
              </Radio.Group>
            </Form.Item>
            <Form.Item name="displayName" label="品牌名称（对外展示）">
              <Input placeholder="如：光耀电竞" />
            </Form.Item>
            <Form.Item name="logoUrl" label="Logo 图片链接">
              <Input placeholder="如：/uploads/logo.png" />
            </Form.Item>
            <Form.Item name="address" label="工作室地址">
              <Input placeholder="请输入详细地址" />
            </Form.Item>
          </Form>
        )}
      </Modal>

      {/* Detail Modal — show full registration info */}
      <Modal
        title="申请详情"
        open={!!detailUser}
        onCancel={() => setDetailUser(null)}
        footer={<Button onClick={() => setDetailUser(null)}>关闭</Button>}
        width={480}
      >
        {detailUser && (
          <div style={{ lineHeight: 2.2 }}>
            <p><Text strong>用户名：</Text>{detailUser.username}</p>
            <p><Text strong>角色：</Text><Tag>{ROLE_LABELS[detailUser.role] || detailUser.role}</Tag></p>
            <p><Text strong>姓名：</Text>{detailUser.displayName || detailUser.realName || detailUser.companion?.realName || '-'}</p>
            <p><Text strong>手机号：</Text>{detailUser.phone || detailUser.companion?.phone || '-'}</p>
            <p><Text strong>身份证号：</Text>{detailUser.idNumber || detailUser.companion?.idNumber || '-'}</p>
            <p><Text strong>工作室：</Text>{detailUser.studio?.name || '-'}</p>
            <p><Text strong>地址：</Text>{detailUser.address || '-'}</p>
            <p><Text strong>申请时间：</Text>{detailUser.createdAt ? new Date(detailUser.createdAt).toLocaleString('zh-CN') : '-'}</p>
            {detailUser.leaseContractUrl && (
              <p><Text strong>租赁合同：</Text><a href={detailUser.leaseContractUrl} target="_blank" rel="noreferrer">查看合同照片</a></p>
            )}
          </div>
        )}
      </Modal>

      {/* Reject Modal */}
      <Modal
        title={`拒绝申请 — ${rejectModal?.username || ''}`}
        open={!!rejectModal}
        onOk={handleReject}
        onCancel={() => setRejectModal(null)}
        okText="确认拒绝"
        cancelText="取消"
        okButtonProps={{ danger: true }}
      >
        <div style={{ marginTop: 16 }}>
          <Text type="secondary" style={{ marginBottom: 8, display: 'block' }}>拒绝原因：</Text>
          <Input.TextArea
            rows={3}
            placeholder="填写拒绝原因..."
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
          />
        </div>
      </Modal>
    </div>
  );
};

export default StudiosPage;

