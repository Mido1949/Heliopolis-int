'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Search, Plus, FileText, Users, Phone, MessageCircle } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/context/AuthContext';
import { PIPELINE_STAGES, REGIONS } from '@/lib/constants';
import { getWhatsAppUrl } from '@/lib/utils';
import type { Lead, PipelineStage } from '@/types';
import LeadDrawer from '../crm/LeadDrawer';
import LeadFormModal from '../crm/LeadFormModal';
import MyDayList from './MyDayList';
import MyStatsStrip from './MyStatsStrip';
import { Avatar, CrmScope, Empty, Loading, PageHeader, StageBadge, ago, dateTimeAr } from '../crm/ui';

export default function MyLeadsPage() {
  const { user, profile } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = createClient();

  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<PipelineStage | undefined>();
  const [regionFilter, setRegionFilter] = useState<string | undefined>();
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [mydayReload, setMydayReload] = useState(0);

  const fetchLeads = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      let q = supabase
        .from('leads')
        .select('*, assigned_user:profiles!leads_assigned_to_user_fkey(id, name)')
        .eq('assigned_to_user', user.id)
        .is('archived_at', null)
        .order('updated_at', { ascending: false })
        .limit(200);

      if (regionFilter) q = q.eq('region', regionFilter);
      if (search) q = q.or(`name.ilike.%${search}%,phone.ilike.%${search}%,company.ilike.%${search}%`);

      const { data, error } = await q;
      if (error) throw error;
      setLeads((data || []) as Lead[]);
    } catch (err) {
      console.error('MyLeadsPage fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, [user, supabase, regionFilter, search]);

  useEffect(() => { fetchLeads(); }, [fetchLeads]);

  // Open a specific lead's drawer when arriving via ?lead=<id> (e.g. from a notification).
  useEffect(() => {
    const leadId = searchParams.get('lead');
    if (!leadId) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('leads')
        .select('*, assigned_user:profiles!leads_assigned_to_user_fkey(id, name)')
        .eq('id', leadId)
        .single();
      if (!cancelled && data) {
        setSelectedLead(data as Lead);
        setDrawerOpen(true);
      }
    })();
    return () => { cancelled = true; };
  }, [searchParams, supabase]);

  const visible = stageFilter ? leads.filter((l) => (l.pipeline_stage || 'NEW') === stageFilter) : leads;
  const counts: Record<string, number> = {};
  leads.forEach((l) => { const k = l.pipeline_stage || 'NEW'; counts[k] = (counts[k] ?? 0) + 1; });
  const openLead = (l: Lead) => { setSelectedLead(l); setDrawerOpen(true); };

  return (
    <CrmScope>
      <PageHeader
        title="عملائي"
        subtitle={`أهلاً ${profile?.name || ''} · ${leads.length} عميل معاك`}
        actions={<>
          <button className="crm-btn crm-btn-soft" onClick={() => router.push('/boq/new')}><FileText size={16} />عرض سعر</button>
          <button data-tour="new-lead" className="crm-btn crm-btn-primary" onClick={() => { setEditingLead(null); setModalOpen(true); }}><Plus size={17} />عميل</button>
        </>}
      />

      <div className="mb-5"><MyStatsStrip reloadToken={mydayReload} /></div>

      {/* My Day — prioritized action list (SLA-red + due next steps) */}
      <section data-tour="myday" className="mb-6">
        <div className="flex items-end justify-between px-1 mb-2">
          <div>
            <h3 className="crm-title m-0">يومي</h3>
            <p className="crm-sub text-[13.5px] m-0">اللي محتاجين إجراء دلوقتي: متأخرين في المرحلة أو خطوة مستحقة</p>
          </div>
        </div>
        <MyDayList reloadToken={mydayReload} onOpen={openLead} />
      </section>

      <div data-tour="lead-search" className="space-y-3 mb-4">
        <div className="relative">
          <Search size={17} className="absolute right-3.5 top-1/2 -translate-y-1/2 crm-faint" />
          <input className="crm-input !pr-10" placeholder="ابحث بالاسم أو الرقم أو الشركة" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-1.5 items-center">
          <button className="crm-chip" data-on={!stageFilter} onClick={() => setStageFilter(undefined)}>الكل <span className="opacity-60">{leads.length}</span></button>
          {PIPELINE_STAGES.map((s) => (
            <button key={s.value} className="crm-chip" data-on={stageFilter === s.value}
              onClick={() => setStageFilter(stageFilter === s.value ? undefined : (s.value as PipelineStage))}>
              {s.labelAr} <span className="opacity-60">{counts[s.value] ?? 0}</span>
            </button>
          ))}
          <select className="crm-input mr-auto" value={regionFilter ?? ''} onChange={(e) => setRegionFilter(e.target.value || undefined)}>
            <option value="">كل المناطق</option>
            {REGIONS.map((r) => <option key={r.value} value={r.value}>{r.labelAr}</option>)}
          </select>
        </div>
      </div>

      {loading ? <Loading /> : visible.length === 0 ? (
        <Empty icon={<Users size={22} />} title="مفيش عملاء هنا"
          text={search || stageFilter ? 'جرّب بحث أو مرحلة تانية' : 'سجّل عميل من «+ عميل» فوق، أو استلم عميل من لوحة الـ CRM'} />
      ) : (
        <div className="crm-card overflow-hidden">
          {visible.map((l, i) => (
            <div key={l.id} className="crm-row" onClick={() => openLead(l)} data-tour={i === 0 ? 'lead-view' : undefined}>
              <Avatar name={l.name} size={38} />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-[15px] truncate">{l.name}</span>
                  {(l.pipeline_stage || 'NEW') === 'NEW' && <span className="crm-dot" style={{ background: 'var(--crm-blue)' }} />}
                </div>
                <div className="text-[13px] crm-sub truncate">
                  {[l.company, l.project_description, l.project_capacity ? `${l.project_capacity} وحدة` : null, REGIONS.find((r) => r.value === l.region)?.labelAr || l.region].filter(Boolean).join(' · ') || (l.phone ? <span dir="ltr">{l.phone}</span> : '—')}
                </div>
              </div>
              <div className="hidden sm:flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                {l.phone && <a href={`tel:${l.phone}`} className="crm-icon-btn" style={{ color: 'var(--crm-blue)' }} title="اتصال"><Phone size={15} /></a>}
                {l.phone && <a href={getWhatsAppUrl(l.phone)} target="_blank" rel="noopener noreferrer" className="crm-icon-btn" style={{ color: 'var(--crm-green)' }} title="واتساب"><MessageCircle size={15} /></a>}
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <StageBadge stage={l.pipeline_stage} />
                <span className="text-[12px] crm-faint">
                  {l.next_follow_up ? 'متابعة ' + dateTimeAr(l.next_follow_up) : l.last_contact_date ? 'آخر تواصل ' + ago(l.last_contact_date) : ago(l.created_at)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      <LeadDrawer
        lead={selectedLead}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onEdit={(l) => { setEditingLead(l); setModalOpen(true); setDrawerOpen(false); }}
        onAssigned={() => { fetchLeads(); setMydayReload((n) => n + 1); }}
      />
      <LeadFormModal
        open={modalOpen}
        lead={editingLead}
        onClose={() => setModalOpen(false)}
        onSaved={() => { fetchLeads(); setMydayReload((n) => n + 1); }}
      />
    </CrmScope>
  );
}
