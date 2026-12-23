import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Image,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Typography,
  Upload,
} from 'antd';
import { DeleteOutlined, PlusOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import http from '../../api/client';
import PageHeader from '../../components/PageHeader';
import { message } from '../../utils/feedback';
import { TEXT } from '../../styles/tokens';

const { Text } = Typography;

/**
 * 公众号「点单」页面的客服企业微信二维码。
 *
 * 和「客服工作微信」不是一套东西：那边是陪玩管理客户端用的个人微信，
 * 这里是客户在公众号里扫码加的客服企业微信。
 */
const OrderCsQrPage: React.FC = () => {
  const [rows, setRows] = useState<any[]>([]);
  const [csUsers, setCsUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; notice: string; csUserId?: string; file?: File }>({ name: '', notice: '' });
  // 显式「编辑」弹窗：改名称/提示语/绑定客服/二维码，用户不用猜哪些是直接可改的
  const [editing, setEditing] = useState<any | null>(null);
  const [editDraft, setEditDraft] = useState<{ name: string; notice: string; csUserId?: string; file?: File }>({ name: '', notice: '' });
  const [editSaving, setEditSaving] = useState(false);

  const fetch = useCallback(async () => {
    setLoading(true);
    try {
      const [a, b] = await Promise.all([
        http.get('/order-cs-qrs'),
        http.get('/users/cs'),
      ]);
      setRows(a?.data?.data || []);
      setCsUsers(b?.data?.data || []);
    } catch {
      message.error('加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetch();
  }, [fetch]);

  const uploadFile = async (file: File): Promise<string> => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await http.post('/upload/screenshot', fd);
    const url = res?.data?.data?.url;
    if (!url) throw new Error('上传失败');
    return url;
  };

  const create = async () => {
    if (!draft.file) return message.warning('请上传企业微信二维码');
    setSaving(true);
    try {
      const url = await uploadFile(draft.file);
      const cs = csUsers.find((u) => u.id === draft.csUserId);
      const name =
        draft.name.trim() ||
        cs?.displayName ||
        cs?.username ||
        draft.notice.trim().slice(0, 20) ||
        '客服';
      await http.post('/order-cs-qrs', {
        name,
        notice: draft.notice.trim() || undefined,
        csUserId: draft.csUserId || undefined,
        qrCodeUrl: url,
      });
      message.success('已添加');
      setOpen(false);
      setDraft({ name: '', notice: '' });
      void fetch();
    } catch (e: any) {
      message.error(e?.response?.data?.message || e?.message || '添加失败');
    } finally {
      setSaving(false);
    }
  };

  const openEdit = (r: any) => {
    setEditing(r);
    setEditDraft({ name: r.name || '', notice: r.notice || '', csUserId: r.csUserId || undefined });
  };

  const saveEdit = async () => {
    if (!editing) return;
    setEditSaving(true);
    try {
      const body: any = {
        name: editDraft.name.trim() || editing.name || '客服',
        notice: editDraft.notice.trim(),
        csUserId: editDraft.csUserId || null,
      };
      if (editDraft.file) body.qrCodeUrl = await uploadFile(editDraft.file);
      await http.put(`/order-cs-qrs/${editing.id}`, body);
      message.success('已保存');
      setEditing(null);
      void fetch();
    } catch (e: any) {
      message.error(e?.response?.data?.message || e?.message || '保存失败');
    } finally {
      setEditSaving(false);
    }
  };

  const replaceQr = async (id: string, file: File) => {
    setUploadingId(id);
    try {
      const url = await uploadFile(file);
      await http.put(`/order-cs-qrs/${id}`, { qrCodeUrl: url });
      message.success('二维码已更换');
      void fetch();
    } catch (e: any) {
      message.error(e?.response?.data?.message || '更换失败');
    } finally {
      setUploadingId(null);
    }
  };

  const patch = async (id: string, body: any) => {
    try {
      await http.put(`/order-cs-qrs/${id}`, body);
      void fetch();
    } catch (e: any) {
      message.error(e?.response?.data?.message || '保存失败');
    }
  };

  const remove = async (id: string) => {
    try {
      await http.delete(`/order-cs-qrs/${id}`);
      message.success('已删除');
      void fetch();
    } catch (e: any) {
      message.error(e?.response?.data?.message || '删除失败');
    }
  };

  return (
    <div>
      <PageHeader
        title="点单客服企业微信"
        subtitle="公众号点单页显示的客服企业微信二维码；和客户端里的个人工作微信是两套"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => void fetch()} loading={loading}>
              刷新
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>
              添加客服二维码
            </Button>
          </Space>
        }
      />
      <Card size="small">
        <div style={{ display: 'grid', gap: 12 }}>
          {rows.map((r) => (
            <div
              key={r.id}
              style={{
                display: 'flex',
                gap: 14,
                alignItems: 'center',
                border: '1px solid #eee',
                borderRadius: 10,
                padding: 12,
              }}
            >
              <Image
                src={r.qrCodeUrl}
                width={72}
                height={72}
                style={{ objectFit: 'cover', borderRadius: 6 }}
                preview={{ mask: '查看' }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{r.name}</div>
                <Input
                  size="small"
                  style={{ marginTop: 6 }}
                  defaultValue={r.notice || ''}
                  placeholder="客户看到的提示语，例如：板板，点单请添加下方客服微信"
                  onBlur={(e) => {
                    const value = e.target.value.trim();
                    if (value !== (r.notice || '')) void patch(r.id, { notice: value });
                  }}
                />
                <div style={{ fontSize: 12, color: TEXT.secondary, marginTop: 4 }}>
                  {csUsers.find((u) => u.id === r.csUserId)?.displayName ||
                    csUsers.find((u) => u.id === r.csUserId)?.username ||
                    '未绑定客服（常驻展示）'}
                </div>
                <div style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Upload
                    showUploadList={false}
                    accept="image/png,image/jpeg,image/webp"
                    beforeUpload={(file) => {
                      void replaceQr(r.id, file as File);
                      return false;
                    }}
                  >
                    <Button size="small" icon={<UploadOutlined />} loading={uploadingId === r.id}>
                      更换二维码
                    </Button>
                  </Upload>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    公众号点单页：/dian
                  </Text>
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                <Space size={6}>
                  <Text style={{ fontSize: 12 }}>显示</Text>
                  <Switch
                    checked={r.enabled}
                    onChange={(checked) => void patch(r.id, { enabled: checked })}
                  />
                </Space>
                <Select
                  size="small"
                  style={{ width: 150 }}
                  allowClear
                  placeholder="绑定客服（可选）"
                  value={r.csUserId || undefined}
                  onChange={(v) => void patch(r.id, { csUserId: v || null })}
                  options={csUsers.map((u) => ({
                    label: u.displayName || u.username,
                    value: u.id,
                  }))}
                />
                <Button type="link" size="small" onClick={() => openEdit(r)}>
                  编辑
                </Button>
                <Popconfirm title="确定删除这张二维码？" onConfirm={() => void remove(r.id)}>
                  <Button type="link" danger size="small" icon={<DeleteOutlined />}>
                    删除
                  </Button>
                </Popconfirm>
              </div>
            </div>
          ))}
          {!rows.length && !loading && (
            <Text type="secondary">还没有企业微信二维码，点右上角「添加客服二维码」。</Text>
          )}
        </div>
      </Card>

      <Modal
        open={open}
        title="添加点单客服企业微信二维码"
        onCancel={() => setOpen(false)}
        onOk={() => void create()}
        okText="上传并添加"
        cancelText="取消"
        confirmLoading={saving}
      >
        <div style={{ display: 'grid', gap: 12 }}>
          <div>
            <div style={{ marginBottom: 6 }}>页面提示语（客户看得到，不显示客服姓名）</div>
            <Input
              value={draft.notice}
              onChange={(e) => setDraft((d) => ({ ...d, notice: e.target.value }))}
              placeholder="例如：板板，点单请添加下方客服微信"
            />
          </div>
          <div>
            <div style={{ marginBottom: 6 }}>绑定客服（可选）</div>
            <Select
              style={{ width: '100%' }}
              allowClear
              placeholder="绑定后按客服考勤显示；不绑定就常驻显示"
              value={draft.csUserId}
              onChange={(v) => setDraft((d) => ({ ...d, csUserId: v }))}
              options={csUsers.map((u) => ({
                label: u.displayName || u.username,
                value: u.id,
              }))}
            />
          </div>
          <div>
            <div style={{ marginBottom: 6 }}>企业微信二维码图片</div>
            <Upload
              showUploadList={false}
              accept="image/png,image/jpeg,image/webp"
              beforeUpload={(file) => {
                setDraft((d) => ({ ...d, file: file as File }));
                return false;
              }}
            >
              <Button icon={<UploadOutlined />}>
                {draft.file ? `已选择：${draft.file.name}` : '选择二维码图片'}
              </Button>
            </Upload>
          </div>
        </div>
      </Modal>

      <Modal
        open={!!editing}
        title="编辑点单客服企业微信二维码"
        onCancel={() => setEditing(null)}
        onOk={() => void saveEdit()}
        okText="保存修改"
        cancelText="取消"
        confirmLoading={editSaving}
      >
        <div style={{ display: 'grid', gap: 12 }}>
          {editing?.qrCodeUrl && (
            <div style={{ textAlign: 'center' }}>
              <Image src={editing.qrCodeUrl} width={100} style={{ borderRadius: 6 }} />
            </div>
          )}
          <div>
            <div style={{ marginBottom: 6 }}>后台标识（仅后台可见）</div>
            <Input
              value={editDraft.name}
              onChange={(e) => setEditDraft((d) => ({ ...d, name: e.target.value }))}
              placeholder="例如：邵泽慧"
            />
          </div>
          <div>
            <div style={{ marginBottom: 6 }}>页面提示语（客户看得到）</div>
            <Input
              value={editDraft.notice}
              onChange={(e) => setEditDraft((d) => ({ ...d, notice: e.target.value }))}
              placeholder="例如：板板，点单请添加下方客服微信"
            />
          </div>
          <div>
            <div style={{ marginBottom: 6 }}>绑定客服（可选）</div>
            <Select
              style={{ width: '100%' }}
              allowClear
              placeholder="绑定后按考勤显示；清空=常驻显示"
              value={editDraft.csUserId}
              onChange={(v) => setEditDraft((d) => ({ ...d, csUserId: v }))}
              options={csUsers.map((u) => ({
                label: u.displayName || u.username,
                value: u.id,
              }))}
            />
          </div>
          <div>
            <div style={{ marginBottom: 6 }}>更换二维码（不选则保留原图）</div>
            <Upload
              showUploadList={false}
              accept="image/png,image/jpeg,image/webp"
              beforeUpload={(file) => {
                setEditDraft((d) => ({ ...d, file: file as File }));
                return false;
              }}
            >
              <Button icon={<UploadOutlined />}>
                {editDraft.file ? `已选择：${editDraft.file.name}` : '选择新二维码'}
              </Button>
            </Upload>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default OrderCsQrPage;
