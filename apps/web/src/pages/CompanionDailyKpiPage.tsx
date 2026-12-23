import React from 'react';
import PageHeader from '../components/PageHeader';
import DailyKpiPanel from '../components/DailyKpiPanel';

/**
 * 陪玩端「每日数据」：和管理端运营看板里的「每日数据」用同一个 DailyKpiPanel 组件、同一份接口，
 * 陪玩端只显示自己的数据（服务端按角色强制范围）。
 */
const CompanionDailyKpiPage: React.FC = () => (
  <div>
    <PageHeader
      title="每日数据"
      subtitle="与管理端统计同源同口径：按营业日（每天 12:00 换日）统计，只显示你自己的数据；点某一天可看明细。"
    />
    <DailyKpiPanel title="每日数据（营业日 12:00 为界）" />
  </div>
);

export default CompanionDailyKpiPage;
