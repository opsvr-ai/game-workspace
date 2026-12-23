import AutoFilterTable from '../../components/AutoFilterTable';
import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Table, Button, Space, Modal, Typography, Image, Input, Popconfirm, Tag, Segmented } from 'antd';
import { message } from '../../utils/feedback';
import { ReloadOutlined, CheckOutlined, CloseOutlined, EyeOutlined } from '@ant-design/icons';
import http from '../../api/client';
import PageHeader from '../../components/PageHeader';

const { Text } = Typography;
const { TextArea } = Input;

interface PendingCompanion {
  id: string;
  realName: string;
  idNumber: string;
  phone: string;
  idCardFront: string | null;
  idCardBack: string | null;
  reviewStatus: string;
  reviewNote: string | null;
  reviewedById: string | null;
  reviewedAt: string | null;
  createdAt: string;
  user: { username: string };
  studio: { id: string; name: string };
}

const ReviewPage: React.FC = () => {
  const [companions, setCompanions] = useState<PendingCompanion[]>([]);
  const [loading, setLoading] = useState(false);
  const [reviewNote, setReviewNote] = useState('');
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<any>(null);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  // 默认只显示陪玩；客服 / 店长的注册审核单独切过去看，别混在「陪玩实名审核」里
  const [searchParams] = useSearchParams();
  const roleParam = searchParams.get('role');
  const [roleFilter, setRoleFilter] = useState<'COMPANION' | 'CS' | 'ADMIN'>(
    roleParam === 'CS' || roleParam === 'ADMIN' ? roleParam : 'COMPANION',
  );

  const fetchPending = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await http.get('/users/pending-review');
      setCompanions(data.data ?? []);
    } catch (err: any) {
      message.error('加载失败');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { fetchPending(); }, [fetchPending]);
  // 有新注册时自动刷新待审核列表，不需要店长手动点刷新。
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void fetchPending(); }, 30000);
    return () => window.clearInterval(t);
  }, [fetchPending]);

  const handleReview = async (user: any, action: 'APPROVED' | 'REJECTED') => {
    try {
      if (action === 'APPROVED') {
        if (user.role === 'COMPANION' && user.companion?.id) {
          // 陪玩走统一审核接口：写审核人/审核时间，并推送审核结果；旧 authorize 接口不写审核记录。
          await http.put(`/companions/${user.companion.id}/review`, { action: 'APPROVED', note: reviewNote || undefined });
        } else {
          await http.put(`/auth/users/${user.id}/authorize`);
        }
      } else {
        await http.put(`/auth/users/${user.id}/reject`, { reason: reviewNote || '未填写原因' });
      }
      message.success(action === 'APPROVED' ? '审核通过' : '已驳回');
      setReviewNote('');
      fetchPending();
    } catch (err: any) {
      message.error(err?.response?.data?.message || '操作失败');
    }
  };

  const ROLE_MAP: Record<string, string> = { COMPANION: '陪玩', CS: '客服', ADMIN: '店长' };
  const columns = [
    { title: '用户名', dataIndex: 'username', width: 120 },
    { title: '角色', key: 'role', width: 80, render: (_: unknown, r: any) => <Tag>{ROLE_MAP[r.role] || r.role}</Tag> },
    { title: '真实姓名', dataIndex: 'realName', width: 100, render: (v: string, r: any) => v || r.companion?.realName || '-' },
    { title: '身份证号', dataIndex: 'idNumber', width: 200, render: (v: string, r: any) => v || r.companion?.idNumber || '-' },
    { title: '手机号', dataIndex: 'phone', width: 130, render: (v: string, r: any) => v || r.companion?.phone || '-' },
    { title: '工作室', key: 'studio', width: 120, render: (_: unknown, r: any) => r.studio?.name || '-' },
    {
      title: '身份证', key: 'idcard', width: 120,
      render: (_: unknown, r: any) => (
        <Space>
          {(r.idCardFront || r.companion?.idCardFront) && <Button size="small" icon={React.createElement(EyeOutlined)} onClick={() => setPreviewImage(`/uploads/idcards/${r.idCardFront || r.companion.idCardFront}`)}>正面</Button>}
          {(r.idCardBack || r.companion?.idCardBack) && <Button size="small" icon={React.createElement(EyeOutlined)} onClick={() => setPreviewImage(`/uploads/idcards/${r.idCardBack || r.companion.idCardBack}`)}>反面</Button>}
        </Space>
      ),
    },
    { title: '地址', key: 'address', width: 100, ellipsis: true, render: (_: unknown, r: any) => r.address || '-' },
    { title: '合同', key: 'contract', width: 80, render: (_: unknown, r: any) => r.leaseContractUrl ? <a href={r.leaseContractUrl} target="_blank" rel="noreferrer">查看</a> : '-' },
    { title: '注册时间', dataIndex: 'createdAt', width: 160, render: (v: string) => v ? new Date(v).toLocaleString('zh-CN') : '-' },
    {
      title: '操作', key: 'actions', width: 200,
      render: (_: unknown, r: any) => (
        <Space>
          <Popconfirm title="确认通过审核？" onConfirm={() => handleReview(r, 'APPROVED')} okText="通过" cancelText="取消">
            <Button size="small" type="primary" icon={React.createElement(CheckOutlined)}>通过</Button>
          </Popconfirm>
          <Button size="small" danger icon={React.createElement(CloseOutlined)}
            onClick={() => { setRejectTarget(r); setRejectModalOpen(true); }}>驳回</Button>
        </Space>
      ),
    },
  ];

  // 列宽合计 1410。不设 scroll.x 的话 antd 会把表格直接撑出内容卡：右边「操作」列被切掉、
  // 还没法横向滚（2026-10-07 实测溢出卡外 112px、整列点不到）。跟员工管理用同一个办法。
  const REVIEW_TABLE_WIDTH = 120 + 80 + 100 + 200 + 130 + 120 + 120 + 100 + 80 + 160 + 200;
  const filteredCompanions = companions.filter((r: any) => r.role === roleFilter);

  return (
    <div>
      <PageHeader
        title="员工实名审核"
        subtitle="陪玩 / 客服 / 店长注册后的实名资料审核；默认只看陪玩"
        extra={
          <Button icon={React.createElement(ReloadOutlined)} onClick={fetchPending} loading={loading}>刷新</Button>
        }
      />
      <Segmented
        value={roleFilter}
        onChange={(v) => setRoleFilter(v as typeof roleFilter)}
        options={[
          { label: `陪玩（${companions.filter((r: any) => r.role === 'COMPANION').length}）`, value: 'COMPANION' },
          { label: `客服（${companions.filter((r: any) => r.role === 'CS').length}）`, value: 'CS' },
          { label: `店长（${companions.filter((r: any) => r.role === 'ADMIN').length}）`, value: 'ADMIN' },
        ]}
        style={{ marginBottom: 12 }}
      />
      <AutoFilterTable size="small" columns={columns} dataSource={filteredCompanions} rowKey="id" loading={loading}
        scroll={{ x: REVIEW_TABLE_WIDTH }}
        locale={{ emptyText: '暂无待审核申请' }}
        pagination={{ pageSize: 20, showTotal: (t) => `共 ${t} 条待审核` }} />
      <Modal open={!!previewImage} footer={null} onCancel={() => setPreviewImage(null)} width={600}>
        {previewImage && <Image src={previewImage} style={{ width: '100%' }} />}
      </Modal>
          <Modal title="驳回审核" open={rejectModalOpen} onOk={() => { if (rejectTarget) { handleReview(rejectTarget, 'REJECTED'); setRejectModalOpen(false); setRejectTarget(null); } }} onCancel={() => { setRejectModalOpen(false); setRejectTarget(null); }} okText="确认驳回" cancelText="取消">
        <div style={{ marginTop: 16 }}>
          <Text type="secondary" style={{ fontSize: 12, marginBottom: 8, display: 'block' }}>驳回原因（可选）</Text>
          <TextArea rows={3} placeholder="输入驳回原因" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} />
        </div>
      </Modal>

    </div>
  );
};

export default ReviewPage;

