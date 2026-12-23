import React, { useMemo } from 'react';
import { Table } from 'antd';
import type { TableProps } from 'antd';

/**
 * 全站统一表格：在不改各页面业务列的前提下，给每个有 dataIndex 的列自动加：
 * - 表头筛选漏斗（值从当前 dataSource 自动生成）
 * - 筛选下拉支持搜索
 *
 * 页面自己的总搜索框、业务筛选保持原样，不替换。
 */
function AutoFilterTable<T extends object>({ columns = [], dataSource = [], ...rest }: TableProps<T>) {
  const enhanced = useMemo(() => {
    return (columns as any[]).map((col) => {
      if (!col) return col;
      const filterDropdownProps = {
        placement: 'bottomLeft' as const,
        getPopupContainer: (trigger: HTMLElement) => trigger?.parentElement || document.body,
      };
      if (col.filters) {
        return { ...col, filterDropdownProps: { ...filterDropdownProps, ...(col.filterDropdownProps || {}) } };
      }
      if (col.children) return col;
      const dataIndex = col.dataIndex;
      const key = typeof dataIndex === 'string'
        ? dataIndex
        : Array.isArray(dataIndex)
          ? dataIndex.join('.')
          : col.key;
      if (!key || typeof key !== 'string' || key.startsWith('__')) return col;
      const values = new Set<string>();
      for (const row of (dataSource as any[]) || []) {
        const raw = key.includes('.')
          ? key.split('.').reduce((o: any, k: string) => o?.[k], row)
          : row?.[key];
        if (raw === null || raw === undefined || raw === '') continue;
        if (typeof raw === 'object') continue;
        values.add(String(raw));
      }
      if (values.size < 2 || values.size > 80) return col;
      const filters = [...values].sort().map((v) => ({
        text: v.length > 24 ? `${v.slice(0, 24)}…` : v,
        value: v,
      }));
      return {
        ...col,
        filters,
        filterSearch: true,
        filterDropdownProps,
        onFilter: (value: any, row: any) => {
          const raw = key.includes('.')
            ? key.split('.').reduce((o: any, k: string) => o?.[k], row)
            : row?.[key];
          return String(raw ?? '') === String(value);
        },
      };
    });
  }, [columns, dataSource]);

  return <Table<T> {...rest} columns={enhanced} dataSource={dataSource} />;
}

export default AutoFilterTable;
