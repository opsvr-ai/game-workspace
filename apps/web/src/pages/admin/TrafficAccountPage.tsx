import AutoFilterTable from '../../components/AutoFilterTable';
import PhoneNumberManager from '../../components/PhoneNumberManager';
// craftsman-ignore: TS001,TS002
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button, Space, Table, Typography, Tag, Modal, Form, Input, Select, Popconfirm, Row, Col, DatePicker, Tabs, Drawer, InputNumber, Statistic, Divider, List, Empty, Progress, Alert, Card, Upload, AutoComplete,
} from 'antd';
import { message } from '../../utils/feedback';
import { extractErrorMessage } from '../../utils/error-handler';
import {
  PlusOutlined, ReloadOutlined, DeleteOutlined, FolderOpenOutlined, SettingOutlined, FileTextOutlined, ThunderboltOutlined,
  LeftOutlined, RightOutlined, CameraOutlined, CopyOutlined, UploadOutlined,
} from '@ant-design/icons';
import { trafficAccountApi, TrafficAccountItem, TrafficNoteItem } from '../../api/trafficAccount';
import { employeesApi } from '../../api/employees';
import { configApi } from '../../api/config';
import { contentCheckApi } from '../../api/contentCheck';
import CollectorPluginHint from '../../components/CollectorPluginHint';
import PasteImageBox from '../../components/PasteImageBox';
import { getImagesFromClipboard, getImageFileFromClipboard } from '../../utils/clipboardImage';
import { setBusy, clearBusy } from '../../utils/busyGuard';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { TABLE_STYLE } from '../../constants/datasetColumns';
import { TRAFFIC_STYLE_PRESETS, ALL_TRAFFIC_STYLES, inferTrafficRole, normalizeTrafficStyle } from '../../constants/trafficStyles';
import { evaluateNote } from '../../utils/noteBenchmark';
import { NOTE_TEMPLATES } from '../../utils/noteTemplates';
import dayjs from 'dayjs';
import { BRAND, TEXT, BG, SEMANTIC } from '../../styles/tokens';
import PageHeader from '../../components/PageHeader';
import http from '../../api/client';

const { Text, Title } = Typography;
const TYPE_COLORS: Record<string, string> = {
  抖音: 'blue', 小红书: 'volcano', 视频号: 'green', 快手: 'orange', 咸鱼: 'gold', B站: 'purple',
};
const TRAFFIC_LEVELS = ['优', '中', '差'];
const YES_NO = ['是', '否'];
const PLATFORMS = ['抖音', '小红书', '视频号', '快手', '咸鱼', 'B站'];
const ACCOUNT_ROLES = ['情绪娱乐号', '技术上分号', '避坑干货号'];
const STYLE_PRESETS = ALL_TRAFFIC_STYLES;
/** 城市候选：省/直辖市 + 常见地级市；输入「山」能带出山东、山西。 */
const CITY_OPTIONS = [
  '北京', '上海', '天津', '重庆',
  '山东', '山西', '广东', '广西', '河北', '河南', '湖北', '湖南', '江苏', '浙江', '安徽', '福建', '江西',
  '四川', '贵州', '云南', '陕西', '甘肃', '青海', '辽宁', '吉林', '黑龙江', '内蒙古', '新疆', '西藏', '宁夏', '海南',
  '广州', '深圳', '杭州', '成都', '武汉', '南京', '苏州', '西安', '长沙', '郑州', '青岛', '厦门', '福州', '济南',
  '合肥', '昆明', '南宁', '南昌', '沈阳', '大连', '哈尔滨', '长春', '石家庄', '太原', '贵阳', '海口', '兰州',
  '乌鲁木齐', '呼和浩特', '银川', '西宁', '拉萨', '三亚', '东莞', '佛山', '宁波', '无锡', '常州', '温州', '嘉兴',
  '金华', '泉州', '烟台', '潍坊', '临沂', '洛阳', '襄阳', '宜昌', '株洲', '惠州', '中山', '珠海', '汕头', '桂林',
  '柳州', '遵义', '绵阳', '德阳', '宜宾', '赣州', '九江', '芜湖', '唐山', '保定', '廊坊', '邯郸', '徐州', '扬州',
  '南通', '盐城', '泰州', '镇江', '湖州', '绍兴', '台州', '丽水', '衢州', '舟山', '莆田', '漳州', '龙岩', '三明',
  '济宁', '泰安', '德州', '聊城', '滨州', '菏泽', '枣庄', '日照', '威海', '淄博', '开封', '新乡', '许昌', '南阳',
  '周口', '商丘', '驻马店', '信阳', '平顶山', '焦作', '安阳', '濮阳', '漯河', '三门峡', '鹤壁', '黄石', '十堰',
  '荆州', '荆门', '孝感', '黄冈', '咸宁', '随州', '恩施', '岳阳', '常德', '衡阳', '郴州', '永州', '邵阳', '怀化',
  '娄底', '张家界', '益阳', '湘潭', '大庆', '齐齐哈尔', '牡丹江', '佳木斯', '鞍山', '抚顺', '本溪', '丹东',
  '锦州', '营口', '阜新', '辽阳', '盘锦', '铁岭', '朝阳', '葫芦岛', '吉林市', '四平', '通化', '白山', '松原',
  '白城', '延边', '包头', '鄂尔多斯', '赤峰', '通辽', '呼伦贝尔', '巴彦淖尔', '乌兰察布', '江门', '肇庆', '茂名',
  '湛江', '梅州', '汕尾', '河源', '阳江', '清远', '潮州', '揭阳', '云浮', '北海', '防城港', '钦州', '贵港',
  '玉林', '百色', '贺州', '河池', '来宾', '崇左', '泸州', '南充', '内江', '乐山', '自贡', '攀枝花', '广元',
  '遂宁', '眉山', '广安', '达州', '雅安', '巴中', '资阳', '六盘水', '安顺', '毕节', '铜仁', '黔西南', '黔东南',
  '黔南', '曲靖', '玉溪', '保山', '昭通', '丽江', '普洱', '临沧', '楚雄', '红河', '文山', '西双版纳', '大理',
  '德宏', '怒江', '迪庆', '咸阳', '宝鸡', '渭南', '延安', '汉中', '榆林', '安康', '商洛', '铜川', '天水',
  '嘉峪关', '武威', '张掖', '平凉', '酒泉', '庆阳', '定西', '陇南', '临夏', '甘南', '西宁', '海东', '海北',
  '海南州', '黄南', '果洛', '玉树', '海西', '银川', '石嘴山', '吴忠', '固原', '中卫', '克拉玛依', '吐鲁番',
  '哈密', '昌吉', '博尔塔拉', '巴音郭楞', '阿克苏', '克孜勒苏', '喀什', '和田', '伊犁', '塔城', '阿勒泰',
  '台北', '高雄', '台中', '香港', '澳门',
];
const TRACKING_EXTRA_KEYS = ['ipAddress', 'ipCity', 'parentAccountId', 'keywords', 'riskDate', 'riskEffective', 'riskScreenshotUrl', 'riskNotes', 'enabledAt', 'disabledAt', 'seqNo', 'networkType', 'simNumber', 'simOperator'];

interface ColumnDef { key: string; label: string; custom: boolean }

function SearchListInput({ value = [], onChange, nameKey, count = 2 }: { value?: any[]; onChange?: (v: any[]) => void; nameKey: 'word' | 'city' | 'interest'; count?: number }) {
  const rows = Array.from({ length: count }, (_, i) => i);
  const item = (i: number) => value?.[i] || { [nameKey]: '', ratio: null };
  const setItem = (i: number, patch: any) => {
    const next = [...(value || [])];
    next[i] = { ...(value?.[i] || { [nameKey]: '', ratio: null }), ...patch };
    onChange?.(next);
  };
  return (
    <div>
      {rows.map((i) => (
        <Space key={i} style={{ display: 'flex', marginBottom: 8 }}>
          <Input
            value={item(i)[nameKey] as string}
            placeholder={nameKey === 'word' ? `关键词 ${i + 1}` : nameKey === 'city' ? `城市 ${i + 1}` : `兴趣 ${i + 1}`}
            onChange={(e) => setItem(i, { [nameKey]: e.target.value })}
          />
          <InputNumber
            value={item(i).ratio ?? undefined}
            placeholder="占比%"
            min={0}
            max={100}
            step={0.1}
            style={{ width: 92 }}
            onChange={(v) => setItem(i, { ratio: v })}
          />
        </Space>
      ))}
    </div>
  );
}

function formatSearchList(items: any, key: 'word' | 'city' | 'interest'): string {
  if (!Array.isArray(items) || !items.length) return '-';
  return items.map((it: any) => {
    const name = it?.[key] ?? '';
    const ratio = it?.ratio != null ? `${it.ratio}%` : '';
    return ratio ? `${name}(${ratio})` : name;
  }).join('、');
}

function hasRecentRisk(it: TrafficAccountItem): boolean {
  const since = dayjs().subtract(30, 'day').startOf('day');
  const notes = Array.isArray(it.extra?.riskNotes) ? it.extra.riskNotes : [];
  for (const n of notes) {
    if (n?.date && dayjs(n.date).isAfter(since)) return true;
  }
  if (it.banDate && dayjs(it.banDate).isAfter(since)) return true;
  // 有风险/封号标记但没有日期：无法证明“近 30 天无违规”，先不放进安全名单。
  if ((it.riskPopped === '是' || it.banned === '是') && !notes.length && !it.banDate) return true;
  return false;
}

function isStoppedOver30(it: TrafficAccountItem): boolean {
  if (it.status !== 'INACTIVE') return false;
  const disabledAt = (it.extra as any)?.disabledAt;
  if (!disabledAt) return false;
  return dayjs().diff(dayjs(disabledAt), 'day') >= 30;
}

