export type DashboardPeriodKey = 'last7Days' | 'thisMonth' | 'lastMonth' | 'custom';

export interface DashboardPeriod {
  key: DashboardPeriodKey;
  label: string;
  dateFrom: string;
  dateTo: string;
}

export class DashboardPeriodError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DashboardPeriodError';
  }
}

function beijingDate(date: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function shiftDate(value: string, days: number) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function resolveDashboardPeriod(searchParams: URLSearchParams, now = new Date()): DashboardPeriod {
  const key = (searchParams.get('period') || 'thisMonth') as DashboardPeriodKey;
  const today = beijingDate(now);
  const monthStart = `${today.slice(0, 7)}-01`;

  if (key === 'last7Days') {
    return { key, label: '近 7 天', dateFrom: shiftDate(today, -6), dateTo: today };
  }
  if (key === 'thisMonth') {
    return { key, label: '本月', dateFrom: monthStart, dateTo: today };
  }
  if (key === 'lastMonth') {
    const previousMonthEnd = shiftDate(monthStart, -1);
    return { key, label: '上月', dateFrom: `${previousMonthEnd.slice(0, 7)}-01`, dateTo: previousMonthEnd };
  }
  if (key === 'custom') {
    const dateFrom = searchParams.get('dateFrom') || '';
    const dateTo = searchParams.get('dateTo') || '';
    if (!isDate(dateFrom) || !isDate(dateTo)) {
      throw new DashboardPeriodError('请选择有效的开始日期和结束日期');
    }
    if (dateFrom > dateTo) throw new DashboardPeriodError('开始日期不能晚于结束日期');
    return { key, label: '自选日期', dateFrom, dateTo };
  }

  throw new DashboardPeriodError('经营统计周期无效');
}
