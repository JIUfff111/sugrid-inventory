'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function TransfersPage() {
  const router = useRouter();
  useEffect(() => { router.replace('/inventory?view=transfers'); }, [router]);
  return <div className="p-8 text-sm text-ink-soft">正在打开库存工作台…</div>;
}
