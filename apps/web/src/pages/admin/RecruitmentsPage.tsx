import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, Col, Form, InputNumber, Modal, Row, Select, Space, Table, Tag, Tree, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import PageHeader from '../../components/PageHeader';
import http from '../../api/client';
import { message } from '../../utils/feedback';
import { extractErrorMessage } from '../../utils/error-handler';

const { Text } = Typography;

/** 增员架构：谁招了谁、增员人拿多少提成、本月提奖多少。 */
const RecruitmentsPage: React.FC = () => {
  const [rows, setRows] = useState<any[]>([]);
  const [companions, setCompanions] = useState<any[]>([]);
  const [bonus, setBonus] = useState<any[]>([]);
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, c, b] = await Promise.all([
        http.get('/companions/recruitments'),
        http.get('/companions'),
        http.get('/companions/referral-bonus-overview', { params: { month } }),
      ]);
      setRows((r.data as any)?.data || []);
      setCompanions((c.data as any)?.data || []);
      setBonus((b.data as any)?.data || []);
    } catch (e: any) {
      message.error(extractErrorMessage(e, '加载增员架构失败'));
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => { void load(); }, [load]);

  const options = useMemo(() => companions.map((c: any) => ({
    value: c.companionId || c.id,
    label: c.name || c.displayName || c.username || c.companionId || c.id,
  })).filter((x: any) => x.value), [companions]);

  const treeData = useMemo(() => {
    const byRecruiter = new Map<string, any[]>();
    for (const r of rows) {
      const list = byRecruiter.get(r.recruiterCompanionId) || [];
      list.push(r);
      byRecruiter.set(r.recruiterCompanionId, list);
    }
    const recruited = new Set(rows.map((r) => r.recruitedCompanionId));
    const build = (id: string, name: string): any => ({
      title: <span>{name}{byRecruiter.has(id) ? <Tag color="blue" style={{ marginLeft: 6 }}>增员人</Tag> : null}</span>,
      key: id,
      children: (byRecruiter.get(id) || []).map((r) => build(r.recruitedCompanionId, r.recruitedName)),
    });
    return options.filter((o: any) => !recruited.has(o.value)).map((o: any) => build(o.value, o.label));
  }, [rows, options]);

  const submit = async () => {
    try {
      const v = await form.validateFields();
      setSaving(true);
      await http.post('/companions/recruitments', {
        recruiterCompanionId: v.recruiterCompanionId,
        recruitedCompanionId: v.recruitedCompanionId,
        bonusPct: v.bonusPct,
      });
      message.success('已保存增员关系');
      setOpen(false);
      form.resetFields();
      await load();
    } catch (e: any) {
      if (e?.errorFields) return;
      message.error(extractErrorMessage(e, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await http.delete(`/companions/recruitments/${id}`);
      message.success('已删除');
      await load();
    } catch (e: any) {
      message.error(extractErrorMessage(e, '删除失败'));
    }
  };

  return (
    <div>
      <PageHeader
        title="增员架构"
        subtitle="谁招了谁；被增员人客户实付的提成给增员人，同时从工作室比例里扣，所以被增员人按实际比例算等级"
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>添加增员关系</Button>}
      />
      <Row gutter={12}>
        <Col xs={24} lg={10}>
          <Card size="small" title="架构图" style={{ marginBottom: 12 }}>
            {treeData.length ? <Tree defaultExpandAll treeData={treeData} showLine /> : <Text type="secondary">还没有增员关系</Text>}
          </Card>
        </Col>
        <Col xs={24} lg={14}>
          <Card size="small" title="增员关系" style={{ marginBottom: 12 }}>
            <Table
              rowKey="id"
              size="small"
              loading={loading}
              pagination={false}
              dataSource={rows}
              columns={[
                { title: '增员人', dataIndex: 'recruiterName' },
                { title: '被增员人', dataIndex: 'recruitedName' },
                { title: '提成比例', dataIndex: 'bonusPct', width: 100, render: (v: number) => `${v}%` },
                {
                  title: '操作', width: 80,
                  render: (_: any, r: any) => (
                    <Button size="small" danger icon={<DeleteOutlined />} onClick={() => remove(r.id)}>删除</Button>
                  ),
                },
              ]}
            />
          </Card>
          <Card
            size="small"
            title={`本月增员提奖（${month}）`}
            extra={<InputNumber size="small" min={2025} value={Number(month.slice(0, 4))} onChange={(y) => setMonth(`${y}-${month.slice(5)}`)} style={{ width: 90 }} />}
          >
            <Table
              rowKey="companionId"
              size="small"
              loading={loading}
              pagination={false}
              dataSource={bonus}
              columns={[
                { title: '增员人', dataIndex: 'name' },
                { title: '本月提奖', dataIndex: 'totalBonusYuan', width: 130, render: (v: number) => <Text strong style={{ color: '#cf1322' }}>¥{Number(v || 0).toFixed(2)}</Text> },
                {
                  title: '明细', width: 300,
                  render: (_: any, r: any) => (r.rows || []).map((x: any) => (
                    <div key={x.recruitedCompanionId} style={{ fontSize: 12 }}>
                      {x.recruitedName}：客户实付 ¥{x.customerPaidYuan} × {x.bonusPct}% = ¥{x.bonusYuan}
                    </div>
                  )),
                },
              ]}
            />
          </Card>
        </Col>
      </Row>

      <Modal
        title="添加增员关系"
        open={open}
        onOk={submit}
        onCancel={() => setOpen(false)}
        okText="保存"
        confirmLoading={saving}
        destroyOnClose
      >
        <Form form={form} layout="vertical" initialValues={{ bonusPct: 10 }}>
          <Form.Item name="recruiterCompanionId" label="增员人（拿提成）" rules={[{ required: true, message: '选增员人' }]}>
            <Select showSearch optionFilterProp="label" options={options} placeholder="选增员人" />
          </Form.Item>
          <Form.Item name="recruitedCompanionId" label="被增员人" rules={[{ required: true, message: '选被增员人' }]}>
            <Select showSearch optionFilterProp="label" options={options} placeholder="选被增员人" />
          </Form.Item>
          <Form.Item name="bonusPct" label="增员人提成比例（按被增员人客户实付算）" rules={[{ required: true }]}>
            <InputNumber min={0} max={50} step={1} addonAfter="%" style={{ width: '100%' }} />
          </Form.Item>
          <Text type="secondary" style={{ fontSize: 12 }}>
            例如 10%：被增员人客户实付 10000，增员人拿 1000，被增员人的工作室比例从 40% 降到 30%，按 30% 算等级。
          </Text>
        </Form>
      </Modal>
    </div>
  );
};

export default RecruitmentsPage;
