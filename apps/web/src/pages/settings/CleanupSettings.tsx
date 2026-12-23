// craftsman-ignore: TS001,TS002
import React, { useState } from 'react';
import { Alert, Button, Card, Modal, Space, Table, Tag, Typography } from 'antd';
import { ClearOutlined, ScanOutlined } from '@ant-design/icons';
import { message } from '../../utils/feedback';

const { Text, Paragraph } = Typography;

type Row = {
  Name?: string;
  SizeMB?: number;
  LastWrite?: string;
  Confidence?: string;
  Reason?: string;
  Path?: string;
};

type DeepRow = {
  Type?: string;
  Name?: string;
  Path?: string;
  Detail?: string;
};

type MediaRow = {
  Name?: string;
  Path?: string;
  Type?: string;
  SizeMB?: number;
  Modified?: string;
};

const DeepTypeTag: React.FC<{ v?: string }> = ({ v }) => {
  const color = v === '服务' ? 'red' : v === '计划任务' ? 'orange' : v === '卸载项' ? 'purple' : 'blue';
  return <Tag color={color}>{v || '-'}</Tag>;
};

const ConfidenceTag: React.FC<{ v?: string }> = ({ v }) => {
  if (v === 'High') return <Tag color="red">高可信</Tag>;
  if (v === 'Medium') return <Tag color="orange">待确认</Tag>;
  return <Tag>{v || '-'}</Tag>;
};

