import React, { useCallback, useEffect, useState } from 'react';
import { Button, Empty, Spin } from 'antd';
import http from '../api/client';
import { TEXT } from '../styles/tokens';

/**
 * 公众号「点单」菜单打开的公开 H5。
 *
 * 只显示客服考勤里「今天已上班、还没下班」的客服企业微信二维码；
 * 客服下班/换班后刷新页面就自动换人，不需要改公众号菜单。
 * 页面不再显示客服姓名，只显示后台配置的提示语 + 二维码。
 */
const OrderWechatPublicPage: React.FC = () => {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await http.get('/public/order-wechats');
      setRows(Array.isArray(data?.data) ? data.data : []);
      setUpdatedAt(new Date());
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const oldTitle = document.title;
    document.title = '蠢驴电竞 · 点单';
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => {
      document.title = oldTitle;
      clearInterval(timer);
    };
  }, [load]);

  return (
    <div
      style={{
        minHeight: '100vh',
        background:
          'radial-gradient(circle at 50% 0%, #eef1ff 0%, #f8f9ff 38%, #ffffff 100%)',
        padding: 'max(20px, env(safe-area-inset-top)) 16px 36px',
        boxSizing: 'border-box',
      }}
    >
      <div style={{ maxWidth: 520, margin: '0 auto' }}>
        {loading ? (
          <div style={{ textAlign: 'center', padding: '110px 0' }}>
            <Spin size="large" />
          </div>
        ) : rows.length === 0 ? (
          <div
            style={{
              background: '#fff',
              borderRadius: 24,
              boxShadow: '0 16px 48px rgba(26, 32, 64, .08)',
              padding: '48px 24px',
              marginTop: 24,
            }}
          >
            <Empty
              description={
                <span>
                  当前暂无值班客服
                  <br />
                  <span style={{ fontSize: 12, color: TEXT.tertiary }}>请稍后再试，或联系工作室</span>
                </span>
              }
            />
          </div>
        ) : (
          rows.map((r: any) => (
            <div
              key={r.id}
              style={{
                background: '#fff',
                borderRadius: 24,
                boxShadow: '0 16px 48px rgba(26, 32, 64, .09)',
                padding: '28px 22px 24px',
                marginBottom: 16,
                textAlign: 'center',
              }}
            >
              <div
                style={{
                  fontSize: 20,
                  fontWeight: 700,
                  color: TEXT.primary,
                  lineHeight: 1.6,
                  marginBottom: 20,
                  letterSpacing: 0.2,
                }}
              >
                {r.notice || '扫码添加客服微信'}
              </div>

              <div
                style={{
                  display: 'inline-flex',
                  padding: 10,
                  border: '1px solid #eef0f6',
                  borderRadius: 18,
                  background: '#fff',
                  boxShadow: 'inset 0 0 0 1px #fafbff',
                }}
              >
                <img
                  src={r.qrCodeUrl}
                  alt="客服微信二维码"
                  style={{
                    width: 'min(280px, 72vw)',
                    height: 'min(280px, 72vw)',
                    objectFit: 'contain',
                    borderRadius: 10,
                    background: '#fff',
                    display: 'block',
                  }}
                />
              </div>

              <div style={{ marginTop: 18, fontSize: 13, color: TEXT.tertiary, letterSpacing: 0.3 }}>
                微信扫码 · 长按识别二维码
              </div>
            </div>
          ))
        )}

        <div style={{ textAlign: 'center', marginTop: 8 }}>
          <Button
            size="small"
            style={{ borderRadius: 999, color: TEXT.secondary, borderColor: '#e7e9f2', background: 'rgba(255,255,255,.7)' }}
            onClick={() => void load()}
          >
            刷新
          </Button>
          {updatedAt && (
            <div style={{ marginTop: 8, fontSize: 11, color: TEXT.tertiary }}>
              更新于 {updatedAt.toLocaleTimeString('zh-CN', { hour12: false })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default OrderWechatPublicPage;