const TrafficAccountPage: React.FC = () => {
  const [items, setItems] = useState<TrafficAccountItem[]>([]);
  const [columns, setColumns] = useState<ColumnDef[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<TrafficAccountItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [colModalOpen, setColModalOpen] = useState(false);
  const [newColLabel, setNewColLabel] = useState('');
  const [activeType, setActiveType] = useState('全部');
  const [activeStatus, setActiveStatus] = useState<'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [filterKeyword, setFilterKeyword] = useState('');
  const [specialFilter, setSpecialFilter] = useState<'all' | 'stopped30' | 'clean30' | 'either'>('all');
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const [tableWrapWidth, setTableWrapWidth] = useState(0);
  const [guideOpen, setGuideOpen] = useState(false);
  const [playGuide, setPlayGuide] = useState('');
  const [guideEditing, setGuideEditing] = useState(false);
  const [guideDraft, setGuideDraft] = useState('');
  const [guideSaving, setGuideSaving] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [banAnalysisOpen, setBanAnalysisOpen] = useState(false);
  const [form] = Form.useForm();
  const watchedRole = Form.useWatch('accountRole', form);
  const watchedNetworkType = Form.useWatch('networkType', form);
  const watchedSimNumber = Form.useWatch('simNumber', form);
  const [simPhoneOptions, setSimPhoneOptions] = useState<Array<{ value: string; label: string; operator: string }>>([]);
  const stylePresets = TRAFFIC_STYLE_PRESETS[watchedRole] || STYLE_PRESETS;
  const authUser = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const canEditGuide = authUser?.role === 'OWNER' || authUser?.role === 'ADMIN' || authUser?.role === 'CS';
  // 归属调整：「归属客服」那一列改给谁。只有店长 / 老板能改，别人看不到这个下拉。
  const canReassignOwner = authUser?.role === 'OWNER' || authUser?.role === 'ADMIN';
  // 手机号管理只给店长看，老板 / 客服 / 陪玩都不显示。
  const canSeePhoneManager = authUser?.role === 'ADMIN';
  const [ownerCandidates, setOwnerCandidates] = useState<Array<{ id: string; label: string; resigned: boolean }>>([]);
  // 笔记记录
  const [noteDrawerOpen, setNoteDrawerOpen] = useState(false);
  const [noteDrawerTab, setNoteDrawerTab] = useState<'notes' | 'plan'>('notes');
  const [noteAccount, setNoteAccount] = useState<TrafficAccountItem | null>(null);
  const [notes, setNotes] = useState<TrafficNoteItem[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<TrafficNoteItem | null>(null);
  const [noteSubmitting, setNoteSubmitting] = useState(false);
  const [analysis, setAnalysis] = useState<any>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [noteForm] = Form.useForm();
  const noteFileInputRef = useRef<HTMLInputElement>(null);
  const [noteBenchmarks, setNoteBenchmarks] = useState<any>(null);
  const [riskReasonOptions, setRiskReasonOptions] = useState<string[]>([]);
  const [riskGallery, setRiskGallery] = useState<{ urls: string[]; index: number } | null>(null);
  const [riskGalleryZoom, setRiskGalleryZoom] = useState(1);
  useEffect(() => {
    setRiskGalleryZoom(1);
  }, [riskGallery?.index]);
  const [liveNoteValues, setLiveNoteValues] = useState<any>({});
  // 账号计划表：对标笔记 + 内容排版生成器
  const [planOpen, setPlanOpen] = useState(false);
  const [planAccountIds, setPlanAccountIds] = useState<string[]>([]);
  const [planKeywordsMap, setPlanKeywordsMap] = useState<Record<string, string>>({});
  const [planBenchmarkJson, setPlanBenchmarkJson] = useState('');
  const [planBenchmarkNotes, setPlanBenchmarkNotes] = useState<any[]>([]);
  const [planBenchmarkSummary, setPlanBenchmarkSummary] = useState('');
  const [planBenchmarkAnalysis, setPlanBenchmarkAnalysis] = useState<any>(null);
  const [planResult, setPlanResult] = useState<any>(null);
  const [planGenerating, setPlanGenerating] = useState(false);
  const [planAnalyzing, setPlanAnalyzing] = useState(false);

  const fetchConfig = useCallback(async () => {
    try {
      const { data } = await configApi.get(['traffic.account_columns', 'traffic.note_benchmarks', 'traffic.play_guide', 'traffic.risk_reasons']);
      const c = data?.data?.['traffic.account_columns'];
      setColumns(Array.isArray(c) && c.length ? c : []);
      setNoteBenchmarks(data?.data?.['traffic.note_benchmarks'] ?? null);
      setPlayGuide(data?.data?.['traffic.play_guide'] ?? '');
      const reasons = data?.data?.['traffic.risk_reasons'];
      setRiskReasonOptions(Array.isArray(reasons) ? reasons.filter((x: any) => typeof x === 'string' && x.trim()) : []);
    } catch {}
  }, []);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await trafficAccountApi.list();
      setItems(data.data ?? []);
    } catch {
      message.error('加载引流账号失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchConfig();
    fetchItems();
  }, [fetchConfig, fetchItems]);

  // 编辑账号时登记「正在写」：网页自动换版 / 客户端主进程刷新都会先让路，
  // 避免刚填完风险、截图、城市就被整页刷掉。
  useEffect(() => {
    if (!modalOpen) return;
    setBusy('traffic-account-edit', true);
    return () => clearBusy('traffic-account-edit');
  }, [modalOpen]);

  /**
   * 可选的归属人：该工作室的客服（含已离职的 —— 离职的只展示、不可选，
   * 这样店长一眼能看出「原来这个号是谁在管」）。
   * 打开弹窗时拉一次：新入职 / 刚离职的人立刻就能反映出来。
   * 老板传上账号所属工作室，避免下拉里出现全平台所有店的客服。
   */
  const loadOwnerCandidates = useCallback(
    async (studioId?: string) => {
      if (!canReassignOwner) return;
      try {
        const { data } = await employeesApi.list({ ...(studioId ? { studioId } : {}), role: 'CS' });
        const list: any[] = data?.data || [];
        setOwnerCandidates(
          list.map((u) => ({
            id: u.id,
            label: `${u.displayName || u.username}${u.resignedAt ? '（已离职）' : ''}`,
            resigned: !!u.resignedAt,
          })),
        );
      } catch {
        setOwnerCandidates([]);
      }
    },
    [canReassignOwner],
  );

  const ownerOptions = React.useMemo(() => {
    const opts = ownerCandidates
      .filter((c) => !c.resigned || c.id === editing?.userId)
      .map((c) => ({ value: c.id, label: c.label, disabled: false }));
    // 当前归属人不在名单里（例如归在老板账号下）时补一条，免得下拉显示成一串 id。
    if (editing?.userId && !opts.some((o) => o.value === editing.userId)) {
      opts.unshift({
        value: editing.userId,
        label: `${editing.user?.displayName || editing.user?.username || '当前归属'}（当前）`,
        disabled: false,
      });
    }
    return opts;
  }, [ownerCandidates, editing]);

  // 店长 / 老板进页面就把本店客服名单拉好，表格里可以直接改「归属客服」。
  useEffect(() => {
    if (canReassignOwner) loadOwnerCandidates();
  }, [canReassignOwner, loadOwnerCandidates]);

  useEffect(() => {
    const el = tableWrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width || 0;
      setTableWrapWidth(w);
    });
    ro.observe(el);
    setTableWrapWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const ownerOptionsFor = (r: TrafficAccountItem) => {
    const opts = ownerCandidates
      .filter((c) => !c.resigned || c.id === r.userId)
      .map((c) => ({ value: c.id, label: c.label, disabled: false }));
    if (r.userId && !opts.some((o) => o.value === r.userId)) {
      opts.unshift({
        value: r.userId,
        label: `${r.user?.displayName || r.user?.username || '当前归属'}（当前）`,
        disabled: false,
      });
    }
    return opts;
  };

  const reassignOwner = async (r: TrafficAccountItem, userId: string) => {
    if (!userId || userId === r.userId) return;
    try {
      await trafficAccountApi.update(r.id, { userId });
      message.success('归属客服已调整');
      fetchItems();
    } catch (e: any) {
      message.error(e?.response?.data?.message || '调整归属失败');
    }
  };

  const loadSimPhoneOptions = async () => {
    try {
      const { data } = await configApi.get(['traffic.phone_numbers']);
      const rows = Array.isArray(data?.data?.['traffic.phone_numbers']) ? data.data['traffic.phone_numbers'] : [];
      const options: Array<{ value: string; label: string; operator: string }> = [];
      for (const row of rows) {
        for (const line of (Array.isArray(row?.lines) ? row.lines : [])) {
          const number = String(line?.number || '').trim();
          if (!number) continue;
          const operator = String(line?.operator || row?.operator || '').trim();
          options.push({ value: number, label: `${operator || '手机卡'} ${number}`, operator });
        }
      }
      setSimPhoneOptions(options);
    } catch {
      setSimPhoneOptions([]);
    }
  };

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    void loadSimPhoneOptions();
    // Form.List 的 initialValue 在 resetFields 后不会可靠地重新生成；
    // 必须显式写一条空风险记录，否则新建账号会带上上一个账号的备注标签。
    form.setFieldsValue({
      networkType: '代理机房IP',
      riskNotes: [{ date: null, penaltyType: '永久', penaltyEndDate: null, note: [], screenshotUrl: '', screenshotUrls: [], adviceNote: '' }],
    });
    loadOwnerCandidates();
    setModalOpen(true);
  };

  const openEdit = (record: TrafficAccountItem) => {
    setEditing(record);
    loadOwnerCandidates(record.studioId);
    // 先清空表单，再填当前记录，避免上一个账号的 WiFi 备注等字段残留到下一个账号。
    form.resetFields();
    const extraValues: Record<string, any> = { ...(record.extra || {}) };
    if (extraValues.purchaseDate) extraValues.purchaseDate = dayjs(extraValues.purchaseDate);
    if (extraValues.enabledAt) extraValues.enabledAt = dayjs(extraValues.enabledAt);
    if (extraValues.disabledAt) extraValues.disabledAt = dayjs(extraValues.disabledAt);
    if (!extraValues.ipCity && record.wifiRegion) extraValues.ipCity = record.wifiRegion;
    // 老的自由风格（例如「在校女大」）不在官方清单里：编辑时直接归到「未细分」，别继续显示不存在的小类。
    if (record.accountStyle) extraValues.accountStyle = normalizeTrafficStyle(record.accountStyle);
    // 老数据只有细分风格、大类空着：打开编辑时按风格补一个建议大类，保存时才落库。
    if (!record.accountRole && record.accountStyle) {
      const inferred = inferTrafficRole(record.accountRole, record.accountStyle);
      if (inferred !== '未分类') extraValues.accountRole = inferred;
    }
    if (extraValues.riskDate) extraValues.riskDate = dayjs(extraValues.riskDate);
    const oldRiskNotes = Array.isArray(extraValues.riskNotes) ? extraValues.riskNotes : [];
    if (!oldRiskNotes.length && (extraValues.riskDate || record.riskNote)) {
      oldRiskNotes.push({
        date: extraValues.riskDate || null,
        permanent: extraValues.riskEffective === '永久',
        note: record.riskNote || '',
        screenshotUrl: extraValues.riskScreenshotUrl || '',
      });
    }
    extraValues.riskNotes = oldRiskNotes.map((n: any) => ({
      ...n,
      date: n?.date ? dayjs(n.date) : null,
      note: Array.isArray(n?.note)
        ? n.note
        : String(n?.note || '').split(/[、,，]/).map((s) => s.trim()).filter(Boolean),
      penaltyType: n?.permanent === false ? '一次性' : '永久',
      penaltyEndDate: n?.penaltyEndDate ? dayjs(n.penaltyEndDate) : null,
      screenshotUrls: Array.isArray(n?.screenshotUrls)
        ? n.screenshotUrls
        : n?.screenshotUrl ? [n.screenshotUrl] : [],
    }));
    // 当前账号没有风险记录时也必须显式覆盖成一条空记录，
    // 不能依赖 Form.List 的 initialValue，否则会残留上一个账号的标签。
    if (!extraValues.riskNotes.length) {
      extraValues.riskNotes = [{ date: null, penaltyType: '永久', penaltyEndDate: null, note: [], screenshotUrl: '', screenshotUrls: [], adviceNote: '' }];
    }
    if (!extraValues.networkType) {
      extraValues.networkType = extraValues.simNumber ? '手机卡' : '代理机房IP';
    }
    void loadSimPhoneOptions();
    form.setFieldsValue({
      ...record,
      registerDate: record.registerDate ? dayjs(record.registerDate) : null,
      banDate: record.banDate ? dayjs(record.banDate) : null,
      ...extraValues,
    });
    setModalOpen(true);
  };

  const uploadRiskScreenshot = async (file: File, rowIndex?: number) => {
    try {
      const fd = new FormData();
      fd.append('file', file);
      const { data }: any = await http.post('/upload/screenshot', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      const url = data?.data?.url;
      if (!url) throw new Error('上传失败');
      if (typeof rowIndex === 'number') {
        const old = form.getFieldValue(['riskNotes', rowIndex, 'screenshotUrls']);
        const urls = Array.isArray(old) ? old : [];
        const next = [...urls, url];
        form.setFieldValue(['riskNotes', rowIndex, 'screenshotUrls'], next);
        form.setFieldValue(['riskNotes', rowIndex, 'screenshotUrl'], next[0] || '');
      } else form.setFieldValue('riskScreenshotUrl', url);
      message.success('风险截图已上传');
    } catch (err: any) {
      message.error(extractErrorMessage(err, '截图上传失败'));
    }
  };

  const openReplace = async (record: TrafficAccountItem) => {
    setSubmitting(true);
    try {
      await trafficAccountApi.create({
        type: record.type,
        code: record.code || '',
        // 换号 = 同一个矩阵手机编号，换一张全新的号：只保留平台和编号，
        // 类型 / 人设 / 地推 / 昵称 / 备注 / 风险记录全部清空，避免旧号内容带到新号。
        nickname: '新号待填',
        accountRole: '',
        promotionContact: '',
        extra: {
          parentAccountId: record.id,
        },
      });
      await trafficAccountApi.update(record.id, { status: 'INACTIVE' });
      message.success('已换号：旧账号已保留，新账号已创建');
      fetchItems();
    } catch (e: any) {
      message.error(e?.response?.data?.message || '换号失败');
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async () => {
    const values = await form.validateFields();
    const nextValues = values;
    const extra: Record<string, any> = {};
    const base: any = {};
    for (const [k, v] of Object.entries(nextValues)) {
      const col = columns.find((c) => c.key === k);
      if (k === 'riskNotes') {
        extra[k] = (Array.isArray(v) ? v : [])
          .map((n: any) => ({
            date: n?.date ? dayjs(n.date).format('YYYY-MM-DD') : null,
            note: Array.isArray(n?.note) ? n.note.join('、') : String(n?.note || '').trim(),
            permanent: n?.penaltyType !== '一次性',
            penaltyEndDate: n?.penaltyType === '一次性' && n?.penaltyEndDate
              ? dayjs(n.penaltyEndDate).format('YYYY-MM-DD')
              : null,
            screenshotUrls: Array.isArray(n?.screenshotUrls) ? n.screenshotUrls.filter(Boolean) : [],
            screenshotUrl: Array.isArray(n?.screenshotUrls) ? (n.screenshotUrls.find(Boolean) || '') : String(n?.screenshotUrl || '').trim(),
            adviceNote: String(n?.adviceNote || '').trim(),
          }))
          .filter((n: any) => n.date || n.permanent || n.note || n.screenshotUrl || n.penaltyEndDate);
      } else if (col?.custom || TRACKING_EXTRA_KEYS.includes(k)) {
        extra[k] = ['purchaseDate', 'riskDate', 'enabledAt', 'disabledAt'].includes(k) && v
          ? dayjs(v as any).format('YYYY-MM-DD')
          : v;
      }
      else if (k === 'registerDate' || k === 'banDate') base[k] = v ? dayjs(v as any).format('YYYY-MM-DD') : null;
      else base[k] = v;
    }
    // 表格「风险」列仍显示最新一条原因，兼容旧数据/旧视图。
    const noteRows = (extra.riskNotes || []) as any[];
    if (noteRows.length) base.riskNote = noteRows[noteRows.length - 1].note || base.riskNote;
    if (values.networkType === '手机卡' && values.simNumber) {
      extra.simNumber = String(values.simNumber).trim();
      extra.simOperator = simPhoneOptions.find((o) => o.value === extra.simNumber)?.operator || '';
    } else {
      delete extra.simNumber;
      delete extra.simOperator;
    }
    const payload = { ...base, extra };
    setSubmitting(true);
    try {
      if (editing) {
        await trafficAccountApi.update(editing.id, payload);
        message.success('已更新');
      } else {
        await trafficAccountApi.create(payload);
        message.success('已添加');
      }
      setModalOpen(false);
      fetchItems();
    } catch (e: any) {
      message.error(e?.response?.data?.message || '保存失败');
    } finally {
      setSubmitting(false);
    }
  };

  const addColumn = async () => {
    const label = newColLabel.trim();
    if (!label) return;
    if (columns.some((c) => c.label === label)) { message.warning('该列已存在'); return; }
    const key = `c_${Date.now().toString(36)}`;
    const updated = [...columns, { key, label, custom: true }];
    setColumns(updated);
    await configApi.update({ 'traffic.account_columns': updated });
    setNewColLabel('');
    message.success('列已添加');
  };

  const removeColumn = async (key: string) => {
    const updated = columns.filter((c) => c.key !== key);
    setColumns(updated);
    await configApi.update({ 'traffic.account_columns': updated });
  };

  const moveColumn = async (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= columns.length) return;
    const updated = [...columns];
    [updated[index], updated[target]] = [updated[target], updated[index]];
    setColumns(updated);
    await configApi.update({ 'traffic.account_columns': updated });
  };

  const openFolder = (path?: string | null) => {
    if (!path) { message.warning('请先填写图片文件夹路径'); return; }
    const api = (window as any).electronAPI;
    if (api?.openFolder) api.openFolder(path).catch(() => message.info(`文件夹路径：${path}`));
    else { navigator.clipboard?.writeText(path); message.info(`已复制文件夹路径：${path}`); }
  };

  // ── 笔记记录 ──
  const openNotes = (record: TrafficAccountItem) => {
    setNoteAccount(record);
    setNoteDrawerOpen(true);
    setAnalysis(null);
    loadNotes(record.id);
  };

  const planableAccounts = React.useMemo(
    () => items
      .filter((it) => it.status !== 'INACTIVE' && it.type === '小红书')
      .sort((a, b) => (a.code?.trim() || a.nickname).localeCompare(b.code?.trim() || b.nickname, 'zh-CN', { numeric: true })),
    [items],
  );

  const openPlanGenerator = (record?: TrafficAccountItem | null) => {
    const initialIds = record?.id
      ? [record.id]
      : planableAccounts.slice(0, 3).map((a) => a.id);
    setPlanAccountIds(initialIds);
    const nextMap: Record<string, string> = {};
    initialIds.forEach((id) => {
      const acc = items.find((it) => it.id === id);
      nextMap[id] = acc?.extra?.keywords || acc?.nickname || '';
    });
    setPlanKeywordsMap(nextMap);
    setPlanBenchmarkJson('');
    setPlanBenchmarkNotes([]);
    setPlanBenchmarkSummary('');
    setPlanBenchmarkAnalysis(null);
    setPlanResult(null);
    setNoteDrawerTab('plan');
    setPlanOpen(true);
  };

  const selectedPlanAccounts = React.useMemo(
    () => planAccountIds.map((id) => items.find((it) => it.id === id)).filter(Boolean) as TrafficAccountItem[],
    [items, planAccountIds],
  );

  const buildPlanKeywords = () =>
    selectedPlanAccounts.map((acc) => (planKeywordsMap[acc.id] || acc.extra?.keywords || acc.nickname || '三角洲散陪').trim());

  const analyzePlanBenchmark = async () => {
    const text = planBenchmarkJson.trim();
    if (!text) {
      message.warning('请先粘贴从浏览器扩展复制出来的对标笔记 JSON');
      return;
    }
    let notes: any[];
    try {
      notes = JSON.parse(text);
    } catch {
      message.error('JSON 格式不对，请从扩展里点“复制 JSON”后原样粘贴');
      return;
    }
    if (!Array.isArray(notes) || notes.length < 3) {
      message.warning('至少需要 3 条笔记');
      return;
    }
    setPlanAnalyzing(true);
    try {
      const { data } = await contentCheckApi.benchmarkAnalyze({ notes });
      setPlanBenchmarkNotes(notes);
      setPlanBenchmarkSummary(data.data?.benchmarkSummary || '');
      setPlanBenchmarkAnalysis(data.data?.benchmarkAnalysis || null);
      message.success('已拆解出爆款规律，请确认后生成计划');
    } catch (e: any) {
      message.error(e?.response?.data?.message || '拆解失败');
    } finally {
      setPlanAnalyzing(false);
    }
  };

  const generateAccountPlan = async () => {
    if (!selectedPlanAccounts.length) {
      message.warning('请先选择要生成计划的账号');
      return;
    }
    const keywords = buildPlanKeywords();
    if (keywords.some((k) => !k)) {
      message.warning('每个账号都请填写关键词');
      return;
    }

    setPlanGenerating(true);
    try {
      let plan: any;
      if (planBenchmarkNotes.length) {
        const { data } = await contentCheckApi.benchmarkGenerate({
          count: selectedPlanAccounts.length,
          notes: planBenchmarkNotes,
          keywords,
          benchmarkSummary: planBenchmarkSummary,
        });
        plan = data.data?.plan || data.data || null;
      } else {
        const { data } = await contentCheckApi.generatePlan({
          count: selectedPlanAccounts.length,
          mode: 'daily',
          useAi: true,
          keywords,
        });
        plan = data.data || null;
      }
      if (!plan) throw new Error('空结果');
      setPlanResult(plan);
      message.success(`已生成 ${selectedPlanAccounts.length} 个账号 × 7 天计划表`);
    } catch (e: any) {
      message.error(e?.response?.data?.message || e?.message || '生成失败');
    } finally {
      setPlanGenerating(false);
    }
  };

  const accountForPlanRow = (row: any) => {
    const idx = Number(row?.accountNo || row?.index || 1) - 1;
    return selectedPlanAccounts[idx] || selectedPlanAccounts[0] || null;
  };

  const copyPlanTable = async () => {
    const rows = planResult?.rows || [];
    if (!rows.length) return;
    const headers = ['账号', '星期', '核心长尾词', '人设/方向', '建议时间', '标题', '文案', '话题', '封面构图', '配图建议'];
    const lines = rows.map((r: any) => {
      const acc = accountForPlanRow(r);
      const label = acc ? `${acc.code || ''} ${acc.nickname}`.trim() : (r.accountNo || r.index);
      return [
        label,
        r.day || '',
        r.targetKeyword || '',
        r.persona || '',
        r.suggestedTime || '',
        r.title || '',
        r.body || '',
        r.topics || '',
        r.coverPlan || '',
        r.imagePlan || '',
      ].join('\t');
    });
    try {
      await navigator.clipboard.writeText([headers.join('\t'), ...lines].join('\n'));
      message.success('已复制整张计划表');
    } catch {
      message.error('复制失败，请手动选择表格复制');
    }
  };

  const applyPlanRow = (row: any) => {
    const acc = accountForPlanRow(row);
    if (!acc) return;
    setNoteDrawerTab('notes');
    setNoteAccount(acc);
    loadNotes(acc.id);
    setEditingNote(null);
    noteForm.resetFields();
    const next = {
      title: row.title || '',
      note: [row.body, row.topics].filter(Boolean).join('\n\n'),
      publishDate: null,
    };
    noteForm.setFieldsValue(next);
    setLiveNoteValues(next);
    setNoteModalOpen(true);
  };

  const loadNotes = async (accountId: string) => {
    setNotesLoading(true);
    try {
      const { data } = await trafficAccountApi.listNotes(accountId);
      setNotes((data.data as any)?.notes ?? []);
    } catch {
      message.error('加载笔记失败');
    } finally {
      setNotesLoading(false);
    }
  };

  const openNoteCreate = () => {
    setEditingNote(null);
    noteForm.resetFields();
    setLiveNoteValues({});
    setNoteModalOpen(true);
  };

  const openNoteEdit = (record: TrafficNoteItem) => {
    setEditingNote(record);
    noteForm.resetFields();
    const next = {
      ...record,
      publishDate: record.publishDate ? dayjs(record.publishDate) : null,
    };
    noteForm.setFieldsValue(next);
    setLiveNoteValues(next);
    setNoteModalOpen(true);
  };

  const submitNote = async () => {
    const values = await noteForm.validateFields();
    const payload = {
      ...values,
      publishDate: values.publishDate ? dayjs(values.publishDate).format('YYYY-MM-DD') : null,
    };
    setNoteSubmitting(true);
    try {
      if (editingNote) {
        await trafficAccountApi.updateNote(editingNote.id, payload);
        message.success('笔记已更新');
      } else {
        await trafficAccountApi.createNote(noteAccount!.id, payload);
        message.success('笔记已添加');
      }
      setNoteModalOpen(false);
      if (noteAccount) loadNotes(noteAccount.id);
    } catch (e: any) {
      message.error(e?.response?.data?.message || '保存失败');
    } finally {
      setNoteSubmitting(false);
    }
  };

  const doAnalyze = async () => {
    if (!noteAccount) return;
    setAnalyzing(true);
    setAnalysis(null);
    try {
      const { data } = await trafficAccountApi.analyzeNotes(noteAccount.id);
      setAnalysis(data.data ?? null);
    } catch {
      message.error('分析失败');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleRecognizeFile = async (file: File) => {
    if (!file) return;
    setRecognizing(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const comma = dataUrl.indexOf(',');
          resolve(comma >= 0 ? dataUrl.slice(comma + 1) : '');
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      if (!base64) { message.warning('图片读取失败'); return; }
      const { data } = await trafficAccountApi.recognizeNote(base64, file.type || 'image/png');
      const result = data.data ?? {};
      // 只回填识别到的非空字段，避免覆盖已填好的内容
      const patch: Record<string, any> = {};
      const numericKeys = ['exposure', 'views', 'clickRate', 'interactionRate', 'followRatio', 'dmRate', 'likes', 'comments', 'favorites', 'homeRecommendRatio', 'searchRatio', 'profileRatio'];
      for (const k of numericKeys) {
        if (result[k] != null) patch[k] = result[k];
      }
      if (result.title) patch.title = result.title;
      noteForm.setFieldsValue(patch);
      message.success('识别完成，请核对后再保存');
    } catch (e: any) {
      message.error(e?.response?.data?.message || '识别失败，请确认已在设置里配置豆包 API Key');
    } finally {
      setRecognizing(false);
    }
  };

  const onNotePaste = (e: React.ClipboardEvent) => {
    // 识别一次只吃一张，多粘的取第一张（PasteImageBox 已经处理过的话不会走到这儿）。
    const file = getImagesFromClipboard(e)[0];
    if (file) {
      e.preventDefault();
      handleRecognizeFile(file);
    }
  };

  const openGuide = () => {
    setGuideEditing(false);
    setGuideOpen(true);
  };

  const startGuideEdit = () => {
    setGuideDraft(playGuide);
    setGuideEditing(true);
  };

  const saveGuide = async () => {
    setGuideSaving(true);
    try {
      await trafficAccountApi.savePlayGuide(guideDraft);
      setPlayGuide(guideDraft);
      setGuideEditing(false);
      message.success('打法指南已保存');
    } catch {
      message.error('保存失败');
    } finally {
      setGuideSaving(false);
    }
  };

  const renderField = (col: ColumnDef, r: TrafficAccountItem): React.ReactNode => {
    const v = col.custom ? r.extra?.[col.key] : (r as any)[col.key];
    if (col.key === 'type') return <Tag color={TYPE_COLORS[v] || 'default'} style={{ fontSize: 9, lineHeight: '16px', padding: '0 4px' }}>{v}</Tag>;
    if (col.key === 'trafficLevel') return v ? <Tag color={v === '优' ? 'green' : v === '中' ? 'gold' : 'red'}>{v}</Tag> : '-';
    if (col.key === 'riskPopped') return v === '是' ? <Tag color="red">是</Tag> : v === '否' ? <Tag color="green">否</Tag> : '-';
    if (col.key === 'accountRole') {
      const role = inferTrafficRole(r.accountRole, r.accountStyle);
      return <Space size={4} wrap><Tag color="blue">{role}</Tag><Text type="secondary">{normalizeTrafficStyle(r.accountStyle)}</Text></Space>;
    }
    if (col.key === 'banned') return v === '是' ? <Tag color="red">是</Tag> : v === '否' ? <Tag color="green">否</Tag> : '-';
    if (col.key === 'accountId') return v ? <Text copyable style={{ whiteSpace: 'nowrap' }}>{v}</Text> : '-';
    if (col.key === 'phone') return v ? <Text style={{ whiteSpace: 'nowrap' }}>{v}</Text> : '-';
    const remarkKeys = ['wifiNote', 'riskNote', 'banNote', 'imageSourceNote', 'otherNote'];
    if (!remarkKeys.includes(col.key)) {
      return <span style={{ whiteSpace: 'nowrap' }}>{v || '-'}</span>;
    }
    if (col.key === 'imageSourceNote') return (
      <Space size={4}>
        <Text ellipsis style={{ maxWidth: 90 }}>{v || '-'}</Text>
        <Button size="small" type="link" icon={<FolderOpenOutlined />} onClick={() => openFolder(r.imageFolder)}>文件夹</Button>
      </Space>
    );
    return v || '-';
  };

  const roleColumn = {
    title: '类型', key: '__role', width: 72,
    render: (_: unknown, r: TrafficAccountItem) => {
      const role = r.accountRole || inferTrafficRole(r.accountRole, r.accountStyle);
      return role && role !== '未分类'
        ? <Tag color={role === '情绪娱乐号' ? 'volcano' : role === '技术上分号' ? 'blue' : 'cyan'}>{role}</Tag>
        : '-';
    },
  };

  const styleColumn = {
    title: '人设', key: '__style', width: 72,
    render: (_: unknown, r: TrafficAccountItem) =>
      r.accountStyle ? <Text>{normalizeTrafficStyle(r.accountStyle)}</Text> : '-',
  };

  const keywordColumn = {
    title: '关键词', key: '__keywords', width: 90,
    render: (_: unknown, r: TrafficAccountItem) => <span style={{ whiteSpace: 'nowrap' }}>{r.extra?.keywords || '-'}</span>,
  };

  // ── 分组列（老板 2026-09-27 要求「别重叠、别浪费空间」）──
  // 原来 20 多个字段各占一列，一屏塞不下：每列只剩 40px，表头竖成单字、备注列被拉成 483px 高。
  // 现在按「一眼要看的几件事」并成 8 大列，同组字段在单元格里一行一个，字号回到全站标准。
  const FIELD_LABELS: Record<string, string> = {
    type: '平台',
    code: '编号',
    trafficLevel: '流量',
    nickname: '昵称',
    accountId: 'ID',
    wifi: 'WiFi',
    wifiNote: 'WiFi备注',
    wifiRegion: 'WiFi地区',
    purchaseDate: '购买',
    riskPopped: '是否风险',
    riskNote: '风险',
    adviceNote: '建议',
    __riskDate: '风险时间',
    __riskPhoto: '违规照片',
    banned: '封禁过',
    banNote: '封禁',
    phone: '手机号',
    promotionContact: '地推',
    realName: '实名',
    registerDate: '注册',
    banDate: '封禁日期',
    imageSourceNote: '图片来源',
    otherNote: '备注',
    __role: '类型',
    __style: '人设',
    __keywords: '关键词',
    __ip: 'IP',
    __wifiRegion: '地区',
    __riskList: '记录',
    __riskPopped: '是否风险',
    __adviceNote: '建议',
    __enabledAt: '启用时间',
    __disabledAt: '停用时间',
  };
  const GROUP_DEFS: Array<{ title: string; width: number; keys: string[] }> = [
    // 2026-09-27 收窄：整表原来 1639px，1920 的屏只有 1591px，最右边的「删除」被切掉了；
    // 单元格本来就是一行一字段、超长自己省略号，这里把每组压到刚好放下表头。
    { title: '账号', width: 120, keys: ['type', 'code'] },
    { title: '流量 / 类型 / 人设 / 关键词', width: 130, keys: ['trafficLevel', '__role', '__style', '__keywords'] },
    { title: '昵称 / ID', width: 100, keys: ['nickname', 'accountId'] },
    { title: '网络', width: 104, keys: ['wifi', '__wifiRegion'] },
    { title: '时间', width: 86, keys: ['purchaseDate', 'registerDate', 'banDate'] },
    { title: '风险', width: 220, keys: ['__riskPopped', '__riskList'] },
    { title: '启停', width: 100, keys: ['__disabledAt', '__enabledAt'] },
    { title: '账号资料', width: 96, keys: ['phone', 'realName', 'promotionContact'] },
    { title: '图片 / 备注', width: 96, keys: ['imageSourceNote', 'otherNote'] },
  ];
  /** 组里真正要显示的字段：以「列设置」里还留着的为准（人设 / 关键词 / IP 固定显示） */
  const visibleInGroup = (keys: string[]) =>
    keys.filter((k) => k.startsWith('__') || columns.some((c) => c.key === k));
  const cellOf = (key: string, r: TrafficAccountItem): React.ReactNode => {
    if (key === '__role') return roleColumn.render(null, r);
    if (key === '__style') return styleColumn.render(null, r);
    if (key === '__keywords') return keywordColumn.render(null, r);
    if (key === '__ip')
      return <span style={{ whiteSpace: 'nowrap' }}>{r.extra?.ipAddress || '-'}</span>;
    if (key === '__wifiRegion')
      return <span style={{ whiteSpace: 'nowrap' }}>{r.wifiRegion || r.extra?.ipCity || '-'}</span>;
    if (key === '__enabledAt')
      return <span style={{ whiteSpace: 'nowrap' }}>{r.extra?.enabledAt || '-'}</span>;
    if (key === '__disabledAt')
      return <span style={{ whiteSpace: 'nowrap' }}>{r.extra?.disabledAt || '-'}</span>;
    if (key === '__riskPopped') {
      const rows = Array.isArray(r.extra?.riskNotes) ? r.extra.riskNotes : [];
      const has = rows.some((x: any) => x?.date || x?.note || x?.permanent || x?.penaltyEndDate);
      return has ? <Tag color="red">是</Tag> : <Tag color="green">否</Tag>;
    }
    if (key === '__riskList') {
      const rows = (Array.isArray(r.extra?.riskNotes) ? r.extra.riskNotes : [])
        .filter((x: any) => x?.date || x?.note || x?.permanent || x?.penaltyEndDate);
      if (!rows.length) return <span>-</span>;
      return (
        <div>
          {rows.map((x: any, i: number) => (
            <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 4, marginBottom: 3 }}>
              <div style={{ flex: 1, minWidth: 0, whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: '18px' }}>
                <span style={{ color: '#cf1322' }}>{x.date || '-'}</span>
                {x.permanent ? <span>-永久</span> : null}
                {!x.permanent && x.penaltyEndDate ? (
                  <span>-<span style={{ color: '#cf1322' }}>{x.penaltyEndDate}</span></span>
                ) : null}
                {!x.permanent && !x.penaltyEndDate ? <span>-一次性</span> : null}
                {x.note ? <span> {x.note}</span> : null}
              </div>
              {(() => {
                const urls = Array.isArray(x.screenshotUrls) && x.screenshotUrls.length
                  ? x.screenshotUrls
                  : x.screenshotUrl ? [x.screenshotUrl] : [];
                if (!urls.length) return null;
                return (
                  <button
                    type="button"
                    onClick={() => setRiskGallery({ urls, index: 0 })}
                    style={{ flex: '0 0 auto', position: 'relative', padding: 0, border: 0, background: 'transparent', cursor: 'pointer' }}
                  >
                    <img
                      src={urls[0]}
                      width={40}
                      height={40}
                      style={{ objectFit: 'cover', borderRadius: 3, border: '1px solid #e5e7eb', display: 'block' }}
                    />
                    {urls.length > 1 && (
                      <span style={{
                        position: 'absolute', right: -4, bottom: -4, minWidth: 16, height: 16, padding: '0 3px',
                        borderRadius: 8, background: '#1677ff', color: '#fff', fontSize: 10, lineHeight: '16px', textAlign: 'center',
                      }}>
                        {urls.length}
                      </span>
                    )}
                  </button>
                );
              })()}
            </div>
          ))}
        </div>
      );
    }
    if (key === '__riskDate') {
      const rows = Array.isArray(r.extra?.riskNotes) ? r.extra.riskNotes : [];
      const latest = [...rows].reverse().find((x: any) => x?.date);
      return <span style={{ whiteSpace: 'nowrap' }}>{latest?.date || r.extra?.riskDate || '-'}</span>;
    }
    if (key === '__riskPhoto') {
      const rows = Array.isArray(r.extra?.riskNotes) ? r.extra.riskNotes : [];
      const urls = rows.map((x: any) => x?.screenshotUrl).filter(Boolean);
      if (!urls.length && r.extra?.riskScreenshotUrl) urls.push(r.extra.riskScreenshotUrl);
      if (!urls.length) return '-';
      return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
          {urls.map((url: string, i: number) => (
            <a key={i} href={url} target="_blank" rel="noreferrer">
              <img src={url} width={34} height={34} style={{ objectFit: 'cover', borderRadius: 3, border: '1px solid #e5e7eb' }} />
            </a>
          ))}
        </div>
      );
    }
    if (key === '__adviceNote' || key === 'adviceNote') {
      const rows = Array.isArray(r.extra?.riskNotes) ? r.extra.riskNotes : [];
      const latest = rows[rows.length - 1];
      return <span style={{ whiteSpace: 'nowrap' }}>{latest?.adviceNote || '-'}</span>;
    }
    const col =
      columns.find((c) => c.key === key) || ({ key, label: FIELD_LABELS[key] || key, custom: false } as ColumnDef);
    return renderField(col, r);
  };
  /** 列设置里新加的自定义列单独成列 */
  const customCols = columns.filter((c) => c.custom && !FIELD_LABELS[c.key]);
  const shownGroups = GROUP_DEFS.filter((g) => visibleInGroup(g.keys).length > 0);
  // 手机卡只能在手机号管理里选；已经被别的账号占用的号码不再出现在下拉里。
  const usedSimNumbers = new Set(
    items
      .filter((it) => it.id !== editing?.id)
      .map((it) => String((it.extra as any)?.simNumber || '').trim())
      .filter(Boolean),
  );
  const simSelectOptions = simPhoneOptions
    .filter((o) => !usedSimNumbers.has(o.value) || o.value === watchedSimNumber)
    .map((o) => ({ value: o.value, label: o.label }));
  const selectedSimOperator = simPhoneOptions.find((o) => o.value === watchedSimNumber)?.operator || '';
  // 序号 44 + 归属客服 130 + 操作 184 + 自定义列 + 各分组
  const baseTableWidth =
    30 + 64 + 160 + customCols.length * 120 + shownGroups.reduce((total, g) => total + g.width, 0);
  const fillExtra = Math.max(0, Math.floor(tableWrapWidth - baseTableWidth));
  const tableWidth = baseTableWidth + fillExtra;

  const filterToken = (r: TrafficAccountItem, key: string): string => {
    const extra = (r.extra || {}) as any;
    if (key === '__riskPopped') {
      const rows = Array.isArray(extra.riskNotes) ? extra.riskNotes : [];
      return rows.some((x: any) => x?.date || x?.note || x?.permanent || x?.penaltyEndDate) ? '是' : '否';
    }
    if (key === '__riskList') {
      const rows = Array.isArray(extra.riskNotes) ? extra.riskNotes : [];
      return rows.map((x: any) => `${x.date || ''}-${x.permanent ? '永久' : x.penaltyEndDate || '一次性'} ${x.note || ''}`).join('；');
    }
    if (key === '__wifiRegion') return String(r.wifiRegion || extra.ipCity || '');
    if (key === '__enabledAt') return String(extra.enabledAt || '');
    if (key === '__disabledAt') return String(extra.disabledAt || '');
    if (key === '__adviceNote') return String((Array.isArray(extra.riskNotes) ? extra.riskNotes : []).slice(-1)[0]?.adviceNote || '');
    if (key === '__role') return inferTrafficRole(r.accountRole, r.accountStyle);
    if (key === '__style') return normalizeTrafficStyle(r.accountStyle);
    if (key === '__keywords') return formatSearchList(extra.keywords, 'word');
    if (key === '__owner') return r.user?.displayName || r.user?.username || '';
    return String((r as any)[key] ?? extra[key] ?? '');
  };
  const groupFilters = (keys: string[]) => {
    const set = new Set<string>();
    for (const r of items) {
      for (const key of keys) {
        const v = filterToken(r, key).trim();
        if (v && v !== '-') set.add(v);
      }
    }
    return [...set].slice(0, 80).map((v) => ({ text: v.length > 30 ? `${v.slice(0, 30)}…` : v, value: v }));
  };
  const tableColumns = [
    {
      title: '序号', key: '__index', width: 30, fixed: 'left' as const,
      render: (_: unknown, __: TrafficAccountItem, index: number) => <span className="idx-cell">{(__ as any).__displaySeq ?? index + 1}</span>,
    },
    ...shownGroups.map((g) => ({
      title: g.title,
      key: 'grp_' + g.keys.join('_'),
      width: g.width + (g.title === '风险' ? fillExtra : 0),
      filters: groupFilters(g.keys),
      filterSearch: true,
      onFilter: (value: any, r: TrafficAccountItem) => g.keys.some((k) => filterToken(r, k) === String(value)),
      render: (_: unknown, r: TrafficAccountItem) => {
        const keys = visibleInGroup(g.keys);
        // 「账号」组：平台标签和编号排在同一行，少占一行高度
        if (keys.includes('type')) {
          return (
            <div style={{ lineHeight: 1.6, whiteSpace: 'nowrap', overflow: 'hidden' }}>
              {keys.includes('type') && cellOf('type', r)}
              {keys.includes('code') && <span style={{ marginLeft: 4 }}>{cellOf('code', r)}</span>}
            </div>
          );
        }
        if (keys.length === 1 && keys[0] === '__riskPhoto') {
          return cellOf('__riskPhoto', r);
        }
        return (
          <div style={{ lineHeight: 1.5 }}>
            {keys.map((k) => (
              <div key={k} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                <span style={{ color: TEXT.tertiary, fontSize: 11 }}>{FIELD_LABELS[k] || k}</span> {cellOf(k, r)}
              </div>
            ))}
          </div>
        );
      },
    })),
    ...customCols.map((c) => ({
      title: c.label,
      key: c.key,
      width: 120,
      filters: groupFilters([c.key]),
      filterSearch: true,
      onFilter: (value: any, r: TrafficAccountItem) => filterToken(r, c.key) === String(value),
      render: (_: unknown, r: TrafficAccountItem) => renderField(c, r),
    })),
    {
      title: '归属客服', key: '__owner', width: 64, align: 'right' as const,
      filters: groupFilters(['__owner']),
      filterSearch: true,
      onFilter: (value: any, r: TrafficAccountItem) => filterToken(r, '__owner') === String(value),
      render: (_: unknown, r: TrafficAccountItem) =>
        canReassignOwner ? (
          <Select
            size="small"
            showSearch
            optionFilterProp="label"
            value={r.userId}
            options={ownerOptionsFor(r)}
            onChange={(v) => reassignOwner(r, v)}
            popupMatchSelectWidth={false}
            suffixIcon={null}
            style={{ width: 60, fontSize: 10 }}
          />
        ) : (
          <span style={{ whiteSpace: 'nowrap' }}>{r.user?.displayName || r.user?.username || '-'}</span>
        ),
    },
    {
      // 四个按钮去掉图标、统一字号后一行放得下：带图标要 228px，原来列宽 150 直接把「删除」挤出了可见区。
      // 184 是「笔记 编辑 换号 删除」四个按钮排一行真正要的宽度（176 时删除按钮右边缘被切 4px，老板 2026-09-28）。
      title: '操作', key: 'actions', width: 160, fixed: 'right' as const,
      render: (_: unknown, r: TrafficAccountItem) => (
        <Space size={4} style={{ width: '100%' }}>
          <Button size="small" style={{ fontSize: 11, height: 22, padding: '0 6px' }} onClick={() => openNotes(r)}>笔记</Button>
          <Button size="small" style={{ fontSize: 11, height: 22, padding: '0 6px' }} onClick={() => openEdit(r)}>编辑</Button>
          {r.status !== 'INACTIVE' && (
            <Popconfirm title="确定换号？系统会直接新建一个同编号手机的新账号，并把当前账号保存为已弃用。" onConfirm={() => openReplace(r)}>
              <Button size="small" style={{ fontSize: 11, height: 22, padding: '0 6px' }}>换号</Button>
            </Popconfirm>
          )}
          <Popconfirm title="确定彻底删除？删除后该账号记录将无法找回。" onConfirm={async () => { await trafficAccountApi.remove(r.id); fetchItems(); }}>
            <Button size="small" danger style={{ fontSize: 11, height: 22, padding: '0 6px' }}>删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  // 正常账号和已弃用账号分开显示；当前视图内再按编号顺序排列。
  const sortedItems = React.useMemo(() => {
    const kw = filterKeyword.trim().toLowerCase();
    const list = items
      .filter((it) => {
        if (specialFilter === 'stopped30') return isStoppedOver30(it);
        if (specialFilter === 'clean30') return !hasRecentRisk(it);
        if (specialFilter === 'either') return isStoppedOver30(it) || !hasRecentRisk(it);
        return it.status === activeStatus;
      })
      .filter((it) => activeType === '全部' || it.type === activeType)
      .filter((it) => {
        if (!kw) return true;
        return [
          it.code, it.nickname, it.accountId, it.phone, it.realName,
          it.user?.displayName, it.user?.username, it.extra?.ipCity, it.wifiRegion,
        ].some((v) => String(v || '').toLowerCase().includes(kw));
      });
    return [...list].sort((a, b) => {
      const aCode = a.code?.trim() || 'ZZZZ';
      const bCode = b.code?.trim() || 'ZZZZ';
      return aCode.localeCompare(bCode, 'zh-CN', { numeric: true });
    });
  }, [items, activeType, activeStatus, filterKeyword, specialFilter]);

  // 序号默认按顺序自动排；某条账号填了「序号」时以它为准，后面的自动顺延。
  // 例如第 26 条填 27，则 26 空着，它显示 27，下一条显示 28。
  const sequencedItems = React.useMemo(() => {
    let seq = 0;
    return sortedItems.map((it) => {
      const manual = Number((it.extra as any)?.seqNo);
      if (Number.isFinite(manual) && manual > 0) seq = Math.floor(manual);
      else seq += 1;
      return { ...it, __displaySeq: seq };
    });
  }, [sortedItems]);

  const banAnalysis = React.useMemo(() => {
    const buildGroups = (key: 'code' | 'ipAddress') => {
      const map = new Map<string, { count: number; latest: string; accounts: string[] }>();
      const bannedOrReplaced = items.filter((it) => it.banned === '是' || it.status === 'INACTIVE');
      for (const it of bannedOrReplaced) {
        const target = key === 'code'
          ? String(it.code || '').trim()
          : String((it.extra as any)?.ipAddress || '').trim();
        if (!target) continue;
        const current = map.get(target) || { count: 0, latest: '', accounts: [] };
        current.count += 1;
        current.accounts.push(`${it.nickname}${it.accountId ? `(${it.accountId})` : ''}`);
        const dateText = it.banDate || (it.updatedAt ? dayjs(it.updatedAt).format('YYYY-MM-DD') : '');
        if (dateText && (!current.latest || dateText > current.latest)) current.latest = dateText;
        map.set(target, current);
      }
      return Array.from(map.entries())
        .map(([target, value]) => ({
          key: target,
          target,
          count: value.count,
          latest: value.latest || '-',
          accounts: value.accounts.join('、'),
        }))
        .sort((a, b) => b.count - a.count);
    };
    return {
      deviceRows: buildGroups('code'),
      ipRows: buildGroups('ipAddress'),
    };
  }, [items]);

  const liveEval = evaluateNote(liveNoteValues, noteBenchmarks);
  const overdueFailingIds = React.useMemo(() => {
    const cutoff = Date.now() - 48 * 3600 * 1000;
    const set = new Set<string>();
    for (const note of notes) {
      const pd = note.publishDate ? new Date(note.publishDate).getTime() : null;
      if (pd != null && pd < cutoff) {
        const ev = evaluateNote(note, noteBenchmarks);
        if (ev.some((e) => e.level === 'red')) set.add(note.id);
      }
    }
    return set;
  }, [notes, noteBenchmarks]);

  const activeCount = items.filter((it) => it.status !== 'INACTIVE').length;
  const inactiveCount = items.filter((it) => it.status === 'INACTIVE').length;
  const filterActive = !!filterKeyword || specialFilter !== 'all';

  return (
    <div>
      <PageHeader
        title="工作室账号管理"
        subtitle="按平台管理抖音、小红书、视频号、快手、咸鱼、B站账号"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={fetchItems} loading={loading}>刷新</Button>
            <Button onClick={() => navigate('/admin/traffic-overview')}>账号总览</Button>
            <Button icon={<FileTextOutlined />} onClick={openGuide}>打法指南</Button>
            <Button icon={<SettingOutlined />} onClick={() => setColModalOpen(true)}>列设置</Button>
            <Button onClick={() => setBanAnalysisOpen(true)}>封号分析</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>添加账号</Button>
          </Space>
        }
      />
      {activeType !== '手机号管理' && (
        <Tabs
          activeKey={activeStatus}
          onChange={(key) => setActiveStatus(key as 'ACTIVE' | 'INACTIVE')}
          size="small"
          items={[
            { key: 'ACTIVE', label: `正常账号 (${activeCount})` },
            { key: 'INACTIVE', label: `已弃用账号 (${inactiveCount})` },
          ]}
          style={{ marginBottom: 8 }}
        />
      )}
      <Tabs
        activeKey={activeType}
        onChange={setActiveType}
        size="small"
        items={[
          { key: '全部', label: '全部' },
          ...PLATFORMS.map((p) => ({ key: p, label: p })),
          ...(canSeePhoneManager ? [{ key: '手机号管理', label: '手机号管理' }] : []),
        ]}
        style={{ marginBottom: 8 }}
      />
      {activeType === '手机号管理' && canSeePhoneManager ? <PhoneNumberManager /> : (
        <>
      <style>{`.note-row-danger > td { background: #fff1f0 !important; } .traffic-account-form .ant-form-item { margin-bottom: 6px !important; } .traffic-compact-table .ant-table-cell { padding-left: 2px !important; padding-right: 2px !important; }`}</style>
      <Space wrap size={6} style={{ marginBottom: 8 }}>
        <Input
          allowClear
          value={filterKeyword}
          onChange={(e) => setFilterKeyword(e.target.value)}
          placeholder="搜编号/昵称/ID/手机/地区"
          style={{ width: 220 }}
        />
        <Select
          value={specialFilter}
          onChange={(v) => {
            setSpecialFilter(v);
            if (v === 'stopped30') setActiveStatus('INACTIVE');
          }}
          style={{ width: 210 }}
          options={[
            { value: 'all', label: '全部账号' },
            { value: 'stopped30', label: '停用 30 天以上' },
            { value: 'clean30', label: '近 30 天无违规' },
            { value: 'either', label: '停用30天以上 / 近30天无违规' },
          ]}
        />
        {filterActive && (
          <>
            <Button size="small" onClick={() => { setFilterKeyword(''); setSpecialFilter('all'); }}>清除筛选</Button>
            <Text type="secondary">筛出 {sortedItems.length} / {activeCount + inactiveCount} 条</Text>
          </>
        )}
      </Space>
      <Card size="small" style={{ overflow: "auto" }}>
        <div ref={tableWrapRef}>
        <AutoFilterTable
          className="traffic-compact-table"
          rowKey="id"
          columns={tableColumns}
          dataSource={sequencedItems}
          loading={loading}
          size="small"
          pagination={false}
          tableLayout="fixed"
          style={{ ...TABLE_STYLE, width: tableWidth }}
          scroll={{ x: tableWidth }}
        />
        </div>
      </Card>
        </>
      )}

      {/* 账号编辑/新增 */}
      <Modal
        title={editing ? '编辑引流账号' : '添加引流账号'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={submit}
        confirmLoading={submitting}
        width={760}
        destroyOnClose
      >
        <Form form={form} layout="vertical" className="traffic-account-form">
          <Row gutter={6}>
            <Col span={8}><Form.Item name="type" label="平台" rules={[{ required: true, message: '请选择平台' }]}><Select options={PLATFORMS.map((t) => ({ value: t, label: t }))} placeholder="选择平台" /></Form.Item></Col>
            <Col span={8}><Form.Item name="code" label="矩阵手机编号"><Input placeholder="例如 XHS-1" /></Form.Item></Col>
            <Col span={8}><Form.Item name="trafficLevel" label="流量"><Select options={TRAFFIC_LEVELS.map((v) => ({ value: v, label: v }))} placeholder="优/中/差" allowClear /></Form.Item></Col>
            {canReassignOwner && (
              <Col span={8}>
                <Form.Item
                  name="userId"
                  label="归属客服"
                  tooltip="这个号算谁的。原归属的人离职了，就在这里改成接手的人（只有店长 / 老板能改）。"
                >
                  <Select
                    options={ownerOptions}
                    placeholder="选择归属客服（默认归自己）"
                    showSearch
                    optionFilterProp="label"
                  />
                </Form.Item>
              </Col>
            )}
            <Col span={8}>
              <Form.Item name="networkType" label="网络方式" tooltip="代理机房 IP 和手机卡二选一；手机卡只能从手机号管理里选">
                <Select options={[{ value: '代理机房IP', label: '代理机房 IP' }, { value: '手机卡', label: '手机卡' }]} />
              </Form.Item>
            </Col>
            {watchedNetworkType === '手机卡' ? (
              <Col span={16}>
                <Form.Item
                  name="simNumber"
                  label="手机卡"
                  rules={[{ required: true, message: '请选择手机卡' }]}
                  extra={selectedSimOperator ? `运营商：${selectedSimOperator}` : '只显示还没被别的账号使用的手机卡'}
                >
                  <Select
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    placeholder="从手机号管理里选择手机卡"
                    options={simSelectOptions}
                  />
                </Form.Item>
              </Col>
            ) : (
              <>
                <Col span={8}><Form.Item name="ipAddress" label="IP"><Input placeholder="手动填写当前 IP" /></Form.Item></Col>
                <Col span={8}>
                  <Form.Item name="ipCity" label="IP归属城市" tooltip="输入城市关键字，例如输入「山」可带出山东、山西">
                    <AutoComplete
                      options={CITY_OPTIONS.map((v) => ({ value: v }))}
                      filterOption={(input, option) => String(option?.value || '').includes(input)}
                      placeholder="输入城市，例如 山 → 山东 / 山西"
                      allowClear
                    />
                  </Form.Item>
                </Col>
              </>
            )}
            <Col span={8}><Form.Item name="keywords" label="关键词"><Input placeholder="例如 三角洲 / 上分" /></Form.Item></Col>
            <Col span={8}><Form.Item name="accountRole" label="类型"><Select options={ACCOUNT_ROLES.map((v) => ({ value: v, label: v }))} placeholder="情绪娱乐号 / 技术上分号 / 避坑干货号" allowClear /></Form.Item></Col>
            <Col span={8}>
              <Form.Item name="accountStyle" label="人设">
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder={watchedRole ? `选择${watchedRole}下的人设` : '先选类型，再选人设'}
                  options={stylePresets.map((s) => ({ value: s, label: s }))}
                />
              </Form.Item>
            </Col>
            <Col span={8}><Form.Item name="nickname" label="昵称" rules={[{ required: true, message: '请输入昵称' }]}><Input placeholder="昵称" /></Form.Item></Col>
            <Col span={8}><Form.Item name="seqNo" label="序号" tooltip="留空自动排；填了就以这个数字为准，前面的空号会保留"><InputNumber style={{ width: '100%' }} min={1} placeholder="留空自动，例如 27" /></Form.Item></Col>
            <Col span={8}><Form.Item name="accountId" label="ID"><Input placeholder="账号ID / 主页链接" /></Form.Item></Col>
            {watchedNetworkType !== '手机卡' && (
              <>
                <Col span={8}><Form.Item name="wifi" label="WiFi"><Input placeholder="WiFi名称" /></Form.Item></Col>
                <Col span={8}><Form.Item name="wifiNote" label="WiFi备注"><Input placeholder="备注" /></Form.Item></Col>
                <Col span={8}><Form.Item name="purchaseDate" label="购买时间"><DatePicker style={{ width: '100%' }} placeholder="选择购买时间" /></Form.Item></Col>
              </>
            )}
            <Col span={8}><Form.Item name="disabledAt" label="停用时间"><DatePicker style={{ width: '100%' }} placeholder="选择停用时间" /></Form.Item></Col>
            <Col span={8}><Form.Item name="enabledAt" label="启用时间"><DatePicker style={{ width: '100%' }} placeholder="选择启用时间" /></Form.Item></Col>
            <Col span={24}>
              <Form.List name="riskNotes" initialValue={[{ date: null, penaltyType: '永久', penaltyEndDate: null, note: [], screenshotUrl: '', screenshotUrls: [], adviceNote: '' }]}>
                {(fields, { add, remove }) => (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                      <Text strong>风险记录（日期 / 永久 / 备注 / 截图）</Text>
                      <Button type="dashed" size="small" icon={<PlusOutlined />} onClick={() => {
                        const nextIndex = fields.length;
                        add({ date: null, penaltyType: '永久', penaltyEndDate: null, note: [], screenshotUrl: '', screenshotUrls: [] });
                        // 等新行渲染完再滚到它，避免列表长的时候点完没反应
                        window.setTimeout(() => {
                          document.getElementById(`risk-note-${nextIndex}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 80);
                      }}>
                        添加风险记录
                      </Button>
                    </div>
                    {fields.map(({ key, name, ...rest }, index) => (
                      <Row gutter={8} key={key} align="top" id={`risk-note-${name}`}>
                        <Col span={24}>
                          <Text strong style={{ display: 'inline-block', marginBottom: 4, color: BRAND.primary }}>
                            风险记录 {index + 1}
                          </Text>
                        </Col>
                        <Col span={4}>
                          <Form.Item {...rest} name={[name, 'date']} label="日期">
                            <DatePicker style={{ width: '100%' }} placeholder="选择日期" />
                          </Form.Item>
                        </Col>
                        <Col span={4}>
                          <Form.Item {...rest} name={[name, 'penaltyType']} label="处罚">
                            <Select
                              options={[
                                { value: '永久', label: '永久' },
                                { value: '一次性', label: '一次性处罚' },
                              ]}
                            />
                          </Form.Item>
                        </Col>
                        <Col span={4}>
                          <Form.Item noStyle shouldUpdate={(p, c) => p.riskNotes?.[name]?.penaltyType !== c.riskNotes?.[name]?.penaltyType}>
                            {() => (
                              <Form.Item {...rest} name={[name, 'penaltyEndDate']} label="处罚截止">
                                <DatePicker
                                  style={{ width: '100%' }}
                                  disabled={form.getFieldValue(['riskNotes', name, 'penaltyType']) !== '一次性'}
                                  placeholder="一次性截止"
                                />
                              </Form.Item>
                            )}
                          </Form.Item>
                        </Col>
                        <Col span={7}>
                          <Form.Item {...rest} name={[name, 'note']} label="备注">
                            <Select
                              mode="multiple"
                              allowClear
                              showSearch
                              optionFilterProp="label"
                              placeholder={riskReasonOptions.length ? '选择风险原因，可多选（店长在设置里维护）' : '店长还没配置风险原因选项'}
                              options={riskReasonOptions.map((v) => ({ value: v, label: v }))}
                            />
                          </Form.Item>
                        </Col>
                        <Col span={4}>
                          <Form.Item label="截图">
                            <Form.Item noStyle shouldUpdate>
                              {() => {
                                const urls = form.getFieldValue(['riskNotes', name, 'screenshotUrls']) || [];
                                return (
                                  <>
                                    <Input
                                      readOnly
                                      value={urls.length ? 'Ctrl+V 继续粘贴截图' : ''}
                                      placeholder="点这里，Ctrl+V 粘贴截图（可多张）"
                                      onPaste={(e) => {
                                        const file = getImageFileFromClipboard(e);
                                        if (!file) return;
                                        e.preventDefault();
                                        void uploadRiskScreenshot(file, name);
                                      }}
                                    />
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                                      {urls.map((u: string, i: number) => (
                                        <Tag
                                          key={`${u}-${i}`}
                                          color="blue"
                                          closable
                                          onClose={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            const next = urls.filter((_: string, idx: number) => idx !== i);
                                            form.setFieldValue(['riskNotes', name, 'screenshotUrls'], next);
                                            form.setFieldValue(['riskNotes', name, 'screenshotUrl'], next[0] || '');
                                          }}
                                          onClick={() => setRiskGallery({ urls, index: i })}
                                          style={{ cursor: 'pointer', margin: 0 }}
                                        >
                                          图{i + 1}
                                        </Tag>
                                      ))}
                                    </div>
                                  </>
                                );
                              }}
                            </Form.Item>
                            <Form.Item {...rest} name={[name, 'screenshotUrl']} hidden><Input /></Form.Item>
                            <Form.Item {...rest} name={[name, 'screenshotUrls']} hidden><Input /></Form.Item>
                          </Form.Item>
                        </Col>
                        <Col span={4}>
                          <Form.Item {...rest} name={[name, 'adviceNote']} label="账号建议备注">
                            <Input placeholder="账号建议备注" />
                          </Form.Item>
                        </Col>
                        <Col span={2}>
                          <Form.Item label=" ">
                            <Button danger size="small" icon={<DeleteOutlined />} onClick={() => remove(name)} />
                          </Form.Item>
                        </Col>
                      </Row>
                    ))}
                  </>
                )}
              </Form.List>
            </Col>
            <Col span={8}><Form.Item name="banned" label="是否封禁过"><Select options={YES_NO.map((v) => ({ value: v, label: v }))} allowClear /></Form.Item></Col>
            <Col span={8}><Form.Item name="banNote" label="封禁备注"><Input placeholder="封禁说明" /></Form.Item></Col>
            <Col span={8}><Form.Item name="phone" label="注册手机号"><Input placeholder="手机号" /></Form.Item></Col>
            <Col span={8}><Form.Item name="promotionContact" label="地推联系人"><Input placeholder="地推联系人" /></Form.Item></Col>
            <Col span={8}><Form.Item name="realName" label="实名"><Input placeholder="实名姓名" /></Form.Item></Col>
            <Col span={8}><Form.Item name="realNameAge" label="实名年龄"><InputNumber style={{ width: '100%' }} min={0} max={100} placeholder="年龄" /></Form.Item></Col>
            <Col span={8}><Form.Item name="realNameGender" label="实名性别"><Select options={[{ value: '男', label: '男' }, { value: '女', label: '女' }]} allowClear placeholder="性别" /></Form.Item></Col>
            <Col span={8}><Form.Item name="followers" label="粉丝数"><InputNumber style={{ width: '100%' }} min={0} placeholder="粉丝数" /></Form.Item></Col>
            <Col span={8}><Form.Item name="registerDate" label="注册日期"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="banDate" label="封禁日期"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={12}><Form.Item name="imageSourceNote" label="图片来源备注"><Input placeholder="图片来源说明" /></Form.Item></Col>
            <Col span={12}><Form.Item name="imageFolder" label="本地图片文件夹"><Input addonAfter={<Button type="link" size="small" icon={<FolderOpenOutlined />} onClick={() => openFolder(form.getFieldValue('imageFolder'))} style={{ padding: 0 }} />} placeholder="本地文件夹路径" /></Form.Item></Col>
            <Col span={24}><Form.Item name="otherNote" label="其他备注"><Input.TextArea rows={2} placeholder="其他备注" /></Form.Item></Col>
            {columns.filter((c) => c.custom).map((c) => (
              <Col span={12} key={c.key}><Form.Item name={c.key} label={c.label}><Input placeholder={`填写 ${c.label}`} /></Form.Item></Col>
            ))}
          </Row>
        </Form>
      </Modal>

      {/* 封号分析 */}
      <Drawer
        title="封号分析"
        open={banAnalysisOpen}
        onClose={() => setBanAnalysisOpen(false)}
        width={820}
      >
        <Text type="secondary">统计口径：是否封禁过 = 是，或账号已弃用。</Text>
        <Divider style={{ margin: '12px 0' }} />
        <Title level={5} style={{ margin: 0 }}>按矩阵手机编号统计</Title>
        <AutoFilterTable
          rowKey="key"
          size="small"
          pagination={false}
          dataSource={banAnalysis.deviceRows}
          locale={{ emptyText: '还没有填写矩阵手机编号的历史封号记录' }}
          columns={[
            { title: '矩阵手机编号', dataIndex: 'target', width: 130 },
            { title: '封号/换号次数', dataIndex: 'count', width: 120, render: (v: number) => <Tag color={v >= 3 ? 'red' : v === 2 ? 'orange' : 'default'}>{v}</Tag> },
            { title: '最近记录', dataIndex: 'latest', width: 120 },
            { title: '历史账号', dataIndex: 'accounts', ellipsis: true },
          ]}
        />
        <Divider style={{ margin: '16px 0 12px' }} />
        <Title level={5} style={{ margin: 0 }}>按 IP 统计</Title>
        <AutoFilterTable
          rowKey="key"
          size="small"
          pagination={false}
          dataSource={banAnalysis.ipRows}
          locale={{ emptyText: '还没有填写 IP 的历史封号记录' }}
          columns={[
            { title: 'IP', dataIndex: 'target', width: 150 },
            { title: '封号/换号次数', dataIndex: 'count', width: 120, render: (v: number) => <Tag color={v >= 3 ? 'red' : v === 2 ? 'orange' : 'default'}>{v}</Tag> },
            { title: '最近记录', dataIndex: 'latest', width: 120 },
            { title: '历史账号', dataIndex: 'accounts', ellipsis: true },
          ]}
        />
      </Drawer>

      {/* 笔记记录抽屉 */}
      <Drawer
        title={`${noteAccount?.nickname || '账号'} · 笔记记录`}
        open={noteDrawerOpen}
        onClose={() => setNoteDrawerOpen(false)}
        width={1060}
        extra={
          <Space>
            <Button onClick={() => setNoteDrawerTab('notes')}>笔记记录</Button>
            <Button type="primary" icon={<ThunderboltOutlined />} onClick={() => setNoteDrawerTab('plan')}>内容计划</Button>
            <Button icon={<ThunderboltOutlined />} onClick={() => { setNoteDrawerTab('notes'); doAnalyze(); }} loading={analyzing}>AI 分析</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openNoteCreate}>添加笔记</Button>
          </Space>
        }
      >
        <Tabs
          activeKey={noteDrawerTab}
          onChange={(key) => setNoteDrawerTab(key as 'notes' | 'plan')}
          size="small"
          items={[
            {
              key: 'notes',
              label: '笔记记录',
              children: (
                <>
        {analysis && (
          <div style={{ background: '#f6ffed', border: '1px solid #b7eb8f', borderRadius: 8, padding: 12, marginBottom: 12 }}>
            <Text strong style={{ color: '#389e0d' }}>AI 分析报告</Text>
            <Row gutter={8} style={{ marginTop: 8 }}>
              <Col span={6}><Statistic title="笔记数" value={analysis.summary?.noteCount ?? 0} /></Col>
              <Col span={6}><Statistic title="总曝光" value={analysis.summary?.totalExposure ?? 0} /></Col>
              <Col span={6}><Statistic title="总浏览" value={analysis.summary?.totalViews ?? 0} /></Col>
              <Col span={6}><Statistic title="平均浏览" value={analysis.summary?.avgViews ?? 0} /></Col>
            </Row>
            <Row gutter={8} style={{ marginTop: 4 }}>
              <Col span={6}><Statistic title="平均点击率" value={`${analysis.summary?.avgCtr ?? 0}%`} /></Col>
              <Col span={6}><Statistic title="平均互动率" value={`${analysis.summary?.avgInteractionRate ?? 0}%`} /></Col>
              <Col span={6}><Statistic title="平均涨粉率" value={`${analysis.summary?.avgFollowRate ?? 0}%`} /></Col>
              <Col span={6}><Statistic title="平均私信率" value={`${analysis.summary?.avgDmRate ?? 0}%`} /></Col>
            </Row>
            <Row gutter={8} style={{ marginTop: 4 }}>
              <Col span={8}><Statistic title="首页推荐均值" value={`${analysis.summary?.avgHomeRecommendRatio ?? 0}%`} /></Col>
              <Col span={8}><Statistic title="搜索均值" value={`${analysis.summary?.avgSearchRatio ?? 0}%`} /></Col>
              <Col span={8}><Statistic title="个人主页均值" value={`${analysis.summary?.avgProfileRatio ?? 0}%`} /></Col>
            </Row>
            <Divider style={{ margin: '8px 0' }} />
            {analysis.aiAdvice && (
              <>
                <Text strong style={{ color: BRAND.primary }}>AI 建议</Text>
                <div style={{ whiteSpace: 'pre-wrap', background: BG.container, border: '1px solid #e6f4ff', borderRadius: 6, padding: 8, marginTop: 6 }}>
                  {analysis.aiAdvice}
                </div>
                <Divider style={{ margin: '8px 0' }} />
              </>
            )}
            <List
              size="small"
              dataSource={analysis.conclusions || []}
              renderItem={(c: string) => <List.Item style={{ padding: '4px 0' }}><Text>• {c}</Text></List.Item>}
            />
            {Array.isArray(analysis.evaluation) && analysis.evaluation.length > 0 && (
              <>
                <Divider style={{ margin: '8px 0' }} />
                <Text strong style={{ color: '#d46b08' }}>判级明细（48 小时底线）</Text>
                <div style={{ marginTop: 6 }}>
                  {analysis.evaluation.map((e: any) => (
                    <div key={e.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 4 }}>
                      <Tag color={e.level === 'red' ? 'red' : e.level === 'orange' ? 'orange' : e.level === 'blue' ? 'blue' : 'green'} style={{ margin: 0, flexShrink: 0 }}>{e.tier}</Tag>
                      <Text style={{ fontSize: 12, lineHeight: '20px' }}>
                        <b>{e.label}</b> {e.value != null ? `${e.value}%` : '-'}：{e.hint}
                      </Text>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {overdueFailingIds.size > 0 && (
          <div style={{ background: '#fff1f0', border: '1px solid #ffa39e', borderRadius: 8, padding: '8px 12px', marginBottom: 8 }}>
            <Text strong style={{ color: SEMANTIC.dangerDeep }}>⚠️ 有 {overdueFailingIds.size} 条笔记已发布超 48 小时仍在淘汰档，建议换封面/标题重写（下方已标红）。</Text>
          </div>
        )}
        <AutoFilterTable
          scroll={{ x: 1717 }}
          rowKey="id"
          size="small"
          loading={notesLoading}
          pagination={false}
          dataSource={notes}
          rowClassName={(r: TrafficNoteItem) => overdueFailingIds.has(r.id) ? 'note-row-danger' : ''}
          locale={{ emptyText: '还没有笔记，点右上角「添加笔记」录入' }}
          columns={[
            { title: '发布时间', dataIndex: 'publishDate', width: 90, render: (v: string) => v ? dayjs(v).format('MM-DD') : '-' },
            { title: '标题', dataIndex: 'title', width: 150, render: (v: string) => v || '-' },
            { title: '状态', key: '__status', width: 62, fixed: 'left' as const, render: (_: unknown, r: TrafficNoteItem) =>
              overdueFailingIds.has(r.id) ? <Tag color="red">待优化</Tag> : <Tag color="green">正常</Tag> },
            { title: '曝光', dataIndex: 'exposure', width: 70, render: (v: number) => v ?? '-' },
            { title: '观看', dataIndex: 'views', width: 70, render: (v: number) => v ?? '-' },
            { title: '点击率', dataIndex: 'clickRate', width: 65, render: (v: number) => v != null ? `${v}%` : '-' },
            { title: '互动率', dataIndex: 'interactionRate', width: 65, render: (v: number) => v != null ? `${v}%` : '-' },
            { title: '涨粉率', dataIndex: 'followRatio', width: 65, render: (v: number) => v != null ? `${v}%` : '-' },
            { title: '私信率', dataIndex: 'dmRate', width: 65, render: (v: number) => v != null ? `${v}%` : '-' },
            { title: '阅读完成率', dataIndex: 'readCompletionRate', width: 80, render: (v: number) => v != null ? `${v}%` : '-' },
            { title: '点赞', dataIndex: 'likes', width: 55, render: (v: number) => v ?? '-' },
            { title: '评论', dataIndex: 'comments', width: 55, render: (v: number) => v ?? '-' },
            { title: '收藏', dataIndex: 'favorites', width: 55, render: (v: number) => v ?? '-' },
            { title: '首页推荐', dataIndex: 'homeRecommendRatio', width: 70, render: (v: number) => v != null ? `${v}%` : '-' },
            { title: '搜索', dataIndex: 'searchRatio', width: 60, render: (v: number) => v != null ? `${v}%` : '-' },
            { title: '个人主页', dataIndex: 'profileRatio', width: 70, render: (v: number) => v != null ? `${v}%` : '-' },
            { title: '搜索热词', dataIndex: 'searchKeywords', width: 130, render: (v: any) => formatSearchList(v, 'word') },
            { title: '城市分布', dataIndex: 'cityDist', width: 120, render: (v: any) => formatSearchList(v, 'city') },
            { title: '兴趣分布', dataIndex: 'interests', width: 100, render: (v: any) => formatSearchList(v, 'interest') },
            { title: '备注', dataIndex: 'note', width: 130, render: (v: string) => v || '-' },
            {
              title: '操作', key: 'actions', width: 90, fixed: 'right' as const,
              render: (_: unknown, r: TrafficNoteItem) => (
                <Space size={4}>
                  <Button size="small" style={{ fontSize: 9 }} onClick={() => openNoteEdit(r)}>编辑</Button>
                  <Popconfirm title="删除这条笔记？" onConfirm={async () => { await trafficAccountApi.removeNote(r.id); loadNotes(noteAccount!.id); }}>
                    <Button size="small" danger style={{ fontSize: 9 }}>删除</Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
                </>
              ),
            },
            {
              key: 'plan',
              label: '内容计划',
              children: (
                <div>
                  <Card
                    size="small"
                    title="📅 账号计划表"
                    extra={
                      <Space>
                        <Button icon={<ThunderboltOutlined />} onClick={() => openPlanGenerator(noteAccount)}>打开计划表生成器</Button>
                      </Space>
                    }
                  >
                    <Text type="secondary">
                      按账号关键词生成「账号 × 7 天」计划表，得到标题、文案、话题、封面构图和配图建议。可先粘贴对标笔记 JSON 拆解爆款规律。
                    </Text>
                    {planResult?.rows?.length > 0 && (
                      <div style={{ marginTop: 8 }}>
                        <Text strong style={{ color: BRAND.primary }}>最近已生成 {planResult.rows.length} 条计划</Text>
                        <Button size="small" style={{ marginLeft: 8 }} onClick={copyPlanTable} icon={<CopyOutlined />}>复制整表</Button>
                      </div>
                    )}
                  </Card>

                  <Card size="small" title="📋 文案模板（三角洲陪玩）" style={{ marginTop: 12 }}>
                    <Tabs
                      size="small"
                      defaultActiveKey={noteAccount?.accountRole || NOTE_TEMPLATES[0].role}
                      items={NOTE_TEMPLATES.map((t) => ({
                        key: t.role,
                        label: t.role,
                        children: (
                          <div style={{ fontSize: 13, lineHeight: 1.9 }}>
                            <Text strong>标题模板</Text>
                            <ul style={{ paddingLeft: 18, margin: '4px 0 12px' }}>
                              {t.titles.map((x) => <li key={x}><Text copyable style={{ whiteSpace: 'normal' }}>{x}</Text></li>)}
                            </ul>
                            <Text strong>封面文案</Text>
                            <ul style={{ paddingLeft: 18, margin: '4px 0 12px' }}>
                              {t.coverTexts.map((x) => <li key={x}><Text copyable style={{ whiteSpace: 'normal' }}>{x}</Text></li>)}
                            </ul>
                            <Text strong>正文结构</Text>
                            <ul style={{ paddingLeft: 18, margin: '4px 0 12px' }}>
                              {t.body.map((x) => <li key={x}>{x}</li>)}
                            </ul>
                            <Text strong>标签</Text>
                            <div style={{ marginTop: 4 }}><Text copyable>{t.tags}</Text></div>
                          </div>
                        ),
                      }))}
                    />
                  </Card>
                </div>
              ),
            },
          ]}
        />
      </Drawer>

      {/* 账号计划表：对标笔记 + 内容排版生成器 */}
      <Modal
        title="账号计划表（对标笔记 + 内容排版生成器）"
        open={planOpen}
        onCancel={() => setPlanOpen(false)}
        footer={null}
        width={1180}
        destroyOnClose
      >
        <div style={{ marginTop: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <Text strong style={{ flexShrink: 0 }}>选择小红书账号</Text>
            <Select
              mode="multiple"
              style={{ flex: 1 }}
              value={planAccountIds}
              placeholder="默认当前账号，可一次选多个账号生成矩阵计划"
              options={planableAccounts.map((a) => ({
                value: a.id,
                label: `${a.code || '未编号'} ${a.nickname}${a.extra?.keywords ? `（${a.extra.keywords}）` : ''}`,
              }))}
              onChange={(vals: string[]) => {
                setPlanAccountIds(vals);
                setPlanKeywordsMap((prev) => {
                  const next = { ...prev };
                  vals.forEach((id) => {
                    if (!next[id]) {
                      const acc = items.find((it) => it.id === id);
                      next[id] = acc?.extra?.keywords || '';
                    }
                  });
                  return next;
                });
              }}
            />
          </div>

          {selectedPlanAccounts.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <Text type="secondary">按账号顺序填写关键词，生成时会一一对应到下面账号：</Text>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginTop: 8 }}>
                {selectedPlanAccounts.map((acc, idx) => (
                  <div key={acc.id} style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: 8 }}>
                    <Text strong style={{ fontSize: 12 }}>
                      {idx + 1}. {acc.code || '未编号'} {acc.nickname}
                    </Text>
                    {acc.accountRole && <Tag style={{ marginLeft: 6 }}>{acc.accountRole}</Tag>}
                    <Input
                      style={{ marginTop: 6 }}
                      placeholder="例如 三角洲散陪"
                      value={planKeywordsMap[acc.id] || ''}
                      onChange={(e) => setPlanKeywordsMap((prev) => ({ ...prev, [acc.id]: e.target.value }))}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <Divider orientation="left" plain style={{ margin: '8px 0' }}>对标笔记导入</Divider>
          {/* 没有插件就没法采对标笔记：下载地址 + 装法就放在这个框上面（老板 2026-10-02） */}
          <CollectorPluginHint />
          <Input.TextArea
            value={planBenchmarkJson}
            onChange={(e) => setPlanBenchmarkJson(e.target.value)}
            placeholder="把「陪玩对标笔记采集器」里复制的对标笔记 JSON 原样粘贴到这里。不贴也可以，系统会用安全模板生成。"
            autoSize={{ minRows: 4, maxRows: 9 }}
          />

          <Space style={{ marginTop: 12 }} wrap>
            <Button icon={<ThunderboltOutlined />} loading={planAnalyzing} onClick={analyzePlanBenchmark}>
              先拆解建议
            </Button>
            <Button type="primary" icon={<ThunderboltOutlined />} loading={planGenerating} onClick={generateAccountPlan}>
              确认生成计划
            </Button>
            {planResult?.rows?.length > 0 && (
              <Button icon={<CopyOutlined />} onClick={copyPlanTable}>
                复制整表
              </Button>
            )}
          </Space>

          {planBenchmarkSummary && (
            <div style={{ marginTop: 12, padding: 12, background: '#f6ffed', border: '1px solid #b7eb8f', borderRadius: 8 }}>
              <Text strong style={{ color: '#389e0d' }}>已拆解出的爆款规律</Text>
              {planBenchmarkAnalysis ? (
                <div style={{ marginTop: 8, fontSize: 13, lineHeight: 1.8 }}>
                  {[
                    ['标题公式', planBenchmarkAnalysis.titleFormulas],
                    ['开头钩子', planBenchmarkAnalysis.openingHooks],
                    ['正文结构', planBenchmarkAnalysis.bodyStructure],
                    ['封面特点', planBenchmarkAnalysis.coverFeatures],
                    ['话题选择', planBenchmarkAnalysis.topics],
                    ['建议长尾词', planBenchmarkAnalysis.keywords],
                    ['下一步建议', planBenchmarkAnalysis.suggestions],
                  ].map(([label, items]: any) =>
                    Array.isArray(items) && items.length ? (
                      <div key={label}>
                        <Text strong>{label}：</Text>
                        {items.join('；')}
                      </div>
                    ) : null,
                  )}
                </div>
              ) : (
                <div style={{ marginTop: 8, whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.8 }}>
                  {planBenchmarkSummary}
                </div>
              )}
            </div>
          )}

          {planGenerating && (
            <div style={{ marginTop: 12 }}>
              <Progress percent={50} status="active" showInfo={false} />
              <Text type="secondary">正在生成计划表，请勿关闭页面，通常需要 1—5 分钟。</Text>
            </div>
          )}

          {planResult?.rows?.length > 0 && (
            <>
              <Divider orientation="left" plain style={{ margin: '12px 0 8px' }}>每日计划表</Divider>
              {planResult.audit && !planResult.audit.clean && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 8 }}
                  message={`发现 ${planResult.audit.bannedWordCount || 0} 条风险项、${planResult.audit.duplicatePairs?.length || 0} 条重复，建议先调整后再发布`}
                />
              )}
              <AutoFilterTable
                rowKey={(r: any) => `${r.accountNo}-${r.day}-${r.index}`}
                size="small"
                pagination={false}
                scroll={{ x: 1600, y: 480 }}
                dataSource={planResult.rows || []}
                columns={[
                  {
                    title: '账号', key: 'account', width: 150, fixed: 'left' as const,
                    render: (_: unknown, r: any) => {
                      const acc = accountForPlanRow(r);
                      return acc ? (
                        <span style={{ whiteSpace: 'nowrap' }}>
                          {acc.code ? `${acc.code} ` : ''}{acc.nickname}
                        </span>
                      ) : (r.accountNo || r.index);
                    },
                  },
                  { title: '星期', dataIndex: 'day', width: 58 },
                  { title: '核心长尾词', dataIndex: 'targetKeyword', width: 135 },
                  { title: '人设/方向', dataIndex: 'persona', width: 130 },
                  { title: '建议时间', dataIndex: 'suggestedTime', width: 100 },
                  { title: '标题', dataIndex: 'title', width: 200, render: (v: string) => <Text copyable style={{ whiteSpace: 'normal' }}>{v || '-'}</Text> },
                  { title: '文案', dataIndex: 'body', width: 340, render: (v: string) => <span style={{ whiteSpace: 'pre-wrap' }}>{v || '-'}</span> },
                  { title: '话题', dataIndex: 'topics', width: 180, render: (v: string) => <Text copyable style={{ whiteSpace: 'normal' }}>{v || '-'}</Text> },
                  { title: '封面构图', dataIndex: 'coverPlan', width: 230, render: (v: string) => v || '-' },
                  { title: '配图建议', dataIndex: 'imagePlan', width: 200, render: (v: string) => v || '-' },
                  {
                    title: '操作', key: 'action', width: 86, fixed: 'right' as const,
                    render: (_: unknown, r: any) => (
                      <Button size="small" type="primary" onClick={() => applyPlanRow(r)}>录入笔记</Button>
                    ),
                  },
                ]}
              />
            </>
          )}
        </div>
      </Modal>

      {/* 笔记编辑/新增 */}
      <Modal
        title={editingNote ? '编辑笔记' : '添加笔记'}
        open={noteModalOpen}
        onCancel={() => setNoteModalOpen(false)}
        onOk={submitNote}
        confirmLoading={noteSubmitting}
        width={720}
        destroyOnClose
      >
        <Form form={noteForm} layout="vertical" onPaste={onNotePaste} onValuesChange={(_c, all) => setLiveNoteValues(all)}>
          <PasteImageBox onFiles={(files) => handleRecognizeFile(files[0])} style={{ marginBottom: 12 }}>
            <Space size={8} align="center" wrap>
              <Button icon={<CameraOutlined />} onClick={() => noteFileInputRef.current?.click()} loading={recognizing}>上传截图识别</Button>
              <Text type="secondary">点一下这里再 Ctrl+V 粘贴小红书数据截图，自动填曝光/浏览/点赞等字段（也可以点左边从文件夹选）</Text>
            </Space>
            <input
              ref={noteFileInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleRecognizeFile(f); e.target.value = ''; }}
            />
          </PasteImageBox>
          {liveEval.length > 0 && (
            <div style={{ marginBottom: 12, padding: '8px 12px', background: '#fffbe6', border: '1px solid #ffe58f', borderRadius: 8 }}>
              <Text strong style={{ fontSize: 12 }}>📊 实时判级（48 小时数据，低于及格线标红）</Text>
              <div style={{ marginTop: 6 }}>
                {liveEval.map((e) => (
                  <div key={e.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 4 }}>
                    <Tag color={e.level === 'red' ? 'red' : e.level === 'orange' ? 'orange' : e.level === 'blue' ? 'blue' : 'green'} style={{ margin: 0, flexShrink: 0 }}>{e.tier}</Tag>
                    <Text style={{ fontSize: 12, lineHeight: '20px' }}>
                      <b>{e.label}</b> {e.value != null ? `${e.value}%` : '-'}：{e.hint}
                    </Text>
                  </div>
                ))}
              </div>
            </div>
          )}
          <Row gutter={12}>
            <Col span={8}><Form.Item name="publishDate" label="发布时间"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={16}><Form.Item name="title" label="笔记标题 / 链接"><Input placeholder="笔记标题或链接" /></Form.Item></Col>
          </Row>

          <Divider orientation="left" plain style={{ margin: '6px 0' }}>数据概览</Divider>
          <Row gutter={12}>
            <Col span={6}><Form.Item name="exposure" label="曝光量"><InputNumber style={{ width: '100%' }} min={0} /></Form.Item></Col>
            <Col span={6}><Form.Item name="views" label="观看量"><InputNumber style={{ width: '100%' }} min={0} /></Form.Item></Col>
            <Col span={6}><Form.Item name="clickRate" label="点击率"><InputNumber suffix="%" style={{ width: '100%' }} min={0} max={100} step={0.1} /></Form.Item></Col>
            <Col span={6}><Form.Item name="interactionRate" label="互动率"><InputNumber suffix="%" style={{ width: '100%' }} min={0} max={100} step={0.1} /></Form.Item></Col>
            <Col span={6}><Form.Item name="followRatio" label="涨粉率"><InputNumber suffix="%" style={{ width: '100%' }} min={0} max={100} step={0.01} /></Form.Item></Col>
            <Col span={6}><Form.Item name="dmRate" label="私信率"><InputNumber suffix="%" style={{ width: '100%' }} min={0} max={100} step={0.01} /></Form.Item></Col>
            <Col span={6}><Form.Item name="readCompletionRate" label="阅读完成率"><InputNumber suffix="%" style={{ width: '100%' }} min={0} max={100} step={0.1} /></Form.Item></Col>
            <Col span={6}><Form.Item name="likes" label="点赞量"><InputNumber style={{ width: '100%' }} min={0} /></Form.Item></Col>
            <Col span={6}><Form.Item name="comments" label="评论量"><InputNumber style={{ width: '100%' }} min={0} /></Form.Item></Col>
            <Col span={6}><Form.Item name="favorites" label="收藏量"><InputNumber style={{ width: '100%' }} min={0} /></Form.Item></Col>
          </Row>

          <Divider orientation="left" plain style={{ margin: '6px 0' }}>流量分析</Divider>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="homeRecommendRatio" label="首页推荐"><InputNumber suffix="%" style={{ width: '100%' }} min={0} max={100} step={0.1} /></Form.Item></Col>
            <Col span={8}><Form.Item name="searchRatio" label="搜索"><InputNumber suffix="%" style={{ width: '100%' }} min={0} max={100} step={0.1} /></Form.Item></Col>
            <Col span={8}><Form.Item name="profileRatio" label="个人主页"><InputNumber suffix="%" style={{ width: '100%' }} min={0} max={100} step={0.1} /></Form.Item></Col>
            <Col span={24}><Form.Item name="searchKeywords" label="搜索热词（10个+占比）"><SearchListInput nameKey="word" count={10} /></Form.Item></Col>
          </Row>

          <Divider orientation="left" plain style={{ margin: '6px 0' }}>观众分析</Divider>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="cityDist" label="城市分布（5个+占比）"><SearchListInput nameKey="city" count={5} /></Form.Item></Col>
            <Col span={12}><Form.Item name="interests" label="兴趣分布（2个+占比）"><SearchListInput nameKey="interest" count={2} /></Form.Item></Col>
            <Col span={24}><Form.Item name="note" label="文案 / 话题 / 备注"><Input.TextArea rows={4} placeholder="这里可以放生成的文案、话题，或这条笔记的备注" /></Form.Item></Col>
          </Row>
        </Form>
      </Modal>

      {/* 列设置：添加列 + 左右移动 */}
      <Modal title="列设置" open={colModalOpen} onCancel={() => setColModalOpen(false)} footer={null} width={520}>
        <div style={{ marginTop: 12 }}>
          <Space style={{ width: '100%', marginBottom: 12 }}>
            <Input value={newColLabel} onChange={(e) => setNewColLabel(e.target.value)} onPressEnter={addColumn} placeholder="新列名称" style={{ width: 220 }} />
            <Button type="primary" icon={<PlusOutlined />} onClick={addColumn}>添加列</Button>
          </Space>
          <div style={{ maxHeight: 420, overflowY: 'auto' }}>
            {columns.map((c, i) => (
              <div key={c.key} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid #f0f0f0' }}>
                <Text style={{ flex: 1 }}>{c.label}{c.custom ? <Tag color="cyan" style={{ marginLeft: 8 }}>自定义</Tag> : null}</Text>
                <Space size={4}>
                  <Button size="small" icon={<LeftOutlined />} disabled={i === 0} onClick={() => moveColumn(i, -1)} />
                  <Button size="small" icon={<RightOutlined />} disabled={i === columns.length - 1} onClick={() => moveColumn(i, 1)} />
                  {c.custom && <Button size="small" danger icon={<DeleteOutlined />} onClick={() => removeColumn(c.key)} />}
                </Space>
              </div>
            ))}
          </div>
          <Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
            字段按固定的几大列分组显示（账号 / 流量 / 昵称 / 网络 / 时间 / 风险 / 资料 / 备注）；删掉某个字段它就不显示，新加的字段排在该组末尾，自定义列单独成列。
          </Text>
        </div>
      </Modal>

      {/* 打法指南 */}
      <Modal title="📖 打法指南（三角洲陪玩 · 小红书图文矩阵）" open={guideOpen} onCancel={() => setGuideOpen(false)} footer={null} width={720}>
        {guideEditing ? (
          <>
            <Input.TextArea
              value={guideDraft}
              onChange={(e) => setGuideDraft(e.target.value)}
              autoSize={{ minRows: 18, maxRows: 30 }}
              placeholder="输入打法指南内容，支持换行"
            />
            <div style={{ marginTop: 12, textAlign: 'right' }}>
              <Space>
                <Button onClick={() => setGuideEditing(false)}>取消</Button>
                <Button type="primary" loading={guideSaving} onClick={saveGuide}>保存</Button>
              </Space>
            </div>
          </>
        ) : (
          <>
            {canEditGuide && (
              <div style={{ textAlign: 'right', marginBottom: 8 }}>
                <Button size="small" type="primary" onClick={startGuideEdit}>编辑</Button>
              </div>
            )}
            <div style={{ fontSize: 13, lineHeight: 1.9, whiteSpace: 'pre-wrap', maxHeight: '70vh', overflowY: 'auto' }}>
              {playGuide || '暂无内容'}
            </div>
          </>
        )}
      </Modal>

      {/* 文案模板 */}
      <Modal title="📋 文案模板（三角洲陪玩）" open={templateOpen} onCancel={() => setTemplateOpen(false)} footer={null} width={720}>
        <Tabs
          size="small"
          defaultActiveKey={noteAccount?.accountRole || NOTE_TEMPLATES[0].role}
          items={NOTE_TEMPLATES.map((t) => ({
            key: t.role,
            label: t.role,
            children: (
              <div style={{ fontSize: 13, lineHeight: 1.9, maxHeight: '60vh', overflowY: 'auto' }}>
                <Text strong>标题模板（点右侧复制）</Text>
                <ul style={{ paddingLeft: 18, margin: '4px 0 12px' }}>
                  {t.titles.map((x) => <li key={x}><Text copyable style={{ whiteSpace: 'normal' }}>{x}</Text></li>)}
                </ul>
                <Text strong>封面文案</Text>
                <ul style={{ paddingLeft: 18, margin: '4px 0 12px' }}>
                  {t.coverTexts.map((x) => <li key={x}><Text copyable style={{ whiteSpace: 'normal' }}>{x}</Text></li>)}
                </ul>
                <Text strong>正文结构（3-6 张图）</Text>
                <ul style={{ paddingLeft: 18, margin: '4px 0 12px' }}>
                  {t.body.map((x) => <li key={x}>{x}</li>)}
                </ul>
                <Text strong>标签</Text>
                <div style={{ marginTop: 4 }}><Text copyable>{t.tags}</Text></div>
              </div>
            ),
          }))}
        />
      </Modal>

      <Modal
        open={!!riskGallery}
        onCancel={() => setRiskGallery(null)}
        footer={null}
        width={820}
        centered
        zIndex={3000}
        getContainer={() => document.body}
        title={riskGallery ? `截图 ${riskGallery.index + 1} / ${riskGallery.urls.length}` : '截图'}
      >
        {riskGallery && (
          <div style={{ textAlign: 'center' }}>
            <div
              style={{ maxHeight: '70vh', overflow: 'auto', border: '1px solid #f0f0f0', borderRadius: 6 }}
              onWheel={(e) => {
                if (!e.ctrlKey && !e.metaKey) return;
                e.preventDefault();
                setRiskGalleryZoom((z) => Math.min(4, Math.max(0.5, Number((z + (e.deltaY < 0 ? 0.2 : -0.2)).toFixed(1)))));
              }}
            >
              <img
                src={riskGallery.urls[riskGallery.index]}
                alt="风险截图"
                style={{
                  display: 'block',
                  margin: '0 auto',
                  width: `${Math.round(riskGalleryZoom * 100)}%`,
                  maxWidth: 'none',
                  height: 'auto',
                  borderRadius: 6,
                  transition: 'width .15s',
                }}
              />
            </div>
            <div style={{ marginTop: 12, display: 'flex', justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
              <Button
                disabled={riskGallery.index <= 0}
                onClick={() => setRiskGallery((g) => g ? { ...g, index: Math.max(0, g.index - 1) } : g)}
              >
                ← 上一张
              </Button>
              <Button
                disabled={riskGallery.index >= riskGallery.urls.length - 1}
                onClick={() => setRiskGallery((g) => g ? { ...g, index: Math.min(g.urls.length - 1, g.index + 1) } : g)}
              >
                下一张 →
              </Button>
              <Button onClick={() => setRiskGalleryZoom((z) => Math.max(0.5, Number((z - 0.2).toFixed(1))))}>缩小 −</Button>
              <Button onClick={() => setRiskGalleryZoom((z) => Math.min(4, Number((z + 0.2).toFixed(1))))}>放大 ＋</Button>
              <Button onClick={() => setRiskGalleryZoom(1)}>{Math.round(riskGalleryZoom * 100)}%</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default TrafficAccountPage;



