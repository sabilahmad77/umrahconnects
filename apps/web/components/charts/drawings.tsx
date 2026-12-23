'use client';

import { Area, AreaChart, Bar, BarChart, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

/* Loaded through ./index only: the chart library is a third of a page's script. */

export interface ChartPoint { name: string; value: number }

const COLORS = ['#0F3D37', '#C8A96B', '#2A7A6B', '#112234', '#B08D57', '#B54747', '#3b82f6', '#8b5cf6'];
const TOOLTIP = { borderRadius: 10, border: '1px solid #e5e7eb', fontSize: 12 };

export function TrendChart({ data, unit, height }: { data: ChartPoint[]; unit: string; height: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: -10 }}>
        <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#4b5563' }} axisLine={false} tickLine={false} />
        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#4b5563' }} axisLine={false} tickLine={false} width={32} />
        <Tooltip contentStyle={TOOLTIP} formatter={(v: any) => [v, unit]} />
        <Area type="monotone" dataKey="value" stroke="#0F3D37" strokeWidth={2.5} fill="#0F3D37" fillOpacity={0.12} dot={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function BarsChart({ data, height }: { data: ChartPoint[]; height: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout="vertical" margin={{ left: 4, right: 4 }}>
        <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10, fill: '#4b5563' }} axisLine={false} tickLine={false} />
        <YAxis type="category" dataKey="name" tick={{ fontSize: 10, fill: '#374151' }} axisLine={false} tickLine={false} width={120} />
        <Tooltip contentStyle={TOOLTIP} />
        <Bar dataKey="value" radius={[0, 6, 6, 0]}>{data.map((d, i) => <Cell key={d.name} fill={COLORS[i % COLORS.length]} />)}</Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ShareChart({ data, unit, height }: { data: ChartPoint[]; unit: string; height: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <PieChart>
        <Pie rootTabIndex={-1} data={data} dataKey="value" nameKey="name" cx="40%" cy="50%" outerRadius={75} innerRadius={45}>{data.map((d, i) => <Cell key={d.name} fill={COLORS[i % COLORS.length]} />)}</Pie>
        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
        <Tooltip contentStyle={TOOLTIP} formatter={(v: any) => [v, unit]} />
      </PieChart>
    </ResponsiveContainer>
  );
}
