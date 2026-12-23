import React from 'react';
import PageHeader from '../../components/PageHeader';
import CleanupSettings from '../settings/CleanupSettings';

/** 陪玩端「设置 → 电脑清理」：复用客户端已经打包好的清理能力（扫描残留 / 隔离 / 深度清理 / 媒体清理）。 */
const ComputerCleanupPage: React.FC = () => {
  return (
    <div>
      <PageHeader
        title="电脑清理"
        subtitle="清理这台电脑的已卸载软件残留、失效项和占空间的图片视频（先扫描再清理，可隔离还原）"
      />
      <CleanupSettings />
    </div>
  );
};

export default ComputerCleanupPage;
