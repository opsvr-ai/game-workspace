import React, { useState } from 'react';
import { Card, Form, Input, Button, Typography, Upload, Row, Col} from 'antd';
import { message } from '../utils/feedback';
import { UserOutlined, LockOutlined, CameraOutlined } from '@ant-design/icons';
import { authApi } from '../api/client';
import PasteImageBox from '../components/PasteImageBox';
import CompanionGameProfileCard from '../components/CompanionGameProfileCard';
import OrderNotifySettingsPanel from '../components/OrderNotifySettingsPanel';
import { compressImage } from '../utils/imageCompress';
import { BRAND, TEXT } from '../styles/tokens';
import PageHeader from '../components/PageHeader';
import { useAuthStore } from '../stores/authStore';

const { Text } = Typography;

const ProfilePage: React.FC = () => {
  const [pwdLoading, setPwdLoading] = useState(false);
  const [nameLoading, setNameLoading] = useState(false);
  const [avatarLoading, setAvatarLoading] = useState(false);
  const [appPwdLoading, setAppPwdLoading] = useState(false);
  const [pwdForm] = Form.useForm();
  const [nameForm] = Form.useForm();
  const [appPwdForm] = Form.useForm();
  // 版本信息：客户端版本 / 前端构建 / 服务器地址。
  // 以前这些数字常驻在左侧菜单底部和头像上，属于噪音，统一收进这里，排障时再来查。
  const [appVersion, setAppVersion] = useState('');
  const [webBuild, setWebBuild] = useState('');
  const [serverUrl, setServerUrl] = useState('');

  React.useEffect(() => {
    const api = (window as any).electronAPI;
    api?.getAppVersion?.().then((v: string) => setAppVersion(v || '')).catch(() => {});
    api?.getServerUrl?.().then((v: string) => setServerUrl(v || '')).catch(() => {});
    try {
      setWebBuild(localStorage.getItem('webBuildId') || '');
    } catch {
      /* 隐私模式下读不到就算了 */
    }
  }, []);

  // 头像 / 昵称 / 角色以登录态为准；以前只读 sessionStorage.user，
  // 登录后没写这个键就会显示「未知用户」，店长也看不到「修改客户端管理员密码」。
  const storeUser = useAuthStore((s) => s.user);
  let sessionUser: any = null;
  try {
    const userStr = sessionStorage.getItem('user');
    sessionUser = userStr ? JSON.parse(userStr) : null;
  } catch {
    sessionUser = null;
  }
  const user = storeUser || sessionUser;
  // 客户端管理员密码（托盘退出 / 锁屏解锁）必须由店长 / 老板设置，陪玩自己不能改。
  const canManageClientPassword = user?.role === 'ADMIN' || user?.role === 'OWNER';
  const avatarUrl = user?.avatar
    ? `/uploads/avatars/${user.avatar}?v=${user.avatar}`
    : null;

  const reloadUser = async () => {
    const { data: meData } = await authApi.me();
    sessionStorage.setItem('user', JSON.stringify(meData.data));
    window.location.reload();
  };

  const handleResetAppPassword = async () => {
    try {
      const values = await appPwdForm.validateFields(['newPassword', 'confirmPassword']);
      setAppPwdLoading(true);
      await authApi.resetClientAdminPassword(values.newPassword);
      try { await (window as any).electronAPI?.refreshClientAdminPassword?.(); } catch {}
      message.success('客户端管理员密码已重设，全店生效');
      appPwdForm.resetFields();
    } catch (err: any) {
      if (err?.errorFields) return;
      message.error(err?.response?.data?.message || '重设失败');
    } finally {
      setAppPwdLoading(false);
    }
  };

  const handleChangePassword = async () => {
    try {
      const values = await pwdForm.validateFields();
      setPwdLoading(true);
      await authApi.changePassword(values.oldPassword, values.newPassword);
      // 陪玩端改密后，把本机“记住的账号密码”同步成新密码：
      // 否则下次刷新令牌失效时，还会拿旧密码自动登录、被拒绝。
      try {
        if (user?.username) {
          await (window as any).electronAPI?.saveCredentials?.({
            username: user.username,
            password: values.newPassword,
          });
        }
      } catch {}
      message.success('密码已修改，下次登录请使用新密码');
      pwdForm.resetFields();
    } catch (err: any) {
      if (err?.errorFields) return;
      message.error(err?.response?.data?.message || '修改失败');
    } finally {
      setPwdLoading(false);
    }
  };

  const handleChangeAppPassword = async () => {
    try {
      const values = await appPwdForm.validateFields();
      setAppPwdLoading(true);
      // 统一存服务端，全店电脑同步；本机再拉一次哈希，立即可用。
      await authApi.setClientAdminPassword(values.oldPassword, values.newPassword);
      try { await (window as any).electronAPI?.refreshClientAdminPassword?.(); } catch {}
      message.success('客户端管理员密码已修改，全店生效');
      appPwdForm.resetFields();
    } catch (err: any) {
      if (err?.errorFields) return;
      message.error(err?.response?.data?.message || '修改失败');
    } finally {
      setAppPwdLoading(false);
    }
  };

  const handleUpdateName = async () => {
    try {
      const values = await nameForm.validateFields();
      setNameLoading(true);
      await authApi.updateProfile(values.displayName || '');
      message.success('名字已更新');
      await reloadUser();
    } catch (err: any) {
      if (err?.errorFields) return;
      message.error(err?.response?.data?.message || '更新失败');
    } finally {
      setNameLoading(false);
    }
  };

  const beforeUpload = async (file: File) => {
    const isImage = file.type.match(/^image\/(jpeg|png|webp)$/);
    if (!isImage) { message.error('仅支持 JPG/PNG/WEBP 格式'); return false; }
    // 粘贴/拖进来的截图动辄好几兆，先压一下，免得被 2MB 限制挡回去。
    let target = file;
    try {
      target = await compressImage(file);
    } catch (err: any) {
      message.error(err?.message || '图片读取失败，请把图片另存到桌面后再试');
      return false;
    }
    if (target.size / 1024 / 1024 > 2) { message.error('图片不能超过 2MB'); return false; }
    setAvatarLoading(true);
    try {
      await authApi.uploadAvatar(target);
      message.success('头像已更新');
      await reloadUser();
    } catch (err: any) {
      message.error(err?.response?.data?.message || '上传失败');
    } finally {
      setAvatarLoading(false);
    }
    return false;
  };

  return (
    <div style={{ maxWidth: 600, margin: '0 auto' }}>
      <PageHeader title="个人设置" subtitle="头像、昵称与登录密码" />

      {/* Avatar Card */}
      <Card size="small" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
          <div style={{
            width: 72, height: 72, borderRadius: '50%',
            background: avatarUrl ? `url(${avatarUrl}) center/cover` : BRAND.primary,
            display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          }}>
            {!avatarUrl && (
              <Text style={{ color: TEXT.inverse, fontSize: 28, fontWeight: 700 }}>
                {(user?.displayName || user?.username || '?')[0].toUpperCase()}
              </Text>
            )}
          </div>
          <div>
            <Text strong style={{ fontSize: 16 }}>
              {user?.displayName || user?.username || '未知用户'}
            </Text>
            <div style={{ marginTop: 4 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                @{user?.username} · {user?.role}
              </Text>
            </div>
            <PasteImageBox
              onFile={beforeUpload}
              style={{ marginTop: 8 }}
              hint="点一下这里，直接 Ctrl+V 粘贴头像图"
            >
              <Upload showUploadList={false} beforeUpload={beforeUpload} accept="image/jpeg,image/png,image/webp">
                <Button size="small" icon={React.createElement(CameraOutlined)} loading={avatarLoading}>
                  更换头像
                </Button>
              </Upload>
            </PasteImageBox>
          </div>
        </div>
      </Card>

      {/* Password Card */}
      <Card size="small" title="修改个人密码">
        <Form form={pwdForm} layout="vertical">
          <Form.Item name="oldPassword" label="旧密码" rules={[{ required: true, message: '请输入旧密码' }]}>
            <Input.Password placeholder="输入当前密码" prefix={React.createElement(LockOutlined)} />
          </Form.Item>
          <Form.Item name="newPassword" label="新密码" rules={[{ required: true, message: '请输入新密码' }, { min: 6, message: '密码至少6位' }]}>
            <Input.Password placeholder="输入新密码（至少6位）" prefix={React.createElement(LockOutlined)} />
          </Form.Item>
          <Form.Item name="confirmPassword" label="确认新密码" dependencies={['newPassword']}
            rules={[{ required: true, message: '请确认新密码' },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('newPassword') === value) return Promise.resolve();
                  return Promise.reject(new Error('两次密码不一致'));
                },
              }),
            ]}>
            <Input.Password placeholder="再次输入新密码" prefix={React.createElement(LockOutlined)} />
          </Form.Item>
          <Button type="primary" loading={pwdLoading} onClick={handleChangePassword}>修改个人密码</Button>
        </Form>
      </Card>

      {canManageClientPassword && (
        <Card size="small" title="修改客户端管理员密码" style={{ marginTop: 12 }}>
          <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
            仅店长 / 老板账号可设置。用于临时退出客户端、锁屏解锁；陪玩账号不能修改。
            默认密码 123456，请在这台陪玩电脑上用你的店长 / 老板账号登录后改掉。
          </Text>
          <Form form={appPwdForm} layout="vertical">
            <Form.Item name="oldPassword" label="旧管理员密码" rules={[{ required: true, message: '请输入旧密码' }]}>
              <Input.Password placeholder="输入旧密码" />
            </Form.Item>
            <Form.Item name="newPassword" label="新管理员密码" rules={[{ required: true, message: '请输入新密码' }, { min: 4, message: '至少4位' }]}>
              <Input.Password placeholder="输入新密码（至少4位）" />
            </Form.Item>
            <Form.Item name="confirmPassword" label="确认新密码" dependencies={['newPassword']}
              rules={[{ required: true, message: '请确认新密码' },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    if (!value || getFieldValue('newPassword') === value) return Promise.resolve();
                    return Promise.reject(new Error('两次密码不一致'));
                  },
                }),
              ]}>
              <Input.Password placeholder="再次输入新密码" />
            </Form.Item>
            <Button type="primary" loading={appPwdLoading} onClick={handleChangeAppPassword}>修改管理员密码</Button>
            <Button loading={appPwdLoading} onClick={handleResetAppPassword} style={{ marginLeft: 8 }}>旧密码忘了？直接重设</Button>
          </Form>
        </Card>
      )}

      {/* 陪玩专属：游戏资料（原 /profile-setup 页并进来，能力不丢） */}
      <CompanionGameProfileCard />

      {/* 陪玩专属：接单中弹窗开关（老板 2026-10-21：放到个人设置里，接单模式可以自己关） */}
      {user?.role === 'COMPANION' && (
        <Card size="small" title="订单弹窗" style={{ marginTop: 12 }}>
          <Text type="secondary" style={{ display: 'block', marginBottom: 10 }}>
            空闲 / 休息 / 娱乐中一律弹窗，不能关闭；只有「接单中」可以在这里关掉。
          </Text>
          <OrderNotifySettingsPanel />
        </Card>
      )}

      {/* 版本信息 */}
      <Card size="small" title="版本信息" style={{ marginTop: 12 }}>
        <Row gutter={[8, 6]}>
          <Col span={7}>
            <Text type="secondary" style={{ fontSize: 12 }}>客户端版本</Text>
          </Col>
          <Col span={17}>
            <Text style={{ fontSize: 12 }}>{appVersion || '（非客户端打开）'}</Text>
          </Col>
          <Col span={7}>
            <Text type="secondary" style={{ fontSize: 12 }}>前端构建</Text>
          </Col>
          <Col span={17}>
            <Text style={{ fontSize: 12 }}>{webBuild || '-'}</Text>
          </Col>
          <Col span={7}>
            <Text type="secondary" style={{ fontSize: 12 }}>服务器</Text>
          </Col>
          <Col span={17}>
            <Text style={{ fontSize: 12 }}>{serverUrl || window.location.origin}</Text>
          </Col>
        </Row>
        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
          反馈问题时，把这三行一起发给技术，能直接定位到是哪一版。
        </Text>
      </Card>
    </div>
  );
};

export default ProfilePage;
