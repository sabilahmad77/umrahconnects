'use client';

import { lazy, Suspense } from 'react';
import type { ChartPoint } from './drawings';

/*
 * The page and its figures appear first; the chart library follows. The space a
 * chart needs is held from the start, so nothing moves when it arrives.
 */
const Trend = lazy(() => import('./drawings').then((m) => ({ default: m.TrendChart })));
const Bars = lazy(() => import('./drawings').then((m) => ({ default: m.BarsChart })));
const Share = lazy(() => import('./drawings').then((m) => ({ default: m.ShareChart })));

const Space = ({ height }: { height: number }) => <div style={{ height }} className="animate-pulse rounded-xl bg-gray-50" />;

export function TrendChart(props: { data: ChartPoint[]; unit: string; height: number }) {
  return <Suspense fallback={<Space height={props.height} />}><Trend {...props} /></Suspense>;
}
export function BarsChart(props: { data: ChartPoint[]; height: number }) {
  return <Suspense fallback={<Space height={props.height} />}><Bars {...props} /></Suspense>;
}
export function ShareChart(props: { data: ChartPoint[]; unit: string; height: number }) {
  return <Suspense fallback={<Space height={props.height} />}><Share {...props} /></Suspense>;
}
