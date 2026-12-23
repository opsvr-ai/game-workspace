import http from './client';

export interface StatsFilters {
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  csUserId?: string;
  studioId?: string;
  status?: string;
  gameName?: string;
  feeStatus?: string;
  onlyCs?: boolean;
}

export const statsApi = {
  getDaily: (filters: StatsFilters) => http.get('/stats/daily', { params: filters }),
  /** 客服当班战报：每天 12:00–24:00，每个客服派单数 / 加微信数。 */
  getCsShift: (date?: string) => http.get('/stats/cs-shift', { params: date ? { date } : {} }),
};