const CleanupSettings: React.FC = () => {
  const api = (window as any).electronAPI;
  const [rows, setRows] = useState<Row[]>([]);
  const [deepRows, setDeepRows] = useState<DeepRow[]>([]);
  const [mediaRows, setMediaRows] = useState<MediaRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [deepLoading, setDeepLoading] = useState(false);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaMoving, setMediaMoving] = useState(false);
  const [mediaOutput, setMediaOutput] = useState('');
  const [deepPurging, setDeepPurging] = useState(false);
  const [deepOutput, setDeepOutput] = useState('');
  const [quarantining, setQuarantining] = useState(false);
  const [purging, setPurging] = useState(false);
  const [output, setOutput] = useState('');

  const scan = async () => {
    if (!api?.cleanupScan) {
      message.warning('这个清理功能只在陪玩管理客户端里可用');
      return;
    }
    setLoading(true);
    try {
      const res = await api.cleanupScan();
      if (!res?.ok) {
        message.error(res?.error || '扫描失败');
        return;
      }
      setRows(Array.isArray(res.items) ? res.items : []);
      setOutput(String(res.output || ''));
      message.success('扫描完成，报告已生成到桌面');
    } catch (e: any) {
      message.error(e?.message || '扫描失败');
    } finally {
      setLoading(false);
    }
  };

  const purge = async () => {
    if (!api?.cleanupPurge) return;
    Modal.confirm({
      title: `直接删除 ${highCount} 个高可信残留？`,
      content: '会永久删除这些文件夹，不进回收站。Windows 组件、已安装软件、正在运行的程序会自动跳过。',
      okText: '永久删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setPurging(true);
        try {
          const res = await api.cleanupPurge();
          if (!res?.ok) {
            message.error(res?.error || '清理失败');
            return;
          }
          setOutput(String(res.output || ''));
          message.success('清理完成');
          await scan();
        } catch (e: any) {
          message.error(e?.message || '清理失败');
        } finally {
          setPurging(false);
        }
      },
    });
  };

  const quarantine = async () => {
    if (!api?.cleanupQuarantine) return;
    Modal.confirm({
      title: `隔离 ${highCount} 个高可信残留？`,
      content: '不会直接删除：会移动到 C:\\_ChunlvCleanup，并生成 restore.ps1。Windows 组件和正在运行的程序会自动跳过。',
      okText: '隔离',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setQuarantining(true);
        try {
          const res = await api.cleanupQuarantine();
          if (!res?.ok) {
            message.error(res?.error || '隔离失败');
            return;
          }
          setOutput(String(res.output || ''));
          message.success('已把高可信残留移到隔离目录，可随时还原');
          await scan();
        } catch (e: any) {
          message.error(e?.message || '隔离失败');
        } finally {
          setQuarantining(false);
        }
      },
    });
  };

  const deepScan = async () => {
    if (!api?.cleanupDeepScan) {
      message.warning('这个功能只在陪玩管理客户端里可用');
      return;
    }
    setDeepLoading(true);
    try {
      const res = await api.cleanupDeepScan();
      if (!res?.ok) {
        message.error(res?.error || '深度扫描失败');
        return;
      }
      setDeepRows(Array.isArray(res.items) ? res.items : []);
      setDeepOutput(String(res.output || ''));
      message.success('深度扫描完成');
    } catch (e: any) {
      message.error(e?.message || '深度扫描失败');
    } finally {
      setDeepLoading(false);
    }
  };

  const deepPurge = async () => {
    if (!api?.cleanupDeepPurge || !deepRows.length) return;
    Modal.confirm({
      title: `清理 ${deepRows.length} 个失效项？`,
      content: '会删除失效快捷方式、失效服务、失效计划任务和失效卸载项。不会碰 Windows 自带项和陪玩管理自身。',
      okText: '清理',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setDeepPurging(true);
        try {
          const res = await api.cleanupDeepPurge();
          if (!res?.ok) {
            message.error(res?.error || '深度清理失败');
            return;
          }
          setDeepOutput(String(res.output || ''));
          message.success('深度清理完成');
          await deepScan();
        } catch (e: any) {
          message.error(e?.message || '深度清理失败');
        } finally {
          setDeepPurging(false);
        }
      },
    });
  };

  const mediaScan = async () => {
    if (!api?.cleanupMediaScan) {
      message.warning('这个功能只在陪玩管理客户端里可用');
      return;
    }
    setMediaLoading(true);
    try {
      const res = await api.cleanupMediaScan();
      if (!res?.ok) {
        message.error(res?.error || '图片视频扫描失败');
        return;
      }
      setMediaRows(Array.isArray(res.items) ? res.items : []);
      setMediaOutput(String(res.output || ''));
      message.success('扫描完成');
    } catch (e: any) {
      message.error(e?.message || '扫描失败');
    } finally {
      setMediaLoading(false);
    }
  };

  const mediaMove = async () => {
    if (!api?.cleanupMediaMove || !mediaRows.length) return;
    Modal.confirm({
      title: `清理 ${mediaRows.length} 个图片 / 视频？`,
      content: '会从桌面、下载、文档、图片、视频等用户目录移动到桌面「蠢驴电竞-媒体清理」文件夹，不直接删除，可在 restore.ps1 还原。',
      okText: '清理',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setMediaMoving(true);
        try {
          const res = await api.cleanupMediaMove();
          if (!res?.ok) {
            message.error(res?.error || '清理失败');
            return;
          }
          setMediaOutput(String(res.output || ''));
          message.success('已移动到隔离目录');
          await mediaScan();
        } catch (e: any) {
          message.error(e?.message || '清理失败');
        } finally {
          setMediaMoving(false);
        }
      },
    });
  };

  const highCount = rows.filter((r) => r.Confidence === 'High').length;

  return (
    <div>
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        扫描已经卸载、但文件夹还留在硬盘里的软件残留。可以先扫描看报告；
        「一键清理」会永久删除高可信残留，「只隔离不删除」会移动到 C:\_ChunlvCleanup 并生成还原脚本。
      </Paragraph>
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 12 }}
        message="先扫描，确认后再清理"
        description="高可信项才会被隔离；Windows 组件、已安装软件、当前正在运行的目录会自动跳过。"
      />
      <Space style={{ marginBottom: 12 }}>
        <Button type="primary" icon={<ScanOutlined />} loading={loading} onClick={scan}>
          扫描残留
        </Button>
        <Button
          danger
          icon={<ClearOutlined />}
          loading={purging}
          disabled={!highCount}
          onClick={purge}
        >
          一键清理（{highCount}）
        </Button>
        <Button
          icon={<ClearOutlined />}
          loading={quarantining}
          disabled={!highCount}
          onClick={quarantine}
        >
          只隔离不删除
        </Button>
      </Space>
      <Card size="small">
        <Table<Row>
          rowKey={(r) => r.Path || Math.random().toString()}
          size="small"
          loading={loading}
          dataSource={rows}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          locale={{ emptyText: '还没有扫描，点上面「扫描残留」' }}
          columns={[
            { title: '名称', dataIndex: 'Name', width: 170, ellipsis: true },
            { title: '大小(MB)', dataIndex: 'SizeMB', width: 90 },
            { title: '可信度', dataIndex: 'Confidence', width: 90, render: (v: string) => <ConfidenceTag v={v} /> },
            { title: '判断', dataIndex: 'Reason', width: 220, ellipsis: true },
            { title: '路径', dataIndex: 'Path', ellipsis: true },
          ]}
        />
      </Card>
      <Card
        size="small"
        style={{ marginTop: 16 }}
        title="深度清理"
        extra={
          <Space>
            <Button size="small" loading={deepLoading} onClick={deepScan}>深度扫描</Button>
            <Button size="small" danger loading={deepPurging} disabled={!deepRows.length} onClick={deepPurge}>
              清理失效项（{deepRows.length}）
            </Button>
          </Space>
        }
      >
        <Paragraph type="secondary" style={{ marginBottom: 8 }}>
          扫描失效快捷方式、服务、计划任务和卸载项。Windows 自带项、陪玩管理自身会自动跳过；
          清理前请确认列表。
        </Paragraph>
        <Table<DeepRow>
          rowKey={(r) => `${r.Type}-${r.Path}`}
          size="small"
          loading={deepLoading}
          dataSource={deepRows}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          locale={{ emptyText: '点右上角「深度扫描」' }}
          columns={[
            { title: '类型', dataIndex: 'Type', width: 95, render: (v: string) => <DeepTypeTag v={v} /> },
            { title: '名称', dataIndex: 'Name', width: 160, ellipsis: true },
            { title: '原因', dataIndex: 'Detail', ellipsis: true },
            { title: '路径', dataIndex: 'Path', ellipsis: true },
          ]}
        />
        {deepOutput && (
          <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'auto', margin: '8px 0 0', fontSize: 12 }}>
            {deepOutput}
          </pre>
        )}
      </Card>
      <Card
        size="small"
        style={{ marginTop: 16 }}
        title="图片 / 视频清理"
        extra={
          <Space>
            <Button size="small" loading={mediaLoading} onClick={mediaScan}>扫描图片视频</Button>
            <Button size="small" danger loading={mediaMoving} disabled={!mediaRows.length} onClick={mediaMove}>
              清理图片视频（{mediaRows.length}）
            </Button>
          </Space>
        }
      >
        <Paragraph type="secondary" style={{ marginBottom: 8 }}>
          扫描桌面、下载、文档、图片、视频等用户目录里的图片和视频；不碰 Windows / 程序文件。
          清理会先移动到桌面「蠢驴电竞-媒体清理」文件夹，可在 restore.ps1 还原。
        </Paragraph>
        <Table<MediaRow>
          rowKey={(r) => r.Path || Math.random().toString()}
          size="small"
          loading={mediaLoading}
          dataSource={mediaRows}
          pagination={{ pageSize: 15, showSizeChanger: false }}
          locale={{ emptyText: '点右上角「扫描图片视频」' }}
          columns={[
            { title: '类型', dataIndex: 'Type', width: 80 },
            { title: '文件名', dataIndex: 'Name', width: 220, ellipsis: true },
            { title: '大小(MB)', dataIndex: 'SizeMB', width: 90 },
            { title: '修改时间', dataIndex: 'Modified', width: 140 },
            { title: '路径', dataIndex: 'Path', ellipsis: true },
          ]}
        />
        {mediaOutput && (
          <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'auto', margin: '8px 0 0', fontSize: 12 }}>
            {mediaOutput}
          </pre>
        )}
      </Card>
      {output && (
        <Card size="small" style={{ marginTop: 12 }}>
          <Text type="secondary">脚本输出（最后一段）</Text>
          <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto', margin: '8px 0 0', fontSize: 12 }}>
            {output}
          </pre>
        </Card>
      )}
    </div>
  );
};

export default CleanupSettings;
