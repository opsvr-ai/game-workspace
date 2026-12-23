// craftsman-ignore: TS001,TS002
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, Checkbox, DatePicker, Form, Input, Modal, Select, Space, Table, Tabs, Tag, Typography, message } from 'antd';
import { PlusOutlined, DeleteOutlined, EditOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { configApi } from '../api/config';
import { trafficAccountApi } from '../api/trafficAccount';

const { Text } = Typography;
const CONFIG_KEY = 'traffic.phone_numbers';
const OPERATORS = ['移动', '联通', '电信'] as const;
type Operator = (typeof OPERATORS)[number];

type PhoneLine = {
  id: string;
  number: string;
  wechatName: string;
  realName: string;
  douyin: string;
  douyinRealName: string;
  xiaohongshu: string;
  xhsRealName: string;
  bixin: string;
  xiaolu: string;
  lieyou: string;
  kedou: string;
  daidai: string;
  alipay: string;
  wechatId: string;
  wechatRealName: string;
  user: string;
  /** 比心 / 小鹿 / 猎游 / 蝴蝶 / 带带 / 支付宝 / 微信号等，客服自己填的备注 */
  platformNote: string;
  /** 已经打勾的平台（不填账号也能直接标记已使用） */
  used: string[];
  platformStatus: '已注册' | '已注销' | '可注销' | '';
  lastUsedAt: string;
  boundCompanion: string;
  forSale: '是' | '否' | '';
};
type PhoneCard = {
  id: string;
  operator: Operator;
  mainNumber: string;
  mainRealName: string;
  /** 主卡自己的平台备注（微信 / 抖音 / 小红书……），和副卡备注分开 */
  notes: Record<string, string>;
  lines: PhoneLine[];
};

const uid = () => `p-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const emptyLine = (): PhoneLine => ({
  id: uid(), number: '', wechatName: '', realName: '',
  douyin: '', douyinRealName: '', xiaohongshu: '', xhsRealName: '',
  bixin: '', xiaolu: '', lieyou: '', kedou: '', daidai: '',
  alipay: '', wechatId: '', wechatRealName: '', user: '', platformNote: '', used: [],
  platformStatus: '', lastUsedAt: '', boundCompanion: '', forSale: '',
});

const normalize = (raw: any): PhoneCard => {
  const lines: PhoneLine[] = Array.isArray(raw?.lines)
    ? raw.lines.map((l: any) => ({ ...emptyLine(), ...l, id: String(l?.id || uid()) }))
    : Array.isArray(raw?.subCards)
      ? raw.subCards.map((s: any) => ({ ...emptyLine(), number: String(s?.number || ''), realName: String(s?.realName || '') }))
      : [];
  return {
    id: String(raw?.id || uid()),
    operator: OPERATORS.includes(raw?.operator) ? raw.operator : '移动',
    mainNumber: String(raw?.mainNumber || ''),
    mainRealName: String(raw?.mainRealName || ''),
    notes: raw?.notes && typeof raw.notes === 'object' ? raw.notes : {},
    lines,
  };
};

const PhoneNumberManager: React.FC = () => {
  const [cards, setCards] = useState<PhoneCard[]>([]);
  const [boundMap, setBoundMap] = useState<Map<string, string>>(new Map());
  const [operator, setOperator] = useState<Operator>('移动');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cardModal, setCardModal] = useState(false);
  const [editingCard, setEditingCard] = useState<PhoneCard | null>(null);
  const [lineModal, setLineModal] = useState(false);
  const [lineCardId, setLineCardId] = useState<string>('');
  const [editingLine, setEditingLine] = useState<PhoneLine | null>(null);
  const [cardForm] = Form.useForm();
  const [lineForm] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [{ data }, accountRes] = await Promise.all([
        configApi.get([CONFIG_KEY]),
        trafficAccountApi.list().catch(() => null),
      ]);
      const raw = data?.data?.[CONFIG_KEY];
      setCards(Array.isArray(raw) ? raw.map(normalize) : []);
      const accounts = Array.isArray((accountRes as any)?.data?.data)
        ? (accountRes as any).data.data
        : Array.isArray((accountRes as any)?.data) ? (accountRes as any).data : [];
      const map = new Map<string, string>();
      // 先用正常账号，再让已弃用账号补空缺，避免同一个卡显示到旧号上。
      for (const a of [...accounts].sort((x: any, y: any) => Number(x?.status === 'INACTIVE') - Number(y?.status === 'INACTIVE'))) {
        const number = String(a?.extra?.simNumber || '').trim();
        if (!number || map.has(number)) continue;
        map.set(number, `${a?.type || ''} / ${a?.nickname || ''}`.replace(/^ \/ /, ''));
      }
      setBoundMap(map);
    } catch {
      message.error('加载手机号管理失败');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (next: PhoneCard[]) => {
    setSaving(true);
    try {
      await configApi.update({ [CONFIG_KEY]: next });
      setCards(next);
      return true;
    } catch (e: any) {
      message.error(e?.response?.data?.message || '保存失败');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const kw = keyword.trim().toLowerCase();
  const lineMatches = (l: PhoneLine) => {
    if (!kw) return true;
    return [
      l.number, l.wechatId, l.user, l.wechatName, l.realName,
      l.douyin, l.xiaohongshu, l.bixin, l.xiaolu, l.lieyou, l.kedou, l.daidai, l.alipay,
      l.boundCompanion,
    ].some((v) => String(v || '').toLowerCase().includes(kw));
  };
  const visibleCards = useMemo(
    () => cards.filter((c) => c.operator === operator).map((c) => {
      const mainMatch = [c.mainNumber, c.mainRealName].some((v) => String(v || '').toLowerCase().includes(kw));
      return { ...c, lines: kw && !mainMatch ? c.lines.filter(lineMatches) : c.lines };
    }).filter((c) => !kw || c.lines.length > 0 || [c.mainNumber, c.mainRealName].some((v) => String(v || '').toLowerCase().includes(kw))),
    [cards, operator, kw],
  );

  const stats = useMemo(() => {
    const map = new Map<string, { user: string; 移动: number; 联通: number; 电信: number; total: number }>();
    for (const c of cards) {
      for (const l of c.lines) {
        const user = l.user.trim() || '未填';
        const row = map.get(user) || { user, 移动: 0, 联通: 0, 电信: 0, total: 0 };
        row[c.operator] += 1;
        row.total += 1;
        map.set(user, row);
      }
    }
    return [...map.values()].sort((a, b) => b.total - a.total || a.user.localeCompare(b.user, 'zh-CN'));
  }, [cards]);

  const openAddCard = () => {
    setEditingCard(null);
    cardForm.resetFields();
    cardForm.setFieldsValue({ operator, mainNumber: '', mainRealName: '' });
    setCardModal(true);
  };
  const openEditCard = (c: PhoneCard) => {
    setEditingCard(c);
    cardForm.setFieldsValue({ operator: c.operator, mainNumber: c.mainNumber, mainRealName: c.mainRealName });
    setCardModal(true);
  };
  const submitCard = async () => {
    const v = await cardForm.validateFields();
    const nextCard: PhoneCard = {
      id: editingCard?.id || uid(),
      operator: v.operator,
      mainNumber: String(v.mainNumber || '').trim(),
      mainRealName: editingCard?.mainRealName || String(v.mainRealName || '').trim(),
      notes: editingCard?.notes || {},
      lines: editingCard?.lines || [],
    };
    const next = editingCard
      ? cards.map((c) => (c.id === nextCard.id ? nextCard : c))
      : [...cards, nextCard];
    if (await save(next)) {
      setCardModal(false);
      setOperator(nextCard.operator);
      message.success(editingCard ? '主卡已更新' : '主卡已添加');
    }
  };
  const removeCard = (c: PhoneCard) => {
    Modal.confirm({
      title: `删除主卡 ${c.mainNumber || ''}`,
      content: `这张主卡下的 ${c.lines.length} 个号码也会一起删除，确定？`,
      okText: '删除',
      okButtonProps: { danger: true },
      onOk: async () => {
        if (await save(cards.filter((x) => x.id !== c.id))) message.success('已删除');
      },
    });
  };

  const openAddLine = (card: PhoneCard) => {
    setLineCardId(card.id);
    setEditingLine(null);
    lineForm.resetFields();
    lineForm.setFieldsValue(emptyLine());
    setLineModal(true);
  };
  const openEditLine = (card: PhoneCard, line: PhoneLine) => {
    setLineCardId(card.id);
    setEditingLine(line);
    lineForm.setFieldsValue({ ...line, lastUsedAt: line.lastUsedAt ? dayjs(line.lastUsedAt) : null });
    setLineModal(true);
  };
  const submitLine = async () => {
    const v = await lineForm.validateFields();
    const number = String(v.number || '').trim();
    const wechatId = String(v.wechatId || '').trim();
    const duplicate = cards.flatMap((c) => c.lines).find((l) =>
      l.id !== editingLine?.id &&
      ((number && String(l.number || '').trim() === number) ||
        (wechatId && String(l.wechatId || '').trim() === wechatId)),
    );
    if (duplicate) {
      message.error(`重复：${number && duplicate.number === number ? `手机号 ${number}` : `微信号 ${wechatId}`} 已经存在，不能再录入`);
      return;
    }
    const line: PhoneLine = { ...emptyLine(), ...v, id: editingLine?.id || uid(), number, lastUsedAt: v.lastUsedAt ? dayjs(v.lastUsedAt).format('YYYY-MM-DD') : '' };
    const next = cards.map((c) => {
      if (c.id !== lineCardId) return c;
      return {
        ...c,
        lines: editingLine ? c.lines.map((l) => (l.id === line.id ? line : l)) : [...c.lines, line],
      };
    });
    if (await save(next)) {
      setLineModal(false);
      message.success(editingLine ? '号码已更新' : '号码已添加');
    }
  };
  const removeLine = (card: PhoneCard, line: PhoneLine) => {
    Modal.confirm({
      title: '删除号码',
      content: `确定删除 ${line.number || '这个号码'}？`,
      okText: '删除',
      okButtonProps: { danger: true },
      onOk: async () => {
        const next = cards.map((c) => c.id === card.id ? { ...c, lines: c.lines.filter((l) => l.id !== line.id) } : c);
        if (await save(next)) message.success('已删除');
      },
    });
  };

  const spreadsheetRows = useMemo(() => {
    const rows: any[] = [];
    for (const card of visibleCards) {
      // 先放主卡这一行，再把副卡一行行排到主卡号码下面
      rows.push({ key: `${card.id}-main`, card, line: null, first: true });
      for (const line of card.lines) {
        rows.push({ key: line.id, card, line, first: false });
      }
    }
    return rows;
  }, [visibleCards]);

  const txt = (v: any) => (v === undefined || v === null || String(v).trim() === '' ? '-' : String(v));


  const setLineField = (card: PhoneCard, line: PhoneLine, key: string, value: string) => {
    setCards((prev) => prev.map((c) => c.id === card.id
      ? { ...c, lines: c.lines.map((l) => l.id === line.id ? { ...l, [key]: value } : l) }
      : c));
  };

  const commitLineField = async (card: PhoneCard, line: PhoneLine, key: string, value: string) => {
    const next = cards.map((c) => c.id === card.id
      ? { ...c, lines: c.lines.map((l) => l.id === line.id ? { ...l, [key]: value } : l) }
      : c);
    setCards(next);
    await save(next);
  };

  const setMainField = (card: PhoneCard, key: string, value: string) => {
    setCards((prev) => prev.map((c) => c.id === card.id ? { ...c, notes: { ...(c.notes || {}), [key]: value } } : c));
  };

  const commitMainField = async (card: PhoneCard, key: string, value: string) => {
    const next = cards.map((c) => c.id === card.id ? { ...c, notes: { ...(c.notes || {}), [key]: value } } : c);
    setCards(next);
    await save(next);
  };

  const setMainRealName = (card: PhoneCard, value: string) => {
    setCards((prev) => prev.map((c) => c.id === card.id ? { ...c, mainRealName: value } : c));
  };

  const commitMainRealName = async (card: PhoneCard, value: string) => {
    const next = cards.map((c) => c.id === card.id ? { ...c, mainRealName: value } : c);
    setCards(next);
    await save(next);
  };

  /** 第一列主卡/副卡后面跟的实名输入框：主卡记 mainRealName，副卡记 line.realName */
  const cardRealNameInput = (r: any) => {
    if (!r.line) {
      return (
        <Input
          size="small"
          value={r.card.mainRealName || ''}
          placeholder="主卡实名"
          onChange={(e) => setMainRealName(r.card, e.target.value)}
          onBlur={(e) => void commitMainRealName(r.card, e.target.value)}
          onPressEnter={(e) => { (e.target as HTMLInputElement).blur(); }}
        />
      );
    }
    return (
      <Input
        size="small"
        value={r.line.realName || ''}
        placeholder="副卡实名"
        onChange={(e) => setLineField(r.card, r.line, 'realName', e.target.value)}
        onBlur={(e) => void commitLineField(r.card, r.line, 'realName', e.target.value)}
        onPressEnter={(e) => { (e.target as HTMLInputElement).blur(); }}
      />
    );
  };

  /** 每个平台下面都是一个备注输入框，客服自己填；主卡行也照样能填 */
  const noteInput = (r: any, key: string, placeholder: string) => {
    if (!r.line) {
      return (
        <Input
          size="small"
          value={r.card.notes?.[key] || ''}
          placeholder={placeholder}
          onChange={(e) => setMainField(r.card, key, e.target.value)}
          onBlur={(e) => void commitMainField(r.card, key, e.target.value)}
          onPressEnter={(e) => { (e.target as HTMLInputElement).blur(); }}
        />
      );
    }
    return (
      <Input
        size="small"
        value={(r.line as any)[key] || ''}
        placeholder={placeholder}
        onChange={(e) => setLineField(r.card, r.line, key, e.target.value)}
        onBlur={(e) => void commitLineField(r.card, r.line, key, e.target.value)}
        onPressEnter={(e) => { (e.target as HTMLInputElement).blur(); }}
      />
    );
  };

  /** 一个平台 = 平台备注 + 实名备注 两个框，放在同一列表头「平台 | 实名」下 */
  const pairedColumn = (title: string, key: string, realKey: string) => ({
    title: `${title} | 实名`,
    key: `${key}Pair`,
    width: 160,
    render: (_: unknown, r: any) => (
      <div style={{ display: 'flex', gap: 6 }}>
        <div style={{ flex: 1 }}>{noteInput(r, key, `${title}备注`)}</div>
        <div style={{ flex: 1 }}>{noteInput(r, realKey, '实名备注')}</div>
      </div>
    ),
  });

  const columns: any[] = [
    {
      title: '主卡 / 副卡 | 实名',
      key: 'mainCard',
      width: 210,
      fixed: 'left' as const,
      render: (_: unknown, r: any) => {
        if (!r.line) {
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{txt(r.card.mainNumber)}</div>
              <div style={{ width: 70, flex: '0 0 70px' }}>{cardRealNameInput(r)}</div>
            </div>
          );
        }
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 18, color: '#5c6476' }}>
            <div style={{ whiteSpace: 'nowrap' }}>
              <span style={{ color: '#b0b7c3', marginRight: 6 }}>└</span>
              {txt(r.line.number)}
            </div>
            <div style={{ width: 70, flex: '0 0 70px' }}>{cardRealNameInput(r)}</div>
          </div>
        );
      },
    },
    pairedColumn('微信名字', 'wechatName', 'wechatRealName'),
    pairedColumn('抖音', 'douyin', 'douyinRealName'),
    pairedColumn('小红书', 'xiaohongshu', 'xhsRealName'),
    pairedColumn('比心', 'bixin', 'bixinRealName'),
    pairedColumn('小鹿', 'xiaolu', 'xiaoluRealName'),
    pairedColumn('猎游', 'lieyou', 'lieyouRealName'),
    pairedColumn('蝴蝶', 'kedou', 'kedouRealName'),
    pairedColumn('蝌蚪', 'tadpole', 'tadpoleRealName'),
    pairedColumn('带带', 'daidai', 'daidaiRealName'),
    pairedColumn('支付宝', 'alipay', 'alipayRealName'),
    pairedColumn('微信号', 'wechatId', 'wechatIdRealName'),
    { title: '使用者', key: 'user', width: 150, render: (_: unknown, r: any) => noteInput(r, 'user', '使用者备注') },
    {
      title: '操作',
      key: 'actions',
      width: 190,
      fixed: 'right' as const,
      render: (_: unknown, r: any) => (
        <Space size={0}>
          {r.first && (
            <Button size="small" type="link" icon={<PlusOutlined />} onClick={() => openAddLine(r.card)}>
              副卡
            </Button>
          )}
          {r.line ? (
            <>
              <Button size="small" type="link" onClick={() => openEditLine(r.card, r.line)}>编辑</Button>
              <Button size="small" type="link" danger onClick={() => removeLine(r.card, r.line)}>删除</Button>
            </>
          ) : null}
          {r.first && (
            <>
              <Button size="small" type="link" onClick={() => openEditCard(r.card)}>改主卡</Button>
              <Button size="small" type="link" danger onClick={() => removeCard(r.card)}>删主卡</Button>
            </>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
        <Text type="secondary">按运营商分栏；主卡下面直接添加号码，平台账号、实名、使用者按表填写。</Text>
        <Space>
          <Input
            allowClear
            prefix={<SearchOutlined />}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜手机号 / 微信号 / 使用者 / 平台账号"
            style={{ width: 280 }}
          />
          <Button type="primary" icon={<PlusOutlined />} onClick={openAddCard}>添加{operator}主卡</Button>
        </Space>
      </div>
      <Card size="small" title="每人每运营商号码统计" style={{ marginBottom: 10 }}>
        <Table
          rowKey="user"
          size="small"
          pagination={false}
          dataSource={stats}
          locale={{ emptyText: '还没有号码' }}
          columns={[
            { title: '使用者', dataIndex: 'user', key: 'user' },
            { title: '移动', dataIndex: '移动', key: '移动' },
            { title: '联通', dataIndex: '联通', key: '联通' },
            { title: '电信', dataIndex: '电信', key: '电信' },
            { title: '合计', dataIndex: 'total', key: 'total' },
          ]}
        />
      </Card>
      <Tabs
        activeKey={operator}
        onChange={(k) => setOperator(k as Operator)}
        items={OPERATORS.map((op) => ({
          key: op,
          label: `${op} (${cards.filter((c) => c.operator === op).length} 主卡)`,
        }))}
      />
      {loading ? <Text type="secondary">加载中...</Text> : visibleCards.length === 0 ? (
        <Card size="small"><Text type="secondary">还没有{operator}主卡，点右上角添加。</Text></Card>
      ) : (
        <Table
          bordered
          rowKey="key"
          size="small"
          columns={columns}
          dataSource={spreadsheetRows}
          rowClassName={(r: any) => (r.first ? 'phone-main-row' : '')}
          pagination={false}
          scroll={{ x: 2340 }}
          locale={{ emptyText: '还没有号码' }}
        />
      )}

      <Modal
        title={editingCard ? '编辑主卡' : '添加主卡'}
        open={cardModal}
        onCancel={() => setCardModal(false)}
        onOk={submitCard}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        destroyOnClose
      >
        <Form form={cardForm} layout="vertical">
          <Form.Item name="operator" label="运营商" rules={[{ required: true }]}>
            <Input disabled />
          </Form.Item>
          <Form.Item name="mainNumber" label="主卡手机号" rules={[{ required: true, message: '请填写主卡手机号' }]}>
            <Input placeholder="例如 17863353285" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={editingLine ? '编辑号码' : '添加号码'}
        open={lineModal}
        onCancel={() => setLineModal(false)}
        onOk={submitLine}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        width={760}
        destroyOnClose
      >
        <Form form={lineForm} layout="vertical">
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            <Form.Item name="number" label="手机号" rules={[{ required: true, message: '请填写手机号' }]}><Input /></Form.Item>
            <Form.Item name="wechatName" label="微信名字"><Input /></Form.Item>
            <Form.Item name="realName" label="实名"><Input /></Form.Item>
            <Form.Item name="douyin" label="抖音"><Input /></Form.Item>
            <Form.Item name="douyinRealName" label="抖音实名"><Input /></Form.Item>
            <Form.Item name="xiaohongshu" label="小红书"><Input /></Form.Item>
            <Form.Item name="xhsRealName" label="小红书实名"><Input /></Form.Item>
            <Form.Item name="bixin" label="比心"><Input /></Form.Item>
            <Form.Item name="xiaolu" label="小鹿"><Input /></Form.Item>
            <Form.Item name="lieyou" label="猎游"><Input /></Form.Item>
            <Form.Item name="kedou" label="蝌蚪"><Input /></Form.Item>
            <Form.Item name="daidai" label="带带"><Input /></Form.Item>
            <Form.Item name="alipay" label="支付宝"><Input /></Form.Item>
            <Form.Item name="wechatId" label="微信号"><Input /></Form.Item>
            <Form.Item name="wechatRealName" label="微信实名"><Input /></Form.Item>
            <Form.Item name="platformStatus" label="平台状态">
              <Select allowClear options={['已注册', '已注销', '可注销'].map((v) => ({ value: v, label: v }))} />
            </Form.Item>
            <Form.Item name="lastUsedAt" label="最后使用时间"><DatePicker style={{ width: '100%' }} /></Form.Item>
            <Form.Item name="boundCompanion" label="绑定陪玩"><Input /></Form.Item>
            <Form.Item name="forSale" label="是否可售">
              <Select allowClear options={[{ value: '是', label: '是' }, { value: '否', label: '否' }]} />
            </Form.Item>
            <Form.Item name="user" label="使用者"><Input /></Form.Item>
          </div>
          <Form.Item name="platformNote" label="平台备注（比心 / 小鹿 / 猎游 / 蝴蝶 / 带带 / 支付宝 / 微信号）">
            <Input.TextArea rows={2} placeholder="自己填：例如 比心 xiaolu123、小鹿 xiaolu456、支付宝 138xxxx" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default PhoneNumberManager;
