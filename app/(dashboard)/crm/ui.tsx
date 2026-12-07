'use client';

// Small UI kit copied from the Heliopolis Real Estate CRM (components/ui.tsx)
// so the HelioMax CRM looks and feels the same. Styling lives in ./crm.css.
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IBM_Plex_Sans_Arabic } from 'next/font/google';
import { X, Loader2 } from 'lucide-react';
import { ConfigProvider } from 'antd';
import { PIPELINE_STAGES } from '@/lib/constants';
import './crm.css';

const plex = IBM_Plex_Sans_Arabic({
  subsets: ['arabic'], weight: ['400', '500', '600', '700'], variable: '--font-crm', display: 'swap',
});

// antd parts that still render inside the CRM (forms, selects, date pickers)
// get the reference CRM's radius, fill and font.
const CRM_THEME = {
  token: {
    fontFamily: 'var(--font-crm), -apple-system, "Segoe UI", sans-serif',
    borderRadius: 11,
    colorPrimary: '#1D1D1F',
    colorText: '#1D1D1F',
    colorTextSecondary: '#6E6E73',
    colorBorder: 'rgba(0,0,0,0.08)',
    colorBorderSecondary: 'rgba(0,0,0,0.08)',
    controlHeight: 38,
  },
  components: {
    Button: { borderRadius: 999, primaryShadow: 'none', defaultShadow: 'none' },
    Select: { colorBgContainer: 'rgba(118,118,128,0.12)', colorBorder: 'transparent' },
    Input: { colorBgContainer: 'rgba(118,118,128,0.12)', colorBorder: 'transparent', activeBg: '#fff' },
    InputNumber: { colorBgContainer: 'rgba(118,118,128,0.12)', colorBorder: 'transparent' },
    DatePicker: { colorBgContainer: 'rgba(118,118,128,0.12)', colorBorder: 'transparent' },
    Tag: { borderRadiusSM: 999 },
  },
};

export const crmScopeClass = `${plex.variable} crm-scope`;

/** Wraps a CRM page: reference font + antd theme. */
export function CrmScope({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <ConfigProvider theme={CRM_THEME} direction="rtl">
      <div className={`${crmScopeClass} ${className}`}>{children}</div>
    </ConfigProvider>
  );
}

export function stageOf(value?: string | null) {
  const v = value || 'NEW';
  return PIPELINE_STAGES.find((s) => s.value === v) ?? { value: v, labelAr: v, color: '#64748b', emoji: '', zone: 'tech' };
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3 mb-5">
      <div>
        <h1 className="crm-title-lg">{title}</h1>
        {subtitle && <p className="crm-sub text-[15px] mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
    </header>
  );
}

export function Seg<T extends string>({ value, onChange, options }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[];
}) {
  return (
    <div className="crm-seg crm-no-scrollbar">
      {options.map((o) => (
        <button key={o.value} type="button" data-on={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

export function StageBadge({ stage }: { stage?: string | null }) {
  const s = stageOf(stage);
  return (
    <span className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[12px] font-medium whitespace-nowrap"
      style={{ background: s.color + '1A', color: s.color }}>
      <span className="crm-dot" style={{ background: s.color }} />{s.labelAr}
    </span>
  );
}

export function Avatar({ name, size = 32 }: { name: string | null | undefined; size?: number }) {
  const ch = (name ?? '?').trim().charAt(0) || '?';
  return (
    <span className="rounded-full bg-gradient-to-br from-[#d2d2d7] to-[#a1a1a6] text-white font-semibold grid place-items-center shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.42 }}>{ch}</span>
  );
}

export function Empty({ icon, title, text, action }: { icon?: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="crm-card py-14 px-6 text-center">
      {icon && <div className="mx-auto mb-3 w-12 h-12 rounded-full grid place-items-center crm-sub" style={{ background: 'var(--crm-fill)' }}>{icon}</div>}
      <div className="crm-title">{title}</div>
      {text && <p className="crm-sub text-[14px] mt-1">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export const Spinner = ({ className = '' }: { className?: string }) => <Loader2 className={`animate-spin crm-faint ${className}`} size={20} />;
export const Loading = () => <div className="py-24 grid place-items-center"><Spinner /></div>;

/** Side sheet: floats in from the left on desktop, bottom sheet on phones. */
export function Sheet({ open, onClose, title, children, footer, wide, headerExtra }: {
  open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean; headerExtra?: ReactNode;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => {
      // Esc inside an open antd popup (select, date picker) closes that first.
      if (e.key === 'Escape' && !document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden), .ant-picker-dropdown:not(.ant-picker-dropdown-hidden), .ant-modal-wrap')) onClose();
    };
    document.addEventListener('keydown', k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', k); document.body.style.overflow = prev; };
  }, [open, onClose]);
  if (!open || !mounted) return null;
  return createPortal(
    <ConfigProvider theme={CRM_THEME} direction="rtl">
      <div className={`${crmScopeClass} fixed inset-0 z-[900] crm-fade-in`} dir="rtl">
        <div className="absolute inset-0 bg-black/25" onClick={onClose} />
        <div className={`crm-sheet-enter absolute bottom-0 inset-x-0 max-h-[92dvh] rounded-t-[22px] md:inset-y-3 md:left-3 md:right-auto md:bottom-3 md:max-h-none md:rounded-[22px] ${wide ? 'md:w-[620px]' : 'md:w-[460px]'} flex flex-col shadow-2xl`}
          style={{ background: 'var(--crm-canvas)' }}>
          <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
            <div className="crm-title truncate">{title}</div>
            <div className="flex items-center gap-2">
              {headerExtra}
              <button onClick={onClose} className="crm-icon-btn" aria-label="إغلاق"><X size={16} /></button>
            </div>
          </div>
          <div className="crm-sheet-body flex-1 overflow-y-auto px-5 pb-5">{children}</div>
          {footer && <div className="px-5 py-3 crm-glass rounded-b-[22px] flex gap-2 justify-end" style={{ borderTop: '1px solid var(--crm-line)' }}>{footer}</div>}
        </div>
      </div>
    </ConfigProvider>,
    document.body,
  );
}

export function ago(iso?: string | null): string {
  if (!iso) return '';
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'دلوقتي';
  if (m < 60) return `من ${m} د`;
  const h = Math.round(m / 60);
  if (h < 24) return `من ${h} س`;
  const d = Math.round(h / 24);
  if (d < 30) return `من ${d} يوم`;
  return `من ${Math.round(d / 30)} شهر`;
}

export function dateTimeAr(iso?: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('ar-EG', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
