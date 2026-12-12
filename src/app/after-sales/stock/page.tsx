'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useWorkspace } from '@/components/WorkspaceContext';

export default function AfterSaleStockPage() {
  const router = useRouter();
  const { searchParams } = useWorkspace();
  useEffect(() => {
    const search = searchParams.get('search');
    const params = new URLSearchParams({ view: 'stock' });
    if (search) params.set('search', search);
    router.replace('/after-sales?' + params.toString());
  }, [router, searchParams]);
  return <div className="p-8 text-sm text-ink-soft">正在打开售后工作台…</div>;
}
