import React, { useCallback, useEffect, useState } from 'react';
import { Button, Card, Input, Space, Tag, Typography } from 'antd';
import { PlusOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons';
import { message } from '../../utils/feedback';
import { configApi } from '../../api/config';

const { Text } = Typography;

const TrafficAccountSettingsPage: React.FC = () => {
  const [tags, setTags] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await configApi.getAll();
      setTags(Array.isArray(data?.data?.['traffic.risk_reasons']) ? data.data['traffic.risk_reasons'] : []);
    } catch {
      message.error('加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const add = () => {
    const value = input.trim();
    if (!value) return;
    const exists = tags.some((t, i) => t === value && i !== editingIndex);
    if (exists) {
      message.warning('已存在');
      return;
    }
    if (editingIndex != null) {
      setTags((prev) => prev.map((t, i) => (i === editingIndex ? value : t)));
      setEditingIndex(null);
    } else {
      setTags((prev) => [...prev, value]);
    }
    setInput('');
  };

  const startEdit = (index: number) => {
    setEditingIndex(index);
    setInput(tags[index]);
  };

  const cancelEdit = () => {
    setEditingIndex(null);
    setInput('');
  };

  const save = async () => {
    setSaving(true);
    try {
      await configApi.update({ 'traffic.risk_reasons': tags });
      message.success('工作室账号风险原因已保存');
    } catch {
      message.error('保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ maxWidth: 760 }}>
      <Card
        title="工作室账号设置"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>刷新</Button>
            <Button type="primary" icon={<SaveOutlined />} onClick={save} loading={saving}>保存</Button>
          </Space>
        }
      >
        <Text type="secondary">
          这里维护「工作室账号 → 风险原因」下拉框的选项。店长在这里加、删，账号页立即使用同一份配置。
        </Text>
        <div style={{ marginTop: 16, marginBottom: 12 }}>
          <Space.Compact style={{ width: '100%' }}>
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPressEnter={add}
              placeholder={editingIndex != null ? '修改后点保存修改' : '输入风险原因，例如：频繁切换设备'}
            />
            <Button type="primary" icon={<PlusOutlined />} onClick={add}>{editingIndex != null ? '保存修改' : '添加'}</Button>
            {editingIndex != null && <Button onClick={cancelEdit}>取消</Button>}
          </Space.Compact>
        </div>
        <Space wrap size={[8, 8]}>
          {tags.map((tag, i) => (
            <Tag
              key={tag}
              closable
              onClick={() => startEdit(i)}
              onClose={(e) => {
                e.stopPropagation();
                setTags((prev) => prev.filter((_, idx) => idx !== i));
                if (editingIndex === i) cancelEdit();
              }}
              style={{ fontSize: 14, padding: '4px 10px', cursor: 'pointer' }}
              title="点击修改"
            >
              {tag}
            </Tag>
          ))}
          {!tags.length && <Text type="secondary">还没有风险原因选项，先添加。</Text>}
        </Space>
      </Card>
    </div>
  );
};

export default TrafficAccountSettingsPage;
